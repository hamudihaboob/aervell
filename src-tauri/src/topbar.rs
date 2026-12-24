//! One 24 DIP bar per screen. Always reserves the top edge. True fullscreen hides it.
//! A window whose screen is gone is hidden and reused for the next screen.
//! The application heading and its commands track the last foreground app.
pub mod commands;

#[derive(Clone, Copy, PartialEq, Eq)]
enum Mode { Automatic, Edge, Clear, Blurred, Adaptive }
impl Mode {
    fn pinned(self) -> bool { matches!(self, Self::Clear | Self::Blurred | Self::Adaptive) }
    fn covered(self, maximized: bool) -> bool {
        self == Self::Edge || (self == Self::Automatic && maximized)
    }
}
static MODE: Mutex<Mode> = Mutex::new(Mode::Automatic);
pub fn always() -> bool { lock(&MODE).pinned() }

pub fn configure(store: &crate::settings::Store) -> bool {
    let next = match store.get_str("general.barVisibility", &["Always", "At top edge"], "Automatic").as_str() {
        "Always" => match store.get_str("general.barBackground", &["Clear", "Blurred"], "Adaptive").as_str() {
            "Clear" => Mode::Clear,
            "Blurred" => Mode::Blurred,
            _ => Mode::Adaptive,
        },
        "At top edge" => Mode::Edge,
        _ => Mode::Automatic,
    };
    let old = std::mem::replace(&mut *lock(&MODE), next);
    crate::window_events::LAYOUT_DIRTY.store(true, Ordering::Release);
    old.pinned() != next.pinned()
}

type BarState = (bool, bool, Option<[u8; 3]>, Option<[i32; 4]>, bool);

fn native_backdrop(mode: Option<Mode>) -> Option<tauri::window::Effect> {
    // On modern Windows Acrylic uses DWMWA_SYSTEMBACKDROP_TYPE. Legacy
    // blur-behind can stall the compositor during window moves on 22621+.
    match mode {
        Some(Mode::Adaptive) => Some(tauri::window::Effect::Acrylic),
        _ => None,
    }
}

#[test]
fn only_adaptive_uses_acrylic() {
    assert!(native_backdrop(Some(Mode::Blurred)).is_none());
    assert!(matches!(native_backdrop(Some(Mode::Adaptive)), Some(tauri::window::Effect::Acrylic)));
    assert!(native_backdrop(None).is_none());
    assert!(native_backdrop(Some(Mode::Clear)).is_none());
}

#[test]
fn pinned_modes_stay_visible_only_edge_hides_on_desktop() {
    for mode in [Mode::Clear, Mode::Blurred, Mode::Adaptive] {
        assert!(mode.pinned());
        assert!(!mode.covered(true));
        assert!(!mode.covered(false));
    }
    assert!(Mode::Automatic.covered(true));
    assert!(!Mode::Automatic.covered(false));
    assert!(Mode::Edge.covered(false));
    assert!(!Mode::Edge.pinned());
}


use crate::bars::{self, MonitorKey};
use crate::shell;
use std::sync::Mutex;
use std::sync::atomic::{AtomicUsize, Ordering};
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use windows::Win32::Foundation::{HWND, LPARAM, POINT, RECT, WPARAM};
use windows::Win32::UI::WindowsAndMessaging::{SW_HIDE, SW_SHOWNOACTIVATE, ShowWindow, ShowWindowAsync};

struct Top {
    win: WebviewWindow,
    /// Read once: HWND is not Send, and asking the window again could wait for the main thread.
    hwnd: isize,
    /// Its screen; None while hidden for reuse.
    monitor: Option<MonitorKey>,
    /// A maximized app covers this screen (the bar slides away).
    covered: bool,
    /// A fullscreen app covers this screen (the window is hidden).
    full: bool,
    /// What the page was last told: (shown, covered).
    sent: Option<BarState>,
    live: bool,
    backdrop: Option<Mode>,
    tint: Option<[u8; 3]>,
    /// Visible button bounds relative to this webview, in CSS pixels.
    buttons: Vec<[f64; 4]>,
}

static TOPS: Mutex<Vec<Top>> = Mutex::new(Vec::new());
static NEXT: AtomicUsize = AtomicUsize::new(1);

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

#[tauri::command]
pub fn widget_display() -> Option<(String, f64, f64)> {
    let bar = crate::panels::active_bar()?;
    let tops = lock(&TOPS);
    let m = tops.iter().find(|t| t.win.label() == bar)?.monitor.as_ref()?;
    let scale = 96.0 / f64::from(m.dpi);
    Some((m.device.clone(), f64::from(m.rect.right - m.rect.left) * scale,
        f64::from(m.rect.bottom - m.rect.top) * scale))
}

fn center(k: &MonitorKey) -> POINT {
    POINT { x: (k.rect.left + k.rect.right) / 2, y: (k.rect.top + k.rect.bottom) / 2 }
}

/// Whether the bar shows. Over a maximized app it shows once the pointer touches the screen's top edge
/// and stays while the pointer is on the bar.
fn shown(covered: bool, was_shown: bool, at_edge: bool, on_bar: bool) -> bool {
    !covered || at_edge || (was_shown && on_bar)
}

fn bar_pointer(p: Option<POINT>, r: RECT, height: i32) -> (bool, bool) {
    let over = p.filter(|p| p.x >= r.left && p.x < r.right && p.y >= r.top && p.y < r.top + height);
    (over.is_some_and(|p| p.y == r.top), over.is_some())
}

#[tauri::command]
pub fn topbar_buttons(window: WebviewWindow, rects: Vec<[f64; 4]>) {
    if let Some(t) = lock(&TOPS).iter_mut().find(|t| t.win.label() == window.label()) {
        t.buttons = rects;
    }
}

fn over_button(p: POINT, monitor: RECT, dpi: u32, buttons: &[[f64; 4]]) -> bool {
    let factor = 96. / f64::from(dpi.max(1));
    let x = f64::from(p.x - monitor.left) * factor;
    let y = f64::from(p.y - monitor.top) * factor;
    buttons.iter().any(|&[left, top, w, h]| x >= left && x < left+w && y >= top && y < top+h)
}

fn keep_open(label: &str, owner: Option<&str>) -> bool {
    owner == Some(label)
}

/// Whether a maximized or fullscreen app hides this screen's desktop.
pub fn hides_desktop(device: &str) -> bool {
    lock(&TOPS).iter().any(|t| (t.covered || t.full) && t.monitor.as_ref().is_some_and(|m| m.device == device))
}

/// Whether this screen's bar shows, and whether a fullscreen app covers it. The Dynamic Island follows it.
pub fn on_screen(device: &str) -> Option<(bool, bool)> {
    let tops = lock(&TOPS);
    let t = tops.iter().find(|t| t.monitor.as_ref().is_some_and(|m| m.device == device))?;
    Some((t.sent.is_none_or(|s| s.0), t.full))
}

/// This screen's bar window.
pub fn window_on(device: &str) -> Option<isize> {
    lock(&TOPS).iter().find(|t| t.monitor.as_ref().is_some_and(|m| m.device == device)).map(|t| t.hwnd)
}

/// The first poll can run before the webview subscribes. Replay only this bar's state.
#[tauri::command]
pub fn topbar_state(window: WebviewWindow) -> Option<BarState> {
    lock(&TOPS).iter().find(|t| t.win.label() == window.label())?.sent
}

#[derive(serde::Serialize)]
pub struct BarStatus {
    wifi: Option<bool>,
    ethernet: bool,
    volume: Option<(u32, bool)>,
}

/// Avoid querying monitor brightness and unrelated Control Center settings on every bar.
#[tauri::command]
pub async fn topbar_status() -> BarStatus {
    let _com = crate::icons::ComApartment::enter();
    BarStatus {
        wifi: crate::system::radio_state("wifi"),
        ethernet: crate::system::ethernet_up(),
        volume: crate::sysinfo::master_volume().await,
    }
}

fn new_window(app: &AppHandle) -> tauri::Result<WebviewWindow> {
    let w = WebviewWindowBuilder::new(app, format!("top-{}", NEXT.fetch_add(1, Ordering::SeqCst)), WebviewUrl::App("topbar.html".into()))
        .title("Menu bar")
        .transparent(true)
        .decorations(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .shadow(false)
        .resizable(false)
        .focused(false)
        .visible(false)
        .build()?;
    w.on_window_event(|e| {
        if let tauri::WindowEvent::ScaleFactorChanged { .. } = e {
            shell::display_changed();
        }
    });
    Ok(w)
}

#[tauri::command]
pub async fn topbar_wallpaper(window: WebviewWindow) -> Result<tauri::ipc::Response, String> {
    let rect = lock(&TOPS).iter().find(|t| t.win.label() == window.label())
        .and_then(|t| t.monitor.as_ref().map(|m| m.rect)).ok_or("No menu bar monitor")?;
    crate::desk::wallpaper_of(Some(rect))
}

/// Only the reserved strip of this bar, with at most one readback in flight per page.
#[tauri::command]
pub async fn topbar_frame(window: WebviewWindow) -> tauri::ipc::Response {
    let empty = || tauri::ipc::Response::new(Vec::<u8>::new());
    let strip = {
        let tops = lock(&TOPS);
        let Some(m) = tops.iter().find(|t| t.live && t.backdrop == Some(Mode::Blurred)
            && t.win.label() == window.label()).and_then(|t| t.monitor.as_ref()) else { return empty() };
        RECT { bottom: m.rect.top + shell::menu_bar_px(m.dpi as i32), ..m.rect }
    };
    if shell::CAPTURE_VISIBLE.load(Ordering::Acquire) || !crate::desk::wallpaper_ready() { return empty(); }
    let Some(frame) = crate::window_fx::copy(strip) else { return empty() };
    let mut bytes = Vec::with_capacity(4 + frame.px.len() * 4);
    bytes.extend_from_slice(&(frame.w as u32).to_le_bytes());
    for pixel in frame.px {
        let [b, g, r, _] = pixel.to_le_bytes();
        bytes.extend_from_slice(&[r, g, b, 255]);
    }
    tauri::ipc::Response::new(bytes)
}

/// Gives every screen a menu bar. Call on the main thread: at startup and after the screens change.
pub fn sync(app: &AppHandle) -> tauri::Result<()> {
    let (screens, _) = bars::monitors(app)?;
    // Build the bars still missing before taking TOPS: building a webview pumps messages, and a bar already
    // up can send a command then (topbar_state) that takes TOPS on this same thread, which never returns.
    let missing = screens.len().saturating_sub(lock(&TOPS).len());
    let mut built = Vec::with_capacity(missing);
    for _ in 0..missing {
        let win = new_window(app)?;
        let hwnd = win.hwnd()?.0 as isize;
        built.push(Top { win, hwnd, monitor: None, covered: false, full: false, sent: None, live: false, backdrop: None, tint: None, buttons: Vec::new() });
    }
    let mut tops = lock(&TOPS);
    tops.extend(built);
    for t in tops.iter_mut() {
        if t.monitor.as_ref().is_some_and(|k| !screens.iter().any(|s| s.device == k.device)) {
            t.monitor = None;
            unsafe { let _ = ShowWindow(HWND(t.hwnd as _), SW_HIDE); }
        }
    }
    for key in &screens {
        // There are at least as many bars as screens now, so a free one is always left.
        let found = tops.iter().position(|t| t.monitor.as_ref().is_some_and(|k| k.device == key.device))
            .or_else(|| tops.iter().position(|t| t.monitor.is_none()));
        let Some(i) = found else { continue };
        let t = &mut tops[i];
        t.monitor = Some(key.clone());
        t.full = false;
        let hwnd = HWND(t.hwnd as _);
        shell::place_top(hwnd, center(key));
        unsafe { let _ = ShowWindow(hwnd, SW_SHOWNOACTIVATE); }
    }
    Ok(())
}

// TOPS is never held across a call that waits on another thread: sync() holds it on the main thread, and
// ShowWindow, SetWindowLongPtr or an emit from the poller can wait for the main thread (the first build
// deadlocked that way). The poller copies what it needs, acts, then writes back.

// Sample one line just inside the app, avoiding the border, caption buttons and corners.
// Group nearby shades, then return a real pixel from the most common group.
fn edge_color(samples: &[u32]) -> Option<[u8; 3]> {
    let count = |p: u32| samples.iter().filter(|&&q| (q ^ p) & 0x00f0f0f0 == 0).count();
    let pixel = *samples.iter().max_by_key(|&&p| count(p))?;
    let [b, g, r, _] = pixel.to_le_bytes();
    Some([r, g, b])
}

#[test]
fn edge_follows_same_window_changes_without_clamping_light_colors() {
    assert_eq!(edge_color(&[0x2277ce, 0xffffff, 0x2277ce]), Some([34, 119, 206]));
    assert_eq!(edge_color(&[0xfafafa, 0xfafafa, 0x101010]), Some([250; 3]));
    assert_eq!(edge_color(&[]), None);
}

fn title_tint(key: &MonitorKey) -> Option<[u8; 3]> {
    use windows::Win32::UI::WindowsAndMessaging::{GetAncestor, WindowFromPoint, IsZoomed, GA_ROOT};
    let r = key.rect;
    let y = r.top + shell::menu_bar_px(key.dpi as i32) + 2;
    let inset = (r.right - r.left) / 10;
    let strip = RECT { left: r.left + inset, right: r.right - inset, top: y, bottom: y + 1 };
    let mut offsets = Vec::with_capacity(17);
    for n in 1..=17 {
        let dx = (strip.right - strip.left) * n / 18;
        unsafe {
            let at = WindowFromPoint(POINT { x: strip.left + dx, y });
            let root = GetAncestor(at, GA_ROOT);
            if !root.0.is_null() && IsZoomed(root).as_bool() { offsets.push(dx as usize); }
        }
    }
    if offsets.is_empty() { return None; }
    let row = crate::window_fx::copy(strip)?;
    let pixels: Vec<_> = offsets.into_iter().map(|x| row.px[x]).collect();
    edge_color(&pixels)
}

// Keep desktop readback off the input poller. Drop work if the last batch is still busy.
fn sample_edges(batch: Vec<(isize, MonitorKey)>) {
    use std::sync::{OnceLock, mpsc};
    static TX: OnceLock<mpsc::SyncSender<Vec<(isize, MonitorKey)>>> = OnceLock::new();
    if batch.is_empty() { return; }
    let tx = TX.get_or_init(|| {
        let (tx, rx) = mpsc::sync_channel::<Vec<(isize, MonitorKey)>>(1);
        std::thread::spawn(move || {
            for batch in rx {
                for (hwnd, key) in batch {
                    let Some(rgb) = title_tint(&key) else { continue };
                    if *lock(&MODE) != Mode::Adaptive { continue; }
                    if let Some(t) = lock(&TOPS).iter_mut().find(|t| t.hwnd == hwnd && t.backdrop == Some(Mode::Adaptive) &&
                        t.monitor.as_ref().is_some_and(|m| m.device == key.device)) {
                        t.tint = Some(rgb);
                    }
                }
            }
        });
        tx
    });
    let _ = tx.try_send(batch);
}

/// From the poller every few ticks: which screens a maximized or fullscreen app covers. A fullscreen app
/// hides the window outright. `windows` is the z-order the poller already read.
pub fn tick(app: &AppHandle, windows: &[HWND]) {
    // An Explorer tab can hand off through a staging window without a second
    // foreground notification. Reconcile only a missed folder frame.
    let fg = unsafe { windows::Win32::UI::WindowsAndMessaging::GetForegroundWindow() };
    let tracked = lock(&FRONT).as_ref().is_some_and(|(h,_)| *h == fg.0 as isize);
    if !tracked && !fg.0.is_null() && explorer_window(&shell::class_name(fg)) {
        front_changed(app, fg);
    }
    let tops: Vec<(usize, POINT, isize, bool)> =
        lock(&TOPS).iter().enumerate().filter_map(|(i, t)| Some((i, center(t.monitor.as_ref()?), t.hwnd, t.full))).collect();
    let mode = *lock(&MODE);
    let mut batch = Vec::new();
    for (i, point, h, was_full) in tops {
        let (_, maximized, full) = shell::display_state(point, windows);
        if full != was_full {
            unsafe { let _ = ShowWindowAsync(HWND(h as _), if full { SW_HIDE } else { SW_SHOWNOACTIVATE }); }
        }
        let blur = maximized && !full && matches!(mode, Mode::Adaptive | Mode::Blurred);
        let adaptive = blur && mode == Mode::Adaptive;
        let (effect, screen, was_live) = {
            let mut list = lock(&TOPS);
            let Some(t) = list.get_mut(i) else { continue };
            t.covered = maximized;
            t.full = full;
            let backdrop = blur.then_some(mode);
            // Blurred draws the monitor wallpaper in the webview.
            let effect = ((t.backdrop == Some(Mode::Adaptive)) != adaptive).then(|| t.win.clone());
            t.backdrop = backdrop;
            if adaptive {
                if let Some(key) = &t.monitor { batch.push((h, key.clone())); }
            } else {
                t.tint = None;
            }
            (effect, t.monitor.as_ref().map(|m| m.rect), t.live)
        };
        // Never hold TOPS while calling the window manager or reading desktop pixels.
        let live = blur && mode == Mode::Blurred && !shell::CAPTURE_VISIBLE.load(Ordering::Acquire)
            && screen.is_some_and(crate::desk::has_live_wallpaper);
        if live != was_live {
            use windows::Win32::UI::WindowsAndMessaging::{SetWindowDisplayAffinity, WDA_EXCLUDEFROMCAPTURE, WDA_NONE};
            // Exclude the bar before sampling so the next frame never contains the previous one.
            let affinity = if live { WDA_EXCLUDEFROMCAPTURE } else { WDA_NONE };
            if unsafe { SetWindowDisplayAffinity(HWND(h as _), affinity) }.is_ok() {
                if let Some(t) = lock(&TOPS).get_mut(i) { t.live = live; }
            }
        }
        if let Some(win) = effect {
            let config = native_backdrop(blur.then_some(mode)).map(|kind| tauri::window::EffectsBuilder::new().effect(kind).build());
            let _ = win.set_effects(config);
        }
    }
    sample_edges(batch);
}

/// From the poller every tick, with the pointer (None when it cannot be read): slides each covered bar in
/// or out. Out, the window lets clicks through to the app beneath.
pub fn hover(p: Option<POINT>) {
    let mode = *lock(&MODE);
    let owner = crate::panels::active_bar();
    let tops: Vec<_> = lock(&TOPS).iter().enumerate().filter_map(|(i, t)| {
        let key = t.monitor.as_ref()?;
        let hit = !t.full && p.is_some_and(|p| over_button(p, key.rect, key.dpi as u32, &t.buttons));
        Some((i, t.win.clone(), t.hwnd, key.clone(), t.covered, t.sent, t.tint, t.backdrop, t.live, hit))
    }).collect();
    for (i, win, h, key, covered, sent, tint, backdrop, live, hit) in tops {
        let r = key.rect;
        let px = shell::menu_bar_px(key.dpi as i32);
        let (edge, on_bar) = bar_pointer(p, r, px);
        let covered = mode.covered(covered);
        let now = keep_open(win.label(), owner.as_deref())
            || shown(covered, sent.is_some_and(|s| s.0), edge, on_bar);
        // Button hit testing changes independently of reveal state.
        shell::click_through(HWND(h as _), !(now && on_bar && hit));
        let wallpaper = (backdrop == Some(Mode::Blurred)).then_some([r.left, r.top, r.right, r.bottom]);
        if sent == Some((now, covered, tint, wallpaper, live)) {
            continue;
        }
        if let Some(t) = lock(&TOPS).get_mut(i) {
            t.sent = Some((now, covered, tint, wallpaper, live));
        }
        let _ = win.emit_to(win.label(), "topbar:state", (now, covered, tint, wallpaper, live));
    }
}

// ---- The app in front (menu bar step 3) ----

/// The app in front: its window, process and name. Kept while one of our own menus or panels has focus.
static FRONT: Mutex<Option<(isize, u32)>> = Mutex::new(None);

pub(crate) fn was_front_before_dock(target: HWND, foreground: HWND) -> bool {
    pid_of(foreground) == std::process::id()
        && *lock(&FRONT) == Some((target.0 as isize, pid_of(target)))
}

/// What the menu bar shows on its left side and the Window menu acts on.
#[derive(Clone, serde::Serialize)]
pub struct Front {
    hwnd: isize,
    name: String,
    maximized: bool,
    areas: Vec<String>,
    current: usize,
    windows: Vec<commands::Window>,
    native: Vec<commands::Native>,
    explorer: bool,
    exe: bool,
    path: String,
    topmost: bool,
}

/// The app's name as macOS shows it: the exe's description ("Firefox"); for Store apps, hosted by
/// ApplicationFrameHost, and exes without one, the last part of the title ("notes.txt - Notepad"), else
/// the exe's own name.
fn app_name(description: &str, title: &str, exe: &str) -> String {
    let file = exe.rsplit(['\\', '/']).next().unwrap_or(exe);
    let stem = if file.to_ascii_lowercase().ends_with(".exe") { &file[..file.len() - 4] } else { file };
    if stem.eq_ignore_ascii_case("codex") { return "Codex".into(); }
    if stem.eq_ignore_ascii_case("explorer") { return "File Explorer".into(); }
    if let Some(name) = inbox_name(stem) { return name.into(); }
    let hosted = stem.eq_ignore_ascii_case("ApplicationFrameHost");
    if !hosted && !description.trim().is_empty() {
        return description.trim().into();
    }
    let tail = [" - ", " \u{2014} ", " \u{2013} "].iter().filter_map(|s| title.rfind(s).map(|i| i + s.len())).max().map_or(title, |i| &title[i..]).trim();
    if tail.is_empty() || (!hosted && tail == title.trim() && !stem.is_empty()) { stem.into() } else { tail.into() }
}

/// The FileDescription in an exe's version resource, or "" without one.
fn file_description(exe: &str) -> String {
    use windows::Win32::Storage::FileSystem::{GetFileVersionInfoSizeW, GetFileVersionInfoW, VerQueryValueW};
    use windows::core::{HSTRING, PCWSTR};
    if exe.is_empty() {
        return String::new();
    }
    unsafe {
        let path = HSTRING::from(exe);
        let size = GetFileVersionInfoSizeW(&path, None);
        if size == 0 {
            return String::new();
        }
        let mut data = vec![0u8; size as usize];
        if GetFileVersionInfoW(&path, None, size, data.as_mut_ptr().cast()).is_err() {
            return String::new();
        }
        let (mut ptr, mut len) = (std::ptr::null_mut(), 0u32);
        // The first language and code page the resource lists.
        if !VerQueryValueW(data.as_ptr().cast(), &HSTRING::from(r"\VarFileInfo\Translation"), &mut ptr, &mut len).as_bool() || len < 4 {
            return String::new();
        }
        let lang = *(ptr as *const u16);
        let page = *(ptr as *const u16).add(1);
        let key = HSTRING::from(format!(r"\StringFileInfo\{lang:04x}{page:04x}\FileDescription"));
        if !VerQueryValueW(data.as_ptr().cast(), PCWSTR(key.as_ptr()), &mut ptr, &mut len).as_bool() || len == 0 {
            return String::new();
        }
        let text = std::slice::from_raw_parts(ptr as *const u16, len as usize);
        String::from_utf16_lossy(text).trim_end_matches('\0').trim().into()
    }
}

/// Whether `h` is an app window as the Windows taskbar counts them (visible, uncloaked, not a tool window).
// Some foreground windows are packaged apps, others are shell flyouts
// with the same CoreWindow class. Keep the latter out of the app menu.
fn inbox_name(stem: &str) -> Option<&'static str> {
    match stem.to_ascii_lowercase().as_str() {
        "systemsettings" => Some("Settings"),
        "calculatorapp" | "calculator" | "calc" => Some("Calculator"),
        "microsoft.photos" | "photos" => Some("Photos"),
        "windowscamera" => Some("Camera"),
        "time" | "windowsalarms" => Some("Clock"),
        _ => None,
    }
}

fn inbox_exe(path: &str) -> Option<&'static str> {
    inbox_name(std::path::Path::new(path).file_stem()?.to_str()?)
}

fn hosted_name(frame: HWND) -> Option<&'static str> {
    use windows::Win32::UI::WindowsAndMessaging::EnumChildWindows;
    unsafe extern "system" fn child(h: HWND, out: LPARAM) -> windows::core::BOOL {
        if shell::class_name(h) == "Windows.UI.Core.CoreWindow" {
            if let Some(name) = inbox_exe(&crate::icons::exe_of(h)) {
                unsafe { *(out.0 as *mut Option<&'static str>) = Some(name) };
                return false.into();
            }
        }
        true.into()
    }
    let mut name: Option<&'static str> = None;
    unsafe { let _ = EnumChildWindows(Some(frame), Some(child), LPARAM(&mut name as *mut _ as isize)); }
    name
}

fn explorer_window(class: &str) -> bool {
    matches!(class, "CabinetWClass" | "ExploreWClass")
}

pub(crate) fn app_window(h: HWND) -> bool {
    use windows::Win32::Graphics::Dwm::{DWMWA_CLOAKED, DwmGetWindowAttribute};
    use windows::Win32::UI::WindowsAndMessaging::*;
    unsafe {
        let ex = GetWindowLongPtrW(h, GWL_EXSTYLE) as u32;
        let mut cloaked = 0u32;
        let _ = DwmGetWindowAttribute(h, DWMWA_CLOAKED, (&mut cloaked as *mut u32).cast(), 4);
        IsWindowVisible(h).as_bool()
            && cloaked == 0
            && (ex & WS_EX_APPWINDOW.0 != 0 || (GetWindow(h, GW_OWNER).is_err() && ex & WS_EX_TOOLWINDOW.0 == 0))
            && !shell::is_shell_class(&shell::class_name(h))
    }
}

pub(crate) fn pid_of(h: HWND) -> u32 {
    let mut pid = 0;
    unsafe { windows::Win32::UI::WindowsAndMessaging::GetWindowThreadProcessId(h, Some(&mut pid)) };
    pid
}

/// The window in front changed (window_events' foreground hook). The desktop clears the app; our own
/// menus, panels and bars, the shell's flyouts and passing helper windows keep the last one, so a menu
/// opened from the bar still acts on the app it names.
pub fn front_changed(app: &AppHandle, hwnd: HWND) {
    use windows::Win32::UI::WindowsAndMessaging::{GetAncestor, GA_ROOT};
    // Keep commands on the top-level frame, even when focus is reported on its content.
    let root = unsafe { GetAncestor(hwnd, GA_ROOT) };
    let hwnd = if root.0.is_null() { hwnd } else { root };
    let class = shell::class_name(hwnd);
    let frame = class == "ApplicationFrameWindow";
    let next = if hwnd.0.is_null() || crate::window_events::is_desktop_class(&class) {
        None
    } else if frame || explorer_window(&class) || app_window(hwnd)
        || (matches!(class.as_str(), "Windows.UI.Core.CoreWindow" | "WinUIDesktopWin32WindowClass")
            && inbox_exe(&crate::icons::exe_of(hwnd)).is_some()) {
        let pid = pid_of(hwnd);
        // Our menus and panels take focus when they open; only Settings is an app window of ours.
        let settings = app.get_webview_window("settings").and_then(|w| w.hwnd().ok()).map(|h| h.0 as isize);
        if pid == std::process::id() && settings != Some(hwnd.0 as isize) {
            return;
        }
        Some((hwnd.0 as isize, pid))
    } else {
        return;
    };
    {
        let mut current = lock(&FRONT);
        if *current == next && !frame { return; }
        *current = next;
    }
    // Reading version resources must not block the foreground hook. One
    // lookup serves every display, regardless of how many bars are open.
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let name = next.and_then(|(raw,pid)| {
            let h = HWND(raw as _);
            if pid_of(h) != pid { return None; }
            let exe = crate::icons::exe_of(h);
            let mut label = window_name(h, pid, &exe);
            if frame && (label.is_empty() || label.eq_ignore_ascii_case("ApplicationFrameHost")) {
                // A just-created frame may not yet have its child or title.
                std::thread::sleep(std::time::Duration::from_millis(180));
                if pid_of(h) != pid { return None; }
                label = window_name(h, pid, &exe);
            }
            Some(label)
        }).filter(|name| !name.is_empty()).unwrap_or_else(|| "System".into());
        // A slow file lookup must not replace the label of a newer app.
        {
            let current = lock(&FRONT);
            if *current != next { return; }
            let mut label = lock(&FRONT_NAME);
            if *label == name { return; }
            *label = name;
        }
        let bars: Vec<_> = lock(&TOPS).iter().map(|t| t.win.label().to_owned()).collect();
        for bar in bars {
            let _ = app.emit_to(bar.as_str(), "topbar:app", ());
        }
    });
}

static FRONT_NAME: Mutex<String> = Mutex::new(String::new());

#[tauri::command]
pub fn topbar_name() -> String {
    lock(&FRONT_NAME).clone()
}

pub(crate) fn window_name(hwnd: HWND, pid: u32, exe: &str) -> String {
    if pid == std::process::id() { return "Aervell".into(); }
    let class = shell::class_name(hwnd);
    if explorer_window(&class) { return "File Explorer".into(); }
    if class == "ApplicationFrameWindow" {
        if let Some(name) = hosted_name(hwnd) { return name.into(); }
    }
    if let Some(name) = inbox_exe(exe) { return name.into(); }
    let mut title = [0u16; 256];
    let n = unsafe { windows::Win32::UI::WindowsAndMessaging::GetWindowTextW(hwnd, &mut title) }.max(0) as usize;
    app_name(&file_description(exe), &String::from_utf16_lossy(&title[..n]), exe)
}

fn work_areas() -> Vec<RECT> {
    use windows::Win32::Graphics::Gdi::{EnumDisplayMonitors, GetMonitorInfoW, HDC, HMONITOR, MONITORINFO};
    use windows::core::BOOL;
    unsafe extern "system" fn each(m: HMONITOR, _: HDC, _: *mut RECT, out: LPARAM) -> BOOL {
        let mut info = MONITORINFO { cbSize: size_of::<MONITORINFO>() as u32, ..Default::default() };
        if unsafe { GetMonitorInfoW(m, &mut info) }.as_bool() {
            unsafe { (*(out.0 as *mut Vec<RECT>)).push(info.rcWork) };
        }
        true.into()
    }
    let mut all = Vec::new();
    unsafe { let _ = EnumDisplayMonitors(None, None, Some(each), LPARAM(&mut all as *mut _ as isize)); }
    all
}

fn front_view() -> Option<Front> {
    use windows::Win32::UI::WindowsAndMessaging::{IsWindow, IsZoomed};
    let (h, pid) = (*lock(&FRONT))?;
    let hwnd = HWND(h as _);
    // Closed since: nothing to name or act on.
    if pid_of(hwnd) != pid || !unsafe { IsWindow(Some(hwnd)) }.as_bool() {
        return None;
    }
    use windows::Win32::UI::WindowsAndMessaging::{GetWindowLongW,GWL_EXSTYLE,WS_EX_TOPMOST};
    let path = crate::icons::exe_of(hwnd);
    let name = window_name(hwnd, pid, &path);
    let work = work_areas();
    let area = commands::area(hwnd);
    let current = work.iter().position(|a| a.left == area.left && a.top == area.top).unwrap_or(0);
    Some(Front {
        hwnd: h, name, maximized: unsafe { IsZoomed(hwnd) }.as_bool(),
        areas: work.iter().enumerate().map(|(i,a)| format!("Display {} · {}×{}", i+1, a.right-a.left, a.bottom-a.top)).collect(),
        current, windows: commands::list(pid), native: commands::native(hwnd),
        explorer: explorer_window(&shell::class_name(hwnd)),
        exe: !path.is_empty() && pid != std::process::id(), path,
        topmost: unsafe { GetWindowLongW(hwnd,GWL_EXSTYLE) } as u32 & WS_EX_TOPMOST.0 != 0,
    })
}

/// The app in front, for a menu bar page that just loaded or a menu about to open.
#[tauri::command]
pub async fn front_app() -> Option<Front> {
    front_view()
}

/// `r` moved from the work area `from` to `to` at the same offset, shrunk to fit and kept inside it.
fn moved(r: RECT, from: RECT, to: RECT) -> RECT {
    let w = (r.right - r.left).min(to.right - to.left);
    let h = (r.bottom - r.top).min(to.bottom - to.top);
    let left = (r.left - from.left + to.left).clamp(to.left, to.right - w);
    let top = (r.top - from.top + to.top).clamp(to.top, to.bottom - h);
    RECT { left, top, right: left + w, bottom: top + h }
}

/// Moves `h` to the next screen, keeping its place and its maximized state (its restored rect moves).
fn to_display(h: HWND, target: Option<usize>) -> Result<(), String> {
    use windows::Win32::UI::WindowsAndMessaging::{GetWindowPlacement, SW_MAXIMIZE, SW_SHOWMAXIMIZED, SW_SHOWNORMAL, SetWindowPlacement, WINDOWPLACEMENT};
    let areas = work_areas();
    // The primary screen's work area: a dock or taskbar on its left or top edge moves its origin off 0,0.
    let primary = unsafe {
        use windows::Win32::Graphics::Gdi::{GetMonitorInfoW, MONITOR_DEFAULTTOPRIMARY, MONITORINFO, MonitorFromPoint};
        let mut info = MONITORINFO { cbSize: size_of::<MONITORINFO>() as u32, ..Default::default() };
        if !GetMonitorInfoW(MonitorFromPoint(POINT { x: 0, y: 0 }, MONITOR_DEFAULTTOPRIMARY), &mut info).as_bool() {
            return Err("No primary display".into());
        }
        info.rcWork
    };
    let mut wp = WINDOWPLACEMENT { length: size_of::<WINDOWPLACEMENT>() as u32, ..Default::default() };
    unsafe { GetWindowPlacement(h, &mut wp) }.map_err(|e| e.message())?;
    // rcNormalPosition is in workspace coordinates: the primary screen's work area starts at 0,0.
    let n = wp.rcNormalPosition;
    let r = RECT { left: n.left + primary.left, top: n.top + primary.top, right: n.right + primary.left, bottom: n.bottom + primary.top };
    let centre = POINT { x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2 };
    let i = areas.iter().position(|a| centre.x >= a.left && centre.x < a.right && centre.y >= a.top && centre.y < a.bottom).unwrap_or(0);
    let to = *areas.get(target.unwrap_or((i + 1) % areas.len().max(1))).ok_or("No other display")?;
    let m = moved(r, areas[i], to);
    wp.rcNormalPosition = RECT { left: m.left - primary.left, top: m.top - primary.top, right: m.right - primary.left, bottom: m.bottom - primary.top };
    // A maximized window ignores a new restored rect: restore it there, then maximize on the new screen.
    let zoomed = wp.showCmd == SW_SHOWMAXIMIZED.0 as u32;
    if zoomed {
        wp.showCmd = SW_SHOWNORMAL.0 as u32;
    }
    unsafe { SetWindowPlacement(h, &wp) }.map_err(|e| e.message())?;
    if zoomed {
        let _ = unsafe { ShowWindowAsync(h, SW_MAXIMIZE) };
    }
    Ok(())
}

/// The app's own windows, front to back.
fn windows_of(pid: u32) -> Vec<HWND> {
    crate::icons::z_order().into_iter().filter(|&h| pid_of(h) == pid && app_window(h)).collect()
}

/// A Window or app menu action on the app in front: `hwnd` is the window the menu named, refused once
/// another window is in front or it closed (a stale menu never acts on the wrong window).
#[tauri::command]
pub async fn window_do(hwnd: isize, what: String) -> Result<(), String> {
    use windows::Win32::UI::WindowsAndMessaging::*;
    if what == "terminal" {
        let dir = std::env::var_os("SystemRoot").ok_or("Windows folder unavailable")?;
        let path = std::path::PathBuf::from(dir).join(r"System32\cmd.exe");
        shell::launch(&path.to_string_lossy());
        return Ok(());
    }
    if what == "showAll" { commands::restore(); return Ok(()); }
    let (front, pid) = (*lock(&FRONT)).ok_or("No app in front")?;
    let h = HWND(hwnd as _);
    if front != hwnd || pid_of(h) != pid || !unsafe { IsWindow(Some(h)) }.as_bool() {
        return Err("That window is no longer in front".into());
    }
    if let Some(action) = what.strip_prefix("firefox:") {
        let path = crate::icons::exe_of(h);
        if !std::path::Path::new(&path).file_name().is_some_and(|p| p.eq_ignore_ascii_case("firefox.exe")) {
            return Err("The browser is no longer active".into());
        }
        let args: &[&str] = match action {
            "preferences" => &["--preferences"],
            "private" => &["--private-window"],
            "window" => &["--new-window", "about:blank"],
            "tab" => &["--new-tab", "about:blank"],
            _ => return Err("Unsupported browser action".into()),
        };
        std::process::Command::new(path).args(args).spawn().map_err(|e| e.to_string())?;
        return Ok(());
    }
    if matches!(what.as_str(), "admin" | "location") {
        let path = crate::icons::exe_of(h);
        if path.is_empty() || pid == std::process::id() { return Err("No application path".into()); }
        if what == "admin" { crate::menu::launch_admin(path).await; }
        else { crate::menu::reveal(path).await; }
        return Ok(());
    }
    let close = |w: HWND| unsafe { PostMessageW(Some(w), WM_CLOSE, WPARAM(0), LPARAM(0)) }.map_err(|e| e.message());
    unsafe {
        match what.as_str() {
            "minimize" => crate::window_fx::minimize(h.0 as isize),
            "zoom" => {
                let _ = ShowWindowAsync(h, if IsZoomed(h).as_bool() { SW_RESTORE } else { SW_MAXIMIZE });
                let _ = SetForegroundWindow(h);
            }
            "display" => to_display(h,None)?,
            "close" => close(h)?,
            "hide" => for w in windows_of(pid) { commands::hide(w,pid); },
            // Each window is asked to close, as Alt+F4 does: apps with unsaved work can still ask.
            "quit" => for w in windows_of(pid) { close(w)?; },
            _ => return commands::run(h,pid,&what),
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn menu_label_names_the_application_instead_of_the_document() {
        assert_eq!(app_name("", "Conversation - Codex", r"C:\Apps\codex.exe"), "Codex");
        assert_eq!(app_name("", "draft.txt", r"C:\Apps\Editor.exe"), "Editor");
        assert_eq!(app_name("Windows Explorer", "Documents", r"C:\Windows\explorer.exe"), "File Explorer");
    }
    #[test]
    fn app_names_prefer_the_exe_description() {
        assert_eq!(app_name("Firefox", "Page \u{2014} Mozilla Firefox", r"C:\Program Files\Mozilla Firefox\firefox.exe"), "Firefox");
    }
    #[test]
    fn folder_frames_are_distinct_from_the_desktop_and_taskbar() {
        for class in ["CabinetWClass", "ExploreWClass"] { assert!(super::explorer_window(class)); }
        for class in ["Progman","WorkerW","Shell_TrayWnd","Windows.UI.Core.CoreWindow"] {
            assert!(!super::explorer_window(class));
        }
    }
    #[test]
    fn inbox_apps_use_the_app_name_even_before_the_title_arrives() {
        assert_eq!(app_name("Host", "", "SystemSettings.exe"), "Settings");
        assert_eq!(app_name("CalculatorApp", "Standard", "CalculatorApp.exe"), "Calculator");
        assert_eq!(super::inbox_exe("ShellExperienceHost.exe"), None);
    }
    #[test]
    fn store_apps_are_named_by_their_title() {
        assert_eq!(app_name("Application Frame Host", "Calculator", r"C:\Windows\System32\ApplicationFrameHost.exe"), "Calculator");
    }
    #[test]
    fn without_a_description_the_title_suffix_or_exe_names_the_app() {
        assert_eq!(app_name("", "notes.txt - Notepad", r"C:\x\notepad.exe"), "Notepad");
        assert_eq!(app_name(" ", "", r"C:\x\Tool.EXE"), "Tool");
    }
    #[test]
    fn a_window_keeps_its_place_on_the_other_display() {
        let a = RECT { left: 0, top: 0, right: 1920, bottom: 1040 };
        let b = RECT { left: -1920, top: 0, right: 0, bottom: 1040 };
        let r = moved(RECT { left: 100, top: 100, right: 900, bottom: 700 }, a, b);
        assert_eq!((r.left, r.top, r.right, r.bottom), (-1820, 100, -1020, 700));
    }
    #[test]
    fn a_moved_window_stays_inside_a_smaller_display() {
        let a = RECT { left: 0, top: 0, right: 1920, bottom: 1040 };
        let b = RECT { left: 1920, top: 0, right: 3200, bottom: 720 };
        let r = moved(RECT { left: 1500, top: 600, right: 2100, bottom: 1000 }, a, b);
        assert_eq!((r.left, r.top, r.right, r.bottom), (2600, 320, 3200, 720));
    }
    #[test]
    fn pointer_on_another_screen_cannot_reveal_or_hold_the_bar() {
        let r = RECT { left: -800, top: 100, right: 0, bottom: 700 };
        for (x, y) in [(-400, 99), (-400, -200), (0, 100), (-801, 100), (-400, 124)] {
            assert_eq!(bar_pointer(Some(POINT { x, y }), r, 24), (false, false));
        }
        assert_eq!(bar_pointer(Some(POINT { x: -800, y: 100 }), r, 24), (true, true));
        assert_eq!(bar_pointer(Some(POINT { x: -1, y: 123 }), r, 24), (false, true));
    }
    #[test]
    fn only_a_visible_button_can_intercept_pointer_input() {
        let r = RECT { left: -1920, top: 100, right: 0, bottom: 1180 };
        let buttons = [[8., 1., 30., 22.], [1460., 1., 36., 22.]];
        let hit = |x, y| over_button(POINT { x, y }, r, 120, &buttons);
        assert!(hit(-1908, 109));
        assert!(hit(-80, 119));
        assert!(!hit(-800, 115));
        assert!(!hit(-1908, 100));
        assert!(!hit(-1908, 129));
        assert!(!hit(12, 109));
    }
    #[test]
    fn only_the_owner_stays_revealed_during_a_popup() {
        assert!(keep_open("top-1",Some("top-1")));
        assert!(!keep_open("top-2",Some("top-1")));
        assert!(!keep_open("top-1",Some("bar")));
        assert!(!keep_open("top-1",None));
    }
    #[test]
    fn bar_stays_unless_an_app_covers_it() {
        assert!(shown(false, false, false, false));
    }
    #[test]
    fn covered_bar_slides_in_at_the_top_edge_only() {
        assert!(!shown(true, false, false, true), "the bar area itself does not reveal it");
        assert!(shown(true, false, true, true));
    }
    #[test]
    fn revealed_bar_stays_while_the_pointer_is_on_it() {
        assert!(shown(true, true, false, true));
        assert!(!shown(true, true, false, false));
    }
}
