//! The Dynamic Island: one small window at the top centre of each screen, over the menu bar.
//! The window keeps one size and lets clicks through outside the island, because resizing a WebView flickers.

use crate::bars::{self, MonitorKey};
use crate::{shell, topbar};
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use windows::Win32::Foundation::{HWND, POINT, RECT};
use windows::Win32::UI::WindowsAndMessaging::*;

/// CSS px; src/island/logic.ts keeps every state inside it.
const SIZE: (i32, i32) = (460, 300);

struct Island {
    win: WebviewWindow,
    hwnd: isize,
    key: MonitorKey,
    /// The window in screen px.
    rect: RECT,
    /// On the main screen: only this one makes sounds.
    main: bool,
    /// The island in the window, in CSS px: x, y, width, height.
    area: [f64; 4],
    target: Option<[f64; 4]>,
    /// Open or showing a notice: stays when the menu bar slides away, and a click elsewhere is reported.
    hold: bool,
    full: bool,
    down: bool,
    over: bool,
    /// Pressed on the island and not let go yet: it is being pulled, wherever the pointer is.
    held: bool,
    sent: Option<bool>,
}

static ISLANDS: Mutex<Vec<Island>> = Mutex::new(Vec::new());
static NEXT: AtomicUsize = AtomicUsize::new(1);

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

/// The window's place on its screen.
fn place(m: &MonitorKey) -> RECT {
    let px = |css: i32| (css * m.dpi as i32 + 48) / 96;
    let (w, h) = (px(SIZE.0), px(SIZE.1));
    let left = m.rect.left + (m.rect.right - m.rect.left - w) / 2;
    RECT { left, top: m.rect.top, right: left + w, bottom: m.rect.top + h }
}

/// The island in screen px, never outside its window.
fn on_screen(area: [f64; 4], window: RECT, dpi: u32) -> RECT {
    let s = f64::from(dpi) / 96.0;
    let x = |v: f64| (window.left + (v * s).round() as i32).clamp(window.left, window.right);
    let y = |v: f64| (window.top + (v * s).round() as i32).clamp(window.top, window.bottom);
    RECT { left: x(area[0]), top: y(area[1]), right: x(area[0] + area[2]), bottom: y(area[1] + area[3]) }
}

fn inside(r: &RECT, p: POINT) -> bool {
    p.x >= r.left && p.x < r.right && p.y >= r.top && p.y < r.bottom
}

/// In screenshots and recordings only when the person wants our windows there (as panels.rs).
pub fn hide_from_capture() {
    let all: Vec<isize> = lock(&ISLANDS).iter().map(|i| i.hwnd).collect();
    let visible = shell::CAPTURE_VISIBLE.load(Ordering::SeqCst);
    for h in all {
        unsafe { let _ = SetWindowDisplayAffinity(HWND(h as _), if visible { WDA_NONE } else { WDA_EXCLUDEFROMCAPTURE }); }
    }
}

/// Gives each screen its island, or removes them all, as the setting says. Call on the main thread, never inside a
/// command: building a WebView there hangs.
pub fn sync(app: &AppHandle) -> tauri::Result<()> {
    let on = app.state::<crate::settings::Store>().get_bool("island.on", false);
    let (screens, primary) = if on { bars::monitors(app)? } else { (Vec::new(), None) };
    // Taken in its own statement: closing a window can call back into this module.
    let gone: Vec<Island> = lock(&ISLANDS).extract_if(.., |i| !screens.iter().any(|s| s.device == i.key.device)).collect();
    for i in gone {
        if i.target.is_some() { let _ = crate::bin_target::show(i.win.clone(), None); }
        i.win.destroy()?;
    }
    for key in screens {
        let bar = topbar::window_on(&key.device);
        let rect = place(&key);
        let have = lock(&ISLANDS).iter().find(|i| i.key.device == key.device).map(|i| i.hwnd);
        let hwnd = match have {
            Some(h) => h,
            None => {
                let (win, hwnd) = new_window(app)?;
                lock(&ISLANDS).push(Island { win, hwnd, key: key.clone(), rect, main: false, area: [0.0; 4], target: None, hold: false, full: false, down: false, over: false, held: false, sent: None });
                watch(app);
                hwnd
            }
        };
        // The page sizes the island to its screen: the shorter side in CSS px.
        let side = f64::from((key.rect.right - key.rect.left).min(key.rect.bottom - key.rect.top)) * 96.0 / f64::from(key.dpi);
        let main = primary.as_ref().is_none_or(|p| *p == key.device);
        let win = lock(&ISLANDS).iter_mut().find(|i| i.hwnd == hwnd).map(|i| {
            (i.key, i.rect, i.main, i.full) = (key, rect, main, false);
            i.win.clone()
        });
        if let Some(win) = win { let _ = win.emit_to(win.label(), "island:screen", side); }
        let h = HWND(hwnd as _);
        unsafe {
            let ex = GetWindowLongPtrW(h, GWL_EXSTYLE);
            SetWindowLongPtrW(h, GWL_EXSTYLE, ex | (WS_EX_NOACTIVATE.0 | WS_EX_TOOLWINDOW.0) as isize);
            // Owned by the bar: Windows then keeps the island above it, whatever raises the bar.
            SetWindowLongPtrW(h, GWLP_HWNDPARENT, bar.unwrap_or(0));
            let _ = SetWindowPos(h, Some(HWND_TOPMOST), rect.left, rect.top, rect.right - rect.left, rect.bottom - rect.top, SWP_NOACTIVATE);
            let _ = ShowWindow(h, SW_SHOWNOACTIVATE);
        }
    }
    hide_from_capture();
    Ok(())
}

fn new_window(app: &AppHandle) -> tauri::Result<(WebviewWindow, isize)> {
    // A new label each time: a closing window keeps its own for a moment.
    let win = WebviewWindowBuilder::new(app, format!("island-{}", NEXT.fetch_add(1, Ordering::SeqCst)), WebviewUrl::App("island.html".into()))
        .title("Aervell Island")
        .disable_drag_drop_handler()
        .transparent(true)
        .decorations(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .shadow(false)
        .resizable(false)
        .focused(false)
        .visible(false)
        .build()?;
    win.on_window_event(|e| {
        if let tauri::WindowEvent::ScaleFactorChanged { .. } = e { shell::display_changed(); }
    });
    let hwnd = win.hwnd()?.0 as isize;
    Ok((win, hwnd))
}

/// From the poller every tick, with the pointer (None when it cannot be read). ISLANDS is never held across a
/// window call: sync() takes it on the main thread, which such a call can wait for.
pub fn hover(p: Option<POINT>) {
    let all: Vec<isize> = lock(&ISLANDS).iter().map(|i| i.hwnd).collect();
    for h in all { hover_one(h, p); }
}

fn hover_one(hwnd: isize, p: Option<POINT>) {
    use windows::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_LBUTTON, VK_RBUTTON};
    let Some((win, device, area, hold, was_full, was_down, was_over, was_held, sent)) = lock(&ISLANDS).iter().find(|i| i.hwnd == hwnd).map(|i| {
        (i.win.clone(), i.key.device.clone(), on_screen(i.area, i.rect, i.key.dpi), i.hold, i.full, i.down, i.over, i.held, i.sent)
    }) else { return };
    let (bar, full) = topbar::on_screen(&device).unwrap_or((true, false));
    let shown = !full && (bar || hold);
    let on_it = shown && p.is_some_and(|p| inside(&area, p));
    let down = unsafe { GetAsyncKeyState(VK_LBUTTON.0.into()) < 0 || GetAsyncKeyState(VK_RBUTTON.0.into()) < 0 };
    let held = shown && keeps(was_held, was_down, down, on_it);
    let over = on_it || held;
    // Arm an OLE target just before a drag from outside reaches the click-through window.
    let nearby = p.is_some_and(|p| p.x >= area.left - 64 && p.x < area.right + 64 && p.y >= area.top && p.y < area.bottom + 64);
    let mut update = None;
    if let Some(i) = lock(&ISLANDS).iter_mut().find(|i| i.hwnd == hwnd) {
        let next = (shown && down && !held && nearby && i.area[2] > 0.0).then_some(i.area);
        if i.target != next { i.target = next; update = Some(next); }
        (i.full, i.down, i.over, i.held, i.sent) = (full, down, over, held, Some(shown));
    }
    if let Some(target) = update {
        let owner = win.clone();
        let _ = win.run_on_main_thread(move || {
            let _ = crate::bin_target::show(owner.clone(), target);
            if target.is_none() { let _ = owner.emit_to(owner.label(), "shelf:hover", false); }
        });
    }
    if full != was_full {
        unsafe { let _ = ShowWindowAsync(HWND(hwnd as _), if full { SW_HIDE } else { SW_SHOWNOACTIVATE }); }
    }
    shell::click_through(HWND(hwnd as _), !over);
    if over != was_over { let _ = win.emit_to(win.label(), "island:over", over); }
    if sent != Some(shown) { let _ = win.emit_to(win.label(), "island:shown", shown); }
    if down && !was_down && hold && !over { let _ = win.emit_to(win.label(), "island:outside", ()); }
}

/// A press that began on the island holds it until the button is up. One that began elsewhere never does.
fn keeps(was_held: bool, was_down: bool, down: bool, on_it: bool) -> bool {
    down && (was_held || (!was_down && on_it))
}

/// The page tells where the island is and whether it must stay.
#[tauri::command]
pub fn island_area(window: WebviewWindow, area: [f64; 4], hold: bool) {
    if let Some(i) = lock(&ISLANDS).iter_mut().find(|i| i.win.label() == window.label()) {
        (i.area, i.hold) = (area, hold);
    }
}

/// The first poll can run before the page listens.
#[tauri::command]
pub fn island_shown(window: WebviewWindow) -> Option<bool> {
    lock(&ISLANDS).iter().find(|i| i.win.label() == window.label())?.sent
}

#[tauri::command]
pub fn island_main(window: WebviewWindow) -> bool {
    lock(&ISLANDS).iter().any(|i| i.main && i.win.label() == window.label())
}

/// Do not disturb, or a Windows rule that holds notifications back.
#[tauri::command]
pub async fn island_quiet() -> bool {
    let _com = crate::icons::ComApartment::enter();
    crate::toggles::dnd().is_some_and(|(on, auto)| on || auto)
}

/// The connected pair and its battery.
#[derive(Clone, PartialEq, serde::Serialize)]
pub struct Pods {
    name: String,
    battery: Option<crate::desk_data::Battery>,
}

fn pods() -> Option<Option<Pods>> {
    crate::airpods::pair().map(|p| p.map(|(name, s)| Pods { battery: s.and_then(|s| crate::desk_data::airpods_battery(name.clone(), &s)), name }))
}

/// What a page that just loaded has missed. Downloads come again within a second.
#[tauri::command]
pub fn island_now() -> Option<Pods> {
    pods().flatten()
}

#[derive(serde::Serialize)]
pub struct Quick {
    /// None: this PC has none, or cannot switch it.
    wifi: Option<bool>,
    bluetooth: Option<bool>,
    dnd: Option<bool>,
    night_light: Option<bool>,
    volume: Option<(u32, bool)>,
}

#[tauri::command(async)]
pub fn island_quick() -> Quick {
    let _com = crate::icons::ComApartment::enter();
    Quick {
        wifi: crate::system::radio_state("wifi"),
        bluetooth: crate::system::radio_state("bluetooth"),
        dnd: crate::toggles::dnd().map(|d| d.0),
        night_light: crate::toggles::night_light(),
        volume: crate::sysinfo::volume(),
    }
}

/// A calendar's private link, as an https address. Nothing else is ever fetched for it.
fn calendar_url(link: &str) -> Option<String> {
    let link = link.trim();
    let rest = ["https://", "webcal://", "webcals://"].iter().find_map(|s| link.get(..s.len())?.eq_ignore_ascii_case(s).then(|| &link[s.len()..]))?;
    (rest.contains('.') && !rest.contains(char::is_whitespace)).then(|| format!("https://{rest}"))
}

/// The calendar behind the link in Settings, as iCalendar text. None without a link. The link is a secret: it never
/// goes into an error or a log.
#[tauri::command(async)]
pub fn island_calendar(app: AppHandle) -> Result<Option<String>, String> {
    let all = app.state::<crate::settings::Store>().all();
    let link = all.get("island.calendar").and_then(|v| v.as_str()).unwrap_or("").trim();
    if link.is_empty() { return Ok(None); }
    let url = calendar_url(link).ok_or("This is not a calendar link.")?;
    let text = crate::desk_data::get(&url).map_err(|_| "The calendar could not be read.")?;
    if text.contains("BEGIN:VCALENDAR") { Ok(Some(text)) } else { Err("This link is not a calendar.".into()) }
}

/// Tells the page about volume, power, AirPods, Do Not Disturb and downloads while the island is on.
fn watch(app: &AppHandle) {
    static RUNNING: AtomicBool = AtomicBool::new(false);
    if RUNNING.swap(true, Ordering::SeqCst) { return; }
    let app = app.clone();
    std::thread::spawn(move || {
        let _com = crate::icons::ComApartment::enter();
        let (mut volume, mut power) = (None, None);
        let (mut pair, mut quiet) = (None, None);
        let (mut files, mut sent, folder) = (crate::downloads::Watch::default(), Vec::new(), crate::downloads::folder());
        for n in 0u32.. {
            std::thread::sleep(Duration::from_millis(150));
            let all: Vec<String> = lock(&ISLANDS).iter().map(|i| i.win.label().to_owned()).collect();
            if all.is_empty() {
                (volume, power, pair, quiet) = (None, None, None, None);
                files = Default::default();
                sent.clear();
                continue;
            }
            let now = crate::sysinfo::volume();
            // The first reading is not a change. An open panel has its own slider.
            if now.is_some() && volume.is_some() && now != volume && !crate::panels::is_open() {
                for label in &all { let _ = app.emit_to(label.as_str(), "island:volume", now); }
            }
            volume = now.or(volume);
            if n % 7 == 0 {
                let now = pods();
                if now.is_some() && now != pair {
                    // The first answer is how things are, not news.
                    let news = matches!((&pair, &now), (Some(None), Some(Some(_))));
                    for label in &all { let _ = app.emit_to(label.as_str(), "island:airpods", (&now, news)); }
                    pair = now;
                }
                if let Some(dir) = &folder {
                    let now = files.step(dir, std::time::Instant::now());
                    if now != sent { for label in &all { let _ = app.emit_to(label.as_str(), "island:downloads", &now); } }
                    sent = now;
                }
            }
            if n % 14 == 0 {
                let now = shell::battery();
                if let (Some(was), Some(is)) = (power, now) {
                    if was != is { for label in &all { let _ = app.emit_to(label.as_str(), "island:battery", (was, is)); } }
                }
                power = now;
                let now = crate::toggles::dnd().map(|d| d.0);
                if now.is_some() && quiet.is_some() && now != quiet {
                    for label in &all { let _ = app.emit_to(label.as_str(), "island:dnd", now); }
                }
                quiet = now.or(quiet);
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn screen(left: i32, w: i32, h: i32, dpi: u32) -> MonitorKey {
        MonitorKey { device: "A".into(), rect: RECT { left, top: 0, right: left + w, bottom: h }, dpi }
    }

    #[test]
    fn sits_at_the_top_centre_at_every_scale() {
        assert_eq!(place(&screen(0, 1920, 1080, 96)), RECT { left: 730, top: 0, right: 1190, bottom: 300 });
        assert_eq!(place(&screen(-2560, 2560, 1440, 144)), RECT { left: -1625, top: 0, right: -935, bottom: 450 });
    }

    #[test]
    fn a_pull_holds_the_island_until_the_button_is_up() {
        assert!(keeps(false, false, true, true));
        assert!(keeps(true, true, true, false));
        assert!(!keeps(true, true, false, true));
        // A window dragged across it is not a grab.
        assert!(!keeps(false, true, true, true));
    }

    #[test]
    fn a_calendar_link_is_always_fetched_safely() {
        assert_eq!(calendar_url(" webcal://p1.example.com/a?b ").as_deref(), Some("https://p1.example.com/a?b"));
        assert_eq!(calendar_url("HTTPS://calendar.example.com/x.ics").as_deref(), Some("https://calendar.example.com/x.ics"));
        for bad in ["http://a.b/c", "file:///c:/x.ics", "https://", "calendar", "https://a.b/c d", "é"] { assert_eq!(calendar_url(bad), None, "{bad}"); }
    }

    #[test]
    fn only_the_island_takes_clicks() {
        let window = place(&screen(0, 1920, 1080, 96));
        let r = on_screen([146.0, 1.0, 168.0, 22.0], window, 96);
        assert_eq!(r, RECT { left: 876, top: 1, right: 1044, bottom: 23 });
        assert!(inside(&r, POINT { x: 900, y: 10 }));
        assert!(!inside(&r, POINT { x: 900, y: 23 }));
        // A wrong report from the page cannot reach past the window.
        assert_eq!(on_screen([-50.0, -5.0, 9000.0, 9000.0], window, 96), window);
    }
}
