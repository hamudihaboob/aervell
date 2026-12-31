// Desktop widgets: one transparent window per monitor, directly above the desktop icons and below app windows.
// After MacShell's MacWidgets.qml (MIT, (c) 2026 Rickky, github.com/0-ss/MacShell).
use crate::bars::{self, MonitorKey};
use crate::shell;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use windows::core::w;
use windows::Win32::Foundation::{HWND, POINT, RECT};
use windows::Win32::UI::WindowsAndMessaging::{
    FindWindowExW, FindWindowW, SetWindowDisplayAffinity, WDA_EXCLUDEFROMCAPTURE, WDA_NONE, GetWindow, GetWindowLongPtrW, SetWindowLongPtrW, SetWindowPos, ShowWindow, GWL_EXSTYLE,
    GW_HWNDPREV, HWND_NOTOPMOST, HWND_TOP, HWND_TOPMOST, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SW_HIDE, SW_SHOWNOACTIVATE, WS_EX_NOACTIVATE,
    WS_EX_TOOLWINDOW,
};

struct Desk {
    win: WebviewWindow,
    hwnd: isize,
    monitor: Option<MonitorKey>,
    /// Widget bounds (and an open menu) relative to this webview, in CSS pixels.
    rects: Vec<[f64; 4]>,
    glass: Vec<[f64; 4]>,
    editing: bool,
    live: bool,
    /// A maximized or fullscreen app hides this layer: the page stops its motion and the glass takes no frames.
    covered: bool,
}

static DESKS: Mutex<Vec<Desk>> = Mutex::new(Vec::new());
static NEXT: AtomicUsize = AtomicUsize::new(1);
static WALLPAPER: Mutex<String> = Mutex::new(String::new());
/// Requests share the dock capture and never drive a render loop on their own.
static LAST_SAMPLE: Mutex<Option<std::time::Instant>> = Mutex::new(None);
/// Screens with a live wallpaper and no glass yet are sampled this slowly, so a glass widget added there has the
/// live wallpaper from its first frame.
static LAST_IDLE_SAMPLE: Mutex<Option<std::time::Instant>> = Mutex::new(None);
const IDLE_SAMPLE: std::time::Duration = std::time::Duration::from_secs(1);
/// Settings, Widgets, Wallpaper behind glass: Live follows a moving wallpaper, Still keeps one picture of it.
static LIVE: AtomicBool = AtomicBool::new(true);
static MANUAL_FPS: AtomicUsize = AtomicUsize::new(30);
static AUTO_FPS: AtomicBool = AtomicBool::new(false);
static ENGINE_FPS: AtomicUsize = AtomicUsize::new(0);

pub fn configure_fps(store: &crate::settings::Store) {
    let fps = store.get_f64("desk.fps", 1., 60., 30.).round();
    MANUAL_FPS.store(fps as usize, Ordering::Relaxed);
    AUTO_FPS.store(store.get_str("desk.fpsMode", &["Manual", "Auto"], "Manual") == "Auto", Ordering::Relaxed);
}

#[tauri::command]
pub fn desk_engine_fps() -> usize {
    ENGINE_FPS.load(Ordering::Relaxed)
}

fn live_gap() -> Duration {
    let engine = desk_engine_fps();
    let fps = if AUTO_FPS.load(Ordering::Relaxed) && engine > 0 {
        engine
    } else {
        MANUAL_FPS.load(Ordering::Relaxed)
    };
    let fps = if crate::capture::saving() { fps.min(15) } else { fps };
    Duration::from_secs_f64(1. / fps as f64)
}
/// Still: until then the picture is taken again, while a new wallpaper loads and fades in.
static REFRESH_UNTIL: Mutex<Option<Instant>> = Mutex::new(None);
const REFRESH: Duration = Duration::from_secs(8);
static ENGINE: Mutex<Option<std::time::SystemTime>> = Mutex::new(None);
static EDIT_PANEL: AtomicUsize = AtomicUsize::new(0);
static DOWN: AtomicBool = AtomicBool::new(false);

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

pub fn set_live(on: bool) {
    LIVE.store(on, Ordering::Release);
}

/// A still picture stays: taking it again would make the glass jump to another moment of a moving wallpaper.
fn forget_frame(label: &str) {
    if LIVE.load(Ordering::Acquire) { crate::capture::forget_desktop_frame(label); }
}

fn new_window(app: &AppHandle) -> tauri::Result<WebviewWindow> {
    WebviewWindowBuilder::new(app, format!("desk-{}", NEXT.fetch_add(1, Ordering::SeqCst)), WebviewUrl::App("desk.html".into()))
        .title("Widgets")
        .transparent(true)
        .decorations(false)
        .skip_taskbar(true)
        .shadow(false)
        .resizable(false)
        .focused(false)
        .visible(false)
        .build()
}

/// The top-level window that holds the desktop icons (Progman, or a WorkerW on older builds).
pub(crate) fn icons_host() -> HWND {
    unsafe {
        let progman = FindWindowW(w!("Progman"), None).unwrap_or_default();
        if FindWindowExW(Some(progman), None, w!("SHELLDLL_DefView"), None).is_ok_and(|h| !h.is_invalid()) {
            return progman;
        }
        let mut worker = HWND::default();
        while let Ok(h) = FindWindowExW(None, Some(worker), w!("WorkerW"), None) {
            if h.is_invalid() { break; }
            if FindWindowExW(Some(h), None, w!("SHELLDLL_DefView"), None).is_ok_and(|d| !d.is_invalid()) {
                return h;
            }
            worker = h;
        }
        progman
    }
}

/// Whether our layers are the windows directly above the icons host.
fn above_desktop(host: HWND, ours: &[isize]) -> bool {
    let mut h = host;
    for _ in 0..ours.len() {
        h = unsafe { GetWindow(h, GW_HWNDPREV) }.unwrap_or_default();
        if h.is_invalid() || !ours.contains(&(h.0 as isize)) { return false; }
    }
    true
}

/// Puts the layer directly above the desktop icons: behind the window that is above them now, or on top when
/// the desktop itself is in front (Win+D).
fn lower(hwnd: HWND) {
    let host = icons_host();
    if host.is_invalid() { return; }
    let after = unsafe { GetWindow(host, GW_HWNDPREV) }.ok().filter(|h| !h.is_invalid());
    if after == Some(hwnd) { return; }
    unsafe { let _ = SetWindowPos(hwnd, Some(after.unwrap_or(HWND_TOP)), 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE); }
}

/// Edit mode: topmost, so the app that gets the focus back when Control Center closes cannot come over the layer
/// (it did, for a frame after the click, with HWND_TOP).
fn raise(hwnd: HWND) {
    unsafe { let _ = SetWindowPos(hwnd, Some(HWND_TOPMOST), 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE); }
}

fn unraise(hwnd: HWND) {
    unsafe { let _ = SetWindowPos(hwnd, Some(HWND_NOTOPMOST), 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE); }
    lower(hwnd);
}

/// Gives every screen a widget layer. Main thread: at startup and after the screens change.
pub fn sync(app: &AppHandle) -> tauri::Result<()> {
    let (screens, _) = bars::monitors(app)?;
    let live = live_wallpapers();
    // Build before taking DESKS: building pumps messages, and a page may call desk_rects on this thread.
    let missing = screens.len().saturating_sub(lock(&DESKS).len());
    let mut built = Vec::with_capacity(missing);
    for _ in 0..missing {
        let win = new_window(app)?;
        let hwnd = win.hwnd()?.0 as isize;
        built.push(Desk { win, hwnd, monitor: None, rects: Vec::new(), glass: Vec::new(), editing: false, live: false, covered: false });
    }
    let mut desks = lock(&DESKS);
    desks.extend(built);
    for d in desks.iter_mut() {
        if d.monitor.as_ref().is_some_and(|k| !screens.iter().any(|s| s.device == k.device)) {
            d.monitor = None;
            d.editing = false;
            unsafe { let _ = ShowWindow(HWND(d.hwnd as _), SW_HIDE); }
        }
    }
    let mut placed = Vec::new();
    for key in &screens {
        let found = desks.iter().position(|d| d.monitor.as_ref().is_some_and(|k| k.device == key.device))
            .or_else(|| desks.iter().position(|d| d.monitor.is_none()));
        let Some(i) = found else { continue };
        let d = &mut desks[i];
        d.live = live_on(key.rect, &live);
        d.monitor = Some(key.clone());
        placed.push((d.hwnd, key.rect, d.win.clone(), key.device.clone()));
    }
    // Never hold DESKS across window-manager calls or emits (see topbar.rs).
    drop(desks);
    for (h, r, win, device) in placed {
        let hwnd = HWND(h as _);
        unsafe {
            let ex = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
            SetWindowLongPtrW(hwnd, GWL_EXSTYLE, ex | (WS_EX_NOACTIVATE.0 | WS_EX_TOOLWINDOW.0) as isize);
            // Hidden from capture like the bars, so the snapshot under the widgets shows the desktop. When bars
            // show in captures, desktop sampling is off and the glass keeps the wallpaper file.
            let _ = SetWindowDisplayAffinity(hwnd, if shell::CAPTURE_VISIBLE.load(Ordering::SeqCst) { WDA_NONE } else { WDA_EXCLUDEFROMCAPTURE });
            // The layer covers its screen, which Windows takes for a full-screen app: it then turned Do not
            // disturb on by itself. The desktop carries the same mark.
            let _ = windows::Win32::UI::WindowsAndMessaging::SetPropW(hwnd, w!("NonRudeHWND"), Some(windows::Win32::Foundation::HANDLE(1 as _)));
            let _ = SetWindowPos(hwnd, None, r.left, r.top, r.right - r.left, r.bottom - r.top, SWP_NOACTIVATE);
            let _ = ShowWindow(hwnd, SW_SHOWNOACTIVATE);
        }
        let editing = desk_editing(win.clone());
        if editing { raise(hwnd); } else { unraise(hwnd); }
        let _ = win.emit_to(win.label(), "desk:monitor", device);
    }
    publish_edit(app);
    Ok(())
}

/// This layer's monitor, which names its saved widgets.
#[tauri::command]
pub fn desk_monitor(window: WebviewWindow) -> Option<String> {
    lock(&DESKS).iter().find(|d| d.win.label() == window.label())?.monitor.as_ref().map(|k| k.device.clone())
}

/// Answers whether the layer is covered now: a page that loads later missed the event.
#[tauri::command]
pub fn desk_rects(window: WebviewWindow, rects: Vec<[f64; 4]>, glass: Vec<[f64; 4]>) -> bool {
    let mut desks = lock(&DESKS);
    let Some(d) = desks.iter_mut().find(|d| d.win.label() == window.label()) else { return false };
    if d.glass.is_empty() != glass.is_empty() { forget_frame(window.label()); }
    d.glass = glass;
    d.rects = rects;
    d.covered
}

/// Typing in a widget (Notes, Reminders): the layer takes the keyboard while `on`, then goes back to never
/// activating and to its place just above the desktop icons.
#[tauri::command]
pub fn desk_focus(window: WebviewWindow, on: bool) {
    use windows::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, SetForegroundWindow};
    static BEFORE: AtomicUsize = AtomicUsize::new(0);
    let Ok(h) = window.hwnd() else { return };
    let hwnd = HWND(h.0);
    unsafe {
        let ex = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
        let ex = if on { ex & !(WS_EX_NOACTIVATE.0 as isize) } else { ex | WS_EX_NOACTIVATE.0 as isize };
        SetWindowLongPtrW(hwnd, GWL_EXSTYLE, ex);
        let front = GetForegroundWindow();
        if on {
            if front != hwnd { BEFORE.store(front.0 as usize, Ordering::Relaxed); }
            // Not window.set_focus(): tao skips a window it did not show itself, and this one is shown with ShowWindow.
            let _ = SetForegroundWindow(hwnd);
            let _ = AsRef::<tauri::Webview>::as_ref(&window).set_focus();
        } else if front == hwnd {
            // Done with Enter or Escape: the app that had the keyboard gets it back.
            let _ = SetForegroundWindow(HWND(BEFORE.load(Ordering::Relaxed) as _));
        }
    }
    if !on && !desk_editing(window) { lower(hwnd); }
}

#[tauri::command]
pub fn desk_editing(window: WebviewWindow) -> bool {
    lock(&DESKS).iter().any(|d| d.win.label() == window.label() && d.editing)
}

fn contains_click(r: RECT, p: POINT) -> bool {
    (r.left..r.right).contains(&p.x) && (r.top..r.bottom).contains(&p.y)
}

// Send the same selection to every desk, including on repeated opens. A missed
// event must never leave the native layer raised with no way to show Done.
fn publish_edit(app: &AppHandle) {
    let active = lock(&DESKS).iter().find(|d| d.editing).map(|d| d.win.label().to_owned());
    let _ = app.emit("desk:edit", active);
}

pub fn over_edit_widget(p: POINT) -> bool {
    lock(&DESKS).iter().any(|d| d.editing && d.monitor.as_ref().is_some_and(|m|
        over(p, m.rect, m.dpi, &d.rects)))
}

/// Keep the active Control Center above its desktop handles.
#[tauri::command]
pub fn desk_edit(app: AppHandle, window: WebviewWindow, on: bool) -> Result<(), String> {
    let panel = window.label() == "panel";
    let source = window.hwnd().map_err(|e| e.to_string())?;
    let device = if panel && on { crate::topbar::widget_display().map(|d| d.0) } else { None };
    let mut point = POINT::default();
    if on {
        let mut r = RECT::default();
        unsafe { windows::Win32::UI::WindowsAndMessaging::GetWindowRect(source, &mut r) }
            .map_err(|e| e.to_string())?;
        point = POINT { x: r.left + (r.right - r.left) / 2, y: r.top + (r.bottom - r.top) / 2 };
    }
    let mut desks = lock(&DESKS);
    let target = desks.iter().find(|d| on && d.monitor.as_ref().is_some_and(|m|
        device.as_ref().map_or_else(|| contains_click(m.rect, point), |id| id == &m.device))).map(|d| d.hwnd);
    if on && target.is_none() { return Err("Widget display unavailable".into()); }
    let mut changed = Vec::new();
    for d in desks.iter_mut() {
        let selected = Some(d.hwnd) == target;
        if (!selected && !d.editing) || (!on && !panel && d.win.label() != window.label()) { continue; }
        d.editing = selected;
        if !selected { forget_frame(d.win.label()); }
        changed.push((d.hwnd, selected));
    }
    drop(desks);
    EDIT_PANEL.store(if on && panel { source.0 as usize } else { 0 }, Ordering::Release);
    for (h, selected) in changed {
        let hwnd = HWND(h as _);
        shell::click_through(hwnd, true);
        if selected && panel {
            unsafe { let _ = SetWindowPos(hwnd, Some(source), 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE); }
        } else if selected { raise(hwnd) } else { unraise(hwnd) }
    }
    publish_edit(&app);
    Ok(())
}

/// From the poller every tick: lets clicks through except over a widget, and keeps the layer above the
/// desktop when the desktop comes to the front.
pub fn hover(app: &AppHandle, p: Option<POINT>) {
    let mut editing = false;
    let desks: Vec<(isize, bool)> = lock(&DESKS).iter().filter_map(|d| {
        let key = d.monitor.as_ref()?;
        editing |= d.editing;
        let hit = p.is_some_and(|p| over(p, key.rect, key.dpi, &d.rects));
        Some((d.hwnd, hit))
    }).collect();
    for &(h, hit) in &desks {
        // Only widgets (and in edit mode the gallery and controls) take the pointer: the rest stays the desktop's.
        shell::click_through(HWND(h as _), !hit);
    }
    if desks.is_empty() { return; }
    follow_cover();
    request_snapshots();
    if editing {
        use windows::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_LBUTTON, VK_RBUTTON};
        use windows::Win32::UI::WindowsAndMessaging::{GetAncestor, WindowFromPoint, GA_ROOT, GW_OWNER};
        let down = unsafe { GetAsyncKeyState(VK_LBUTTON.0 as i32) < 0 || GetAsyncKeyState(VK_RBUTTON.0 as i32) < 0 };
        let was_down = DOWN.swap(down, Ordering::Relaxed);
        if down && !was_down {
            if let Some(pt) = p {
                // A dialog a layer opened (its picture picker) counts as that layer.
                let hit = unsafe { GetAncestor(WindowFromPoint(pt), GA_ROOT) };
                let hit = unsafe { GetWindow(hit, GW_OWNER) }.ok().filter(|o| desks.iter().any(|d| d.0 == o.0 as isize)).unwrap_or(hit);
                let panel = EDIT_PANEL.load(Ordering::Acquire);
                let mut desks = lock(&DESKS);
                if (panel == 0 || hit.0 as usize != panel) && !desks.iter().any(|d| d.editing && d.hwnd == hit.0 as isize) {
                    if let Some(d) = desks.iter_mut().find(|d| d.editing) {
                        d.editing = false;
                        forget_frame(d.win.label());
                        let h = d.hwnd;
                        drop(desks);
                        unraise(HWND(h as _));
                        publish_edit(app);
                        if panel != 0 { let _ = app.emit_to("panel", "panel:close", ()); }
                    }
                }
            }
        }
        return;
    }
    let ours: Vec<isize> = desks.iter().map(|d| d.0).collect();
    let host = icons_host();
    if !host.is_invalid() && !above_desktop(host, &ours) {
        for &h in &ours { lower(HWND(h as _)); }
    }
}

/// Tells each page when an app starts or stops hiding it.
fn follow_cover() {
    let mut changed = Vec::new();
    for d in lock(&DESKS).iter_mut() {
        let Some(m) = &d.monitor else { continue };
        let covered = !d.editing && crate::topbar::hides_desktop(&m.device);
        if std::mem::replace(&mut d.covered, covered) != covered { changed.push((d.win.clone(), covered)); }
    }
    for (win, covered) in changed { let _ = win.emit_to(win.label(), "desk:covered", covered); }
}

/// The parts of `screen` (in its own physical pixels) that no window covers, each window grown by the 32 CSS px
/// that the blur and window shadows reach. Empty when the pieces grow past MAX_PIECES (a cluttered screen).
fn uncovered(screen: RECT, dpi: u32, windows: &[RECT]) -> Vec<RECT> {
    const MAX_PIECES: usize = 256;
    let pad = (32. * f64::from(dpi) / 96.) as i32;
    let mut pieces = vec![RECT { left: 0, top: 0, right: screen.right - screen.left, bottom: screen.bottom - screen.top }];
    for w in windows {
        let c = RECT { left: w.left - screen.left - pad, top: w.top - screen.top - pad,
            right: w.right - screen.left + pad, bottom: w.bottom - screen.top + pad };
        let mut next = Vec::with_capacity(pieces.len());
        for p in pieces {
            if c.left >= p.right || c.right <= p.left || c.top >= p.bottom || c.bottom <= p.top { next.push(p); continue; }
            // Above, below, then left and right of the window within the band it shares with the piece.
            if c.top > p.top { next.push(RECT { bottom: c.top, ..p }); }
            if c.bottom < p.bottom { next.push(RECT { top: c.bottom, ..p }); }
            let (top, bottom) = (c.top.max(p.top), c.bottom.min(p.bottom));
            if c.left > p.left { next.push(RECT { left: p.left, right: c.left, top, bottom }); }
            if c.right < p.right { next.push(RECT { left: c.right, right: p.right, top, bottom }); }
        }
        if next.len() > MAX_PIECES { return Vec::new(); }
        pieces = next;
    }
    pieces
}

#[test]
fn uncovered_leaves_out_windows_and_their_margin() {
    let screen = RECT { left: 100, top: 0, right: 1100, bottom: 500 };
    // A window in the middle (screen coordinates), at 96 dpi so the margin is 32 px.
    let parts = uncovered(screen, 96, &[RECT { left: 500, top: 200, right: 700, bottom: 300 }]);
    let area: i64 = parts.iter().map(|r| i64::from(r.right - r.left) * i64::from(r.bottom - r.top)).sum();
    assert_eq!(area, 1000 * 500 - 264 * 164);
    let inside = |x: i32, y: i32| parts.iter().any(|r| x >= r.left && x < r.right && y >= r.top && y < r.bottom);
    assert!(!inside(450, 250) && !inside(368, 168) && inside(367, 250) && inside(10, 10));
    assert!(uncovered(screen, 96, &[]).len() == 1);
}

fn app_bounds(h: HWND) -> Option<RECT> {
    use windows::Win32::Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_CLOAKED};
    use windows::Win32::UI::WindowsAndMessaging::{GetWindowRect, IsIconic, IsWindowVisible};
    unsafe {
        let mut r = RECT::default();
        if !IsWindowVisible(h).as_bool() || IsIconic(h).as_bool()
            || GetWindowRect(h, &mut r).is_err() || r.left >= r.right || r.top >= r.bottom
            || shell::is_shell_class(&shell::class_name(h)) { return None; }
        let ex = GetWindowLongPtrW(h, GWL_EXSTYLE);
        if ex & WS_EX_TOOLWINDOW.0 as isize != 0 && crate::topbar::pid_of(h) == std::process::id() {
            return None;
        }
        let mut cloaked = 0u32;
        let _ = DwmGetWindowAttribute(h, DWMWA_CLOAKED, (&mut cloaked as *mut u32).cast(), 4);
        (cloaked == 0).then_some(r)
    }
}

// DWM can still display the retiring surface after its HWND disappears.
// Cancel queued requests and reject a frame already being read back.
static LAST_TRANSITION: Mutex<Option<Instant>> = Mutex::new(None);

/// The same for changes that sweep across the screen: a window dragged, resized or minimized.
static LAST_SWEEP: Mutex<Option<Instant>> = Mutex::new(None);
const RETIRE: Duration = Duration::from_millis(600);

pub fn pause_wallpaper(sweep: bool) {
    *lock(&LAST_TRANSITION) = Some(Instant::now());
    if sweep { *lock(&LAST_SWEEP) = Some(Instant::now()); }
    lock(&crate::capture::SNAPS).clear();
}

/// Live only: the open windows at the last look, and where one has just gone or moved from.
#[derive(Default)]
struct Retiring {
    open: Vec<(isize, RECT)>,
    held: Vec<(Instant, RECT)>,
}

static RETIRING: Mutex<Retiring> = Mutex::new(Retiring { open: Vec::new(), held: Vec::new() });

impl Retiring {
    /// Everything to leave out now: the open windows, and for a while the places windows just left. Pausing the
    /// whole glass instead stopped it for 600 ms at every window any app showed or hid, seen or not.
    fn look(&mut self, open: Vec<(isize, RECT)>, now: Instant) -> Vec<RECT> {
        self.held.retain(|(t, _)| !settled(Some(*t), now));
        self.held.extend(self.open.iter().filter(|w| !open.contains(w)).map(|w| (now, w.1)));
        self.open = open;
        self.open.iter().map(|w| w.1).chain(self.held.iter().map(|h| h.1)).collect()
    }
}

#[test]
fn a_closed_window_holds_back_only_its_own_place_for_a_while() {
    let (a, b) = (RECT { left: 0, top: 0, right: 9, bottom: 9 }, RECT { left: 50, top: 0, right: 59, bottom: 9 });
    let (mut r, t) = (Retiring::default(), Instant::now());
    assert_eq!(r.look(vec![(1, a), (2, b)], t), [a, b]);
    assert_eq!(r.look(vec![(2, b)], t), [b, a]);
    assert_eq!(r.look(vec![(2, b)], t + RETIRE), [b]);
}

fn settled(last: Option<Instant>, now: Instant) -> bool {
    last.is_none_or(|t| now.saturating_duration_since(t) >= RETIRE)
}

pub fn wallpaper_ready() -> bool {
    let last = if LIVE.load(Ordering::Acquire) { &LAST_SWEEP } else { &LAST_TRANSITION };
    !crate::window_events::dragging() && settled(*lock(last), Instant::now())
}

/// Whether a frame taken at `t` is still good once read back: no window came or went meanwhile.
pub fn wallpaper_valid(t: Instant) -> bool {
    wallpaper_ready() && lock(&LAST_TRANSITION).is_none_or(|last| last < t)
}

/// Whether `regions` (which never overlap) hold all of `r`.
fn open(r: &RECT, regions: &[RECT]) -> bool {
    let area = |l: i32, t: i32, r: i32, b: i32| i64::from((r - l).max(0)) * i64::from((b - t).max(0));
    regions.iter().map(|q| area(q.left.max(r.left), q.top.max(r.top), q.right.min(r.right), q.bottom.min(r.bottom))).sum::<i64>()
        == area(r.left, r.top, r.right, r.bottom)
}

#[test]
fn glass_is_open_only_when_no_window_reaches_it() {
    let screen = RECT { left: 0, top: 0, right: 1000, bottom: 500 };
    let parts = uncovered(screen, 96, &[RECT { left: 500, top: 200, right: 700, bottom: 300 }]);
    assert!(open(&RECT { left: 20, top: 20, right: 900, bottom: 160 }, &parts));
    assert!(!open(&RECT { left: 400, top: 180, right: 480, bottom: 220 }, &parts));
}

/// Keep the last unobstructed image while an app crosses any part of the glass.
fn request_snapshots() {
    let live = LIVE.load(Ordering::Acquire);
    // Live: every poll, so a window that moved is left out in time. The capture itself sets the frame rate.
    let mut last = lock(&LAST_SAMPLE);
    if !live && last.is_some_and(|t| t.elapsed() < Duration::from_millis(150)) { return; }
    *last = Some(Instant::now());
    drop(last);
    let mut wanted = Vec::new();
    if !shell::CAPTURE_VISIBLE.load(Ordering::Acquire) && wallpaper_ready() {
        let idle = {
            let mut t = lock(&LAST_IDLE_SAMPLE);
            let due = t.is_none_or(|t| t.elapsed() >= IDLE_SAMPLE);
            if due { *t = Some(Instant::now()); }
            due
        };
        let refresh = lock(&REFRESH_UNTIL).is_some_and(|t| Instant::now() < t);
        let candidates: Vec<_> = lock(&DESKS).iter().filter(|d| d.live && !d.covered)
            .filter_map(|d| {
                let m = d.monitor.clone()?;
                let k = f64::from(m.dpi) / 96.;
                let glass: Vec<RECT> = d.glass.iter().map(|g| RECT { left: (g[0] * k) as i32, top: (g[1] * k) as i32,
                    right: ((g[0] + g[2]) * k) as i32, bottom: ((g[1] + g[3]) * k) as i32 }).collect();
                let label = d.win.label().to_string();
                let (w, h) = ((m.rect.right - m.rect.left) as u32, (m.rect.bottom - m.rect.top) as u32);
                // Still: only glass with no picture under it yet.
                let missing: Vec<RECT> = if live || refresh { Vec::new() } else {
                    glass.iter().filter(|r| !crate::capture::desktop_frame_covers(&label, r, w, h)).copied().collect()
                };
                let due = if live { idle || !glass.is_empty() } else {
                    refresh || !missing.is_empty() || !crate::capture::has_desktop_frame(&label)
                };
                due.then_some((label, m, glass, missing))
            }).collect();
        if !candidates.is_empty() {
            let host = icons_host();
            let windows: Vec<_> = crate::icons::z_order().into_iter()
                .take_while(|&h| h != host).filter_map(|h| Some((h.0 as isize, app_bounds(h)?))).collect();
            let windows = if live { lock(&RETIRING).look(windows, Instant::now()) } else { windows.into_iter().map(|w| w.1).collect() };
            for (label, m, glass, missing) in candidates {
                // Every part of the screen no app window covers: a widget dragged or a menu opened anywhere on the
                // open desktop lands on captured pixels. Capturing only around the glass left the rest uncaptured,
                // and widgets and menus moved there showed flat boxes.
                let regions = uncovered(m.rect, m.dpi, &windows);
                if regions.is_empty() { continue; }
                // Glass that windows hide needs no frames: Live falls back to the slow idle pace, and Still waits
                // until the piece it lacks is open, so the other widgets keep their picture meanwhile.
                let seen = glass.iter().any(|r| regions.iter().any(|q| q.left < r.right && r.left < q.right && q.top < r.bottom && r.top < q.bottom));
                let every = (live && seen).then(live_gap);
                if live && !seen && !idle { continue; }
                if !missing.is_empty() && !missing.iter().any(|r| open(r, &regions)) { continue; }
                wanted.push(crate::capture::WallpaperRequest { label, every, screen: m.rect, regions });
            }
        }
    }
    *lock(&crate::capture::SNAPS) = wanted;
}

fn over(p: POINT, monitor: RECT, dpi: u32, rects: &[[f64; 4]]) -> bool {
    let factor = 96. / f64::from(dpi.max(1));
    let x = f64::from(p.x - monitor.left) * factor;
    let y = f64::from(p.y - monitor.top) * factor;
    rects.iter().any(|&[left, top, w, h]| x >= left && x < left + w && y >= top && y < top + h)
}

/// Every few ticks: tells the layers when the wallpaper changed, so the glass reloads it.
pub fn watch_wallpaper(app: &AppHandle) {
    let live = live_wallpapers();
    for d in lock(&DESKS).iter_mut() {
        d.live = d.monitor.as_ref().is_some_and(|m| live_on(m.rect, &live));
    }
    let now = wallpaper_key(&live);
    let mut last = lock(&WALLPAPER);
    let changed = *last != now;
    let first = last.is_empty();
    if changed { *last = now; }
    drop(last);
    // Wallpaper Engine keeps its window when its wallpaper changes, but saves the choice.
    let previous_fps = desk_engine_fps();
    let picked = update_engine(!live.is_empty());
    if previous_fps != desk_engine_fps() {
        let _ = app.emit_to("settings", "desk:engine-fps", desk_engine_fps());
    }
    if (changed || picked) && !LIVE.load(Ordering::Acquire) {
        for d in lock(&DESKS).iter() { crate::capture::forget_desktop_frame(d.win.label()); }
        *lock(&REFRESH_UNTIL) = Some(Instant::now() + REFRESH);
    }
    if changed && !first { let _ = app.emit("desk:wallpaper", ()); }
}

fn engine_fps(bytes: &[u8], user: &str) -> Option<usize> {
    let config: serde_json::Value = serde_json::from_slice(bytes).ok()?;
    let (_, profile) = config.as_object()?.iter().find(|(name, _)| name.eq_ignore_ascii_case(user))?;
    let fps = profile.pointer("/general/user/fps")?.as_u64()?;
    (1..=1000).contains(&fps).then_some(fps as usize)
}

/// Reuse the wallpaper watcher. Read the profile only after a save or when Auto needs a value.
fn update_engine(active: bool) -> bool {
    static CONFIG: Mutex<Option<std::path::PathBuf>> = Mutex::new(None);
    let mut config = lock(&CONFIG);
    if !active {
        *config = None;
    } else if config.is_none() {
        let hwnd = HWND(ENGINE_WINDOW.load(Ordering::Acquire) as _);
        *config = std::path::Path::new(&crate::icons::exe_of(hwnd)).parent().map(|d| d.join("config.json")).filter(|p| p.exists());
    }
    let stamp = config.as_ref().and_then(|p| std::fs::metadata(p).ok()?.modified().ok());
    let changed = std::mem::replace(&mut *lock(&ENGINE), stamp) != stamp;
    static READING_FPS: AtomicBool = AtomicBool::new(false);
    let enabled = stamp.is_some() && AUTO_FPS.load(Ordering::Relaxed) && LIVE.load(Ordering::Acquire);
    let was_enabled = READING_FPS.swap(enabled, Ordering::Relaxed);
    if !enabled {
        ENGINE_FPS.store(0, Ordering::Relaxed);
    } else if changed || !was_enabled {
        let fps = config.as_ref().and_then(|p| {
            let Ok(bytes) = std::fs::read(p) else {
                READING_FPS.store(false, Ordering::Relaxed);
                return None;
            };
            engine_fps(&bytes, &std::env::var("USERNAME").ok()?)
        });
        ENGINE_FPS.store(fps.unwrap_or(0), Ordering::Relaxed);
    }
    changed
}

static ENGINE_WINDOW: AtomicUsize = AtomicUsize::new(0);

// Wallpaper Engine renders in children of Explorer's desktop host. Its clone
// can be on a different display, while another screen still uses a photo.
fn live_wallpapers() -> Vec<RECT> {
    engine_windows().into_iter().map(|(_, r)| r).collect()
}

fn engine_windows() -> Vec<(HWND, RECT)> {
    use windows::Win32::Foundation::LPARAM;
    use windows::Win32::UI::WindowsAndMessaging::{EnumChildWindows, GetWindowRect, IsWindowVisible};
    unsafe extern "system" fn child(h: HWND, out: LPARAM) -> windows::core::BOOL {
        let mut r = RECT::default();
        if shell::class_name(h).starts_with("WPE")
            && unsafe { IsWindowVisible(h) }.as_bool()
            && unsafe { GetWindowRect(h, &mut r) }.is_ok()
        {
            ENGINE_WINDOW.store(h.0 as usize, Ordering::Release);
            unsafe { &mut *(out.0 as *mut Vec<(HWND, RECT)>) }.push((h, r));
        }
        true.into()
    }
    let mut rects = Vec::<(HWND, RECT)>::new();
    unsafe {
        let host = FindWindowW(w!("Progman"), None).unwrap_or_default();
        if !host.is_invalid() {
            let _ = EnumChildWindows(Some(host), Some(child), LPARAM(&mut rects as *mut _ as isize));
        }
        let mut worker = HWND::default();
        while let Ok(h) = FindWindowExW(None, Some(worker), w!("WorkerW"), None) {
            if h.is_invalid() { break; }
            worker = h;
            let _ = EnumChildWindows(Some(h), Some(child), LPARAM(&mut rects as *mut _ as isize));
        }
    }
    rects
}

/// Only mirror the dedicated wallpaper host, never Progman or the desktop icons.
pub(crate) fn engine_host(screen: RECT) -> Option<(HWND, RECT)> {
    use windows::Win32::UI::WindowsAndMessaging::{GetParent, GetWindowRect};
    let (child, _) = engine_windows().into_iter().find(|(_, r)| live_on(screen, &[*r]))?;
    unsafe {
        let host = GetParent(child).ok()?;
        if shell::class_name(host) != "WorkerW" || FindWindowExW(Some(host), None, w!("SHELLDLL_DefView"), None).is_ok() {
            return None;
        }
        let mut r = RECT::default();
        GetWindowRect(host, &mut r).ok()?;
        (screen.left >= r.left && screen.top >= r.top && screen.right <= r.right && screen.bottom <= r.bottom)
            .then_some((host, r))
    }
}

pub fn has_live_wallpaper(screen: RECT) -> bool {
    lock(&DESKS).iter().any(|d| d.live && d.monitor.as_ref().is_some_and(|m| m.rect == screen))
}

fn live_on(screen: RECT, live: &[RECT]) -> bool {
    let center = POINT { x: (screen.left + screen.right) / 2, y: (screen.top + screen.bottom) / 2 };
    live.iter().any(|&r| contains_click(r, center))
}

fn wallpaper_key(live: &[RECT]) -> String {
    use windows::Win32::System::Registry::{RegGetValueW, HKEY_CURRENT_USER, RRF_RT_REG_SZ};
    let mut buf = [0u16; 520];
    let mut len = (buf.len() * 2) as u32;
    let ok = unsafe {
        RegGetValueW(HKEY_CURRENT_USER, w!("Control Panel\\Desktop"), w!("WallPaper"), RRF_RT_REG_SZ, None,
            Some(buf.as_mut_ptr().cast()), Some(&mut len))
    }.is_ok();
    let path = if ok { String::from_utf16_lossy(&buf[..(len as usize / 2).saturating_sub(1)]) } else { String::new() };
    // The transcoded copy keeps its name when the picture changes: add its write time.
    let stamp = std::fs::metadata(format!("{}\\Microsoft\\Windows\\Themes\\TranscodedWallpaper", std::env::var("APPDATA").unwrap_or_default()))
        .and_then(|m| m.modified()).map(|t| format!("{t:?}")).unwrap_or_default();
    format!("{path}|{stamp}|{live:?}")
}

/// This monitor's wallpaper: fit name length (u8), the fit ("fill", "fit", "stretch", "tile", "center",
/// "span x y w h": this screen's place in the whole desktop, measured in screens),
/// then the picture file's bytes (none for a plain colour).
#[tauri::command]
pub async fn desk_wallpaper(window: WebviewWindow) -> Result<tauri::ipc::Response, String> {
    let rect = lock(&DESKS).iter().find(|d| d.win.label() == window.label()).and_then(|d| d.monitor.as_ref().map(|k| k.rect));
    if let Some(r) = rect.filter(|r| live_on(*r, &live_wallpapers())) {
        // Taken from the wallpaper's own window, so app windows in front do not matter. Empty: the glass transmits
        // the live surface underneath.
        let frame = tauri::async_runtime::spawn_blocking(move || crate::lock::engine_frame(r)).await.map_err(|e| e.to_string())?;
        return Ok(tauri::ipc::Response::new(frame.unwrap_or_else(|| vec![0u8])));
    }
    wallpaper_of(rect)
}

/// Where screen `r` lies in the whole desktop `all`, in units of that screen.
fn span(r: RECT, all: RECT) -> String {
    let (w, h) = ((r.right - r.left) as f64, (r.bottom - r.top) as f64);
    format!("span {} {} {} {}", (r.left - all.left) as f64 / w, (r.top - all.top) as f64 / h, (all.right - all.left) as f64 / w, (all.bottom - all.top) as f64 / h)
}

/// The picture Windows shows on the screen at `rect` (the first screen's when None), packed as above.
pub(crate) fn wallpaper_of(rect: Option<RECT>) -> Result<tauri::ipc::Response, String> {
    use windows::core::PCWSTR;
    use windows::Win32::System::Com::{CoCreateInstance, CoTaskMemFree, CLSCTX_ALL};
    use windows::Win32::UI::Shell::{DesktopWallpaper, IDesktopWallpaper};
    let _com = crate::icons::ComApartment::enter();
    let (path, fit) = unsafe {
        let wp: IDesktopWallpaper = CoCreateInstance(&DesktopWallpaper, None, CLSCTX_ALL).map_err(|e| e.to_string())?;
        let (mut path, mut own, mut all) = (String::new(), None, None::<RECT>);
        for i in 0..wp.GetMonitorDevicePathCount().map_err(|e| e.to_string())? {
            let Ok(id) = wp.GetMonitorDevicePathAt(i) else { continue };
            let here = wp.GetMonitorRECT(PCWSTR(id.0)).ok();
            if let Some(r) = here {
                all = Some(all.map_or(r, |a| RECT { left: a.left.min(r.left), top: a.top.min(r.top), right: a.right.max(r.right), bottom: a.bottom.max(r.bottom) }));
            }
            if path.is_empty() && (rect.is_none() || here == rect) {
                own = here;
                path = wp.GetWallpaper(PCWSTR(id.0)).map(|p| { let s = p.to_string().unwrap_or_default(); CoTaskMemFree(Some(p.0 as _)); s }).unwrap_or_default();
            }
            CoTaskMemFree(Some(id.0 as _));
        }
        let fit = match wp.GetPosition().map(|p| p.0).unwrap_or(4) { 0 => "center", 1 => "tile", 2 => "stretch", 3 => "fit", 5 => "span", _ => "fill" };
        let fit = match (fit, own, all) { ("span", Some(r), Some(a)) => span(r, a), _ => fit.to_string() };
        (path, fit)
    };
    let bytes = if path.is_empty() { Vec::new() } else { std::fs::read(&path).unwrap_or_default() };
    let mut out = Vec::with_capacity(1 + fit.len() + bytes.len());
    out.push(fit.len() as u8);
    out.extend_from_slice(fit.as_bytes());
    out.extend_from_slice(&bytes);
    Ok(tauri::ipc::Response::new(out))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn span_names_the_screens_place_in_the_desktop() {
        let all = RECT { left: -1920, top: 0, right: 1920, bottom: 1080 };
        assert_eq!(span(RECT { left: -1920, top: 0, right: 0, bottom: 1080 }, all), "span 0 0 2 1");
        assert_eq!(span(RECT { left: 0, top: 0, right: 1920, bottom: 1080 }, all), "span 1 0 2 1");
    }

    #[test]
    #[ignore = "requires Wallpaper Engine running on the desktop"]
    fn running_engine_frame_limit() {
        assert!(!live_wallpapers().is_empty());
        AUTO_FPS.store(true, Ordering::Relaxed);
        update_engine(true);
        let fps = ENGINE_FPS.load(Ordering::Relaxed);
        assert!(fps > 0);
        assert_eq!(live_gap(), Duration::from_secs_f64(1. / fps as f64));
        println!("Detected {fps} FPS, sampling interval {:?}", live_gap());
    }

    #[test]
    fn engine_uses_only_the_current_profiles_saved_rate() {
        let config = br#"{"Other":{"general":{"user":{"fps":60}}},"Me":{"general":{"user":{"fps":24}}}}"#;
        assert_eq!(engine_fps(config, "me"), Some(24));
        assert_eq!(engine_fps(config, "missing"), None);
        assert_eq!(engine_fps(b"{", "Me"), None);
        assert_eq!(engine_fps(br#"{"Me":{"general":{"user":{"fps":0}}}}"#, "Me"), None);
    }

    #[test]
    fn closing_windows_hold_the_last_clean_wallpaper_through_composition() {
        let start = Instant::now();
        assert!(settled(None, start));
        assert!(!settled(Some(start), start + Duration::from_millis(450)));
        let next = start + Duration::from_millis(400);
        assert!(!settled(Some(next), start + Duration::from_millis(650)));
        assert!(settled(Some(next), next + Duration::from_millis(600)));
    }

    #[test]
    fn wallpaper_engine_only_replaces_the_photo_on_covered_displays() {
        let main = RECT { left: 0, top: 0, right: 1920, bottom: 1080 };
        let clone = RECT { left: -1920, top: 0, right: 0, bottom: 1080 };
        assert!(!live_on(main, &[]));
        assert!(!live_on(clone, &[main]));
        assert!(live_on(clone, &[main, clone]));
        assert!(live_on(main, &[RECT { left: -1920, ..main }]));
    }

    #[test]
    fn gallery_click_belongs_to_one_screen_at_the_seam() {
        let left = RECT { left: -1920, top: -80, right: 0, bottom: 1000 };
        let right = RECT { left: 0, top: 0, right: 2560, bottom: 1440 };
        for x in [-1, 0] {
            let p = POINT { x, y: 120 };
            assert_eq!(contains_click(left, p), x < 0);
            assert_eq!(contains_click(right, p), x >= 0);
        }
    }

    #[test]
    fn only_a_widget_takes_the_pointer() {
        let monitor = RECT { left: 1920, top: 0, right: 3840, bottom: 1080 };
        let rects = [[21., 56., 185., 185.]];
        assert!(over(POINT { x: 1920 + 30, y: 60 }, monitor, 96, &rects));
        assert!(!over(POINT { x: 1920 + 300, y: 60 }, monitor, 96, &rects));
        // 150 % scale: a CSS px is 1.5 physical px.
        assert!(over(POINT { x: 1920 + 300, y: 120 }, monitor, 144, &rects));
    }
}
