//! The bars follow the monitors: one per screen, attached, re-placed or retired as screens come and go.
//! A retired bar's window is kept hidden and reused for the next screen: closing the main "bar" window
//! would end the app, and it carries the restore hotkey.

use crate::capture;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use windows::Win32::Foundation::{HWND, POINT, RECT};
use windows::Win32::UI::WindowsAndMessaging::{SW_HIDE, ShowWindow};

#[derive(Clone, Debug, PartialEq)]
pub struct MonitorKey {
    pub device: String,
    pub rect: RECT,
    pub dpi: u32,
}

#[derive(Debug, Default)]
pub struct Diff {
    pub added: Vec<MonitorKey>,
    pub removed: Vec<MonitorKey>,
    pub changed: Vec<MonitorKey>,
}

/// Monitors are matched by device name; a moved, resized or rescaled one is "changed".
pub fn diff(old: &[MonitorKey], new: &[MonitorKey]) -> Diff {
    let find = |list: &[MonitorKey], device: &str| list.iter().find(|k| k.device == device).cloned();
    Diff {
        added: new.iter().filter(|k| find(old, &k.device).is_none()).cloned().collect(),
        removed: old.iter().filter(|k| find(new, &k.device).is_none()).cloned().collect(),
        changed: new.iter().filter(|k| find(old, &k.device).is_some_and(|o| o != **k)).cloned().collect(),
    }
}

pub struct Bar {
    pub win: WebviewWindow,
    /// The window handle as an integer: HWND is not Send.
    pub hwnd: isize,
    /// The screen it sits on; None while retired (hidden, no capture).
    pub monitor: Mutex<Option<MonitorKey>>,
    pub connected: AtomicBool,
    pub primary: AtomicBool,
    /// The rect behind the bar, shared with its capture thread (which rebuilds when it changes).
    pub strip: Arc<Mutex<RECT>>,
    pub paused: Arc<AtomicBool>,
    /// False with "Dock on every screen" off (secondary bars), or while retired.
    pub enabled: AtomicBool,
    /// True with "Liquid glass on every screen" off (secondary bars only): no capture, a plain pill.
    pub glass_off: AtomicBool,
    /// The current capture thread runs while this is true.
    alive: Mutex<Arc<AtomicBool>>,
}

impl Bar {
    fn new(win: WebviewWindow) -> tauri::Result<Self> {
        // Only the main bar is subclassed: every bar reports its own rescale (debounced in main).
        win.on_window_event(|e| {
            if let tauri::WindowEvent::ScaleFactorChanged { .. } = e {
                crate::shell::display_changed();
            }
        });
        Ok(Self {
            hwnd: win.hwnd()?.0 as isize,
            win,
            monitor: Mutex::new(None),
            connected: AtomicBool::new(false),
            primary: AtomicBool::new(false),
            strip: Arc::new(Mutex::new(RECT::default())),
            paused: Arc::new(AtomicBool::new(false)),
            enabled: AtomicBool::new(false),
            glass_off: AtomicBool::new(false),
            alive: Mutex::new(Arc::new(AtomicBool::new(false))),
        })
    }

    /// Its monitor's centre (place() finds the monitor from it); None while retired.
    pub fn center(&self) -> Option<POINT> {
        lock(&self.monitor).as_ref().map(|k| POINT { x: (k.rect.left + k.rect.right) / 2, y: (k.rect.top + k.rect.bottom) / 2 })
    }

    pub fn start_capture(&self, app: &AppHandle) {
        let alive = Arc::new(AtomicBool::new(true));
        let old = std::mem::replace(&mut *lock(&self.alive), alive.clone());
        old.store(false, Ordering::SeqCst);
        capture::start(app.clone(), self.win.label().to_string(), self.strip.clone(), self.paused.clone(), alive);
    }

    fn retire(&self) {
        *lock(&self.monitor) = None;
        lock(&self.alive).store(false, Ordering::SeqCst);
        self.enabled.store(false, Ordering::SeqCst);
        self.primary.store(false, Ordering::SeqCst);
        unsafe {
            let _ = ShowWindow(HWND(self.hwnd as _), SW_HIDE);
        }
    }
}

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

static BARS: Mutex<Vec<Arc<Bar>>> = Mutex::new(Vec::new());

/// Every bar, retired ones included (read by the poller each tick).
pub fn all() -> Vec<Arc<Bar>> {
    lock(&BARS).clone()
}

/// The screens now, and which one is primary.
pub(crate) fn monitors(app: &AppHandle) -> tauri::Result<(Vec<MonitorKey>, Option<String>)> {
    let key = |m: &tauri::Monitor| {
        let (p, s) = (m.position(), m.size());
        MonitorKey {
            device: m.name().cloned().unwrap_or_else(|| format!("{},{}", p.x, p.y)),
            rect: RECT { left: p.x, top: p.y, right: p.x + s.width as i32, bottom: p.y + s.height as i32 },
            dpi: (m.scale_factor() * 96.0).round() as u32,
        }
    };
    let primary = app.primary_monitor()?.map(|m| key(&m).device);
    Ok((app.available_monitors()?.iter().map(key).collect(), primary))
}

static NEXT_LABEL: AtomicUsize = AtomicUsize::new(1);

fn new_window(app: &AppHandle) -> tauri::Result<WebviewWindow> {
    let n = NEXT_LABEL.fetch_add(1, Ordering::SeqCst);
    WebviewWindowBuilder::new(app, format!("bar-{n}"), WebviewUrl::App("index.html".into()))
        .title("Glass Spike")
        .transparent(true)
        .decorations(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .shadow(false)
        .resizable(false)
        .focused(false)
        .visible(false)
        .build()
}

/// Matches the bars to the screens: retires bars whose screen is gone, gives each new screen a bar (a
/// retired one first, the primary screen first so the main window lands there), and updates moved or
/// rescaled ones. Returns the bars that need a capture started (after the caller has re-placed them).
/// Call on the main thread; the caller then runs relayout().
pub fn sync_bars(app: &AppHandle) -> tauri::Result<Vec<Arc<Bar>>> {
    use tauri::Manager;
    let (now, primary) = monitors(app)?;
    // Build before taking BARS: building a window pumps messages, and the first bar's page asks dock_connected (which
    // reads BARS) on this thread. Holding it here froze the app at startup, about one launch in four.
    let have = lock(&BARS).len().max(1);
    let mut built = Vec::new();
    for _ in have..now.len() {
        built.push(Arc::new(Bar::new(new_window(app)?)?));
    }
    let mut bars = lock(&BARS);
    if bars.is_empty() {
        bars.push(Arc::new(Bar::new(app.get_webview_window("bar").expect("bar window"))?));
    }
    let attached: Vec<MonitorKey> = bars.iter().filter_map(|b| lock(&b.monitor).clone()).collect();
    let d = diff(&attached, &now);
    let on = |bars: &Vec<Arc<Bar>>, device: &str| bars.iter().find(|b| lock(&b.monitor).as_ref().is_some_and(|k| k.device == device)).cloned();
    for key in &d.removed {
        if let Some(bar) = on(&bars, &key.device) {
            bar.retire();
        }
    }
    for key in &d.changed {
        if let Some(bar) = on(&bars, &key.device) {
            *lock(&bar.monitor) = Some(key.clone());
        }
    }
    let mut added = d.added;
    added.sort_by_key(|k| Some(&k.device) != primary.as_ref());
    let mut fresh = Vec::new();
    for key in added {
        let free = bars.iter().find(|b| lock(&b.monitor).is_none()).cloned();
        let bar = match free {
            Some(b) => b,
            None => {
                // At most one bar a screen is attached, so `built` covers every screen without one.
                let Some(b) = built.pop() else { continue };
                bars.push(b.clone());
                b
            }
        };
        *lock(&bar.monitor) = Some(key);
        bar.enabled.store(true, Ordering::SeqCst);
        fresh.push(bar);
    }
    for bar in bars.iter() {
        let is_primary = lock(&bar.monitor).as_ref().is_some_and(|k| Some(&k.device) == primary.as_ref());
        bar.primary.store(is_primary, Ordering::SeqCst);
    }
    // A settings window left on a screen that is gone comes back to the primary one.
    // (current_monitor() always answers the nearest screen, so test the window's own rect.)
    // A minimized window parks at -32000: Windows restores it where it was, so leave it.
    if let Some(w) = app.get_webview_window("settings").filter(|w| !w.is_minimized().unwrap_or(false)) {
        if let (Ok(pos), Ok(size)) = (w.outer_position(), w.outer_size()) {
            let rect = RECT { left: pos.x, top: pos.y, right: pos.x + size.width as i32, bottom: pos.y + size.height as i32 };
            if let Some((x, y)) = rescue(rect, &now, primary.as_deref()) {
                let _ = w.set_position(tauri::PhysicalPosition::new(x, y));
            }
        }
    }
    Ok(fresh)
}

/// Where to move a window whose centre is on no screen now (the primary's top-left, inset); None if visible.
fn rescue(win: RECT, screens: &[MonitorKey], primary: Option<&str>) -> Option<(i32, i32)> {
    let (x, y) = ((win.left + win.right) / 2, (win.top + win.bottom) / 2);
    if screens.iter().any(|k| x >= k.rect.left && x < k.rect.right && y >= k.rect.top && y < k.rect.bottom) {
        return None;
    }
    let p = screens.iter().find(|k| Some(k.device.as_str()) == primary).or(screens.first())?;
    Some((p.rect.left + 80, p.rect.top + 80))
}

#[cfg(test)]
mod tests {
    use super::*;
    fn key(device: &str, left: i32, dpi: u32) -> MonitorKey {
        MonitorKey { device: device.into(), rect: RECT { left, top: 0, right: left + 1920, bottom: 1080 }, dpi }
    }
    #[test]
    fn diff_detects_removed() {
        let d = diff(&[key("A", 0, 96), key("B", 1920, 96)], &[key("A", 0, 96)]);
        assert_eq!((d.added.len(), d.changed.len()), (0, 0));
        assert_eq!(d.removed, vec![key("B", 1920, 96)]);
    }
    #[test]
    fn diff_detects_added() {
        let d = diff(&[key("A", 0, 96)], &[key("A", 0, 96), key("B", 1920, 96)]);
        assert_eq!(d.added, vec![key("B", 1920, 96)]);
        assert!(d.removed.is_empty() && d.changed.is_empty());
    }
    #[test]
    fn diff_detects_dpi_change_as_changed() {
        let d = diff(&[key("A", 0, 96)], &[key("A", 0, 120)]);
        assert_eq!(d.changed, vec![key("A", 0, 120)]);
        assert!(d.added.is_empty() && d.removed.is_empty());
    }
    #[test]
    fn rescue_moves_a_window_left_on_a_gone_screen() {
        let screens = [key("A", 0, 96)];
        let off = RECT { left: 2100, top: 100, right: 2900, bottom: 700 };
        assert_eq!(rescue(off, &screens, Some("A")), Some((80, 80)));
    }
    #[test]
    fn rescue_leaves_a_window_on_a_screen_alone() {
        let screens = [key("A", 0, 96), key("B", 1920, 96)];
        let on_b = RECT { left: 2100, top: 100, right: 2900, bottom: 700 };
        assert_eq!(rescue(on_b, &screens, Some("A")), None);
    }
    #[test]
    fn diff_same_is_empty() {
        let d = diff(&[key("A", 0, 96), key("B", 1920, 96)], &[key("B", 1920, 96), key("A", 0, 96)]);
        assert!(d.added.is_empty() && d.removed.is_empty() && d.changed.is_empty());
    }
}
