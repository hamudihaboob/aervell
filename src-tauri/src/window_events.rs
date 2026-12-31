use std::cell::Cell;
use std::sync::OnceLock;
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{AppHandle, Emitter};
use windows::Win32::Foundation::HWND;
use windows::Win32::UI::Accessibility::{HWINEVENTHOOK, SetWinEventHook, UnhookWinEvent};
use windows::Win32::UI::WindowsAndMessaging::*;

thread_local! {
    static REFRESH_TIMER: Cell<usize> = const { Cell::new(0) };
}

unsafe extern "system" fn changed(
    _: HWINEVENTHOOK,
    event: u32,
    hwnd: HWND,
    object: i32,
    child: i32,
    _: u32,
    _: u32,
) {
    if hwnd.0.is_null() || object != OBJID_WINDOW.0 || child != CHILDID_SELF as i32 {
        return;
    }
    let root = unsafe { GetAncestor(hwnd, GA_ROOT) };
    // A queued destroy event can arrive after its HWND has become invalid.
    if root != hwnd && !(event == EVENT_OBJECT_DESTROY && root.0.is_null()) {
        return;
    }
    if matches!(event, EVENT_OBJECT_HIDE | EVENT_OBJECT_DESTROY | EVENT_OBJECT_CLOAKED | EVENT_OBJECT_SHOW) {
        crate::desk::pause_wallpaper(false);
    }
    // Explorer can slide the secondary tray up independently of the primary.
    // Catch both the show and the first move, retaining the periodic safety check.
    if matches!(event, EVENT_OBJECT_SHOW | EVENT_OBJECT_LOCATIONCHANGE)
        && unsafe { IsWindowVisible(hwnd) }.as_bool()
    {
        match class_of(hwnd).as_str() {
            "Shell_SecondaryTrayWnd" => {
                crate::shell::keep_hidden();
                return;
            }
            "XamlExplorerHostIslandWindow" => crate::shell::align_snap_strip(hwnd),
            _ => {}
        }
    }
    LAYOUT_DIRTY.store(true, Ordering::Release);
    if event == EVENT_OBJECT_LOCATIONCHANGE { return; }
    // Coalesce the first 50 ms of a burst so even sustained changes get published.
    REFRESH_TIMER.with(|timer| {
        if timer.get() == 0 {
            timer.set(unsafe { SetTimer(None, 0, 50, None) });
        }
    });
}

pub static LAYOUT_DIRTY: AtomicBool = AtomicBool::new(true);
/// When the current window move or resize began, if one is under way.
static DRAG: std::sync::Mutex<Option<std::time::Instant>> = std::sync::Mutex::new(None);

unsafe extern "system" fn move_size(_: HWINEVENTHOOK, event: u32, hwnd: HWND, _: i32, _: i32, _: u32, _: u32) {
    if event == EVENT_SYSTEM_MOVESIZEEND { crate::snap::movement(hwnd, false); }
    *DRAG.lock().unwrap_or_else(|e| e.into_inner()) = (event == EVENT_SYSTEM_MOVESIZESTART).then(std::time::Instant::now);
    if event == EVENT_SYSTEM_MOVESIZESTART { crate::snap::movement(hwnd, true); }
    crate::desk::pause_wallpaper(true);
    LAYOUT_DIRTY.store(true, Ordering::Release);
}

fn drag_active(since: Option<std::time::Instant>, now: std::time::Instant) -> bool {
    since.is_some_and(|t| now.duration_since(t) < std::time::Duration::from_secs(60))
}

/// A window is being moved or resized. Dragging a maximized window down restores it mid-drag; joining
/// or splitting the dock then changes the work area under Windows' move loop and the window jumps
/// and sticks. The dock keeps its state until the drop.
pub fn dragging() -> bool {
    drag_active(*DRAG.lock().unwrap_or_else(|e| e.into_inner()), std::time::Instant::now())
}
static APP: OnceLock<AppHandle> = OnceLock::new();
static DESKTOP: AtomicBool = AtomicBool::new(false);

/// Whether the desktop is in front now (the bar page asks once, then follows `focus:desktop`).
#[tauri::command]
pub fn desktop_focused() -> bool {
    DESKTOP.load(Ordering::SeqCst)
}

fn class_of(hwnd: HWND) -> String {
    let mut buf = [0u16; 64];
    let n = unsafe { GetClassNameW(hwnd, &mut buf) };
    String::from_utf16_lossy(&buf[..n.max(0) as usize])
}

/// A window started minimizing: window_fx pours it into its dock icon.
unsafe extern "system" fn minimize_start(_: HWINEVENTHOOK, _: u32, hwnd: HWND, object: i32, child: i32, _: u32, _: u32) {
    if object == OBJID_WINDOW.0 && child == CHILDID_SELF as i32 {
        crate::desk::pause_wallpaper(true);
        crate::window_fx::minimized(hwnd);
    }
}

unsafe extern "system" fn foreground(_: HWINEVENTHOOK, _: u32, hwnd: HWND, _: i32, _: i32, _: u32, _: u32) {
    LAYOUT_DIRTY.store(true, Ordering::Release);
    let desktop = hwnd.0.is_null() || is_desktop_class(&class_of(hwnd));
    if let Some(app) = APP.get() {
        crate::topbar::front_changed(app, hwnd);
    }
    if DESKTOP.swap(desktop, Ordering::SeqCst) != desktop {
        if let Some(app) = APP.get() {
            for bar in crate::bars::all() {
                let _ = app.emit_to(bar.win.label(), "focus:desktop", desktop);
            }
        }
    }
}

pub fn watch(app: AppHandle) {
    let _ = APP.set(app.clone());
    DESKTOP.store(is_desktop_class(&class_of(unsafe { GetForegroundWindow() })), Ordering::SeqCst);
    crate::topbar::front_changed(&app, unsafe { GetForegroundWindow() });
    std::thread::spawn(move || unsafe {
        // Only on desktop: the window in front changed. Hooked on this thread, which pumps messages.
        let fg = SetWinEventHook(EVENT_SYSTEM_FOREGROUND, EVENT_SYSTEM_FOREGROUND, None, Some(foreground), 0, 0, WINEVENT_OUTOFCONTEXT);
        // Lives as long as this thread, like the foreground hook (shortcut: never unhooked on exit).
        let _ = SetWinEventHook(EVENT_SYSTEM_MOVESIZESTART, EVENT_SYSTEM_MOVESIZEEND, None, Some(move_size), 0, 0, WINEVENT_OUTOFCONTEXT);
        let _ = SetWinEventHook(EVENT_SYSTEM_MINIMIZESTART, EVENT_SYSTEM_MINIMIZESTART, None, Some(minimize_start), 0, 0, WINEVENT_OUTOFCONTEXT);
        let hooks = [
            (EVENT_OBJECT_DESTROY, EVENT_OBJECT_HIDE),
            (EVENT_OBJECT_LOCATIONCHANGE, EVENT_OBJECT_LOCATIONCHANGE),
            (EVENT_OBJECT_CLOAKED, EVENT_OBJECT_UNCLOAKED),
        ]
        .map(|(first, last)| {
            SetWinEventHook(first, last, None, Some(changed), 0, 0, WINEVENT_OUTOFCONTEXT | WINEVENT_SKIPOWNPROCESS)
        });
        if hooks.iter().all(|hook| hook.0.is_null()) {
            return;
        }
        let mut msg = MSG::default();
        while GetMessageW(&mut msg, None, 0, 0).0 > 0 {
            if msg.message == WM_TIMER && REFRESH_TIMER.with(|timer| msg.wParam.0 == timer.get()) {
                let _ = KillTimer(None, msg.wParam.0);
                REFRESH_TIMER.with(|timer| timer.set(0));
                for bar in crate::bars::all() {
                    let _ = app.emit_to(bar.win.label(), "apps:changed", ());
                }
            } else {
                DispatchMessageW(&msg);
            }
        }
        if !fg.0.is_null() {
            let _ = UnhookWinEvent(fg);
        }
        for hook in hooks.into_iter().filter(|hook| !hook.0.is_null()) {
            let _ = UnhookWinEvent(hook);
        }
    });
}

/// The desktop (or nothing) is in front: what "Only on desktop" waits for.
pub fn is_desktop_class(class: &str) -> bool {
    matches!(class, "" | "Progman" | "WorkerW")
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn desktop_classes() {
        assert!(is_desktop_class("Progman"));
        assert!(is_desktop_class("WorkerW"));
        assert!(is_desktop_class(""));
        assert!(!is_desktop_class("Notepad"));
        assert!(!is_desktop_class("CabinetWClass"));
    }

    #[test]
    fn a_drag_counts_until_it_ends_or_goes_stale() {
        let now = std::time::Instant::now();
        assert!(!drag_active(None, now));
        assert!(drag_active(Some(now), now + std::time::Duration::from_secs(5)));
        // A missed end event must not keep the dock from joining forever.
        assert!(!drag_active(Some(now), now + std::time::Duration::from_secs(61)));
    }
}
