// Throwaway spike: a glass bar on every monitor. See README.md.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod airpods;
mod apps;
mod autostart;
mod bars;
mod sysinfo;
mod settings;
mod desktop_tools;
mod desk;
mod desk_data;
mod dock_actions;
mod downloads;
mod jumps;
mod bin_target;
mod capture;
mod icons;
mod instance;
mod island;
mod shelf;
mod snap;
mod beat;
mod keys;
mod look;
mod media;
mod menu;
mod notes;
mod panels;
mod pickers;
mod shell;
mod system;
mod toggles;
mod topbar;
mod tray;
mod levels;
mod lock;
mod volume;
mod window_events;
mod window_fx;
mod words;

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{LazyLock, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Listener, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use windows::Win32::Foundation::{HWND, POINT};
use windows::Win32::UI::WindowsAndMessaging::{GetCursorPos, IsWindowVisible, SW_HIDE, SW_SHOWNOACTIVATE, ShowWindow};

/// Per bar window: screen rectangles (physical px: x, y, w, h) where it takes the mouse; elsewhere clicks pass through.
static HIT: LazyLock<Mutex<HashMap<String, Vec<[i32; 4]>>>> = LazyLock::new(Default::default);

/// Per bar window: its pills' screen rectangles as drawn (physical px), without the hit area's headroom.
/// The system menu sits off them as the panels do. Kept while the dock peeks away.
static PILLS: LazyLock<Mutex<HashMap<String, Vec<[i32; 4]>>>> = LazyLock::new(Default::default);

/// The page reports where it takes the mouse and its pills (`pills`, absent while peeked away), in CSS
/// px relative to the window.
#[tauri::command]
fn set_hit(rects: Vec<[f64; 4]>, pills: Option<Vec<[f64; 4]>>, window: WebviewWindow) {
    let pos = window.outer_position().unwrap_or_default();
    let s = window.scale_factor().unwrap_or(1.0);
    let screen = |l: &[[f64; 4]]| -> Vec<[i32; 4]> {
        l.iter().map(|r| [pos.x + (r[0] * s) as i32, pos.y + (r[1] * s) as i32, (r[2] * s) as i32, (r[3] * s) as i32]).collect()
    };
    if let Some(p) = pills {
        PILLS.lock().unwrap_or_else(|e| e.into_inner()).insert(window.label().to_string(), screen(&p));
    }
    HIT.lock().unwrap().insert(window.label().to_string(), screen(&rects));
}

#[tauri::command]
fn apps() -> Vec<icons::App> {
    icons::apps()
}

/// Off the UI thread: Windows Search warms up every app's icon at startup, from a cold disk after a PC start.
#[tauri::command(async)]
fn icon(path: String) -> tauri::ipc::Response {
    tauri::ipc::Response::new(icons::icon(&path))
}

#[tauri::command]
fn launch(path: String) {
    shell::launch(&path)
}

/// The notices of the work we use (scripts/licences.mjs), in the person's text editor.
#[tauri::command]
fn open_licences() -> Result<(), String> {
    let file = std::env::temp_dir().join("Aervell open source licences.txt");
    std::fs::write(&file, include_str!("../licences.txt")).map_err(|e| e.to_string())?;
    shell::launch(&file.to_string_lossy());
    Ok(())
}

#[tauri::command]
fn activate(hwnd: isize) {
    shell::activate(hwnd)
}

#[tauri::command]
fn open(what: String) {
    shell::open(&what)
}

#[tauri::command]
fn battery() -> Option<(u8, bool)> {
    shell::battery()
}

/// The process's AppUserModelID: Windows groups and names our windows by it.
const AUMID: &str = "TaskbarStudio.GlassSpike";

/// The page asks for the settings window. Async: a window built inside a sync command deadlocks on Windows.
#[tauri::command]
async fn open_settings(app: AppHandle, route: Option<String>) -> Result<(), String> {
    show_settings_on_main(&app, route)
}

/// The dock logo behaves like a taskbar button: minimise when in front, restore or focus otherwise.
#[tauri::command]
async fn toggle_settings(app: AppHandle) -> Result<(), String> {
    match app.get_webview_window("settings") {
        Some(w) if !w.is_visible().unwrap_or(true) => show_settings_on_main(&app, None),
        // A click on the dock makes the bar the foreground window first, so "in front" means settings
        // lost focus moments ago (to that click) rather than being the foreground window now.
        Some(w) if !w.is_minimized().unwrap_or(false)
            && SETTINGS_BLUR.lock().unwrap_or_else(|e| e.into_inner()).is_some_and(|t| t.elapsed().as_millis() < 500) =>
        {
            minimize_settings(w)
        }
        Some(w) => { shell::activate(w.hwnd().map_err(|e| e.to_string())?.0 as isize); Ok(()) }
        None => show_settings_on_main(&app, None),
    }
}

#[tauri::command]
fn minimize_settings(window: WebviewWindow) -> Result<(), String> {
    if window.label() != "settings" {
        return Err("Expected the Settings window".into());
    }
    window_fx::minimize(window.hwnd().map_err(|e| e.to_string())?.0 as isize);
    Ok(())
}

/// When the settings window last lost focus.
static SETTINGS_BLUR: Mutex<Option<std::time::Instant>> = Mutex::new(None);

/// Opens (or focuses) the settings window at a hash route such as "general/menu".
/// From any other thread: show_settings runs on the UI thread only, so its lock is never held by a
/// worker waiting on the UI thread (a forwarded --settings racing the tray's Open deadlocked).
fn show_settings_on_main(app: &AppHandle, route: Option<String>) -> Result<(), String> {
    let handle = app.clone();
    app.run_on_main_thread(move || {
        let _ = show_settings(&handle, route);
    })
    .map_err(|e| e.to_string())
}

fn show_settings(app: &AppHandle, route: Option<String>) -> Result<(), String> {
    // Lookup and creation under one lock: two quick right-clicks must not race to build two windows.
    static OPENING: Mutex<()> = Mutex::new(());
    let _guard = OPENING.lock().unwrap_or_else(|e| e.into_inner());
    let url = format!("settings.html#/{}", route.unwrap_or_default());
    if let Some(w) = app.get_webview_window("settings") {
        let _ = w.eval(format!("location.hash = {:?}", url.trim_start_matches("settings.html")));
        if w.is_visible().unwrap_or(false) && w.is_minimized().unwrap_or(false) {
            let hwnd = w.hwnd().map_err(|e| e.to_string())?.0 as isize;
            window_fx::restore(hwnd, move || {
                let _ = w.unminimize();
                let _ = w.set_focus();
            });
            return Ok(());
        }
        let _ = w.show();
        let _ = w.unminimize();
        let _ = app.emit("studio:open", settings_handle(&w));
        return w.set_focus().map_err(|e| e.to_string());
    }
    WebviewWindowBuilder::new(app, "settings", WebviewUrl::App(url.into()))
        .title("Aervell settings")
        .inner_size(800.0, 700.0)
        .min_inner_size(560.0, 480.0)
        .decorations(false)
        .shadow(true)
        // Settings paints the page opaque. Only the sidebar exposes the system backdrop.
        .transparent(true)
        .effects(
            tauri::window::EffectsBuilder::new()
                .effect(tauri::window::Effect::Acrylic)
                .build(),
        )
        .build()
        .map(|w| {
            // Let close release the Settings webview. The tray and dock can create it again.
            // The dock lights the Aervell logo while this window is shown. Our own windows never reach
            // the dock list (the window hook skips this process), so tell the bars directly.
            let handle = app.clone();
            w.on_window_event(move |e| {
                match e {
                    tauri::WindowEvent::Focused(false) => {
                        *SETTINGS_BLUR.lock().unwrap_or_else(|e| e.into_inner()) = Some(std::time::Instant::now());
                    }
                    tauri::WindowEvent::Destroyed => { look::cancel_look_preview(handle.clone()); let _ = handle.emit("studio:open", 0isize); }
                    _ => {}
                }
            });
            let _ = app.emit("studio:open", settings_handle(&w));
        })
        .map_err(|e| e.to_string())
}

// Studio is excluded from normal app enumeration. Give its dedicated dock tile
// the real window handle so Genie can find it on each monitor, even minimized.
fn settings_handle(w: &WebviewWindow) -> isize {
    w.hwnd().map_or(0, |h| h.0 as isize)
}

#[tauri::command]
fn settings_open(app: AppHandle) -> isize {
    app.get_webview_window("settings")
        .filter(|w| w.is_visible().unwrap_or(false))
        .as_ref().map_or(0, settings_handle)
}

/// The system menu's app search (empty `q`: every app), rescanned at most every 30 s. Async: the scan takes
/// most of a second and must not hold the main thread.
#[tauri::command]
async fn start_apps(q: String) -> Vec<apps::AppEntry> {
    static CACHE: Mutex<Option<(std::time::Instant, Vec<apps::AppEntry>)>> = Mutex::new(None);
    let mut c = CACHE.lock().unwrap_or_else(|e| e.into_inner());
    if c.as_ref().is_none_or(|(t, _)| t.elapsed() > Duration::from_secs(30)) {
        *c = Some((std::time::Instant::now(), apps::all_apps()));
    }
    let list = &c.as_ref().expect("just filled").1;
    apps::filter_apps(list, &q).into_iter().take(60).cloned().collect()
}

static MENU_BLUR: Mutex<Option<std::time::Instant>> = Mutex::new(None);
/// The menu is open (popped, not folding away): its window can still be visible while it folds.
static MENU_OPEN: AtomicBool = AtomicBool::new(false);

/// Asks the menu page to fold away; it hides its window at the end of the fold (as the panels do).
fn close_menu(w: &WebviewWindow) -> tauri::Result<()> {
    MENU_OPEN.store(false, Ordering::SeqCst);
    w.emit("menu:close", ())
}

/// Where the menu pops from (CSS px inside its window) and the dock's edge.
#[derive(Clone, serde::Serialize)]
struct MenuPop {
    ox: f64,
    oy: f64,
    pos: String,
}

/// The system menu: the start button and the Win key / Alt+Space (`search` focuses its search box).
/// Async: a sync command runs on the main thread, where building a webview deadlocks.
#[tauri::command]
async fn toggle_menu(app: AppHandle, search: bool) -> Result<(), String> {
    menu_on_main(&app, search)
}

fn menu_on_main(app: &AppHandle, search: bool) -> Result<(), String> {
    let handle = app.clone();
    app.run_on_main_thread(move || {
        let _ = show_menu(&handle, search);
    })
    .map_err(|e| e.to_string())
}

fn show_menu(app: &AppHandle, search: bool) -> tauri::Result<()> {
    let w = match app.get_webview_window("menu") {
        Some(w) => w,
        None => build_menu(app)?,
    };
    if MENU_OPEN.load(Ordering::SeqCst) && w.is_visible()? {
        return if search { w.emit("menu:open", search) } else { close_menu(&w) };
    }
    // The click on the start button that closed the menu (by taking focus) must not reopen it.
    if !search && MENU_BLUR.lock().unwrap_or_else(|e| e.into_inner()).is_some_and(|t| t.elapsed().as_millis() < 400) {
        return Ok(());
    }
    // The page is in its folded pose while hidden, so the first frame shown is empty; then it pops.
    let pop = place_menu(app, &w)?;
    MENU_OPEN.store(true, Ordering::SeqCst);
    w.emit("menu:pop", pop)?;
    w.show()?;
    w.set_focus()?;
    w.emit("menu:open", search)
}

/// Built hidden at startup: a menu window created on the first Win press lost focus to the previous window
/// while its web view was starting, and hid again at once.
/// Windows Search's glass (MacShell layout): an 8 px card around a 48 px bar, then results up to 452 px (src/menu/menu.css), 656 wide.
/// The transparent window has MENU_MARGIN of room around it for the shadow (CSS px, MARGIN in src/menu/Menu.tsx).
const MENU_MARGIN: f64 = 24.0;
const MENU_SIZE: (f64, f64) = (656.0, 528.0);
/// The bar's centre below the card's top: Windows Search opens from there.
const MENU_BAR_CENTRE: f64 = 32.0;

fn build_menu(app: &AppHandle) -> tauri::Result<WebviewWindow> {
    let w = WebviewWindowBuilder::new(app, "menu", WebviewUrl::App("menu.html".into()))
        .title("Windows Search")
        .inner_size(MENU_SIZE.0 + 2.0 * MENU_MARGIN, MENU_SIZE.1 + 2.0 * MENU_MARGIN)
        .resizable(false)
        .decorations(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .transparent(true)
        .shadow(false)
        .visible(false)
        .build()?;
    // Hidden from capture, so the dock's capture sees the desktop behind it for the glass (as panels.rs).
    if let Ok(hwnd) = w.hwnd() {
        use windows::Win32::UI::WindowsAndMessaging::{SetWindowDisplayAffinity, WDA_EXCLUDEFROMCAPTURE, WDA_NONE};
        let visible = shell::CAPTURE_VISIBLE.load(Ordering::SeqCst);
        let _ = unsafe { SetWindowDisplayAffinity(hwnd, if visible { WDA_NONE } else { WDA_EXCLUDEFROMCAPTURE }) };
    }
    let handle = app.clone();
    w.on_window_event(move |e| {
        if let tauri::WindowEvent::Focused(false) = e {
            *MENU_BLUR.lock().unwrap_or_else(|e| e.into_inner()) = Some(std::time::Instant::now());
            let mut rider = capture::RIDER.lock().unwrap_or_else(|e| e.into_inner());
            if rider.as_ref().is_some_and(|(l, _)| l == "menu") {
                *rider = None;
            }
            drop(rider);
            if let Some(w) = handle.get_webview_window("menu") {
                let _ = close_menu(&w);
            }
        }
    });
    Ok(w)
}

/// Windows Search sits centred on the primary dock's screen, its bar 40 % of the way down (MacShell), kept on the screen.
/// Returns where it opens from: the bar's centre.
fn place_menu(app: &AppHandle, w: &WebviewWindow) -> tauri::Result<MenuPop> {
    let pos = "Top".to_string();
    let monitor = match app.get_webview_window("bar") {
        Some(bar) => bar.current_monitor()?,
        None => w.primary_monitor()?,
    };
    let ms = w.outer_size()?;
    let (mw, mh) = (ms.width as i32, ms.height as i32);
    let Some(m) = monitor else { return Ok(MenuPop { ox: f64::from(mw) / 2.0, oy: MENU_MARGIN + MENU_BAR_CENTRE, pos }) };
    let s = m.scale_factor();
    let (mp, msz) = (m.position(), m.size());
    let x = mp.x + (msz.width as i32 - mw) / 2;
    let y = (mp.y + (f64::from(msz.height) * 0.4 - (MENU_MARGIN + MENU_BAR_CENTRE) * s).round() as i32).min(mp.y + msz.height as i32 - mh);
    w.set_position(tauri::PhysicalPosition::new(x, y))?;
    // The dock's capture on this screen reads the desktop behind the menu for its glass.
    *capture::RIDER.lock().unwrap_or_else(|e| e.into_inner()) =
        Some(("menu".into(), windows::Win32::Foundation::RECT { left: x, top: y, right: x + mw, bottom: y + mh }));
    Ok(MenuPop { ox: f64::from(mw) / s / 2.0, oy: MENU_MARGIN + MENU_BAR_CENTRE, pos })
}

#[derive(serde::Serialize)]
struct SystemState {
    wifi: Option<bool>,
    bluetooth: Option<bool>,
    ethernet: bool,
}

/// The menu's radio and Ethernet toggles. Async: the WinRT radio calls block.
#[tauri::command]
async fn system_state() -> SystemState {
    SystemState { wifi: system::radio_state("wifi"), bluetooth: system::radio_state("bluetooth"), ethernet: system::ethernet_up() }
}

#[tauri::command]
async fn set_radio(kind: String, on: bool) -> Result<(), String> {
    system::set_radio(&kind, on)
}

/// Lock, sleep, restart, shutdown; the menu confirms restart and shutdown first.
#[tauri::command]
async fn power(what: String) -> Result<(), String> {
    system::power(&what)
}

/// This dock's screen (HMONITOR), matched against each app's `monitor` ("Apps on dock").
#[tauri::command]
fn bar_monitor(window: WebviewWindow) -> isize {
    use windows::Win32::Graphics::Gdi::{MONITOR_DEFAULTTONEAREST, MonitorFromWindow};
    window.hwnd().map_or(0, |h| unsafe { MonitorFromWindow(h, MONITOR_DEFAULTTONEAREST).0 as isize })
}

/// Mouse wheel over a running app's icon. Async: Core Audio calls must not hold the main thread.
#[tauri::command]
async fn app_volume(app: AppHandle, hwnd: isize, up: bool) -> Result<Option<f32>, String> {
    let step = app.state::<settings::Store>().get_f64("widgets.volumeStep", 1.0, 20.0, 5.0) as u32;
    volume::app_volume(hwnd, step, up)
}

#[tauri::command]
fn dock_connected(window: WebviewWindow) -> bool {
    bars::all().iter().any(|b| b.win.label() == window.label() && b.connected.load(Ordering::SeqCst))
}

fn bar_layout(_store: &settings::Store) -> String {
    // shortcut: connected bar off for now, restore the stored choice when it returns:
    // store.get_str("general.barStyle", &["Automatic", "Floating", "Connected", "Full width"], "Automatic")
    "Floating".into()
}

/// Sizes, reserves and shows or hides every bar from the stored settings. Call on the main thread.
fn relayout(app: &AppHandle) {
    let store = app.state::<settings::Store>();
    let height = shell::dock_height(store.get_f64("dock.size", 32.0, 96.0, 56.0)); // matches barStyle in settings-bar.ts
    let edge = store.get_f64("general.edge", 0.0, 32.0, 4.0);
    // A dock that peeks away or shows only on the desktop floats: reserving space for it would leave a gap.
    let always = store.get_str("general.visibility", &["Always", "Smart hide", "Peek", "Only on desktop"], "Always") == "Always";
    let reserve = always && store.get_str("general.windows", &["Reserve space", "Float over"], "Reserve space") == "Reserve space";
    let captures = store.get_bool("menu.captures", false);
    shell::CAPTURE_VISIBLE.store(captures, Ordering::SeqCst);
    // Start and the shared panel can already exist when Privacy changes.
    for label in ["menu", "panel"] {
        if let Some(hwnd) = app.get_webview_window(label).and_then(|w| w.hwnd().ok()) {
            use windows::Win32::UI::WindowsAndMessaging::{SetWindowDisplayAffinity, WDA_EXCLUDEFROMCAPTURE, WDA_NONE};
            let _ = unsafe { SetWindowDisplayAffinity(hwnd, if captures { WDA_NONE } else { WDA_EXCLUDEFROMCAPTURE }) };
        }
    }
    island::hide_from_capture();
    let every = store.get_bool("general.everyScreen", true);
    let glass_all = store.get_bool("general.glassEveryScreen", true);
    let reserve_joined = shell::reserve_joined(&bar_layout(&store));
    shell::set_layout(height, edge, reserve);
    shell::set_hide_secondary(every);
    shell::set_position(shell::Position::from_setting(&store.get_str("general.position", &["Bottom", "Top", "Left", "Right"], "Bottom")));
    shell::remove_appbars();
    for bar in bars::all() {
        // Retired bars (their screen is gone) stay hidden.
        let Some(center) = bar.center() else { continue };
        let primary = bar.primary.load(Ordering::SeqCst);
        let on = primary || every;
        if topbar::always() { shell::reserve_menu(center, on); }
        bar.enabled.store(on, Ordering::SeqCst);
        let hwnd = HWND(bar.hwnd as _);
        if on {
            *bar.strip.lock().unwrap_or_else(|e| e.into_inner()) = shell::place(hwnd, center, reserve_joined);
        } else {
            unsafe {
                let _ = ShowWindow(hwnd, SW_HIDE);
            }
        }
        // The page draws a plain pill itself from the same setting (App.tsx).
        bar.glass_off.store((!primary && !glass_all) || captures, Ordering::SeqCst);
    }
}

/// Re-places the bars on the main thread (the app-bar host windows must live there).
fn relayout_soon(app: &AppHandle) {
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || relayout(&handle));
}

/// Applies the stored taskbar mode; a refusal leaves the taskbar as it is and says why.
fn apply_mode(app: &AppHandle) {
    if let Err(e) = shell::apply_taskbar_mode(stored_mode(app)) {
        report(app, &format!("The Windows taskbar was not hidden: {e}"));
    }
}

/// Problems the user should know about: the tray tooltip and errors.log beside the settings.
fn report(app: &AppHandle, msg: &str) {
    eprintln!("{msg}");
    if let Some(dir) = settings::path().parent() {
        use std::io::Write;
        let _ = std::fs::create_dir_all(dir);
        if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(dir.join("errors.log")) {
            let _ = writeln!(f, "{msg}");
        }
    }
    *PROBLEM.lock().unwrap_or_else(|e| e.into_inner()) = Some(msg.to_owned());
    if let Some(tray) = app.tray_by_id("studio") {
        let _ = tray.set_tooltip(Some(format!("Aervell
{msg}")));
    }
}

/// The logo at the size Windows draws beside the clock. The default icon is 256 px, and Windows shrinks it with jagged edges.
fn small_icon() -> tauri::image::Image<'static> {
    use windows::Win32::UI::WindowsAndMessaging::{GetSystemMetrics, SM_CXSMICON};
    let want = unsafe { GetSystemMetrics(SM_CXSMICON) } as u32;
    let sizes = [
        tauri::include_image!("./icons/small/16.png"),
        tauri::include_image!("./icons/small/20.png"),
        tauri::include_image!("./icons/small/24.png"),
        tauri::include_image!("./icons/small/32.png"),
        tauri::include_image!("./icons/small/40.png"),
        tauri::include_image!("./icons/small/48.png"),
    ];
    sizes.iter().find(|i| i.width() >= want).unwrap_or(&sizes[5]).clone()
}

/// The last problem reported, for the tray tooltip (it may be built after the report).
static PROBLEM: Mutex<Option<String>> = Mutex::new(None);

/// The stock taskbar is always hidden while the dock runs, and restored on exit (strip-down, 2026-12-08).
fn stored_mode(_app: &AppHandle) -> shell::TaskbarMode {
    shell::TaskbarMode::Hidden
}

/// Acts on the settings the backend owns. Previews (slider drags) are ignored: only commits relayout.
fn on_setting(app: &AppHandle, c: settings::Changed) {
    if c.preview {
        return;
    }
    match c.id.as_str() {
        "dock.genie" => window_fx::set_enabled(c.value.as_bool().unwrap_or(false)),
        "general.barVisibility" | "general.barBackground" => {
            if topbar::configure(&app.state::<settings::Store>()) { relayout_soon(app); }
        }
        // Off this thread first: it can be inside the page's own command, where a new WebView hangs.
        "island.on" => {
            let app = app.clone();
            std::thread::spawn(move || {
                let main = app.clone();
                let _ = app.run_on_main_thread(move || if let Err(e) = island::sync(&main) {
                    report(&main, &format!("Could not change the island: {e}"));
                });
            });
        }
        "desk.wallpaper" => desk::set_live(c.value.as_str() != Some("Still")),
        "desk.fps" | "desk.fpsMode" => desk::configure_fps(&app.state::<settings::Store>()),
        "general.barStyle" => window_events::LAYOUT_DIRTY.store(true, Ordering::Release),
        "general.position" | "general.windows" | "general.everyScreen" | "general.glassEveryScreen" | "general.edge" | "dock.size"
        | "general.visibility" | "menu.captures" => relayout_soon(app),
        id if keys::IDS.contains(&id) => keys::set(id, &c.value),
        _ => {}
    }
}

/// Buttons in settings that act on Windows.
#[tauri::command]
fn system_action(what: String) -> Result<(), String> {
    match what.as_str() {
        "storage" => {
            if let Some(dir) = settings::path().parent() {
                let _ = std::fs::create_dir_all(dir);
                shell::launch(&dir.to_string_lossy());
            }
            Ok(())
        }
        _ => Err(format!("unknown action {what}")),
    }
}

/// Polls the cursor (click-through outside the pills), fullscreen apps per monitor, and the hidden taskbar.
fn poll_thread(app: AppHandle) {
    std::thread::spawn(move || {
        let mut selector = snap::Selector::default();
        let mut desktop_drag = dock_actions::DesktopDrag::default();
        let mut overlap_was = HashMap::<String, bool>::new();
        let mut inside_was: HashMap<String, bool> = HashMap::new();
        let mut layouts = HashMap::<String, shell::AutoLayout>::new();
        for n in 0u64.. {
            std::thread::sleep(Duration::from_millis(30));
            if look::DIRTY.swap(false, Ordering::Acquire) || n % 90 == 0 { look::refresh(&app); }
            let mut p = POINT::default();
            let cursor = unsafe { GetCursorPos(&mut p) }.is_ok();
            selector.tick(&app, cursor.then_some(p));
            if cursor {
                if let Some(active) = desktop_drag.poll(p) {
                    let _ = app.emit("desktop:drag", active);
                }
            }
            let check_layout = window_events::LAYOUT_DIRTY.swap(false, Ordering::Acquire) || n % 8 == 0
                || layouts.values().any(shell::AutoLayout::pending);
            let foreground = check_layout.then(shell::foreground_monitor);
            let windows = if check_layout { icons::z_order() } else { Vec::new() };
            let smart = check_layout && app.state::<settings::Store>().get_str("general.visibility", &["Smart hide"], "") == "Smart hide";
            // Read each tick: screens come and go (bars.rs).
            for bar in bars::all() {
                if cursor {
                    let inside = HIT
                        .lock()
                        .unwrap()
                        .get(bar.win.label())
                        .is_some_and(|rs| rs.iter().any(|r| p.x >= r[0] && p.y >= r[1] && p.x < r[0] + r[2] && p.y < r[1] + r[3]));
                    shell::click_through(HWND(bar.hwnd as _), !inside);
                    if inside_was.insert(bar.win.label().to_owned(), inside) != Some(inside) && !inside {
                        let _ = bar.win.emit_to(bar.win.label(), "glass:leave", ());
                    }
                }

                if check_layout {
                    let hwnd = HWND(bar.hwnd as _);
                    let enabled = bar.enabled.load(Ordering::SeqCst);
                    let Some(center) = bar.center().filter(|_| enabled) else {
                        layouts.remove(bar.win.label());
                        continue;
                    };
                    let (mon, maximized, full) = shell::display_state(center, &windows);
                    let label = bar.win.label();
                    let overlap = smart && {
                        let pills = PILLS.lock().unwrap_or_else(|e| e.into_inner()).get(label).cloned().unwrap_or_default();
                        shell::dock_overlap(&windows, &pills)
                    };
                    if overlap_was.insert(label.to_owned(), overlap) != Some(overlap) {
                        let _ = bar.win.emit_to(label, "dock:overlap", overlap);
                    }
                    if full {
                        layouts.remove(bar.win.label());
                    } else {
                        let layout = bar_layout(&bar.win.state::<settings::Store>());
                        // Mid-drag the dock keeps its state: changing the work area then fights the move loop.
                        let current = bar.connected.load(Ordering::SeqCst);
                        let dragging = window_events::dragging();
                        let requested = if dragging { current } else { shell::connected(&layout, maximized) };
                        let state = layouts.entry(bar.win.label().to_owned()).or_default();
                        let joined = state.resolve(current, requested, layout != "Automatic" || foreground == Some(mon), std::time::Instant::now());
                        if bar.connected.swap(joined, Ordering::SeqCst) != joined {
                            let _ = bar.win.emit_to(bar.win.label(), "dock:connected", joined);
                        }
                        // Only repair a missing band or a change to the saved layout.
                        shell::heal_band(mon, shell::reserve_joined(&layout));
                        let expected = *bar.strip.lock().unwrap_or_else(|e| e.into_inner());
                        shell::repair_position(hwnd, expected);
                    }
                    let show = enabled && !full;
                    bar.paused.store(!show || bar.glass_off.load(Ordering::SeqCst), Ordering::SeqCst);
                    unsafe {
                        if IsWindowVisible(hwnd).as_bool() != show {
                            let _ = ShowWindow(hwnd, if show { SW_SHOWNOACTIVATE } else { SW_HIDE });
                        }
                    }
                }
            }
            if check_layout {
                topbar::tick(&app, &windows);
            }
            topbar::hover(cursor.then_some(p));
            island::hover(cursor.then_some(p));
            desk::hover(&app, cursor.then_some(p));
            if n % 33 == 0 {
                shell::keep_hidden();
                desk::watch_wallpaper(&app);
            }
        }
    });
}

/// There is no window to show it in: without this the program would just not appear.
fn no_start(why: &str) -> ! {
    use windows::Win32::UI::WindowsAndMessaging::{MB_ICONERROR, MB_OK, MessageBoxW};
    keys::uninstall();
    shell::restore();
    let text = format!("Aervell could not start. Your Windows taskbar is unchanged.\n\nIf this keeps happening, install the Microsoft Edge WebView2 Runtime from Microsoft and try again.\n\n{why}");
    unsafe { MessageBoxW(None, &windows::core::HSTRING::from(text), windows::core::w!("Aervell"), MB_OK | MB_ICONERROR) };
    std::process::exit(1)
}

fn watcher(mode: &str, pid: &str) -> std::io::Result<std::process::Child> {
    use std::os::windows::process::CommandExt;
    std::process::Command::new(std::env::current_exe()?).args([mode, pid]).creation_flags(0x08000000).spawn() // CREATE_NO_WINDOW
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.first().is_some_and(|a| a == "--watch-exit") {
        if let Some(pid) = args.get(1).and_then(|s| s.parse().ok()) {
            shell::watch_exit(pid);
        }
        return;
    }
    // Starts the watcher and ends, so that ending this app with everything it started leaves the watcher alive.
    if let [a, pid] = &args[..] && a == "--watch-start" {
        let _ = watcher("--watch-exit", pid);
        return;
    }
    // The installer: --quit before it replaces or removes files, --uninstall also takes back what lives outside them.
    if let Some(a) = args.first().filter(|a| *a == "--quit" || *a == "--uninstall") {
        let ended = instance::quit();
        shell::restore();
        window_fx::restore_windows_animation();
        lock::restore_icons();
        levels::recover_dim();
        if a == "--uninstall" {
            let _ = autostart::set(false);
            autostart::recover_at_sign_in(false);
        }
        std::process::exit(if ended { 0 } else { 1 });
    }
    let _ = unsafe { windows::Win32::UI::Shell::SetCurrentProcessExplicitAppUserModelID(&windows::core::HSTRING::from(AUMID)) };
    // A dock already runs: hand it the arguments (--settings, --restore) and leave its taskbar alone.
    if !instance::claim_or_forward(&args) {
        return;
    }
    if args.iter().any(|a| a == "--restore") {
        shell::restore();
        window_fx::restore_windows_animation();
        return;
    }
    // A replacement may win the instance guard before the old helper runs.
    window_fx::recover_override();
    // A zero-delay logon trigger can beat Explorer. Do not query or replace
    // its taskbar until it exists. No sleep when the shell is already ready.
    let signing_in = args.iter().any(|a| a == "--sign-in");
    if signing_in {
        for _ in 0..400 {
            if !shell::primary_tray().is_invalid() { break; }
            std::thread::sleep(Duration::from_millis(50));
        }
    }
    // A state file left behind means the last run did not clean up: put the taskbar back first.
    shell::restore();
    let previous = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        keys::uninstall();
        shell::restore_after_panic();
        previous(info)
    }));

    tauri::Builder::default()
        // No raw input: tao registers it for device events (unused here), and a process with raw keyboard input
        // gets no low-level hook calls while its own window has focus, so Win in front of our menu went to Windows.
        .device_event_filter(tauri::DeviceEventFilter::Always)
        .manage(settings::Store::open(settings::path()))
        .register_uri_scheme_protocol("glass", |_, req| capture::response(req.uri().path()))
        .register_uri_scheme_protocol("deskimg", |_, req| desk_data::image_response(req.uri().path()))
        .invoke_handler(tauri::generate_handler![snap::snap_ready, volume::mixer_apps, volume::set_mixer, shelf::shelf, shelf::shelf_drag, desktop_tools::choose_folder, desktop_tools::folder_items, desktop_tools::preset_file, desktop_tools::preset_screens, look::current_look, look::cancel_look_preview, dock_connected, set_hit, apps, dock_actions::dock_close, dock_actions::recycle_drop, bin_target::bin_target, dock_actions::empty_bin, dock_actions::winx_links, jumps::dock_entries, jumps::dock_entry, dock_actions::dock_properties, dock_actions::dock_windows, dock_actions::dock_window, icon, launch, open_licences, activate, open, battery, media::media, media::media_do, media::media_seek, open_settings, toggle_settings, minimize_settings, settings_open, system_action, settings::get_settings, settings::set_setting, window_events::desktop_focused, capture::glass_shared, start_apps, toggle_menu, system_state, set_radio, power, bar_monitor, app_volume, sysinfo::net_rates, sysinfo::master_volume, sysinfo::set_master, panels::panel, panels::panel_ready, panels::panel_fit, panels::panel_settle, panels::network_state, panels::quick_state, panels::levels, panels::set_brightness, panels::set_quick, airpods::airpods_disconnect, pickers::networks, pickers::join_network, pickers::bluetooth_devices, pickers::pair_device, pickers::project_mode, pickers::power_status, panels::access_state, panels::audio_outputs, panels::set_output, panels::open_flyout, tray::tray_icons, tray::tray_icon, tray::tray_click, notes::notes_list, notes::notes_icon, notes::notes_dismiss, menu::all_apps, menu::recent_files, menu::account, menu::launch_admin, menu::reveal, menu::search_files, topbar::commands::clipboard_menu, topbar::commands::app_dark, topbar::front_app, topbar::window_do, window_fx::dock_icons, topbar::topbar_buttons, topbar::topbar_state, topbar::topbar_wallpaper, topbar::topbar_frame, topbar::topbar_name, topbar::topbar_status, topbar::widget_display, desk::desk_engine_fps, desk::desk_monitor, desk::desk_rects, desk::desk_edit, desk::desk_editing, desk::desk_focus, desk::desk_wallpaper, desk_data::desk_text, desk_data::desk_text_set, desk_data::desk_text_open, desk_data::desk_photos, desk_data::desk_pick_image, desk_data::desk_batteries, desk_data::desk_rates, words::own_lyrics, lock::lock_open, lock::lock_leave, lock::lock_ready, lock::lock_opacity, lock::lock_wallpaper, island::island_area, island::island_shown, island::island_main, island::island_quiet, island::island_now, island::island_quick, island::island_calendar, beat::island_listen])
        .setup(move |app| {
            look::refresh(app.handle());
            // Skip a scheduler round trip on the actual sign-in path.
            let store = app.state::<settings::Store>();
            store.set("general.launchAtSignIn", (signing_in || autostart::get()).into());
            if store.get_bool("general.hideBar", false) && !store.all().contains_key("general.barVisibility") {
                store.set("general.barVisibility", "At top edge".into());
            }
            topbar::configure(&store);
            // The main window carries the restore hotkey and the shell messages, whichever screen it is on.
            let main_bar = app.get_webview_window("bar").expect("bar window");
            if let Err(e) = shell::install_first(HWND(main_bar.hwnd()?.0 as _)) {
                report(app.handle(), &format!("No way back from a hidden taskbar: {e}"));
            }
            let fresh = bars::sync_bars(app.handle())?;
            // Start recovery before changing Explorer's taskbar state.
            watcher("--watch-start", &std::process::id().to_string())?;
            // After install_first: hide_taskbar refuses until the restore hotkey is in place.
            apply_mode(app.handle());
            let handle = app.handle().clone();
            shell::on_explorer_restart(move || {
                apply_mode(&handle);
                relayout_soon(&handle);
            });
            relayout(app.handle());
            if let Err(e) = topbar::sync(app.handle()) {
                report(app.handle(), &format!("Could not place the menu bar: {e}"));
            }
            if let Err(e) = island::sync(app.handle()) {
                report(app.handle(), &format!("Could not place the island: {e}"));
            }
            desk::set_live(store.get_str("desk.wallpaper", &["Live", "Still"], "Live") == "Live");
            desk::configure_fps(&store);
            if let Err(e) = desk::sync(app.handle()) {
                report(app.handle(), &format!("Could not place the widgets: {e}"));
            }
            for bar in fresh {
                bar.start_capture(app.handle());
            }
            // After Explorer's taskbar is found and handled: the host must never be taken for it.
            tray::start(app.handle().clone());
            // Screens added, removed or rescaled: settle for 500 ms, then match the bars to them.
            let handle = app.handle().clone();
            shell::on_display_change(move || {
                static GENERATION: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
                let mine = GENERATION.fetch_add(1, Ordering::SeqCst) + 1;
                let app = handle.clone();
                std::thread::spawn(move || {
                    std::thread::sleep(Duration::from_millis(500));
                    if GENERATION.load(Ordering::SeqCst) != mine {
                        return;
                    }
                    let main = app.clone();
                    let _ = app.run_on_main_thread(move || match bars::sync_bars(&main) {
                        Ok(fresh) => {
                            relayout(&main);
                            if let Err(e) = topbar::sync(&main) {
                                report(&main, &format!("Could not place the menu bar: {e}"));
                            }
                            if let Err(e) = island::sync(&main) {
                                report(&main, &format!("Could not place the island: {e}"));
                            }
                            if let Err(e) = desk::sync(&main) {
                                report(&main, &format!("Could not place the widgets: {e}"));
                            }
                            if let Err(e) = lock::follow(&main) {
                                report(&main, &format!("Could not place the lock screen: {e}"));
                            }
                            for bar in fresh {
                                bar.start_capture(&main);
                            }
                        }
                        Err(e) => report(&main, &format!("Could not follow the screens: {e}")),
                    });
                });
            });
            let handle = app.handle().clone();
            app.listen_any("settings:changed", move |e| {
                if let Ok(c) = serde_json::from_str::<settings::Changed>(e.payload()) {
                    on_setting(&handle, c);
                }
            });
            window_events::watch(app.handle().clone());
            window_fx::set_enabled(store.get_bool("dock.genie", false));
            keys::carry_over(&store);
            menu::carry_over(&store);
            menu::seed_pins(&store);
            let saved = store.all();
            for id in keys::IDS {
                if let Some(v) = saved.get(id) {
                    keys::set(id, v);
                }
            }
            keys::install(app.handle().clone());
            if let Err(e) = build_menu(app.handle()) {
                eprintln!("menu: {e}");
            }
            let h = app.handle().clone();
            app.listen_any("keys:menu", move |e| {
                let search = serde_json::from_str::<serde_json::Value>(e.payload()).ok().and_then(|v| v["search"].as_bool()).unwrap_or(false);
                let _ = menu_on_main(&h, search);
            });
            media::watch(app.handle().clone());
            airpods::watch(app.handle().clone());
            lock::watch(app.handle().clone());
            levels::warm();
            std::thread::spawn(autostart::repair);
            app.listen_any("panel:hidden", |_| panels::hidden());
            poll_thread(app.handle().clone());
            let warm = app.handle().clone();
            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_secs(2));
                let ui = warm.clone();
                let _ = warm.run_on_main_thread(move || { let _ = panels::warm(&ui); });
            });
            // Later launches forward their arguments here (instance.rs). Off the main thread: show_settings
            // builds a window, which must not run inside this window procedure.
            let handle = app.handle().clone();
            instance::listen(move |args| {
                let app = handle.clone();
                std::thread::spawn(move || {
                    if args.iter().any(|a| a == "--sign-in") { return; }
                    if args.iter().any(|a| a == "--lock-preview") { return lock::open(&app); }
                    if args.iter().any(|a| a == "--restore") {
                        app.exit(0);
                    } else {
                        let _ = show_settings_on_main(&app, None);
                    }
                });
            });
            // Tray icon: the way back to settings once it is closed (the dock logo shows only while it is open).
            let open = tauri::menu::MenuItem::with_id(app, "open", "Open Aervell", true, None::<&str>)?;
            let quit = tauri::menu::MenuItem::with_id(app, "quit", "Quit and restore taskbar", true, None::<&str>)?;
            let studio_menu = tauri::menu::Menu::with_items(app, &[&open, &quit])?;
            app.manage(studio_menu.clone());
            tauri::tray::TrayIconBuilder::with_id("studio")
                .icon(small_icon())
                .tooltip(match PROBLEM.lock().unwrap_or_else(|e| e.into_inner()).as_deref() {
                    Some(p) => format!("Aervell
{p}"),
                    None => "Aervell".into(),
                })
                .menu(&studio_menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, e| match e.id().as_ref() {
                    "open" => { let _ = show_settings(app, None); }
                    "quit" => app.exit(0),
                    _ => {}
                })
                .on_tray_icon_event(|tray, e| {
                    if let tauri::tray::TrayIconEvent::Click { button: tauri::tray::MouseButton::Left, button_state: tauri::tray::MouseButtonState::Up, .. } = e {
                        let _ = show_settings(tray.app_handle(), None);
                    }
                })
                .build(app)?;
            if std::env::args().any(|a| a == "--lock-preview") { lock::open(app.handle()); }
            if std::env::args().any(|a| a == "--settings") {
                let _ = show_settings(app.handle(), None);
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .unwrap_or_else(|e| no_start(&e.to_string()))
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                // The taskbar first: a stalled disk must not keep it hidden. Then a setting acknowledged
                // just before quitting must survive (the writer debounces 250 ms).
                keys::uninstall();
                shell::restore();
                levels::undim();
                window_fx::set_enabled(false);
                app.state::<settings::Store>().flush();
            }
        });
}
