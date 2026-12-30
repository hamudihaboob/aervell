//! Our lock screen: one window per screen (src/lock), opened by hand or when the PC is idle. It locks nothing. Closing
//! it can call Windows' own lock, which then asks for the PIN.
//! After MacShell's MacLock (MIT, (c) 2026 Rickky, github.com/0-ss/MacShell).
use crate::settings::Store;
use crate::{bars, desk, system};
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use windows::Win32::Foundation::{HWND, RECT};
use windows::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, HWND_TOPMOST, SWP_NOACTIVATE, SetWindowPos};

struct Screen {
    win: WebviewWindow,
    rect: RECT,
    main: bool,
    desktop: Option<Desktop>,
}

static SCREENS: Mutex<Vec<Screen>> = Mutex::new(Vec::new());
static NEXT: AtomicUsize = AtomicUsize::new(1);
static LEAVING: AtomicBool = AtomicBool::new(false);

const IDLE: [&str; 7] = ["Off", "1 minute", "2 minutes", "5 minutes", "10 minutes", "15 minutes", "30 minutes"];
const EXIT: [&str; 2] = ["Lock PC", "Desktop"];

fn screens() -> std::sync::MutexGuard<'static, Vec<Screen>> {
    SCREENS.lock().unwrap_or_else(|e| e.into_inner())
}

fn is_open() -> bool {
    // Copied first: asking a window can wait for the main thread, which takes this lock too.
    let wins: Vec<WebviewWindow> = screens().iter().map(|s| s.win.clone()).collect();
    wins.iter().any(|w| w.is_visible().unwrap_or(false))
}

/// Builds the hidden windows on the main thread; each shows itself through `lock_ready` once it can draw.
pub fn open(app: &AppHandle) {
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        if is_open() { return; }
        if let Err(e) = build(&handle) {
            crate::report(&handle, &format!("Could not open the lock screen: {e}"));
        }
    });
}

/// Screens came, went or changed size (some leave when they turn off): build it again for them. Main thread.
pub fn follow(app: &AppHandle) -> tauri::Result<()> {
    if !is_open() || LEAVING.load(Ordering::SeqCst) { return Ok(()); }
    let have: Vec<RECT> = screens().iter().map(|s| s.rect).collect();
    let now: Vec<RECT> = bars::monitors(app)?.0.iter().map(|k| k.rect).collect();
    if now.is_empty() || now == have { return Ok(()); }
    build(app)
}

fn remove() {
    let old = std::mem::take(&mut *screens());
    for s in old {
        if let Some(d) = s.desktop { d.close(); }
        let _ = s.win.destroy();
    }
    restore_icons();
}

fn build(app: &AppHandle) -> tauri::Result<()> {
    let (keys, primary) = bars::monitors(app)?;
    remove();
    LEAVING.store(false, Ordering::SeqCst);
    for key in keys {
        let main = primary.as_ref() == Some(&key.device);
        let page = if main { "lock.html#main" } else { "lock.html" };
        let win = WebviewWindowBuilder::new(app, format!("lock-{}", NEXT.fetch_add(1, Ordering::SeqCst)), WebviewUrl::App(page.into()))
            .title("Aervell Screen Saver")
            .transparent(true)
            .decorations(false)
            .always_on_top(true)
            .skip_taskbar(true)
            .shadow(false)
            .resizable(false)
            .focused(false)
            .visible(false)
            .build()?;
        // Alt+F4 leaves like any other key.
        let app = app.clone();
        let label = win.label().to_owned();
        win.on_window_event(move |e| {
            if matches!(e, tauri::WindowEvent::Destroyed) {
                let desktop = screens().iter_mut().find(|s| s.win.label() == label).and_then(|s| s.desktop.take());
                if let Some(d) = desktop { d.close(); }
                if screens().iter().all(|s| s.desktop.is_none()) { restore_icons(); }
            }
            if let tauri::WindowEvent::CloseRequested { api, .. } = e && !LEAVING.load(Ordering::SeqCst) {
                api.prevent_close();
                let app = app.clone();
                std::thread::spawn(move || lock_leave(app));
            }
        });
        screens().push(Screen { win, rect: key.rect, main, desktop: None });
    }
    Ok(())
}

/// Async, because WebView2 hangs when a window is built inside a synchronous command.
#[tauri::command(async)]
pub fn lock_open(app: AppHandle) {
    open(&app);
}

/// Fades out to the desktop, or lets Windows lock first and goes away behind its lock screen.
#[tauri::command(async)]
pub fn lock_leave(app: AppHandle) {
    if LEAVING.swap(true, Ordering::SeqCst) { return; }
    if app.state::<Store>().get_str("lock.exit", &EXIT, EXIT[0]) == EXIT[0] {
        match system::power("lock") {
            Ok(()) => for _ in 0..100 {
                if locked() { break; }
                std::thread::sleep(Duration::from_millis(50));
            },
            Err(e) => crate::report(&app, &format!("Windows did not lock: {e}")),
        }
    }
    let _ = app.emit("lock:leave", ());
    // The pages fade and close themselves. One that hangs must not keep covering its screen.
    std::thread::sleep(Duration::from_secs(3));
    let _ = app.run_on_main_thread(|| if LEAVING.load(Ordering::SeqCst) { remove() });
}

/// Once a second: opens it when the PC is idle, and takes it away when it no longer belongs there.
pub fn watch(app: AppHandle) {
    std::thread::spawn(move || {
        let (mut tried, mut away) = (0, 0);
        loop {
            std::thread::sleep(Duration::from_secs(1));
            let Some((idle, last)) = idle() else { continue };
            if is_open() {
                if LEAVING.load(Ordering::SeqCst) { continue; }
                // Locked with Win+L: after signing in the desktop should be there, not this.
                if locked() {
                    let _ = app.run_on_main_thread(remove);
                    continue;
                }
                // Someone works in another window underneath, after Alt+Tab for example.
                away = if idle < 1500 && !in_front() { away + 1 } else { 0 };
                if away >= 2 { away = 0; lock_leave(app.clone()); }
                continue;
            }
            away = 0;
            let limit = minutes(&app.state::<Store>().get_str("lock.idle", &IDLE, IDLE[0]));
            // One try for each idle spell. The costly questions come last.
            if due(limit, idle) && tried != last && !locked() && !busy() {
                tried = last;
                open(&app);
            }
        }
    });
}

/// "5 minutes" as 5, "Off" as None.
fn minutes(choice: &str) -> Option<u32> {
    choice.split(' ').next()?.parse().ok()
}

fn due(limit: Option<u32>, idle_ms: u32) -> bool {
    limit.is_some_and(|m| idle_ms >= m * 60_000)
}

/// Milliseconds since the last key, click or mouse movement, and when that was.
fn idle() -> Option<(u32, u32)> {
    use windows::Win32::System::SystemInformation::GetTickCount;
    use windows::Win32::UI::Input::KeyboardAndMouse::{GetLastInputInfo, LASTINPUTINFO};
    let mut last = LASTINPUTINFO { cbSize: size_of::<LASTINPUTINFO>() as u32, dwTime: 0 };
    // Wraps after 49 days, and so does the subtraction.
    unsafe { GetLastInputInfo(&mut last).as_bool().then(|| (GetTickCount().wrapping_sub(last.dwTime), last.dwTime)) }
}

/// A game, a presentation, or an app that keeps the screen on, as video players do.
fn busy() -> bool {
    use windows::Win32::System::Power::{CallNtPowerInformation, ES_DISPLAY_REQUIRED, SystemExecutionState};
    use windows::Win32::UI::Shell::{QUNS_BUSY, QUNS_PRESENTATION_MODE, QUNS_RUNNING_D3D_FULL_SCREEN, SHQueryUserNotificationState};
    let mut held = 0u32;
    let known = unsafe { CallNtPowerInformation(SystemExecutionState, None, 0, Some((&mut held as *mut u32).cast()), 4) };
    (known.is_ok() && held & ES_DISPLAY_REQUIRED.0 != 0)
        || matches!(unsafe { SHQueryUserNotificationState() }, Ok(s) if s == QUNS_BUSY || s == QUNS_PRESENTATION_MODE || s == QUNS_RUNNING_D3D_FULL_SCREEN)
}

/// Whether Windows itself has this session locked.
fn locked() -> bool {
    use windows::Win32::System::RemoteDesktop::*;
    let (mut data, mut len) = (windows::core::PWSTR::null(), 0);
    unsafe {
        if WTSQuerySessionInformationW(None, WTS_CURRENT_SESSION, WTSSessionInfoEx, &mut data, &mut len).is_err() { return false; }
        let info = data.0 as *const WTSINFOEXW;
        let yes = len as usize >= size_of::<WTSINFOEXW>() && (*info).Level == 1
            && (*info).Data.WTSInfoExLevel1.SessionFlags == WTS_SESSIONSTATE_LOCK as i32;
        WTSFreeMemory(data.0.cast());
        yes
    }
}

fn in_front() -> bool {
    let front = unsafe { GetForegroundWindow() };
    let wins: Vec<WebviewWindow> = screens().iter().map(|s| s.win.clone()).collect();
    wins.iter().any(|w| w.hwnd().is_ok_and(|h| h.0 as isize == front.0 as isize))
}

#[tauri::command]
pub fn lock_ready(window: WebviewWindow) -> Result<bool, String> {
    let Some((rect, main)) = screen(&window) else { return Ok(false) };
    let hwnd = HWND(window.hwnd().map_err(|e| e.to_string())?.0 as _);
    unsafe { SetWindowPos(hwnd, Some(HWND_TOPMOST), rect.left, rect.top, rect.right - rect.left, rect.bottom - rect.top, SWP_NOACTIVATE) }
        .map_err(|e| e.message())?;
    window.show().map_err(|e| e.to_string())?;
    let desktop = Desktop::show(rect, hwnd);
    let live = desktop.is_some();
    if let Some(s) = screens().iter_mut().find(|s| s.win.label() == window.label()) {
        s.desktop = desktop;
    } else if let Some(d) = desktop { d.close(); }
    // Showing any of these windows takes the focus, so the main screen takes it back each time.
    let front = if main { Some(window) } else { main_window().filter(|w| w.is_visible().unwrap_or(false)) };
    if let Some(w) = front { w.set_focus().map_err(|e| e.to_string())?; }
    Ok(live)
}

/// Only the calling lock window can fade its own wallpaper.
#[tauri::command]
pub fn lock_opacity(window: WebviewWindow, alpha: u8) -> Result<(), String> {
    let all = screens();
    if let Some(d) = all.iter().find(|s| s.win.label() == window.label()).and_then(|s| s.desktop.as_ref()) {
        d.opacity(alpha).map_err(|e| e.message())?;
    }
    Ok(())
}

// The shell owns the wallpaper. DWM composites it into a separate window immediately
// behind the transparent WebView, without moving or minimizing any applications.
struct Desktop { hwnd: isize, thumbnail: isize }

const ICON_MARK: windows::core::PCWSTR = windows::core::w!("TaskbarStudio.LockIcons");

fn icon_list() -> Option<HWND> {
    use windows::core::w;
    use windows::Win32::UI::WindowsAndMessaging::FindWindowExW;
    unsafe {
        let host = desk::icons_host();
        if host.is_invalid() { return None; }
        let view = FindWindowExW(Some(host), None, w!("SHELLDLL_DefView"), None).ok()?;
        FindWindowExW(Some(view), None, w!("SysListView32"), None).ok()
    }
}

pub fn restore_icons() {
    use windows::Win32::UI::WindowsAndMessaging::*;
    if let Some(list) = icon_list() {
        unsafe {
            if !GetPropW(list, ICON_MARK).is_invalid() {
                let _ = ShowWindow(list, SW_SHOWNA);
                let _ = RemovePropW(list, ICON_MARK);
            }
        }
    }
}

impl Desktop {
    fn opacity(&self, alpha: u8) -> windows::core::Result<()> {
        use windows::Win32::UI::WindowsAndMessaging::{SetLayeredWindowAttributes, LWA_ALPHA};
        unsafe { SetLayeredWindowAttributes(HWND(self.hwnd as _), Default::default(), alpha, LWA_ALPHA) }
    }

    fn show(rect: RECT, overlay: HWND) -> Option<Self> {
        use windows::core::w;
        use windows::Win32::Foundation::HANDLE;
        use windows::Win32::Graphics::Dwm::*;
        use windows::Win32::UI::WindowsAndMessaging::*;
        unsafe {
            let source = desk::icons_host();
            if source.is_invalid() || crate::shell::class_name(source) != "Progman" { return None; }
            let list = icon_list()?;
            let mut bounds = RECT::default();
            GetWindowRect(source, &mut bounds).ok()?;
            if rect.left < bounds.left || rect.top < bounds.top || rect.right > bounds.right || rect.bottom > bounds.bottom { return None; }
            let (width, height) = (rect.right - rect.left, rect.bottom - rect.top);
            let hwnd = CreateWindowExW(WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW | WS_EX_TOPMOST | WS_EX_LAYERED,
                w!("STATIC"), w!("Studio wallpaper"), WS_POPUP, rect.left, rect.top, width, height,
                None, None, None, None).ok()?;
            let Ok(thumbnail) = DwmRegisterThumbnail(hwnd, source) else {
                let _ = DestroyWindow(hwnd);
                return None;
            };
            let desktop = Self { hwnd: hwnd.0 as isize, thumbnail };
            // DWM reports only the primary display's size for Progman. Its client
            // coordinates actually span the virtual desktop, including negative origins.
            let props = DWM_THUMBNAIL_PROPERTIES {
                dwFlags: DWM_TNP_RECTDESTINATION | DWM_TNP_RECTSOURCE | DWM_TNP_VISIBLE | DWM_TNP_OPACITY,
                rcDestination: RECT { left: 0, top: 0, right: width, bottom: height },
                rcSource: RECT { left: rect.left - bounds.left, top: rect.top - bounds.top,
                    right: rect.right - bounds.left, bottom: rect.bottom - bounds.top },
                opacity: 255, fVisible: true.into(), ..Default::default()
            };
            if desktop.opacity(0).is_err() || DwmUpdateThumbnailProperties(thumbnail, &props).is_err() {
                desktop.close();
                return None;
            }
            if IsWindowVisible(list).as_bool() {
                if SetPropW(list, ICON_MARK, Some(HANDLE(1usize as _))).is_err() {
                    desktop.close();
                    return None;
                }
                let _ = ShowWindow(list, SW_HIDE);
            }
            if SetWindowPos(hwnd, Some(overlay), rect.left, rect.top, width, height, SWP_NOACTIVATE | SWP_SHOWWINDOW).is_err() {
                desktop.close();
                if screens().iter().all(|s| s.desktop.is_none()) { restore_icons(); }
                return None;
            }
            Some(desktop)
        }
    }

    fn close(self) {
        use windows::Win32::Graphics::Dwm::DwmUnregisterThumbnail;
        use windows::Win32::UI::WindowsAndMessaging::{PostMessageW, WM_CLOSE};
        unsafe {
            let _ = DwmUnregisterThumbnail(self.thumbnail);
            let _ = PostMessageW(Some(HWND(self.hwnd as _)), WM_CLOSE, Default::default(), Default::default());
        }
    }
}

/// One reference frame for the glass shaders and fallback when DWM is unavailable.
#[tauri::command]
pub async fn lock_wallpaper(window: WebviewWindow) -> Result<tauri::ipc::Response, String> {
    let rect = screen(&window).map(|s| s.0).ok_or("Screen saver closed")?;
    tauri::async_runtime::spawn_blocking(move || {
        if let Some(bytes) = engine_frame(rect) {
            return Ok(tauri::ipc::Response::new(bytes));
        }
        desk::wallpaper_of(Some(rect))
    }).await.map_err(|e| e.to_string())?
}

/// Crop the wallpaper host to this screen and return a top-down 32-bit BMP.
pub(crate) fn engine_frame(rect: RECT) -> Option<Vec<u8>> {
    use windows::Win32::Graphics::Gdi::*;
    #[link(name = "user32")]
    unsafe extern "system" {
        fn PrintWindow(hwnd: HWND, dc: HDC, flags: u32) -> windows::core::BOOL;
    }
    let (host, bounds) = desk::engine_host(rect)?;
    let (w, h) = (rect.right - rect.left, rect.bottom - rect.top);
    let len = w.checked_mul(h)?.checked_mul(4)?;
    if len <= 0 { return None; }
    let mut info = BITMAPINFO::default();
    info.bmiHeader = BITMAPINFOHEADER {
        biSize: size_of::<BITMAPINFOHEADER>() as u32, biWidth: w, biHeight: -h,
        biPlanes: 1, biBitCount: 32, biCompression: BI_RGB.0, ..Default::default()
    };
    unsafe {
        let dc = CreateCompatibleDC(None);
        if dc.is_invalid() { return None; }
        let mut bits = std::ptr::null_mut();
        let Ok(bmp) = CreateDIBSection(Some(dc), &info, DIB_RGB_COLORS, &mut bits, None, 0) else {
            let _ = DeleteDC(dc);
            return None;
        };
        let old = SelectObject(dc, bmp.into());
        let ok = !old.is_invalid()
            && SetViewportOrgEx(dc, bounds.left - rect.left, bounds.top - rect.top, None).as_bool()
            && PrintWindow(host, dc, 2).as_bool();
        let _ = GdiFlush();
        let pixels = std::slice::from_raw_parts(bits.cast::<u8>(), len as usize);
        let frame = if ok && pixels.chunks_exact(4).step_by(97).any(|p| p[..3] != [0, 0, 0]) {
            let mut out = Vec::with_capacity(len as usize + 67);
            out.extend_from_slice(b"\x07stretchBM");
            for field in [len + 54, 0, 54, 40, w, -h, 0x200001, 0, len, 0, 0, 0, 0] {
                out.extend_from_slice(&field.to_le_bytes());
            }
            out.extend_from_slice(pixels);
            Some(out)
        } else { None };
        let _ = SelectObject(dc, old);
        let _ = DeleteObject(bmp.into());
        let _ = DeleteDC(dc);
        frame
    }
}

fn main_window() -> Option<WebviewWindow> {
    screens().iter().find(|s| s.main).map(|s| s.win.clone())
}

fn screen(window: &WebviewWindow) -> Option<(RECT, bool)> {
    screens().iter().find(|s| s.win.label() == window.label()).map(|s| (s.rect, s.main))
}

#[cfg(test)]
mod tests {
    use super::{IDLE, due, minutes};

    #[test]
    fn opens_only_after_the_chosen_time() {
        assert_eq!(IDLE.map(minutes), [None, Some(1), Some(2), Some(5), Some(10), Some(15), Some(30)]);
        assert!(!due(None, u32::MAX));
        assert!(!due(Some(5), 299_999));
        assert!(due(Some(5), 300_000));
    }
}
