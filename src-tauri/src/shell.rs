//! Windows taskbar hide/restore, the app-bar reservations, fullscreen detection, the restore hotkey,
//! launch/activate and stats.

use std::path::PathBuf;
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, AtomicI32, AtomicU8, Ordering};
use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, POINT, RECT, WPARAM};
use windows::Win32::Graphics::Gdi::{GetMonitorInfoW, HMONITOR, MONITOR_DEFAULTTONEAREST, MONITORINFO, MonitorFromPoint, MonitorFromWindow};
use windows::Win32::System::Threading::GetCurrentProcessId;
use windows::Win32::UI::HiDpi::{GetDpiForMonitor, MDT_EFFECTIVE_DPI};
use windows::Win32::UI::Input::KeyboardAndMouse::{MOD_ALT, MOD_CONTROL, MOD_NOREPEAT, MOD_SHIFT, RegisterHotKey};
use windows::Win32::UI::Shell::*;
use windows::Win32::UI::WindowsAndMessaging::*;
use windows::core::{HSTRING, PCWSTR, w};

const HOTKEY: i32 = 1;

/// What the stock taskbar does while the dock runs (always Hidden since the strip-down; Keep is the fallback when
/// hiding fails).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TaskbarMode {
    /// Auto-hidden and kept hidden; the dock may reserve its band.
    Hidden,
    /// Windows' own auto-hide, never forced hidden; the dock floats.
    AutoHide,
    /// The stock taskbar stays; the dock sits above it.
    Keep,
}

static MODE: AtomicU8 = AtomicU8::new(0);

pub fn mode() -> TaskbarMode {
    match MODE.load(Ordering::SeqCst) {
        1 => TaskbarMode::AutoHide,
        2 => TaskbarMode::Keep,
        _ => TaskbarMode::Hidden,
    }
}

/// Bar window height in DIPs: the pill, its distance from the edge, and headroom for the hover magnify.
pub fn window_dip(height: f64, edge: f64) -> i32 {
    (height + edge).round() as i32 + 62.max((height * 0.95).round() as i32)
}

/// The Dock's height from its tile size (setting dock.size): the tile plus one twelfth of its size
/// on each side. Matches dockMetrics in settings-bar.ts.
pub fn dock_height(tile: f64) -> f64 {
    tile + 2.0 * (tile / 12.0).round()
}

/// Mirror the screen-edge gap between the floating dock and maximized windows.
pub fn reserve_dip(height: f64, edge: f64) -> i32 {
    (height + 2.0 * edge).round() as i32
}

/// Which screen edge the dock sits on (setting general.position).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Position {
    Bottom,
    Top,
    Left,
    Right,
}

impl Position {
    pub fn from_setting(s: &str) -> Self {
        match s {
            "Top" => Self::Top,
            "Left" => Self::Left,
            "Right" => Self::Right,
            _ => Self::Bottom,
        }
    }
    fn edge(self) -> u32 {
        match self {
            Self::Bottom => ABE_BOTTOM,
            Self::Top => ABE_TOP,
            Self::Left => ABE_LEFT,
            Self::Right => ABE_RIGHT,
        }
    }
}

/// The band `thickness` px deep along `pos` of `area` (the monitor, or its work area in Keep mode).
pub fn strip_rect(area: RECT, pos: Position, thickness: i32) -> RECT {
    let mut s = area;
    match pos {
        Position::Bottom => s.top = area.bottom - thickness,
        Position::Top => s.bottom = area.top + thickness,
        Position::Left => s.right = area.left + thickness,
        Position::Right => s.left = area.right - thickness,
    }
    s
}

static POSITION: AtomicU8 = AtomicU8::new(0);

pub fn set_position(pos: Position) {
    POSITION.store(pos as u8, Ordering::SeqCst);
}

pub(crate) fn position() -> Position {
    match POSITION.load(Ordering::SeqCst) {
        1 => Position::Top,
        2 => Position::Left,
        3 => Position::Right,
        _ => Position::Bottom,
    }
}

static WINDOW_DIP: AtomicI32 = AtomicI32::new(110);
static RESERVE_DIP: AtomicI32 = AtomicI32::new(52);
static RESERVE_ON: AtomicBool = AtomicBool::new(true);

/// Sizes from the dock height and edge distance, and whether to reserve space. Takes effect on the next place().
pub fn set_layout(height: f64, edge: f64, reserve: bool) {
    WINDOW_DIP.store(window_dip(height, edge), Ordering::SeqCst);
    RESERVE_DIP.store(reserve_dip(height, edge), Ordering::SeqCst);
    RESERVE_ON.store(reserve, Ordering::SeqCst);
}

static RESTORING: AtomicBool = AtomicBool::new(false);
/// App-bar host windows, one per reserved edge per monitor. Separate from the bars so hiding a bar never drops its band.
static APPBARS: Mutex<Vec<(isize, Position, isize)>> = Mutex::new(Vec::new());
/// Serializes restore() with the poller's re-hide so a hide cannot land after a restore.
static GATE: Mutex<()> = Mutex::new(());

/// Shell surfaces that are never "a fullscreen app" (desktop, taskbars, Start, task switcher, flyouts).
const SHELL_CLASSES: &[&str] = &[
    "Progman",
    "WorkerW",
    "Shell_TrayWnd",
    "Shell_SecondaryTrayWnd",
    "XamlExplorerHostIslandWindow",
    "MultitaskingViewFrame",
    "TaskSwitcherWnd",
    "TaskSwitcherOverlayWnd",
    "ForegroundStaging",
    "Windows.UI.Core.CoreWindow",
    "NotifyIconOverflowWindow",
    "TopLevelWindowForOverflowXamlIsland",
];

fn state_path() -> PathBuf {
    PathBuf::from(std::env::var_os("LOCALAPPDATA").unwrap_or_default())
        .join("TaskbarStudioGlassSpike")
        .join("taskbar-state.txt")
}

fn abd(hwnd: HWND) -> APPBARDATA {
    APPBARDATA { cbSize: size_of::<APPBARDATA>() as u32, hWnd: hwnd, ..Default::default() }
}

/// Explorer's own primary taskbar, never the dock's tray host (crate::tray), which shares its class
/// name and is marked with the `tray::MARK` window property so other processes (--watch-exit) skip it too.
pub fn primary_tray() -> HWND {
    let mut after = None;
    while let Ok(h) = unsafe { FindWindowExW(None, after, w!("Shell_TrayWnd"), None) } {
        if h.is_invalid() {
            break;
        }
        if !crate::tray::is_host(h) {
            return h;
        }
        after = Some(h);
    }
    HWND::default()
}

fn trays() -> Vec<HWND> {
    let mut all = vec![primary_tray()];
    let mut after = None;
    while let Ok(h) = unsafe { FindWindowExW(None, after, w!("Shell_SecondaryTrayWnd"), None) } {
        if h.is_invalid() {
            break;
        }
        all.push(h);
        after = Some(h);
    }
    all.retain(|h| !h.is_invalid());
    all
}

pub fn class_name(hwnd: HWND) -> String {
    let mut buf = [0u16; 128];
    let n = unsafe { GetClassNameW(hwnd, &mut buf) }.max(0) as usize;
    String::from_utf16_lossy(&buf[..n])
}

pub fn is_shell_class(class: &str) -> bool {
    SHELL_CLASSES.contains(&class)
}

/// The saved taskbar state: an ABS_* bit set, decimal. Anything else is not ours to act on.
fn parse_state(text: &str) -> Option<u32> {
    text.trim().parse().ok()
}

/// Writes the state beside `path` and renames it over, so a crash never leaves half a record.
fn write_state_at(path: &std::path::Path, state: u32) -> std::io::Result<()> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let tmp = path.with_extension("txt.tmp");
    std::fs::write(&tmp, state.to_string())?;
    std::fs::rename(&tmp, path)
}

/// Set once the restore hotkey and the session-end handler are in place (install_first).
static SAFETY_NET: AtomicBool = AtomicBool::new(false);

/// Records the original state (unless a valid record exists) and turns on auto-hide, under GATE so a
/// concurrent restore() cannot delete the record between the two. Refuses rather than guess.
/// The saved record: Ok(None) only when there is none. Anything unreadable or unparsable is an error,
/// so it is never overwritten and never mistaken for "no record".
fn read_record(path: &std::path::Path) -> Result<Option<u32>, String> {
    match std::fs::read(path) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(format!("cannot read {}: {e}", path.display())),
        Ok(bytes) => std::str::from_utf8(&bytes)
            .ok()
            .and_then(parse_state)
            .map(Some)
            .ok_or_else(|| format!("{} is not a taskbar state; left as it is", path.display())),
    }
}

/// Records the original state (unless a valid record exists), turns on auto-hide, and only then
/// publishes `mode`, all under GATE: a concurrent restore() cannot delete the record between the
/// steps, and the poller never acts on a mode whose hide was refused.
fn record_and_autohide(mode: TaskbarMode) -> Result<(), String> {
    let _guard = GATE.lock().unwrap_or_else(|e| e.into_inner());
    let path = state_path();
    if read_record(&path)?.is_none() {
        let state = unsafe { SHAppBarMessage(ABM_GETSTATE, &mut abd(HWND::default())) } as u32;
        // Nothing changes unless the original state is on disk first.
        write_state_at(&path, state).map_err(|e| format!("cannot save the taskbar state: {e}"))?;
    }
    crate::autostart::recover_at_sign_in(true);
    RESTORING.store(false, Ordering::SeqCst);
    let mut d = abd(primary_tray());
    d.lParam = LPARAM(ABS_AUTOHIDE as isize);
    unsafe { SHAppBarMessage(ABM_SETSTATE, &mut d) };
    MODE.store(mode as u8, Ordering::SeqCst);
    Ok(())
}

/// Saves the original state, then auto-hides and hides every taskbar. Refuses without a way back:
/// no restore hotkey, or a state record it cannot write or read.
fn hide_taskbar() -> Result<(), String> {
    if !SAFETY_NET.load(Ordering::SeqCst) {
        return Err("the restore hotkey is not registered".into());
    }
    record_and_autohide(TaskbarMode::Hidden)?;
    keep_hidden();
    Ok(())
}

/// Saves the original state if needed and turns on Windows' auto-hide without forcing the taskbar hidden.
fn auto_hide_only() -> Result<(), String> {
    record_and_autohide(TaskbarMode::AutoHide)?;
    for h in trays() {
        tray_opacity(h, false);
        clip_secondary(h, false);
        unsafe {
            let _ = ShowWindow(h, SW_SHOWNA);
        }
    }
    Ok(())
}

/// Puts the stock taskbar into `mode`. The caller re-places the bars afterwards. On an error the mode
/// falls back to Keep: the taskbar stays as Windows has it.
pub fn apply_taskbar_mode(mode: TaskbarMode) -> Result<(), String> {
    let keep = || {
        {
            let _guard = GATE.lock().unwrap_or_else(|e| e.into_inner());
            MODE.store(TaskbarMode::Keep as u8, Ordering::SeqCst);
        }
        restore();
    };
    let result = match mode {
        TaskbarMode::Hidden => hide_taskbar(),
        TaskbarMode::AutoHide => auto_hide_only(),
        TaskbarMode::Keep => Ok(()),
    };
    if mode == TaskbarMode::Keep || result.is_err() {
        keep();
    }
    result
}

/// Explorer started again (TaskbarCreated): main re-applies the mode and re-places the bars.
static ON_EXPLORER: std::sync::OnceLock<Box<dyn Fn() + Send + Sync>> = std::sync::OnceLock::new();
static TASKBAR_CREATED: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
/// A screen was added, removed, resized or rescaled: main re-syncs the bars (debounced there).
static ON_DISPLAY: std::sync::OnceLock<Box<dyn Fn() + Send + Sync>> = std::sync::OnceLock::new();

pub fn on_display_change(f: impl Fn() + Send + Sync + 'static) {
    let _ = ON_DISPLAY.set(Box::new(f));
}

/// A bar's own screen changed scale (WM_DPICHANGED reaches only windows on that screen).
pub fn display_changed() {
    if let Some(f) = ON_DISPLAY.get() {
        f();
    }
}

pub fn on_explorer_restart(f: impl Fn() + Send + Sync + 'static) {
    let _ = ON_EXPLORER.set(Box::new(f));
}

/// Drops every app-bar reservation (before re-placing, or when space is no longer reserved).
pub fn remove_appbars() {
    for (_, _, host) in APPBARS.lock().unwrap_or_else(|e| e.into_inner()).drain(..) {
        unsafe {
            SHAppBarMessage(ABM_REMOVE, &mut abd(HWND(host as _)));
            let _ = DestroyWindow(HWND(host as _));
        }
    }
}

#[derive(Debug, PartialEq)]
enum ClipAction { Apply, Restore, Forget, Keep }

// GetWindowRgn returns 0 for no region, 1 for empty, 2/3 for an existing shape.
fn clip_action(hide: bool, marked: bool, region: i32) -> ClipAction {
    match (hide, marked, region) {
        (true, _, 0) => ClipAction::Apply,
        (false, true, 1) => ClipAction::Restore,
        (_, true, 2 | 3) | (false, true, 0) => ClipAction::Forget,
        _ => ClipAction::Keep,
    }
}

fn tray_style(style: isize, hide: bool, owned: bool) -> Option<isize> {
    let layered = WS_EX_LAYERED.0 as isize;
    if !owned && (!hide || style & layered != 0) { return None; }
    Some(if hide { style | layered } else { style & !layered })
}

// An alpha byte of zero is ignored if Explorer has cleared LWA_ALPHA.
fn tray_transparent(alpha: u8, flags: u32) -> bool {
    flags & LWA_ALPHA.0 != 0 && alpha == 0
}

/// Explorer briefly re-shows its taskbars (and clears a secondary's region) while it recalculates the
/// maximized work area; that dark flash shows through the dock's glass. Keep them transparent meanwhile.
fn tray_opacity(h: HWND, hide: bool) {
    use windows::Win32::Foundation::HANDLE;
    unsafe {
        let key = w!("GlassSpike.SecondaryOpacity");
        let owned = !GetPropW(h, key).is_invalid();
        let style = GetWindowLongPtrW(h, GWL_EXSTYLE);
        let Some(target) = tray_style(style, hide, owned) else { return };
        if !owned && SetPropW(h, key, Some(HANDLE(1usize as _))).is_err() { return; }
        if target != style {
            SetWindowLongPtrW(h, GWL_EXSTYLE, target);
        }
        if hide {
            let mut alpha = 255;
            let mut flags = LAYERED_WINDOW_ATTRIBUTES_FLAGS::default();
            if GetLayeredWindowAttributes(h, None, Some(&mut alpha), Some(&mut flags)).is_err()
                || !tray_transparent(alpha, flags.0)
            {
                let _ = SetLayeredWindowAttributes(h, Default::default(), 0, LWA_ALPHA);
            }
        } else if GetWindowLongPtrW(h, GWL_EXSTYLE) & WS_EX_LAYERED.0 as isize == 0 {
            let _ = RemovePropW(h, key);
        }
    }
}

/// Explorer may show its window before the out-of-process show event arrives.
/// Clip only unshaped secondary trays. A window property survives a dock crash
/// so the recovery process can undo the clip, and dies with Explorer's HWND.
fn clip_secondary(h: HWND, hide: bool) {
    use windows::Win32::Graphics::Gdi::{CreateRectRgn, DeleteObject, GetWindowRgn, SetWindowRgn};
    use windows::Win32::Foundation::HANDLE;
    if class_name(h) != "Shell_SecondaryTrayWnd" { return; }
    tray_opacity(h, hide);
    unsafe {
        let key = w!("GlassSpike.SecondaryClip");
        let marked = !GetPropW(h, key).is_invalid();
        if !hide && !marked { return; }
        let probe = CreateRectRgn(0, 0, 0, 0);
        if probe.is_invalid() { return; }
        let region = GetWindowRgn(h, probe).0;
        let _ = DeleteObject(probe.into());
        match clip_action(hide, marked, region) {
            ClipAction::Apply => {
                if SetPropW(h, key, Some(HANDLE(1usize as _))).is_err() { return; }
                let empty = CreateRectRgn(0, 0, 0, 0);
                if empty.is_invalid() || SetWindowRgn(h, Some(empty), true) == 0 {
                    if !empty.is_invalid() { let _ = DeleteObject(empty.into()); }
                    let _ = RemovePropW(h, key);
                }
                // On success Windows owns the region.
            }
            ClipAction::Restore => {
                if SetWindowRgn(h, None, true) != 0 { let _ = RemovePropW(h, key); }
            }
            ClipAction::Forget => { let _ = RemovePropW(h, key); }
            ClipAction::Keep => {}
        }
    }
}

// The native overflow flyout depends on the primary taskbar only.
fn tray_visibility(primary: bool, secondary_dock: bool, overflow: bool) -> Option<bool> {
    if primary && overflow { None } else { Some(!primary && !secondary_dock) }
}

/// Hides any taskbar Windows showed again (Start, Explorer restart). Only while a hide is in force.
pub fn keep_hidden() {
    // try_lock: never wait on (or deadlock with) a restore in progress; the next poll tries again.
    let Ok(_guard) = GATE.try_lock() else { return };
    // Read under GATE: apply_taskbar_mode switches MODE under it, so a stale poll cannot hide a tray
    // that a switch to Auto-hide or Keep has just shown.
    if mode() != TaskbarMode::Hidden || RESTORING.load(Ordering::SeqCst) || !state_path().exists() {
        return;
    }
    // Leave the hidden-icons flyout alone: it belongs to the taskbar.
    let fg = class_name(unsafe { GetForegroundWindow() });
    let overflow = matches!(fg.as_str(), "TopLevelWindowForOverflowXamlIsland" | "NotifyIconOverflowWindow");
    let secondary = HIDE_SECONDARY.load(Ordering::SeqCst);
    let primary = primary_tray();
    for h in trays() {
        // The primary stays opaque while its hidden-icons flyout is open.
        if h != primary { clip_secondary(h, secondary); } else { tray_opacity(h, !overflow); }
        let Some(visible) = tray_visibility(h == primary, secondary, overflow) else { continue };
        unsafe {
            if IsWindowVisible(h).as_bool() != visible {
                let _ = ShowWindow(h, if visible { SW_SHOWNA } else { SW_HIDE });
            }
        }
    }
}

/// False with "Dock on every screen" off: the secondary stock taskbars stay.
static HIDE_SECONDARY: AtomicBool = AtomicBool::new(true);
pub static CAPTURE_VISIBLE: AtomicBool = AtomicBool::new(false);

pub fn set_hide_secondary(on: bool) {
    if HIDE_SECONDARY.swap(on, Ordering::SeqCst) != on { keep_hidden(); }
}

/// Puts the taskbar back as the state file recorded it. Safe to call any number of times.
pub fn restore() {
    let _guard = GATE.lock().unwrap_or_else(|e| e.into_inner());
    restore_locked();
}

/// For the panic hook: a panic can come while this thread holds GATE, so wait for it briefly and then
/// restore without it rather than deadlock with the taskbar hidden.
pub fn restore_after_panic() {
    for _ in 0..20 {
        if let Ok(_guard) = GATE.try_lock() {
            return restore_locked();
        }
        std::thread::sleep(std::time::Duration::from_millis(10));
    }
    restore_locked();
}

fn restore_locked() {
    RESTORING.store(true, Ordering::SeqCst);
    // shortcut: restore() runs off the main thread too (hotkey, panic, exit); DestroyWindow then fails
    // harmlessly and the 1x1 host dies with the process.
    remove_appbars();
    // Always shown, record or not: a deleted or damaged record must never leave them hidden.
    for h in trays() {
        tray_opacity(h, false);
        clip_secondary(h, false);
        unsafe {
            let _ = ShowWindow(h, SW_SHOWNA);
        }
    }
    let path = state_path();
    // Not a record we wrote (or none): touch nothing else, keep any file for a person to read.
    if let Ok(Some(state)) = read_record(&path) {
        let state = state as isize;
        let tray = primary_tray();
        // Explorer restarting: keep the record so the next start or --restore can finish the job.
        if tray.is_invalid() {
            return;
        }
        let mut d = abd(tray);
        d.lParam = LPARAM(state);
        unsafe { SHAppBarMessage(ABM_SETSTATE, &mut d) };
        let now = unsafe { SHAppBarMessage(ABM_GETSTATE, &mut abd(HWND::default())) } as isize;
        if now & ABS_AUTOHIDE as isize == state & ABS_AUTOHIDE as isize {
            let _ = std::fs::remove_file(&path);
            crate::autostart::recover_at_sign_in(false);
        }
    }
}

fn monitor_info(mon: HMONITOR) -> (RECT, i32) {
    let (m, _, dpi) = monitor_work(mon);
    (m, dpi)
}

/// Monitor rect, work area and effective DPI.
fn monitor_work(mon: HMONITOR) -> (RECT, RECT, i32) {
    let mut mi = MONITORINFO { cbSize: size_of::<MONITORINFO>() as u32, ..Default::default() };
    let (mut dx, mut dy) = (96, 96);
    unsafe {
        let _ = GetMonitorInfoW(mon, &mut mi);
        let _ = GetDpiForMonitor(mon, MDT_EFFECTIVE_DPI, &mut dx, &mut dy);
    }
    (mi.rcMonitor, mi.rcWork, dx as i32)
}

pub fn reserve_menu(center: POINT, dock_enabled: bool) {
    // Older profiles can still have a top dock. Use one combined host on that edge.
    if dock_enabled && position() == Position::Top && mode() == TaskbarMode::Hidden && RESERVE_ON.load(Ordering::SeqCst) {
        return;
    }
    let mon = unsafe { MonitorFromPoint(center, MONITOR_DEFAULTTONEAREST) };
    reserve(mon, Position::Top, MENU_BAR_DIP);
}

/// Each edge needs a distinct host for Explorer to keep both reservations.
fn reserve(mon: HMONITOR, pos: Position, dip: i32) {
    let (m, _) = monitor_info(mon);
    unsafe {
        let Ok(host) = CreateWindowExW(
            WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE | WS_EX_LAYERED | WS_EX_TRANSPARENT,
            w!("STATIC"),
            None,
            WS_POPUP,
            m.left,
            m.top,
            1,
            1,
            None,
            None,
            None,
            None,
        ) else {
            return;
        };
        let _ = SetLayeredWindowAttributes(host, Default::default(), 0, LWA_ALPHA);
        let _ = ShowWindow(host, SW_SHOWNOACTIVATE);
        let mut d = abd(host);
        SHAppBarMessage(ABM_NEW, &mut d);
        APPBARS.lock().unwrap().push((mon.0 as isize, pos, host.0 as isize));
        resize_band(mon, pos, dip);
    }
}

/// The menu bar's height in DIPs (macOS's 24).
pub const MENU_BAR_DIP: i32 = 24;

/// The menu bar's height in px on a screen at `dpi`.
pub fn menu_bar_px(dpi: i32) -> i32 {
    (MENU_BAR_DIP * dpi + 48) / 96
}

// Explorer reuses its XAML host class for many flyouts. Snap is the monitor-wide
// strip (360 DIP on Windows 11) beginning at our reserved work-area boundary.
fn snap_strip(r: RECT, screen: RECT, work: RECT, dpi: i32) -> bool {
    let height = r.bottom - r.top;
    r.left == screen.left && r.right == screen.right
        && work.top == screen.top + menu_bar_px(dpi) && r.top == work.top
        && (height * 96 - 360 * dpi).abs() <= 96
        && r.bottom < screen.bottom
}

#[test]
fn snap_strip_only_matches_the_offset_drag_indicator() {
    for (x, y, dpi) in [(0, 0, 96), (-1920, -180, 120), (1920, 240, 144)] {
        let screen = RECT { left: x, right: x + 1920, top: y, bottom: y + 1080 };
        let work = RECT { top: y + menu_bar_px(dpi), ..screen };
        let bar = RECT { bottom: work.top + 360 * dpi / 96, ..work };
        assert!(snap_strip(bar, screen, work, dpi));
        assert!(!snap_strip(RECT { top: y, ..bar }, screen, work, dpi));
        assert!(!snap_strip(RECT { left: x + 100, ..bar }, screen, work, dpi));
        assert!(!snap_strip(work, screen, work, dpi));
        assert!(!snap_strip(bar, screen, screen, dpi));
    }
}

pub fn align_snap_strip(hwnd: HWND) {
    if !crate::topbar::always() || !crate::window_events::dragging() { return; }
    let pid = crate::topbar::pid_of(hwnd);
    if pid == 0 || pid != crate::topbar::pid_of(primary_tray()) { return; }
    unsafe {
        let mut r = RECT::default();
        if GetWindowRect(hwnd, &mut r).is_err() { return; }
        let (screen, work, dpi) = monitor_work(MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST));
        if snap_strip(r, screen, work, dpi) {
            let _ = SetWindowPos(hwnd, None, screen.left, screen.top, 0, 0,
                SWP_NOACTIVATE | SWP_NOZORDER | SWP_NOSIZE | SWP_ASYNCWINDOWPOS);
        }
    }
}

/// Puts the menu bar window `hwnd` along the top of the monitor containing `point`, topmost and never
/// activated. Always mode reserves space separately during relayout.
/// Returns the window rect. Call on the main thread.
pub fn place_top(hwnd: HWND, point: POINT) -> RECT {
    unsafe {
        let mon = MonitorFromPoint(point, MONITOR_DEFAULTTONEAREST);
        let (m, dpi) = monitor_info(mon);
        let bar = strip_rect(m, Position::Top, menu_bar_px(dpi));
        let ex = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
        SetWindowLongPtrW(hwnd, GWL_EXSTYLE, ex | (WS_EX_NOACTIVATE.0 | WS_EX_TOOLWINDOW.0) as isize);
        let _ = SetWindowPos(hwnd, Some(HWND_TOPMOST), bar.left, bar.top, bar.right - bar.left, bar.bottom - bar.top, SWP_NOACTIVATE);
        bar
    }
}

/// Windows picks its maximize bounds before we see IsZoomed. Reserve that
/// final edge up front, even while Automatic is drawing floating pills.
pub fn reserve_joined(layout: &str) -> bool {
    connected(layout, true)
}

fn band(joined: bool, floating: i32) -> i32 {
    if joined { 44 } else { floating }
}

fn resize_band(mon: HMONITOR, pos: Position, dip: i32) {
    let hosts = APPBARS.lock().unwrap_or_else(|e| e.into_inner());
    let Some(&(_, _, host)) = hosts.iter().find(|(id, edge, _)| *id == mon.0 as isize && *edge == pos) else { return };
    let (m, dpi) = monitor_info(mon);
    unsafe {
        let mut d = abd(HWND(host as _));
        let reserve = (dip * dpi + 48) / 96;
        d.uEdge = pos.edge();
        d.rc = strip_rect(m, pos, reserve);
        appbar_rect(ABM_QUERYPOS, &mut d);
        // QUERYPOS may move the outer edge (another app bar); keep our thickness from it.
        let q = d.rc;
        d.rc = match pos {
            Position::Bottom => RECT { top: q.bottom - reserve, ..q },
            Position::Top => RECT { bottom: q.top + reserve, ..q },
            Position::Left => RECT { right: q.left + reserve, ..q },
            Position::Right => RECT { left: q.right - reserve, ..q },
        };
        appbar_rect(ABM_SETPOS, &mut d);
    }
}

/// shell32's wire form of an app-bar message (WM_COPYDATA, dwData 0): APPBARDATA with 32-bit handles, the
/// message, and a shared-memory handle (valid in process `pid`) through which Explorer reads and writes `rc`.
#[repr(C)]
struct AppBarWire {
    cb: u32,
    hwnd: u32,
    callback: u32,
    edge: u32,
    rc: RECT,
    lparam: u64,
    msg: u32,
    _pad: u32,
    shared: u64,
    pid: u32,
    _pad2: u32,
}

/// SHAppBarMessage for the messages that carry a rect (QUERYPOS, SETPOS), sent straight to Explorer's tray.
/// SHAppBarMessage itself finds the dock's own tray host first (crate::tray), which is in this process, so
/// shell32 passes a plain pointer instead of shared memory; forwarded to Explorer it cannot be opened, and
/// Explorer ignored every rect from the dock (traced live 2026-12-12: the band never followed the bar).
unsafe fn appbar_rect(msg: u32, d: &mut APPBARDATA) {
    unsafe {
        let tray = primary_tray();
        let mut pid = 0;
        GetWindowThreadProcessId(tray, Some(&mut pid));
        if tray.is_invalid() || pid == 0 {
            return;
        }
        let shared = SHAllocShared(Some(&d.rc as *const RECT as _), size_of::<RECT>() as u32, pid);
        if shared.is_invalid() {
            return;
        }
        let wire = AppBarWire {
            cb: 40,
            hwnd: d.hWnd.0 as u32,
            callback: d.uCallbackMessage,
            edge: d.uEdge,
            rc: d.rc,
            lparam: d.lParam.0 as u64,
            msg,
            _pad: 0,
            shared: shared.0 as u64,
            pid,
            _pad2: 0,
        };
        let cds = windows::Win32::System::DataExchange::COPYDATASTRUCT {
            dwData: 0,
            cbData: size_of::<AppBarWire>() as u32,
            lpData: &wire as *const AppBarWire as _,
        };
        let mut out = 0usize;
        SendMessageTimeoutW(tray, WM_COPYDATA, WPARAM(d.hWnd.0 as usize), LPARAM(&cds as *const _ as isize), SMTO_ABORTIFHUNG, 3000, Some(&mut out));
        let p = SHLockShared(shared, pid);
        if !p.is_null() {
            d.rc = *(p as *const RECT);
            let _ = SHUnlockShared(p);
        }
        let _ = SHFreeShared(shared, pid);
    }
}

/// The work area `work` of monitor `m` lacks the band of `reserve` px along `pos` (or has one of another size).
fn band_missing(pos: Position, m: RECT, work: RECT, reserve: i32) -> bool {
    match pos {
        Position::Bottom => work.bottom != m.bottom - reserve,
        Position::Top => work.top != m.top + reserve,
        Position::Left => work.left != m.left + reserve,
        Position::Right => work.right != m.right - reserve,
    }
}

/// Re-sends the band of `mon` when its work area lacks it. Explorer drops a band now and then while it
/// recalculates the work areas after app bars are removed and added (on two screens one of them ended up
/// unreserved, so maximized windows ran under the dock). Call on the main thread.
/// shortcut: another app bar on the same edge makes the work area differ every check, so the band is re-sent
/// each time (harmless, nothing moves); compare against QUERYPOS if that ever matters.
pub fn heal_band(mon: HMONITOR, joined: bool) {
    let (m, work, dpi) = monitor_work(mon);
    let dock = position();
    let check = |pos, dip: i32| {
        let reserve = (dip * dpi + 48) / 96;
        if band_missing(pos, m, work, reserve) { resize_band(mon, pos, dip); }
    };
    let pinned = crate::topbar::always();
    let reserved = mode() == TaskbarMode::Hidden && RESERVE_ON.load(Ordering::SeqCst);
    if pinned && (dock != Position::Top || !reserved) { check(Position::Top, MENU_BAR_DIP); }
    if reserved {
        check(dock, dock_band(joined, pinned, dock));
    }
}

/// The bar that carries the restore hotkey and the session-end handler. Call once, on the main thread.
/// Without both the taskbar is never hidden (hide_taskbar refuses).
pub fn install_first(hwnd: HWND) -> Result<(), String> {
    unsafe {
        TASKBAR_CREATED.store(RegisterWindowMessageW(w!("TaskbarCreated")), Ordering::SeqCst);
        // The subclass first: session end and Explorer restarts are handled even if the hotkey is taken.
        if !SetWindowSubclass(hwnd, Some(subclass), 1, 0).as_bool() {
            return Err("cannot watch the bar window".into());
        }
        RegisterHotKey(Some(hwnd), HOTKEY, MOD_CONTROL | MOD_ALT | MOD_SHIFT | MOD_NOREPEAT, 'R' as u32)
            .map_err(|e| format!("Ctrl+Alt+Shift+R is taken: {e}"))?;
    }
    SAFETY_NET.store(true, Ordering::SeqCst);
    Ok(())
}

fn dock_band(joined: bool, pinned: bool, pos: Position) -> i32 {
    let menu = if pinned && pos == Position::Top { MENU_BAR_DIP } else { 0 };
    band(joined, RESERVE_DIP.load(Ordering::SeqCst)) + menu
}

/// Puts a bar along the configured edge of the monitor containing `point`. In Hidden mode with "Reserve space" it
/// reserves the band; in Keep mode the bar sits above the stock taskbar. Returns the window rect.
/// Call on the main thread, after remove_appbars() when re-placing.
pub fn place(hwnd: HWND, point: POINT, joined: bool) -> RECT {
    unsafe {
        let mon = MonitorFromPoint(point, MONITOR_DEFAULTTONEAREST);
        let (m, work, dpi) = monitor_work(mon);
        let pinned = crate::topbar::always();
        if mode() == TaskbarMode::Hidden && RESERVE_ON.load(Ordering::SeqCst) {
            reserve(mon, position(), dock_band(joined, pinned, position()));
        }
        let mut area = if mode() == TaskbarMode::Keep { work } else { m };
        if pinned { area.top = area.top.max(m.top + menu_bar_px(dpi)); }
        let bar = strip_rect(area, position(), WINDOW_DIP.load(Ordering::SeqCst) * dpi / 96);
        let ex = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
        SetWindowLongPtrW(hwnd, GWL_EXSTYLE, ex | (WS_EX_NOACTIVATE.0 | WS_EX_TOOLWINDOW.0) as isize);
        // "Visible in captures" (system menu) lets screenshots see the dock; its glass then uses transparency without desktop sampling.
        let _ = SetWindowDisplayAffinity(hwnd, if CAPTURE_VISIBLE.load(Ordering::SeqCst) { WDA_NONE } else { WDA_EXCLUDEFROMCAPTURE });
        let _ = SetWindowPos(
            hwnd,
            Some(HWND_TOPMOST),
            bar.left,
            bar.top,
            bar.right - bar.left,
            bar.bottom - bar.top,
            SWP_NOACTIVATE,
        );
        bar
    }
}

unsafe extern "system" fn subclass(hwnd: HWND, msg: u32, wp: WPARAM, lp: LPARAM, _: usize, _: usize) -> LRESULT {
    match msg {
        WM_HOTKEY if wp.0 as i32 == HOTKEY => {
            restore();
            std::process::exit(0);
        }
        WM_ENDSESSION if wp.0 != 0 => restore(),
        WM_POWERBROADCAST | WM_SETTINGCHANGE => crate::look::DIRTY.store(true, Ordering::Release),
        WM_DISPLAYCHANGE | WM_DPICHANGED => {
            if let Some(f) = ON_DISPLAY.get() {
                f();
            }
        }
        m if m != 0 && m == TASKBAR_CREATED.load(Ordering::SeqCst) => {
            // Off this thread: the message can arrive while this thread waits inside a shell call
            // that holds GATE, and the callback takes GATE.
            if let Some(f) = ON_EXPLORER.get() {
                std::thread::spawn(f);
            }
        }
        _ => {}
    }
    unsafe { DefSubclassProc(hwnd, msg, wp, lp) }
}

pub fn connected(layout: &str, maximized: bool) -> bool {
    match layout {
        "Connected" | "Full width" => true,
        "Floating" => false,
        _ => maximized,
    }
}

/// A transient change in z-order on a background screen must not resize its
/// work area or start the merge animation. Only the opposite of the current
/// layout can be pending. Recheck on each poll until it settles.
#[derive(Default)]
pub struct AutoLayout {
    pending: Option<std::time::Instant>,
}

impl AutoLayout {
    pub fn resolve(&mut self, current: bool, requested: bool, foreground: bool, now: std::time::Instant) -> bool {
        if !foreground && current != requested {
            let since = *self.pending.get_or_insert(now);
            if now.duration_since(since) < std::time::Duration::from_millis(120) {
                return current;
            }
        }
        self.pending = None;
        requested
    }

    pub fn pending(&self) -> bool {
        self.pending.is_some()
    }
}

pub fn foreground_monitor() -> HMONITOR {
    unsafe { MonitorFromWindow(GetForegroundWindow(), windows::Win32::Graphics::Gdi::MONITOR_DEFAULTTONULL) }
}

#[test]
fn background_layout_ignores_a_brief_maximize_or_restore() {
    use std::time::{Duration, Instant};
    let now = Instant::now();
    for current in [false, true] {
        let mut active = AutoLayout::default();
        let mut other = AutoLayout::default();
        assert_eq!(active.resolve(current, !current, true, now), !current);
        assert_eq!(other.resolve(current, !current, false, now), current);
        assert_eq!(other.resolve(current, !current, false, now + Duration::from_millis(60)), current);
        assert_eq!(other.resolve(current, current, false, now + Duration::from_millis(90)), current);
        assert_eq!(other.resolve(current, !current, false, now + Duration::from_millis(200)), current);
        assert_eq!(other.resolve(current, !current, false, now + Duration::from_millis(350)), !current);
    }
}

/// Top to bottom on one monitor. Only the front app may hide the dock,
/// but a maximized or fullscreen backdrop still needs the full-width bar.
fn stack_state(mut windows: impl Iterator<Item = (bool, bool)>) -> (bool, bool) {
    let (zoomed, full) = windows.next().unwrap_or_default();
    if full || zoomed {
        return (zoomed, full);
    }
    (windows.any(|(zoomed, full)| zoomed || full), false)
}

#[test]
fn stack_state_keeps_the_band_under_a_smaller_app() {
    let normal = (false, false);
    let maximized = (true, false);
    let fullscreen = (false, true);
    assert_eq!(stack_state([normal, normal, maximized].into_iter()), maximized);
    assert_eq!(stack_state([normal, fullscreen].into_iter()), maximized);
    assert_eq!(stack_state([fullscreen, normal].into_iter()), fullscreen);
    assert_eq!(stack_state([normal].into_iter()), normal);
    assert_eq!(stack_state(std::iter::empty()), normal);
}

/// Our own settings window is an ordinary app window (it maximizes like any other); our menus and helpers are not.
fn own_window_counts(ex: u32) -> bool {
    ex & WS_EX_APPWINDOW.0 != 0
}

fn visible_app(h: HWND) -> bool {
    use windows::Win32::Graphics::Dwm::{DWMWA_CLOAKED, DwmGetWindowAttribute};
    unsafe {
        if !IsWindowVisible(h).as_bool() || IsIconic(h).as_bool() { return false; }
        let ex = GetWindowLongPtrW(h, GWL_EXSTYLE) as u32;
        if ex & (WS_EX_TOOLWINDOW.0 | WS_EX_NOACTIVATE.0) != 0
            || (GetWindow(h, GW_OWNER).is_ok() && ex & WS_EX_APPWINDOW.0 == 0)
            || is_shell_class(&class_name(h)) { return false; }
        let mut pid = 0;
        GetWindowThreadProcessId(h, Some(&mut pid));
        if pid == GetCurrentProcessId() && !own_window_counts(ex) { return false; }
        let mut cloaked = 0u32;
        let _ = DwmGetWindowAttribute(h, DWMWA_CLOAKED, (&mut cloaked as *mut u32).cast(), 4);
        if cloaked != 0 { return false; }
        true
    }
}

pub fn display_state(point: POINT, windows: &[HWND]) -> (HMONITOR, bool, bool) {
    unsafe {
        let mon = MonitorFromPoint(point, MONITOR_DEFAULTTONEAREST);
        let visible = windows.iter().filter_map(|&h| {
            if MonitorFromWindow(h, MONITOR_DEFAULTTONEAREST) != mon || !visible_app(h) { return None; }
            let zoomed = IsZoomed(h).as_bool();
            Some((zoomed, fullscreen(h, mon, zoomed)))
        });
        let (joined, hidden) = stack_state(visible);
        (mon, joined, hidden)
    }
}

fn fullscreen(fg: HWND, mon: HMONITOR, zoomed: bool) -> bool {
    unsafe {
        let (m, _) = monitor_info(mon);
        let mut r = RECT::default();
        let _ = GetWindowRect(fg, &mut r);
        if !(r.left <= m.left && r.top <= m.top && r.right >= m.right && r.bottom >= m.bottom) {
            return false;
        }
        let style = GetWindowLongPtrW(fg, GWL_STYLE) as u32;
        let caption = style & WS_CAPTION.0 == WS_CAPTION.0;
        let frame = style & WS_THICKFRAME.0 != 0;
        if zoomed {
            return !caption && !frame;
        }
        let d3d = matches!(SHQueryUserNotificationState(), Ok(s) if s == QUNS_RUNNING_D3D_FULL_SCREEN || s == QUNS_PRESENTATION_MODE);
        !caption || (fg == GetForegroundWindow() && d3d)
    }
}

/// Lets clicks fall through the bar window. Done here rather than with tao's set_ignore_cursor_events: tao
/// reapplies all its window flags then, and since we show the bar with ShowWindow it believes the bar is hidden
/// (it hid it again, the bar flickered) and it rewrites the extended style (dropping WS_EX_NOACTIVATE).
pub fn click_through(hwnd: HWND, on: bool) {
    unsafe {
        let ex = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
        let bits = (WS_EX_TRANSPARENT.0 | WS_EX_LAYERED.0) as isize;
        let want = if on { ex | bits } else { ex & !bits };
        // Called every poll tick: writes only on a mismatch, so a failed or overwritten write heals itself.
        if want != ex {
            let _ = SetWindowLongPtrW(hwnd, GWL_EXSTYLE, want);
        }
    }
}

/// Opens a native shell surface: "start" (Win), "quick" (Win+A, Quick Settings), "notifications" (Win+N,
/// calendar and notifications), "tray" (hidden tray icons), "taskmgr". Building our own is out of scope; the shell's still work with
/// the taskbar hidden.
pub fn open(what: &str) {
    use windows::Win32::UI::Input::KeyboardAndMouse::*;
    let chord: &[VIRTUAL_KEY] = match what {
        "start" => &[VK_LWIN],
        "quick" => &[VK_LWIN, VK_A],
        "notifications" => &[VK_LWIN, VK_N],
        // Win+B focuses the (hidden) taskbar's chevron, Enter opens the hidden-icons flyout.
        "tray" => &[VK_LWIN, VK_B],
        // Full path: a bare name could resolve to a same-named exe in the working directory.
        "explorer" => return launch(&format!(r"{}\explorer.exe", std::env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".into()))),
        "taskmgr" => return launch(&format!(r"{}\System32\Taskmgr.exe", std::env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".into()))),
        // Windows' Project flyout (Win+P) without injecting keys.
        "project" => return launch(&format!(r"{}\System32\DisplaySwitch.exe", std::env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".into()))),
        _ => return,
    };
    let key = |vk: VIRTUAL_KEY, up: bool| INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 { ki: KEYBDINPUT { wVk: vk, dwFlags: if up { KEYEVENTF_KEYUP } else { KEYBD_EVENT_FLAGS(0) }, ..Default::default() } },
    };
    let inputs: Vec<INPUT> = chord.iter().map(|&k| key(k, false)).chain(chord.iter().rev().map(|&k| key(k, true))).collect();
    // shortcut: blocked silently (UIPI) while an elevated app is in front; a real build opens these differently.
    let sent = unsafe { SendInput(&inputs, size_of::<INPUT>() as i32) } as usize;
    if sent < inputs.len() {
        // Never leave the Win key down after a partial injection.
        let ups: Vec<INPUT> = chord.iter().rev().map(|&k| key(k, true)).collect();
        unsafe { SendInput(&ups, size_of::<INPUT>() as i32) };
    } else if what == "tray" {
        // The chevron takes focus a moment after Win+B.
        let enter = [key(VK_RETURN, false), key(VK_RETURN, true)];
        std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(300));
            unsafe { SendInput(&enter, size_of::<INPUT>() as i32) };
        });
    }
}

pub fn launch(path: &str) {
    unsafe { ShellExecuteW(None, w!("open"), &HSTRING::from(path), PCWSTR::null(), PCWSTR::null(), SW_SHOWNORMAL) };
}

fn task_action(minimized: bool, foreground: bool, was_front: bool) -> SHOW_WINDOW_CMD {
    if minimized { SW_RESTORE } else if foreground || was_front { SW_MINIMIZE } else { SW_SHOW }
}

fn needs_task_fallback(action: SHOW_WINDOW_CMD, minimized: bool, click: usize, latest: usize) -> bool {
    click == latest && ((action == SW_RESTORE && minimized) || (action == SW_MINIMIZE && !minimized))
}

fn toggle_task_manager(hwnd: isize, action: SHOW_WINDOW_CMD) {
    use std::sync::atomic::AtomicUsize;
    use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED};
    use windows::Win32::UI::Accessibility::*;
    static CLICK: AtomicUsize = AtomicUsize::new(0);
    let click = CLICK.fetch_add(1, Ordering::SeqCst).wrapping_add(1);
    let h = HWND(hwnd as _);
    // Post immediately while the dock still has foreground rights.
    let posted = unsafe {
        if action == SW_SHOW {
            let _ = SetForegroundWindow(h);
            return;
        }
        let posted = ShowWindowAsync(h, action).as_bool();
        if action == SW_RESTORE {
            // Elevated Task Manager rejects the post. Use Windows' task-switch
            // mode to restore this HWND without launching another process.
            if !posted { return SwitchToThisWindow(h, true); }
            let _ = SetForegroundWindow(h);
        }
        posted
    };

    // An elevated window may reject the request or ignore a queued message.
    // Only pay for automation if the requested state hasn't been reached.
    std::thread::spawn(move || unsafe {
        let h = HWND(hwnd as _);
        let pending = || needs_task_fallback(action, IsIconic(h).as_bool(), click, CLICK.load(Ordering::SeqCst))
            && class_name(h) == "TaskManagerWindow";
        if posted { std::thread::sleep(std::time::Duration::from_millis(80)); }
        if !pending() { return; }
        if action == SW_RESTORE { return SwitchToThisWindow(h, true); }
        if CoInitializeEx(None, COINIT_MULTITHREADED).is_ok() {
            let _ = CoCreateInstance::<_, IUIAutomation2>(&CUIAutomation8, None, CLSCTX_INPROC_SERVER)
                // Automatic focus blocks for two seconds against elevated
                // Task Manager. Minimize needs no focus transfer.
                .and_then(|ui| { ui.SetAutoSetFocus(false)?; Ok(ui) })
                .and_then(|ui| ui.ElementFromHandle(h))
                .and_then(|el| el.GetCurrentPatternAs::<IUIAutomationWindowPattern>(UIA_WindowPatternId))
                .and_then(|window| {
                    if !pending() { return Ok(()); }
                    window.SetWindowVisualState(WindowVisualState_Minimized)
                });
            CoUninitialize();
        }
    });
}

/// Minimizes the foreground window, or brings the clicked app's window forward.
pub fn activate(hwnd: isize) {
    let h = HWND(hwnd as _);
    unsafe {
        let minimized = IsIconic(h).as_bool();
        let fg = GetForegroundWindow();
        let foreground = fg == h;
        if class_name(h) == "TaskManagerWindow" {
            let was_front = crate::topbar::was_front_before_dock(h, fg);
            return toggle_task_manager(hwnd, task_action(minimized, foreground, was_front));
        }
        if minimized {
            // Out of its dock icon first (window_fx); async, so a hung app cannot stall the effect.
            crate::window_fx::restore(hwnd, move || {
                let h = HWND(hwnd as _);
                let _ = ShowWindowAsync(h, SW_RESTORE);
                let _ = SetForegroundWindow(h);
            });
            return;
        } else if foreground {
            // Copied off the screen first, so the minimize effect starts from exactly what was shown.
            crate::window_fx::minimize(hwnd);
            return;
        }
        let _ = SetForegroundWindow(h);
    }
}


/// Battery % and whether it is on mains power, from `SYSTEM_POWER_STATUS` fields; None without a battery.
fn battery_from(ac_line: u8, flag: u8, percent: u8) -> Option<(u8, bool)> {
    // BatteryFlag 128 = no system battery, 255 = unknown; percent 255 = unknown.
    if flag == 255 || flag & 128 != 0 || percent == 255 {
        return None;
    }
    Some((percent.min(100), ac_line == 1))
}

pub fn battery() -> Option<(u8, bool)> {
    use windows::Win32::System::Power::{GetSystemPowerStatus, SYSTEM_POWER_STATUS};
    let mut s = SYSTEM_POWER_STATUS::default();
    unsafe { GetSystemPowerStatus(&mut s) }.ok()?;
    battery_from(s.ACLineStatus, s.BatteryFlag, s.BatteryLifePercent)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn task_manager_fallback_skips_completed_and_superseded_clicks() {
        assert!(needs_task_fallback(SW_MINIMIZE, false, 1, 1));
        assert!(needs_task_fallback(SW_RESTORE, true, 1, 1));
        assert!(!needs_task_fallback(SW_MINIMIZE, true, 1, 1));
        assert!(!needs_task_fallback(SW_RESTORE, false, 1, 1));
        assert!(!needs_task_fallback(SW_MINIMIZE, false, 1, 2));
        assert!(!needs_task_fallback(SW_SHOW, false, 1, 1));
    }

    #[test]
    fn task_manager_click_uses_pre_click_focus_only_when_studio_took_it() {
        assert_eq!(task_action(true, false, true), SW_RESTORE);
        assert_eq!(task_action(false, true, false), SW_MINIMIZE);
        assert_eq!(task_action(false, false, true), SW_MINIMIZE);
        assert_eq!(task_action(false, false, false), SW_SHOW);
    }

    #[test]
    fn battery_flags_no_battery_is_none() {
        assert_eq!(battery_from(1, 128, 255), None); // desktop: "no system battery"
        assert_eq!(battery_from(255, 255, 255), None); // status unknown
        assert_eq!(battery_from(0, 2, 255), None); // percent unknown
        assert_eq!(battery_from(1, 8, 64), Some((64, true)));
        assert_eq!(battery_from(0, 1, 80), Some((80, false)));
        assert_eq!(battery_from(0, 0, 120), Some((100, false)));
    }

    #[test]
    fn parse_state_rejects_garbage() {
        assert_eq!(parse_state("garbage"), None);
        assert_eq!(parse_state(""), None);
        assert_eq!(parse_state("-1"), None);
    }
    #[test]
    fn parse_state_accepts_decimal() {
        assert_eq!(parse_state("1"), Some(1));
        assert_eq!(parse_state(" 2
"), Some(2));
    }
    #[test]
    fn read_record_only_absence_is_none() {
        let d = std::env::temp_dir().join(format!("ts-record-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        let p = d.join("taskbar-state.txt");
        assert_eq!(read_record(&p), Ok(None));
        std::fs::write(&p, "1").unwrap();
        assert_eq!(read_record(&p), Ok(Some(1)));
        std::fs::write(&p, [0xffu8, 0xfe]).unwrap();
        assert!(read_record(&p).is_err());
        std::fs::write(&p, "garbage").unwrap();
        assert!(read_record(&p).is_err());
        // A directory in its place cannot be read: that is not "no record".
        let dir = d.join("dir-record");
        std::fs::create_dir_all(&dir).unwrap();
        assert!(read_record(&dir).is_err());
        let _ = std::fs::remove_dir_all(d);
    }
    #[test]
    fn write_state_atomic_roundtrip() {
        let d = std::env::temp_dir().join(format!("ts-state-test-{}", std::process::id()));
        let p = d.join("taskbar-state.txt");
        write_state_at(&p, 3).unwrap();
        assert_eq!(parse_state(&std::fs::read_to_string(&p).unwrap()), Some(3));
        assert!(!p.with_extension("txt.tmp").exists());
        let _ = std::fs::remove_dir_all(d);
    }

    fn r(left: i32, top: i32, right: i32, bottom: i32) -> RECT {
        RECT { left, top, right, bottom }
    }
    #[test]
    fn menu_bar_is_24_dip_on_every_scale() {
        assert_eq!([96, 120, 144, 192].map(menu_bar_px), [24, 30, 36, 48]);
    }
    #[test]
    fn strip_rect_per_position() {
        let m = r(0, 0, 1920, 1080);
        assert_eq!(strip_rect(m, Position::Bottom, 60), r(0, 1020, 1920, 1080));
        assert_eq!(strip_rect(m, Position::Top, 60), r(0, 0, 1920, 60));
        assert_eq!(strip_rect(m, Position::Left, 60), r(0, 0, 60, 1080));
        assert_eq!(strip_rect(m, Position::Right, 60), r(1860, 0, 1920, 1080));
        // Keep mode passes the work area: the strip sits above a 48 px stock taskbar.
        assert_eq!(strip_rect(r(0, 0, 1920, 1032), Position::Bottom, 60), r(0, 972, 1920, 1032));
        assert_eq!(Position::from_setting("Left"), Position::Left);
        assert_eq!(Position::from_setting("Sideways"), Position::Bottom);
    }
    #[test]
    fn strip_heights_grow_with_the_dock() {
        // The extra gap belongs to the work area, not the dock's input window.
        assert_eq!(window_dip(44.0, 4.0), 110);
        assert_eq!(reserve_dip(44.0, 4.0), 52);
        assert_eq!(reserve_dip(66.0, 0.0), 66);
        assert_eq!(reserve_dip(66.0, 4.0), 74);
        // A taller Dock gets more headroom: magnified icons and their name label stay inside the window.
        assert_eq!(window_dip(72.0, 32.0), 72 + 32 + 68);
        assert_eq!(reserve_dip(72.0, 32.0), 72 + 64);
    }
    #[test]
    fn dock_height_follows_the_tile_like_settings_bar_ts() {
        assert_eq!(dock_height(48.0), 56.0);
        assert_eq!(dock_height(56.0), 66.0);
        assert_eq!(dock_height(32.0), 38.0);
        assert_eq!(dock_height(96.0), 112.0);
    }

    #[test]
    fn app_bar_wire_matches_shell32() {
        // As shell32 sent it (traced 2026-12-12): 64 bytes, the message at 40, the shared handle at 48, the pid at 56.
        assert_eq!(size_of::<AppBarWire>(), 64);
        assert_eq!(std::mem::offset_of!(AppBarWire, rc), 16);
        assert_eq!(std::mem::offset_of!(AppBarWire, msg), 40);
        assert_eq!(std::mem::offset_of!(AppBarWire, shared), 48);
        assert_eq!(std::mem::offset_of!(AppBarWire, pid), 56);
    }

    #[test]
    fn band_dropped_by_explorer_is_seen() {
        let m = RECT { left: -1920, top: 0, right: 0, bottom: 1080 };
        let full = m;
        let reserved = RECT { bottom: 1032, ..m };
        assert!(band_missing(Position::Bottom, m, full, 48));
        assert!(!band_missing(Position::Bottom, m, reserved, 48));
        // A stale band of another size (connected 44 vs floating 48) is wrong too.
        assert!(band_missing(Position::Bottom, m, RECT { bottom: 1036, ..m }, 48));
        assert!(!band_missing(Position::Top, m, RECT { top: 48, ..m }, 48));
        assert!(band_missing(Position::Left, m, full, 48));
        assert!(!band_missing(Position::Right, m, RECT { right: -48, ..m }, 48));
    }
}

#[test]
fn automatic_reserves_the_maximized_edge_before_the_window_moves() {
    for floating in [44, 48, 76] {
        let target = band(connected("Automatic", true), floating);
        assert_eq!(band(reserve_joined("Automatic"), floating), target);
        assert_eq!(band(reserve_joined("Floating"), floating), floating);
        assert_eq!(band(reserve_joined("Connected"), floating), 44);
        assert_eq!(band(reserve_joined("Full width"), floating), 44);
    }
}

#[test]
fn layout_modes_follow_each_display() {
    assert!(connected("Automatic", true));
    assert!(!connected("Automatic", false));
    assert!(!connected("Floating", true));
    assert!(connected("Connected", false));
    assert!(connected("Full width", false));
    assert_eq!(band(true, 52), 44);
    assert_eq!(band(false, 52), 52);
}

/// Explorer may move an app window when the monitor work area changes.
pub fn repair_position(hwnd: HWND, expected: RECT) {
    unsafe {
        let mut actual = RECT::default();
        if expected.right > expected.left && GetWindowRect(hwnd, &mut actual).is_ok() && actual != expected {
            let _ = SetWindowPos(hwnd, Some(HWND_TOPMOST), expected.left, expected.top,
                expected.right - expected.left, expected.bottom - expected.top, SWP_NOACTIVATE);
        }
    }
}

#[test]
fn recovery_waits_for_explorer_and_respects_relaunch() {
    assert!(!should_recover(true, false, false));
    assert!(!should_recover(true, true, true));
    assert!(!should_recover(false, true, false));
    assert!(should_recover(true, true, false));
}

fn should_recover(record: bool, explorer: bool, replacement: bool) -> bool {
    record && explorer && !replacement
}

/// A separate, windowless copy waits without polling while the dock is alive.
/// After a crash or exit during Explorer startup, retry for up to one minute.
/// Retain the saved state for the next launch if Explorer never comes back.
pub fn watch_exit(pid: u32) {
    use windows::Win32::System::Threading::{OpenProcess, PROCESS_SYNCHRONIZE, WaitForSingleObject, INFINITE};
    use windows::Win32::Foundation::{CloseHandle, WAIT_OBJECT_0};
    unsafe {
        if let Ok(parent) = OpenProcess(PROCESS_SYNCHRONIZE, false, pid) {
            let result = WaitForSingleObject(parent, INFINITE);
            let _ = CloseHandle(parent);
            if result != WAIT_OBJECT_0 { return; }
        }
    }
    // Genie recovery is independent of Explorer and the taskbar state file.
    if let Some(handle) = crate::instance::recovery_guard() {
        crate::lock::restore_icons();
        crate::window_fx::recover_override();
        crate::levels::recover_dim();
        unsafe { let _ = CloseHandle(handle); }
    } else {
        return;
    }
    let path = state_path();
    for _ in 0..240 {
        if !path.exists() { return; }
        if !primary_tray().is_invalid() {
            let guard = crate::instance::recovery_guard();
            if should_recover(path.exists(), !primary_tray().is_invalid(), guard.is_none()) {
                restore();
            }
            let Some(handle) = guard else { return };
            unsafe { let _ = CloseHandle(handle); }
            if !path.exists() { return; }
        }
        std::thread::sleep(std::time::Duration::from_millis(250));
    }
}

#[test]
fn secondary_tray_stays_hidden_during_primary_flyout() {
    assert_eq!(tray_visibility(false, true, true), Some(false));
    assert_eq!(tray_visibility(true, true, true), None);
    assert_eq!(tray_visibility(false, false, false), Some(true));
    assert_eq!(tray_visibility(true, false, false), Some(false));
}

#[test]
fn secondary_clip_only_touches_our_own_region() {
    assert_eq!(clip_action(true, false, 0), ClipAction::Apply);
    assert_eq!(clip_action(true, true, 1), ClipAction::Keep);
    assert_eq!(clip_action(false, true, 1), ClipAction::Restore);
    assert_eq!(clip_action(false, false, 1), ClipAction::Keep);
    assert_eq!(clip_action(true, false, 2), ClipAction::Keep);
    assert_eq!(clip_action(false, true, 3), ClipAction::Forget);
    assert_eq!(clip_action(true, true, 0), ClipAction::Apply);
}

#[test]
fn opacity_guard_respects_existing_layered_windows_and_releases_only_our_bit() {
    let layered = WS_EX_LAYERED.0 as isize;
    assert_eq!(tray_style(0x88, true, false), Some(0x88 | layered));
    assert_eq!(tray_style(0x88 | layered, true, false), None);
    assert_eq!(tray_style(0x88 | layered, false, false), None);
    assert_eq!(tray_style(0x88 | layered, false, true), Some(0x88));
    assert_eq!(tray_style(0x88, true, true), Some(0x88 | layered));
}

#[test]
fn own_settings_window_counts_but_own_popups_do_not() {
    // Settings: WS_EX_APPWINDOW, a normal app window. Menus and helpers from our process: no.
    assert!(own_window_counts(0x0004_0110));
    assert!(!own_window_counts(0x0000_0100));
}

#[test]
fn tray_alpha_is_effective_only_with_the_alpha_flag() {
    assert!(!tray_transparent(0, 0));
    assert!(!tray_transparent(0, LWA_COLORKEY.0));
    assert!(!tray_transparent(255, LWA_ALPHA.0));
    assert!(tray_transparent(0, LWA_ALPHA.0));
    assert!(tray_transparent(0, LWA_ALPHA.0 | LWA_COLORKEY.0));
}

fn intersects_pill(r: RECT, [x, y, w, h]: [i32; 4]) -> bool {
    w > 0 && h > 0 && r.left < x + w && r.right > x && r.top < y + h && r.bottom > y
}

/// Use visible frame bounds so an invisible resize border does not hide the dock.
pub fn dock_overlap(windows: &[HWND], pills: &[[i32; 4]]) -> bool {
    use windows::Win32::Graphics::Dwm::{DWMWA_EXTENDED_FRAME_BOUNDS, DwmGetWindowAttribute};
    !pills.is_empty() && windows.iter().any(|&h| unsafe {
        if !visible_app(h) { return false; }
        let mut r = RECT::default();
        if DwmGetWindowAttribute(h, DWMWA_EXTENDED_FRAME_BOUNDS, (&mut r as *mut RECT).cast(),
            std::mem::size_of::<RECT>() as u32).is_err() && GetWindowRect(h, &mut r).is_err() {
            return false;
        }
        pills.iter().any(|&p| intersects_pill(r, p))
    })
}

#[test]
fn smart_hide_requires_visible_overlap_on_the_right_display() {
    let r = RECT { left: -800, top: 100, right: -200, bottom: 900 };
    assert!(!intersects_pill(r, [0, 800, 600, 60]));
    assert!(!intersects_pill(r, [-400, 900, 600, 60]));
    assert!(intersects_pill(r, [-400, 899, 600, 60]));
    assert!(!intersects_pill(r, [-200, 800, 600, 60]));
}
