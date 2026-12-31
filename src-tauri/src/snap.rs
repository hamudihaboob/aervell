//! Shift-drag tiling. The overlay never takes focus or receives pointer input.
use std::sync::{
    atomic::{AtomicBool, AtomicIsize, Ordering::*},
    Mutex,
};
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder};
use windows::Win32::{
    Foundation::{HWND, POINT, RECT},
    Graphics::Gdi::*,
    UI::{
        HiDpi::{GetDpiForMonitor, MDT_EFFECTIVE_DPI},
        Input::KeyboardAndMouse::*,
        WindowsAndMessaging::*,
    },
};

struct Drag {
    hwnd: isize,
    pid: u32,
    start: RECT,
    maximized: bool,
    ended: bool,
    release: Option<POINT>,
}
static DRAG: Mutex<Option<Drag>> = Mutex::new(None);
static LOADING: AtomicBool = AtomicBool::new(false);
static OVERLAY: AtomicIsize = AtomicIsize::new(0);

fn pressed(key: VIRTUAL_KEY) -> bool {
    unsafe { GetAsyncKeyState(key.0.into()) < 0 }
}

pub fn movement(h: HWND, start: bool) {
    let mut drag = DRAG.lock().unwrap_or_else(|e| e.into_inner());
    if !start {
        if let Some(d) = drag.as_mut().filter(|d| d.hwnd == h.0 as isize) {
            d.ended = true;
            let mut p = POINT::default();
            if pressed(VK_SHIFT)
                && !pressed(VK_LBUTTON)
                && !pressed(VK_ESCAPE)
                && unsafe { GetCursorPos(&mut p) }.is_ok()
            {
                d.release = Some(p);
            }
        }
        return;
    }
    *drag = None;
    unsafe {
        if !pressed(VK_LBUTTON)
            || GetWindowLongW(h, GWL_STYLE) as u32 & WS_THICKFRAME.0 == 0
            || GetWindowLongW(h, GWL_EXSTYLE) as u32 & WS_EX_TOOLWINDOW.0 != 0
        {
            return;
        }
        let mut r = RECT::default();
        let mut pid = 0;
        GetWindowThreadProcessId(h, Some(&mut pid));
        if pid != 0 && GetWindowRect(h, &mut r).is_ok() {
            *drag = Some(Drag {
                hwnd: h.0 as isize,
                pid,
                start: r,
                maximized: IsZoomed(h).as_bool(),
                ended: false,
                release: None,
            });
        }
    }
}

fn prepare(app: &AppHandle) {
    if LOADING.swap(true, AcqRel) {
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        let result = WebviewWindowBuilder::new(&app, "snap", WebviewUrl::App("snap.html".into()))
            .title("Aervell Snap")
            .disable_drag_drop_handler()
            .transparent(true)
            .decorations(false)
            .always_on_top(true)
            .skip_taskbar(true)
            .shadow(false)
            .resizable(false)
            .focused(false)
            .focusable(false)
            .visible(false)
            .build();
        if result.is_err() {
            LOADING.store(false, Release);
        }
    });
}

#[tauri::command]
pub fn snap_ready(window: tauri::WebviewWindow) -> Result<(), String> {
    if window.label() != "snap" {
        return Err("Invalid overlay".into());
    }
    window
        .set_ignore_cursor_events(true)
        .map_err(|e| e.to_string())?;
    OVERLAY.store(
        window.hwnd().map_err(|e| e.to_string())?.0 as isize,
        Release,
    );
    Ok(())
}

#[derive(Clone, Copy, PartialEq, serde::Serialize, Debug)]
struct Zone {
    key: &'static str,
    x: i32,
    y: i32,
    w: i32,
    h: i32,
}
const WIDTH: i32 = 404;
const HEIGHT: i32 = 80;
fn zones() -> Vec<Zone> {
    let mut result = Vec::new();
    for (i, keys) in ["l r", "t b", "tl tr bl br", "fill"].iter().enumerate() {
        let bounds = RECT {
            left: 12 + i as i32 * 98,
            top: 12,
            right: 98 + i as i32 * 98,
            bottom: 68,
        };
        for key in keys.split_whitespace() {
            let r = crate::topbar::commands::tile(bounds, bounds, key).unwrap();
            result.push(Zone {
                key,
                x: r.left + 2,
                y: r.top + 2,
                w: r.right - r.left - 4,
                h: r.bottom - r.top - 4,
            });
        }
    }
    result
}

fn hit(zones: &[Zone], bounds: RECT, p: POINT) -> Option<&'static str> {
    let x = (p.x - bounds.left) * WIDTH;
    let y = (p.y - bounds.top) * HEIGHT;
    let w = bounds.right - bounds.left;
    let h = bounds.bottom - bounds.top;
    zones
        .iter()
        .find(|z| {
            (z.x * w..(z.x + z.w) * w).contains(&x) && (z.y * h..(z.y + z.h) * h).contains(&y)
        })
        .map(|z| z.key)
}

#[derive(Default)]
pub struct Selector {
    shown: Option<(isize, RECT, Option<&'static str>)>,
    zones: Vec<Zone>,
}

impl Selector {
    pub fn tick(&mut self, app: &AppHandle, cursor: Option<POINT>) {
        let overlay = HWND(OVERLAY.load(Acquire) as _);
        let mut state = DRAG.lock().unwrap_or_else(|e| e.into_inner());
        if let (Some(d), Some(p)) = (state.as_mut(), cursor) {
            let h = HWND(d.hwnd as _);
            let mut r = RECT::default();
            let mut pid = 0;
            unsafe {
                GetWindowThreadProcessId(h, Some(&mut pid));
            }
            let measured = unsafe { GetWindowRect(h, &mut r) }.is_ok();
            if measured && d.maximized && !unsafe { IsZoomed(h) }.as_bool() {
                d.maximized = false;
                d.start = r;
            }
            let valid = pid == d.pid
                && !pressed(VK_ESCAPE)
                && crate::window_events::dragging()
                && measured
                && r.right - r.left == d.start.right - d.start.left
                && r.bottom - r.top == d.start.bottom - d.start.top;
            let shift = (d.release.is_some() || pressed(VK_SHIFT))
                && app
                    .state::<crate::settings::Store>()
                    .get_bool("dock.snap", true);
            if d.ended {
                let d = state.take().unwrap();
                drop(state);
                if let Some(p) = d
                    .release
                    .filter(|_| shift && pid == d.pid && measured && r != d.start)
                {
                    if let Some((id, bounds, Some(key))) = self.shown {
                        if id == d.hwnd && hit(&self.zones, bounds, p) == Some(key) {
                            self.place(h, p, key);
                        }
                    }
                }
            } else if !valid {
                *state = None;
            } else if shift
                && pressed(VK_LBUTTON)
                && (r.left != d.start.left || r.top != d.start.top)
            {
                let id = d.hwnd;
                drop(state);
                if overlay.0.is_null() {
                    prepare(app);
                    return;
                }
                self.show(app, overlay, id, p);
                return;
            } else if shift && !pressed(VK_LBUTTON) {
                // The move-end event can arrive just after the button goes up.
                return;
            }
        }
        if self.shown.take().is_some() {
            unsafe {
                let _ = ShowWindowAsync(overlay, SW_HIDE);
            }
            let _ = app.emit_to("snap", "snap:hide", ());
        }
    }

    fn show(&mut self, app: &AppHandle, overlay: HWND, id: isize, p: POINT) {
        unsafe {
            let mon = MonitorFromPoint(p, MONITOR_DEFAULTTONEAREST);
            let mut info = MONITORINFO {
                cbSize: size_of::<MONITORINFO>() as u32,
                ..Default::default()
            };
            if !GetMonitorInfoW(mon, &mut info).as_bool() {
                return;
            }
            let a = info.rcWork;
            let (mut dx, mut dy) = (96, 96);
            let _ = GetDpiForMonitor(mon, MDT_EFFECTIVE_DPI, &mut dx, &mut dy);
            let (w, h) = (WIDTH * dx as i32 / 96, HEIGHT * dy as i32 / 96);
            let x = a.left + (a.right - a.left - w) / 2;
            let y = a.top + dy as i32;
            let bounds = RECT {
                left: x,
                top: y,
                right: x + w,
                bottom: y + h,
            };
            if self.zones.is_empty() {
                self.zones = zones();
            }
            let key = hit(&self.zones, bounds, p);
            if self.shown == Some((id, bounds, key)) {
                return;
            }
            if self.shown.is_none_or(|(_, b, _)| b != bounds) {
                if SetWindowPos(
                    overlay,
                    Some(HWND_TOPMOST),
                    x,
                    y,
                    w,
                    h,
                    SWP_NOACTIVATE | SWP_SHOWWINDOW,
                )
                .is_err()
                {
                    return;
                }
            }
            self.shown = Some((id, bounds, key));
            let _ = app.emit_to("snap", "snap:zones", (&self.zones, key, WIDTH, HEIGHT));
        }
    }

    fn place(&self, h: HWND, p: POINT, key: &str) {
        unsafe {
            let mut info = MONITORINFO {
                cbSize: size_of::<MONITORINFO>() as u32,
                ..Default::default()
            };
            if !GetMonitorInfoW(MonitorFromPoint(p, MONITOR_DEFAULTTONEAREST), &mut info).as_bool()
            {
                return;
            }
            if let Some(t) = crate::topbar::commands::tile(info.rcWork, info.rcWork, key) {
                let _ = SetWindowPos(
                    h,
                    None,
                    t.left,
                    t.top,
                    t.right - t.left,
                    t.bottom - t.top,
                    SWP_NOZORDER | SWP_NOACTIVATE | SWP_ASYNCWINDOWPOS,
                );
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn selector_scales_and_leaves_gutters_inert() {
        let zones = zones();
        assert_eq!(zones.len(), 9);
        let b = RECT {
            left: -1000,
            top: 40,
            right: -394,
            bottom: 160,
        };
        for z in &zones {
            let p = POINT {
                x: b.left + (2 * z.x + z.w) * 3 / 4,
                y: b.top + (2 * z.y + z.h) * 3 / 4,
            };
            assert_eq!(hit(&zones, b, p), Some(z.key));
        }
        assert_eq!(hit(&zones, b, POINT { x: -918, y: 100 }), None);
    }
}
