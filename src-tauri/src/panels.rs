//! Panels that open from the dock and the menu bars: the calendar (clock, date), Quick Settings (wifi,
//! battery), hidden tray icons, and the menu bar's Wi-Fi and sound menus.
//! One transparent window shows whichever was clicked; its page (src/panel) sizes itself through
//! `panel_fit` and plays the shared pop animation (src/motion.css).

use std::sync::Mutex;
use std::sync::atomic::Ordering;
use std::time::Instant;
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, RECT, WPARAM};
use windows::Win32::UI::WindowsAndMessaging::{SetWindowDisplayAffinity, WDA_EXCLUDEFROMCAPTURE, WDA_NONE};
use windows::Win32::Graphics::Gdi::{MONITOR_DEFAULTTONEAREST, MonitorFromWindow};

/// The open panel: which one, the dock that opened it, and the clicked part of its pill (screen px).
#[derive(Clone)]
struct Open {
    kind: String,
    active: bool,
    bar: String,
    anchor: [i32; 4],
    /// The dock's pills along it (screen px: start, length).
    span: [i32; 2],
}
static OPEN: Mutex<Option<Open>> = Mutex::new(None);
/// When the panel last lost focus: the dock click that took it must not reopen the panel at once.
static BLUR: Mutex<Option<Instant>> = Mutex::new(None);

// Keep the anchor for repeat-click suppression and flyout placement after hide.
pub fn active_bar() -> Option<String> {
    lock(&OPEN).as_ref().filter(|o| o.active && o.bar.starts_with("top-")).map(|o| o.bar.clone())
}

pub fn is_open() -> bool {
    lock(&OPEN).as_ref().is_some_and(|o| o.active)
}

pub fn hidden() {
    if let Some(o) = lock(&OPEN).as_mut() { o.active = false; }
}

impl Open {
    fn over_bar(&self, x: i32, y: i32) -> bool {
        let [_, top, _, h] = self.anchor;
        let [left, width] = self.span;
        let pad = (h / 10).max(1);
        self.bar.starts_with("top-") && (left..left + width).contains(&x)
            && (top - pad..top + h + pad).contains(&y)
    }
}

fn dismiss_blurred(app: &AppHandle, at: Instant) {
    if *lock(&BLUR) != Some(at) { return; }
    *lock(&crate::capture::RIDER) = None;
    let _ = app.emit_to("panel", "panel:close", ());
}

// A tray app takes foreground to run its own menu. Only a recent right-click
// can transfer focus without dismissing our flyout.
static TRAY_MENU: Mutex<Option<Instant>> = Mutex::new(None);

pub fn tray_context() {
    *lock(&TRAY_MENU) = Some(Instant::now());
}

fn watch_tray_menu(app: AppHandle, at: Instant) {
    use windows::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_LBUTTON, VK_RBUTTON, VK_ESCAPE};
    use windows::Win32::UI::WindowsAndMessaging::{GetGUIThreadInfo, GUITHREADINFO, GUI_INMENUMODE};
    std::thread::spawn(move || {
        let mut pressed = true;
        while *lock(&BLUR) == Some(at) && lock(&OPEN).as_ref().is_some_and(|o| o.active && o.kind == "tray") {
            std::thread::sleep(std::time::Duration::from_millis(24));
            let down = [VK_LBUTTON, VK_RBUTTON, VK_ESCAPE].iter().any(|key| unsafe { GetAsyncKeyState(key.0 as i32) } < 0);
            if down && !pressed {
                let mut info = GUITHREADINFO { cbSize: std::mem::size_of::<GUITHREADINFO>() as u32, ..Default::default() };
                if unsafe { GetGUIThreadInfo(0, &mut info) }.is_err() || !info.flags.contains(GUI_INMENUMODE) {
                    let main = app.clone();
                    let _ = app.run_on_main_thread(move || dismiss_blurred(&main, at));
                    break;
                }
            }
            pressed = down;
        }
    });
}

fn panel_blurred(app: &AppHandle) {
    use windows::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_LBUTTON};
    use windows::Win32::UI::WindowsAndMessaging::GetCursorPos;
    let at = Instant::now();
    *lock(&BLUR) = Some(at);
    if lock(&TRAY_MENU).take().is_some_and(|t| t.elapsed().as_millis() < 750)
        && lock(&OPEN).as_ref().is_some_and(|o| o.active && o.kind == "tray") {
        return watch_tray_menu(app.clone(), at);
    }
    let mut p = windows::Win32::Foundation::POINT::default();
    let cursor = unsafe { GetCursorPos(&mut p) }.is_ok();
    if cursor && unsafe { GetAsyncKeyState(VK_LBUTTON.0 as i32) } < 0 && crate::desk::over_edit_widget(p) {
        return;
    }
    if !cursor
        || !lock(&OPEN).as_ref().is_some_and(|o| o.over_bar(p.x, p.y)) {
        return dismiss_blurred(app, at);
    }
    // A native focus change can precede the bar's click on release. Keep the
    // current sheet alive until the click arrives or the press is abandoned.
    let app = app.clone();
    std::thread::spawn(move || {
        while unsafe { GetAsyncKeyState(VK_LBUTTON.0 as i32) } < 0 {
            if *lock(&BLUR) != Some(at) { return; }
            std::thread::sleep(std::time::Duration::from_millis(16));
        }
        std::thread::sleep(std::time::Duration::from_millis(90));
        let main = app.clone();
        let _ = app.run_on_main_thread(move || dismiss_blurred(&main, at));
    });
}
/// Gap between the dock and a panel, and a panel and the screen's ends (logical px).
pub const GAP: f64 = 10.0;

/// Where a window of `size` opens: its glass `gap` off the pill on the screen side, and along the dock centred on
/// `anchor` with its glass (the window less `inset` of shadow room each side) kept between the pills'
/// outer ends, `span` (start, length): a panel by an end lines up with that pill's end.
pub fn origin(pos: &str, span: [i32; 2], anchor: [i32; 4], size: [i32; 2], gap: i32, inset: i32) -> [i32; 2] {
    let [ax, ay, aw, ah] = anchor;
    let [w, h] = size;
    let along = |centre: i32, own: i32| {
        let glass = own - 2 * inset;
        (centre - glass / 2).min(span[0] + span[1] - glass).max(span[0]) - inset
    };
    match pos {
        "Top" => [along(ax + aw / 2, w), ay + ah + gap - inset],
        "Left" => [ax + aw + gap - inset, along(ay + ah / 2, h)],
        "Right" => [ax - gap - w + inset, along(ay + ah / 2, h)],
        _ => [along(ax + aw / 2, w), ay - gap - h + inset],
    }
}

/// Gap between the menu bar and one of its menus (logical px): macOS menus hang just under the bar.
const MENU_GAP: f64 = 4.0;

/// The menu bar's left-side menus (src/topbar/menus.ts), which hang from their item's left edge.
fn is_menu(kind: &str) -> bool {
    matches!(kind, "system" | "app" | "file" | "edit" | "view" | "window" | "help")
}

/// Where a menu window of size opens: gap under the item nchor, its glass (the window less inset
/// each side) starting at the item's left edge and kept within span (start, length) of the screen.
pub fn menu_origin(span: [i32; 2], anchor: [i32; 4], size: [i32; 2], gap: i32, inset: i32) -> [i32; 2] {
    let [ax, ay, _, ah] = anchor;
    let glass = size[0] - 2 * inset;
    [ax.min(span[0] + span[1] - glass).max(span[0]) - inset, ay + ah + gap - inset]
}

/// The pills' extent along the dock in screen px, from the page's CSS px; without it, the dock window
/// less `gap` at each end.
fn span_of(bar: &WebviewWindow, pills: Option<[f64; 2]>, vertical: bool, gap: f64) -> tauri::Result<[i32; 2]> {
    let (s, p, z) = (bar.scale_factor()?, bar.outer_position()?, bar.outer_size()?);
    let (start, len) = if vertical { (p.y, z.height) } else { (p.x, z.width) };
    Ok(match pills {
        Some([a, l]) => [start + (a * s) as i32, (l * s) as i32],
        None => [start + (gap * s) as i32, len as i32 - (2.0 * gap * s) as i32],
    })
}

/// The screen edge the panel opens off: the menu bars (`top-N`) are always at the top; the dock where the
/// person placed it.
fn pos_for(bar: &str, dock: String) -> String {
    if bar.starts_with("top-") { "Top".into() } else { dock }
}

fn position(app: &AppHandle, bar: &str) -> String {
    pos_for(bar, app.state::<crate::settings::Store>().get_str("general.position", &["Bottom", "Top", "Left", "Right"], "Bottom"))
}

fn lock<T>(m: &'static Mutex<T>) -> std::sync::MutexGuard<'static, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

/// Opens `kind` ("calendar" or "quick") from the calling dock; `rect` is the clicked part of its pill in
/// the dock page's CSS px. A second click on the same part closes it. Async: building a webview on the
/// main thread from a sync command deadlocks.
#[tauri::command]
pub async fn panel(app: AppHandle, window: WebviewWindow, kind: String, rect: [f64; 4], pills: Option<[f64; 2]>) -> Result<(), String> {
    let handle = app.clone();
    app.run_on_main_thread(move || {
        if let Err(e) = show(&handle, &window, kind, rect, pills) {
            hidden();
            eprintln!("panel: {e}");
        }
    })
    .map_err(|e| e.to_string())
}

fn show(app: &AppHandle, bar: &WebviewWindow, kind: String, rect: [f64; 4], pills: Option<[f64; 2]>) -> tauri::Result<()> {
    let (s, p) = (bar.scale_factor()?, bar.outer_position()?);
    let span = span_of(bar, pills, matches!(position(app, bar.label()).as_str(), "Left" | "Right"), GAP)?;
    let anchor = [p.x + (rect[0] * s) as i32, p.y + (rect[1] * s) as i32, (rect[2] * s) as i32, (rect[3] * s) as i32];
    let same = lock(&OPEN).as_ref().is_some_and(|o|
        (o.kind == kind || (o.kind == "widgets" && kind == "quick")) && o.bar == bar.label());
    if let Some(w) = app.get_webview_window("panel") {
        if same && w.is_visible()? {
            return w.emit("panel:close", ());
        }
        if same && lock(&BLUR).is_some_and(|t| t.elapsed().as_millis() < 400) {
            return Ok(());
        }
        *lock(&BLUR) = None;
        *lock(&OPEN) = Some(Open { active: true, kind: kind.clone(), bar: bar.label().into(), anchor, span });
        follow_levels(app, &kind);
        if !PANEL_READY.load(Ordering::Acquire) { return Ok(()); }
        return w.emit("panel:open", kind);
    }
    *lock(&OPEN) = Some(Open { active: true, kind: kind.clone(), bar: bar.label().into(), anchor, span });
    follow_levels(app, &kind);
    warm(app)
}

fn follow_levels(app: &AppHandle, kind: &str) {
    match kind {
        "quick" | "widgets" => crate::levels::follow(app, monitor(app)),
        "volume" => crate::levels::follow(app, None),
        _ => {}
    }
}

// Load the shared page once, away from the sign-in path. An early click is
// delivered after the page subscribes instead of being lost during creation.
static PANEL_READY: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

#[tauri::command]
pub fn panel_ready(window: WebviewWindow) -> Result<(), String> {
    if window.label() != "panel" { return Ok(()); }
    PANEL_READY.store(true, Ordering::Release);
    let initial = lock(&OPEN).as_ref().map(|o| o.kind.clone());
    if let Some(kind) = initial {
        window.emit("panel:open", kind).map_err(|e| e.to_string())?;
    }
    Ok(())
}

pub fn warm(app: &AppHandle) -> tauri::Result<()> {
    if app.get_webview_window("panel").is_some() { return Ok(()); }
    PANEL_READY.store(false, Ordering::Release);
    let w = WebviewWindowBuilder::new(app, "panel", WebviewUrl::App("panel.html#idle".into()))
        .title("Panel")
        .focused(false)
        .inner_size(400.0, 600.0)
        .resizable(false)
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .visible(false)
        .build()?;
    // Hidden from capture, so its own capture sees the desktop behind it ("Visible in captures": the page
    // then draws translucent glass without sampling itself, as the dock does).
    if let Ok(hwnd) = w.hwnd() {
        unsafe { strip_panel_frame(hwnd); }
        let visible = crate::shell::CAPTURE_VISIBLE.load(Ordering::SeqCst);
        let _ = unsafe { SetWindowDisplayAffinity(hwnd, if visible { WDA_NONE } else { WDA_EXCLUDEFROMCAPTURE }) };
    }
    let handle = app.clone();
    w.on_window_event(move |e| {
        match e {
            tauri::WindowEvent::Focused(false) => panel_blurred(&handle),
            tauri::WindowEvent::Focused(true) => *lock(&BLUR) = None,
            _ => {}
        }
    });
    Ok(())
}

// Tao keeps WS_CAPTION even on undecorated top-level windows and rewrites
// GWL_STYLE on show/hide. The glass panel has no native non-client area.
fn panel_style(style: u32) -> u32 {
    use windows::Win32::UI::WindowsAndMessaging::*;
    style & !(WS_CAPTION | WS_SYSMENU | WS_MINIMIZEBOX | WS_MAXIMIZEBOX | WS_THICKFRAME).0
}

unsafe extern "system" fn panel_proc(hwnd: HWND, msg: u32, wp: WPARAM, lp: LPARAM, _: usize, _: usize) -> LRESULT {
    use windows::Win32::UI::{Shell::DefSubclassProc, WindowsAndMessaging::*};
    if msg == WM_STYLECHANGING && wp.0 as i32 == GWL_STYLE.0 && lp.0 != 0 {
        // Windows supplies a writable STYLESTRUCT for the duration of this message.
        let change = unsafe { &mut *(lp.0 as *mut STYLESTRUCT) };
        change.styleNew = panel_style(change.styleNew);
    }
    // Preserve Tao's focus bookkeeping while skipping the native title repaint.
    let param = if msg == WM_NCACTIVATE { LPARAM(-1) } else { lp };
    unsafe { DefSubclassProc(hwnd, msg, wp, param) }
}

unsafe fn strip_panel_frame(hwnd: HWND) {
    use windows::Win32::UI::{Shell::SetWindowSubclass, WindowsAndMessaging::*};
    unsafe {
        if !SetWindowSubclass(hwnd, Some(panel_proc), 1, 0).as_bool() {
            eprintln!("panel: cannot guard frame styles");
        }
        let style = GetWindowLongW(hwnd, GWL_STYLE) as u32;
        SetWindowLongW(hwnd, GWL_STYLE, panel_style(style) as i32);
        let _ = SetWindowPos(hwnd, None, 0, 0, 0, 0,
            SWP_FRAMECHANGED | SWP_NOACTIVATE | SWP_NOZORDER | SWP_NOMOVE | SWP_NOSIZE);
    }
}

/// Hold the top-right webview still while the glass changes shape. Larger menus
/// and a long pinned tray can extend the frame beyond the usual controls.
fn status_frame(span: [i32; 2], x: i32, size: [i32; 2], scale: f64) -> (i32, [i32; 2]) {
    // Only the transparent shadow margin may extend beyond the bar. Keep
    // the expanded morph window on this display, including at negative X.
    let right = span[0] + span[1] + (GAP * scale) as i32;
    let left = x.min(right - (520. * scale).round() as i32);
    // A six-week calendar with a full notification list measures 679 logical
    // pixels including margins. Keep the WebView and its capture texture stable
    // across switches. The native clip still follows the visible content.
    (left, [right - left, size[1].max((704. * scale).round() as i32)])
}

// Use a stable screen-space origin across the left headings. Grow for a
// long menu or side list without moving the first column.
fn menu_frame(span: [i32; 2], x: i32, size: [i32; 2], scale: f64) -> (i32, [i32; 2]) {
    let edge = (GAP * scale) as i32;
    let host = span[0] - edge;
    let width = (x - host + size[0]).max((700. * scale).round() as i32);
    (host, [width.min(span[1] + 2 * edge), size[1].max((420. * scale).round() as i32)])
}

// Keep the capture and WebView size stable while the active region expands
// to include a submenu. Never extend the clickable region to this reserve.
fn menu_extent(size: [i32; 2], reserve: Option<[f64; 2]>, scale: f64) -> [i32; 2] {
    let extra = reserve.unwrap_or_default();
    std::array::from_fn(|i| size[i].max((extra[i].clamp(0., 1024.) * scale).ceil() as i32))
}

fn clip_top(inset: i32, scale: f64) -> i32 {
    (inset - (2. * scale).ceil() as i32).max(0)
}

static CLIP: Mutex<Option<(u64, [i32; 4])>> = Mutex::new(None);

fn clip_window(w: &WebviewWindow, bounds: Option<[i32; 4]>) -> Result<(), String> {
    use windows::Win32::Graphics::Gdi::{CreateRectRgn, DeleteObject, SetWindowRgn};
    let hwnd = w.hwnd().map_err(|e| e.to_string())?;
    unsafe {
        let region = bounds.map(|[x, y, r, b]| CreateRectRgn(x, y, r, b));
        if region.is_some_and(|r| r.is_invalid()) { return Err("Invalid panel region".into()); }
        // WebView2 paints the morph itself. A synchronous non-client repaint
        // can expose a horizontal strip below the bar between glass frames.
        if SetWindowRgn(hwnd, region, false) == 0 {
            if let Some(r) = region { let _ = DeleteObject(r.into()); }
            return Err("Could not set panel region".into());
        }
    }
    Ok(())
}

/// Discard a completion from a previous target if the pointer has moved on.
#[tauri::command]
pub fn panel_settle(window: WebviewWindow, ticket: u64) -> Result<(), String> {
    if window.label() != "panel" { return Ok(()); }
    let pending = *lock(&CLIP);
    if let Some((id, bounds)) = pending {
        if id == ticket { clip_window(&window, Some(bounds))?; }
    }
    Ok(())
}

#[derive(serde::Serialize)]
pub struct Fit {
    left: f64,
    ticket: Option<u64>,
    /// The dock's screen edge, so the page grows the panel out of it.
    pos: String,
    /// The clicked part's centre inside the panel (CSS px): the animation's transform origin.
    ox: f64,
    oy: f64,
}

/// The panel page measured itself (CSS px): place it off the dock, show it and give it focus.
#[tauri::command]
pub fn panel_fit(app: AppHandle, width: f64, height: f64, inset: f64, morph: Option<bool>, reserve: Option<[f64; 2]>, resize_only: Option<bool>) -> Result<Fit, String> {
    let e = |e: tauri::Error| e.to_string();
    let open = lock(&OPEN).clone().ok_or("no panel")?;
    let (Some(bar), Some(w)) = (app.get_webview_window(&open.bar), app.get_webview_window("panel")) else { return Err("no window".into()) };
    let s = bar.scale_factor().map_err(e)?;
    let size = [(width * s).round() as i32, (height * s).round() as i32];
    let pos = position(&app, &open.bar);
    let inset_px = (inset * s).round() as i32;
    let extent = menu_extent(size, reserve, s);
    let [x, y] = if is_menu(&open.kind) {
        menu_origin(open.span, open.anchor, extent, (MENU_GAP * s) as i32, inset_px)
    } else {
        let gap = if open.bar.starts_with("top-") { 6.0 } else { GAP };
        origin(&pos, open.span, open.anchor, size, (gap * s).round() as i32, inset_px)
    };
    let on_bar = open.bar.starts_with("top-");
    let (host, frame) = if !on_bar { (x, size) }
        else if is_menu(&open.kind) { menu_frame(open.span, x, extent, s) }
        else { status_frame(open.span, x, size, s) };
    let left = x - host;
    // Keep the gap below the status button outside the native region.
    // Leave two logical pixels for the growing top row of controls.
    let top = clip_top(inset_px, s);
    let bounds = [left.max(0), top, (left + size[0]).min(frame[0]), size[1]];
    let ticket = if on_bar && morph == Some(true) {
        static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
        Some(NEXT.fetch_add(1, Ordering::Relaxed))
    } else { None };
    *lock(&CLIP) = ticket.map(|id| (id, bounds));
    let target = tauri::PhysicalPosition::new(host, y);
    let extent = tauri::PhysicalSize::new(frame[0] as u32, frame[1] as u32);
    if w.outer_position().map_err(e)? != target { w.set_position(target).map_err(e)?; }
    if w.outer_size().map_err(e)? != extent { w.set_size(extent).map_err(e)?; }
    // Never let the transparent top margin intercept pointer travel across menu buttons.
    let region = if ticket.is_some() { [0, top, frame[0], frame[1]] } else { bounds };
    clip_window(&w, on_bar.then_some(region))?;
    let x = host;
    let size = frame;
    // The dock's capture on this screen reads the desktop behind the panel for its glass.
    *lock(&crate::capture::RIDER) = Some(("panel".into(), RECT { left: x, top: y, right: x + size[0], bottom: y + size[1] }));
    // A handoff reuses the visible, focused panel. Showing it again can flash the native window.
    // A resize (including a tray icon refresh) must never dismiss another
    // application's menu by taking focus, or reopen a just-hidden panel.
    if resize_only != Some(true) {
        if !w.is_visible().map_err(e)? { w.show().map_err(e)?; }
        if !w.is_focused().map_err(e)? { w.set_focus().map_err(e)?; }
    }
    let [ax, ay, aw, ah] = open.anchor;
    Ok(Fit { left: left as f64 / s, ticket, pos, ox: (ax + aw / 2 - x - left) as f64 / s, oy: (ay + ah / 2 - y) as f64 / s })
}

/// Opens one of Windows' own Quick Settings pages (Cast) from the panel. Its host (ShellHost.exe)
/// anchors it to Explorer's taskbar; with the taskbar replaced it opens at the screen's top left, so
/// once it shows it is moved where our panel opens: off the dock, by the clicked part.
#[tauri::command]
pub async fn open_flyout(app: AppHandle, uri: String) -> Result<(), String> {
    let e = |e: tauri::Error| e.to_string();
    let open = lock(&OPEN).clone().ok_or("no panel")?;
    let bar = app.get_webview_window(&open.bar).ok_or("no dock")?;
    let s = bar.scale_factor().map_err(e)?;
    let pos = position(&app, &open.bar);
    let shell = crate::toggles::pids("ShellHost.exe");
    crate::shell::launch(&uri);
    std::thread::spawn(move || place_flyout(&shell, |size| origin(&pos, open.span, open.anchor, size, (GAP * s) as i32, 0)));
    Ok(())
}

/// Waits up to 2 s for a visible ShellHost window (the flyout) and keeps it at `at(size)` while it
/// settles: the shell may place it again as it animates in.
fn place_flyout(shell: &[u32], at: impl Fn([i32; 2]) -> [i32; 2]) {
    use windows::Win32::Foundation::{HWND, LPARAM};
    use windows::Win32::UI::WindowsAndMessaging::*;
    use windows::core::BOOL;
    unsafe extern "system" fn collect(h: HWND, l: LPARAM) -> BOOL {
        unsafe { (*(l.0 as *mut Vec<HWND>)).push(h) };
        true.into()
    }
    let shell = if shell.is_empty() { crate::toggles::pids("ShellHost.exe") } else { shell.to_vec() };
    let mut placed = 0;
    for _ in 0..40 {
        std::thread::sleep(std::time::Duration::from_millis(50));
        let mut all = Vec::new();
        unsafe {
            let _ = EnumWindows(Some(collect), LPARAM(&mut all as *mut Vec<HWND> as isize));
        }
        let flyout = all.into_iter().find_map(|h| unsafe {
            let mut pid = 0;
            GetWindowThreadProcessId(h, Some(&mut pid));
            let mut r = RECT::default();
            (shell.contains(&pid) && IsWindowVisible(h).as_bool() && GetWindowRect(h, &mut r).is_ok() && r.right - r.left >= 200 && r.bottom - r.top >= 150)
                .then_some((h, r))
        });
        let Some((h, r)) = flyout else { continue };
        let [x, y] = at([r.right - r.left, r.bottom - r.top]);
        if (r.left, r.top) != (x, y) {
            unsafe {
                let _ = SetWindowPos(h, None, x, y, 0, 0, SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE);
            }
        }
        placed += 1;
        if placed >= 10 {
            return;
        }
    }
}

#[derive(serde::Serialize)]
pub struct QuickState {
    /// On or off; None when this PC has no such radio (the panel hides its row).
    wifi: Option<bool>,
    bluetooth: Option<bool>,
    /// The connected Wi-Fi network's name.
    ssid: Option<String>,
    ethernet: bool,
    /// The opening dock's screen brightness in percent.
    brightness: Option<u32>,
    volume: Option<(u32, bool)>,
    battery: Option<(u8, bool)>,
    /// None when this PC cannot switch it (no radio manager, Night light never set up).
    airplane: Option<bool>,
    night_light: Option<bool>,
    /// Do not disturb as the person set it.
    dnd: Option<bool>,
    /// Windows holds notifications back by a rule of its own (a full-screen app or a game).
    dnd_auto: bool,
}

/// Switches a Quick Settings tile that has no public API (src-tauri/src/toggles.rs).
#[tauri::command]
pub async fn set_quick(kind: String, on: bool) -> Result<(), String> {
    let _com = crate::icons::ComApartment::enter();
    match kind.as_str() {
        "airplane" => crate::toggles::set_airplane(on),
        "night_light" => crate::toggles::set_night_light(on),
        "sticky_keys" => crate::toggles::set_sticky_keys(on),
        "dnd" => crate::toggles::set_dnd(on),
        _ => match crate::toggles::ASSISTS.iter().find(|a| a.0 == kind) {
            Some((_, exe)) => crate::toggles::set_assist(exe, on),
            None => Err(format!("unknown switch {kind:?}")),
        },
    }
}

/// The Accessibility page's switches: each assistive app's id, and sticky keys.
#[tauri::command]
pub async fn access_state() -> std::collections::HashMap<&'static str, bool> {
    let mut m: std::collections::HashMap<_, _> = crate::toggles::ASSISTS.iter().map(|(id, exe)| (*id, crate::toggles::assist_on(exe))).collect();
    if let Some(on) = crate::toggles::sticky_keys() {
        m.insert("sticky_keys", on);
    }
    m
}

#[tauri::command]
pub async fn audio_outputs() -> Result<Vec<crate::toggles::Output>, String> {
    let _com = crate::icons::ComApartment::enter();
    crate::toggles::outputs().map_err(|e| e.message())
}

#[tauri::command]
pub async fn set_output(id: String) -> Result<(), String> {
    let _com = crate::icons::ComApartment::enter();
    crate::toggles::set_output(&id)
}

/// Wi-Fi popover: no monitor DDC or unrelated radio/volume work on a menu switch.
#[derive(serde::Serialize)]
pub struct NetworkState {
    wifi: Option<bool>,
    ssid: Option<String>,
    ethernet: bool,
}

#[tauri::command]
pub async fn network_state() -> NetworkState {
    let _com = crate::icons::ComApartment::enter();
    NetworkState { wifi: crate::system::radio_state("wifi"), ssid: ssid(), ethernet: crate::system::ethernet_up() }
}

#[tauri::command]
pub async fn quick_state(app: AppHandle) -> QuickState {
    let _com = crate::icons::ComApartment::enter();
    let quiet = crate::toggles::dnd();
    QuickState {
        wifi: crate::system::radio_state("wifi"),
        bluetooth: crate::system::radio_state("bluetooth"),
        ssid: ssid(),
        ethernet: crate::system::ethernet_up(),
        brightness: monitor(&app).and_then(crate::levels::brightness),
        volume: crate::sysinfo::master_volume().await,
        battery: crate::shell::battery(),
        airplane: crate::toggles::airplane(),
        night_light: crate::toggles::night_light(),
        dnd: quiet.map(|q| q.0),
        dnd_auto: quiet.is_some_and(|q| q.1),
    }
}

#[tauri::command]
pub async fn set_brightness(app: AppHandle, level: u32) -> Result<(), String> {
    crate::levels::set_brightness(monitor(&app).ok_or("no screen")?, level)
}

#[derive(serde::Serialize)]
pub struct Levels {
    brightness: Option<u32>,
    volume: Option<(u32, bool)>,
}

/// The sliders' values for the screen the panel is opening on, quick enough to wait for.
#[tauri::command]
pub async fn levels(app: AppHandle) -> Levels {
    Levels { brightness: monitor(&app).and_then(crate::levels::cached), volume: crate::sysinfo::master_volume().await }
}

/// The connected Wi-Fi network's name, if the internet goes over Wi-Fi.
fn ssid() -> Option<String> {
    use windows::Networking::Connectivity::NetworkInformation;
    let p = NetworkInformation::GetInternetConnectionProfile().ok()?;
    if !p.IsWlanConnectionProfile().ok()? {
        return None;
    }
    Some(p.WlanConnectionProfileDetails().ok()?.GetConnectedSsid().ok()?.to_string())
}

/// The screen of the dock that opened the panel.
fn monitor(app: &AppHandle) -> Option<isize> {
    let label = lock(&OPEN).as_ref()?.bar.clone();
    let hwnd = app.get_webview_window(&label)?.hwnd().ok()?;
    Some(unsafe { MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST) }.0 as isize)
}

#[cfg(test)]
mod tests {
    use super::{menu_origin, origin, pos_for, status_frame, Open};

    #[test]
    fn panel_stays_captionless_after_native_style_rewrites() {
        use windows::Win32::UI::WindowsAndMessaging::*;
        use windows::core::w;
        unsafe {
            let hwnd = CreateWindowExW(WS_EX_TOOLWINDOW, w!("STATIC"), None, WS_OVERLAPPEDWINDOW,
                0, 0, 100, 100, None, None, None, None).unwrap();
            super::strip_panel_frame(hwnd);
            let initial = GetWindowLongW(hwnd, GWL_STYLE) as u32;
            SetWindowLongW(hwnd, GWL_STYLE, 0x04CB0000);
            let rewritten = GetWindowLongW(hwnd, GWL_STYLE) as u32;
            DestroyWindow(hwnd).unwrap();
            assert_eq!(initial & WS_CAPTION.0, 0);
            assert_eq!(rewritten, WS_CLIPSIBLINGS.0);
        }
    }

    #[test]
    fn only_a_press_along_the_open_menu_bar_can_be_a_handoff() {
        let mut open = Open { active: true, kind: "wifi".into(), bar: "top-2".into(),
            anchor: [-230, -119, 34, 22], span: [-1910, 1900] };
        assert!(open.over_bar(-160, -120));
        assert!(open.over_bar(-300, -98));
        assert!(!open.over_bar(-300, -75));
        assert!(!open.over_bar(90, -110));
        open.bar = "bar-2".into();
        assert!(!open.over_bar(-160, -110));
    }

    #[test]
    fn submenu_keeps_parent_origin_and_capture_size() {
        for scale in [1., 1.25, 1.5] {
            let px = |n: f64| (n * scale).round() as i32;
            let span = [-px(1260.), px(1260.)];
            let anchor = [-px(845.), 0, px(60.), px(24.)];
            let frame = |width, height| {
                let extent = super::menu_extent([px(width), px(height)], Some([671., 500.]), scale);
                let pos = menu_origin(span, anchor, extent, px(4.), px(24.));
                (pos, super::menu_frame(span, pos[0], extent, scale))
            };
            assert_eq!(frame(303., 300.), frame(670., 490.));
        }
    }

    #[test]
    fn left_handoffs_keep_the_bar_clickable_on_both_displays() {
        for (start, scale) in [(0, 1.), (-1920, 1.), (-2400, 1.25)] {
            let px = |n: f64| (n * scale).round() as i32;
            let span = [start + (super::GAP * scale) as i32, px(1900.)];
            let mut first = None;
            for x in [8., 50., 132., 210., 325.] {
                let anchor = [start + px(x), px(1.), px(55.), px(22.)];
                let size = [px(303.), px(360.)];
                let inset = px(24.);
                let [left, y] = menu_origin(span, anchor, size, px(4.), inset);
                let frame = super::menu_frame(span, left, size, scale);
                assert_eq!(*first.get_or_insert(frame), frame);
                assert!(frame.0 + frame.1[0] >= left + size[0]);
                assert!(y + super::clip_top(inset, scale) >= px(24.));
                assert_eq!(frame.0, start);
            }
        }
    }

    #[test]
    fn full_calendar_keeps_the_same_webview_as_controls_and_tray() {
        for scale in [1.0_f64, 1.25, 1.5, 2.0] {
            let px = |n: f64| (n * scale).round() as i32;
            let span = [-px(1910.), px(1900.)];
            let frame = |x, w, h| status_frame(span, -px(x), [px(w), px(h)], scale);
            let quick = frame(410., 328., 500.);
            let calendar = frame(338., 338., 679.);
            assert_eq!(quick, calendar);
            assert_eq!(frame(450., 220., 160.), calendar);
            assert!(calendar.1[1] >= px(679.));
        }
    }

    #[test]
    fn switches_share_an_origin_and_keep_the_panel_inside_the_frame() {
        let span = [-1910, 1900];
        let a = status_frame(span, -490, [220, 160], 1.);
        let b = status_frame(span, -310, [324, 500], 1.);
        assert_eq!(a, b);
        assert!(a.0 <= -490);
        assert_eq!(a.0 + a.1[0], 0);
        let scaled = status_frame([-2388, 2376], -540, [440, 520], 1.25);
        assert_eq!(scaled.0 + scaled.1[0], 0);
        assert!(a.1[1] >= 500);
        let edge = status_frame(span, -720, [360, 640], 1.);
        assert!(edge.0 <= -720 && edge.1[1] >= 640);
    }

    #[test]
    fn a_menu_hangs_from_its_item_left_edge() {
        // The menu bar's Window item at x 120..190 on a 1920 px screen, 24 px tall; a 230 px menu (+ 24 px shadow each side).
        assert_eq!(menu_origin([10, 1900], [120, 1, 70, 22], [278, 300], 4, 24), [96, 3]);
    }
    #[test]
    fn a_menu_by_the_screen_edge_stays_on_it() {
        assert_eq!(menu_origin([10, 1900], [1880, 1, 34, 22], [278, 300], 4, 24), [1656, 3]);
        assert_eq!(menu_origin([10, 1900], [0, 1, 34, 22], [278, 300], 4, 24), [-14, 3]);
    }

    #[test]
    fn menu_bar_panels_open_below_it_wherever_the_dock_is() {
        assert_eq!(pos_for("top-2", "Left".into()), "Top");
        assert_eq!(pos_for("bar", "Left".into()), "Left");
    }

    // The pills of a dock on a 1920 x 1080 screen run from x 6 to 1914; a panel window has 24 px of
    // shadow room around its glass. The clicked part of the pill at x 1700..1780, y 1022..1066.
    const SPAN: [i32; 2] = [6, 1908];
    const ANCHOR: [i32; 4] = [1700, 1022, 80, 44];
    const INSET: i32 = 24;

    #[test]
    fn bottom_opens_above_the_pill_centred_on_the_click() {
        // 300 px of glass centred on x 940, its bottom 10 px above the pill (1022 - 10 = 588 + 24 + 400).
        assert_eq!(origin("Bottom", SPAN, [900, 1022, 80, 44], [348, 448], 10, INSET), [766, 588]);
    }

    #[test]
    fn a_panel_by_an_end_lines_up_with_the_pills_end() {
        let [x, _] = origin("Bottom", SPAN, ANCHOR, [408, 448], 10, INSET);
        assert_eq!(x + INSET + 360, 1914);
        let [x, _] = origin("Bottom", SPAN, [0, 1022, 40, 44], [408, 448], 10, INSET);
        assert_eq!(x + INSET, 6);
    }

    #[test]
    fn without_shadow_room_the_window_itself_lines_up() {
        let [x, _] = origin("Bottom", SPAN, ANCHOR, [360, 400], 10, 0);
        assert_eq!(x + 360, 1914);
    }

    #[test]
    fn other_edges_open_on_the_screen_side() {
        assert_eq!(origin("Top", SPAN, [900, 4, 80, 44], [348, 448], 10, INSET), [766, 34]);
        assert_eq!(origin("Left", [6, 1068], [4, 500, 44, 80], [348, 448], 10, INSET), [34, 316]);
        assert_eq!(origin("Right", [6, 1068], [1872, 500, 44, 80], [348, 448], 10, INSET), [1538, 316]);
    }
}
