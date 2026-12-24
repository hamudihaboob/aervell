//! Win key and Alt+Space open the system menu (General page). A low-level keyboard hook on its own
//! thread; with every option off it passes every key through untouched.

use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use tauri::{AppHandle, Emitter};
use windows::Win32::Foundation::{LPARAM, LRESULT, WPARAM};
use windows::Win32::System::Threading::GetCurrentThreadId;
use windows::Win32::UI::Input::KeyboardAndMouse::*;
use windows::Win32::UI::WindowsAndMessaging::*;

/// Win opens our start menu out of the box (keys.win "Start menu").
pub static WIN_MENU: AtomicBool = AtomicBool::new(true);
pub static WIN_SEARCH: AtomicBool = AtomicBool::new(false);
pub static ALT_SPACE: AtomicBool = AtomicBool::new(false);
/// When the main (UI) thread last ran a task, in ms since boot. A hung UI cannot open the menu,
/// so the hook then leaves Win and Alt+Space to Windows.
static HEARTBEAT: AtomicU64 = AtomicU64::new(0);
static APP: OnceLock<AppHandle> = OnceLock::new();
static THREAD: AtomicU32 = AtomicU32::new(0);
static TRACKER: Mutex<Tracker> = Mutex::new(Tracker { win: false, dirty: false, alt: false, shift: false, ctrl: false, eaten: None });
pub static WIN_S: AtomicBool = AtomicBool::new(true);
pub static WIN_A: AtomicBool = AtomicBool::new(true);
pub static WIN_N: AtomicBool = AtomicBool::new(true);
pub static WIN_B: AtomicBool = AtomicBool::new(true);

const LWIN: u32 = 0x5B;
const RWIN: u32 = 0x5C;
const SPACE: u32 = 0x20;
/// Unassigned key sent before Win/Alt is released so Start (or the menu bar) does not open; AutoHotkey's mask key.
const MASK: u16 = 0xE8;

#[derive(PartialEq, Debug)]
enum Act {
    Pass,
    WinTap,
    AltSpace,
    /// Win plus one of our letters (S, A, N, B), with no Shift, Ctrl or Alt: ours, swallowed.
    Combo(u32),
    /// A repeat or the release of a swallowed letter.
    Swallow,
}

#[derive(Default)]
struct Tracker {
    win: bool,
    /// Another key went down while Win was held: a combo (Win+E), not a tap.
    dirty: bool,
    alt: bool,
    shift: bool,
    ctrl: bool,
    /// The letter of the last Combo, until it is released (its repeats and release are swallowed too).
    eaten: Option<u32>,
}

/// Our panel for a Win+letter shortcut: Win+S search, Win+A Quick Settings, Win+N notifications, Win+B tray.
fn kind_for(vk: u32) -> Option<&'static str> {
    match vk {
        0x53 => Some("search"),
        0x41 => Some("quick"),
        0x4E => Some("calendar"),
        0x42 => Some("tray"),
        _ => None,
    }
}

impl Tracker {
    /// `on(vk)`: that letter's switch is on and the UI is alive.
    fn key(&mut self, vk: u32, down: bool, on: &dyn Fn(u32) -> bool) -> Act {
        if self.eaten == Some(vk) {
            if !down {
                self.eaten = None;
            }
            return Act::Swallow;
        }
        match vk {
            LWIN | RWIN if down => {
                if !self.win {
                    self.win = true;
                    self.dirty = false;
                }
                Act::Pass
            }
            LWIN | RWIN => {
                let tap = self.win && !self.dirty;
                self.win = false;
                if tap { Act::WinTap } else { Act::Pass }
            }
            // Left Alt only: right Alt is AltGr on many layouts, and AltGr+Space can type a character.
            0x12 | 0xA4 => {
                self.alt = down;
                self.dirty |= self.win && down;
                Act::Pass
            }
            0x10 | 0xA0 | 0xA1 | 0x11 | 0xA2 | 0xA3 => {
                if matches!(vk, 0x10 | 0xA0 | 0xA1) { self.shift = down } else { self.ctrl = down }
                self.dirty |= self.win && down;
                Act::Pass
            }
            SPACE if down && self.alt && !self.win => Act::AltSpace,
            _ if down && self.win && !(self.alt || self.shift || self.ctrl) && kind_for(vk).is_some() && on(vk) => {
                self.dirty = true;
                self.eaten = Some(vk);
                Act::Combo(vk)
            }
            _ => {
                self.dirty |= self.win && down;
                Act::Pass
            }
        }
    }
}

#[cfg(test)]
fn run(events: &[(u32, bool)], on: &dyn Fn(u32) -> bool) -> Vec<Act> {
    let mut t = Tracker::default();
    events.iter().map(|&(vk, down)| t.key(vk, down, on)).collect()
}

/// A lone Win press and release, with no other key in between.
#[cfg(test)]
pub fn win_tap(events: &[(u32, bool)]) -> bool {
    run(events, &|_| true).last() == Some(&Act::WinTap)
}

/// Space pressed while Alt is held (and Win is not).
#[cfg(test)]
pub fn alt_space(events: &[(u32, bool)]) -> bool {
    run(events, &|_| true).last() == Some(&Act::AltSpace)
}

fn now_ms() -> u64 {
    unsafe { windows::Win32::System::SystemInformation::GetTickCount64() }
}

/// The UI answered within the last 2 s (no answer yet while starting counts as hung).
fn ui_alive(now: u64, beat: u64) -> bool {
    beat != 0 && now.saturating_sub(beat) < 2000
}

/// While Win or Alt is still held (Win+letter, Alt+Space): their later release is then a combo.
fn mask() {
    unsafe { SendInput(&[key_input(MASK, false), key_input(MASK, true)], size_of::<INPUT>() as i32) };
}

fn key_input(vk: u16, up: bool) -> INPUT {
    INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 { ki: KEYBDINPUT { wVk: VIRTUAL_KEY(vk), dwFlags: if up { KEYEVENTF_KEYUP } else { KEYBD_EVENT_FLAGS(0) }, ..Default::default() } },
    }
}

/// The swallowed Win release, sent again behind the mask key in one SendInput (never interleaved with other
/// input): Windows sees Win down, mask, Win up, a combo, so Start stays shut, whatever order Windows queues input
/// sent from inside the hook in.
fn masked_release(win: u32) -> [INPUT; 3] {
    [key_input(MASK, false), key_input(MASK, true), key_input(win as u16, true)]
}

fn emit(search: bool) {
    if let Some(app) = APP.get() {
        let _ = app.emit("keys:menu", serde_json::json!({ "search": search }));
    }
}

/// Opens a dock panel on the main screen's dock, where Windows opens its own flyouts.
fn emit_panel(kind: &str) {
    let Some(app) = APP.get() else { return };
    let bars = crate::bars::all();
    let label = bars.iter().find(|b| b.primary.load(Ordering::SeqCst)).map_or("bar".to_owned(), |b| b.win.label().to_owned());
    let _ = app.emit_to(label.as_str(), "keys:panel", serde_json::json!({ "kind": kind }));
}

fn switch_for(vk: u32) -> bool {
    match kind_for(vk) {
        Some("search") => WIN_S.load(Ordering::Relaxed),
        Some("quick") => WIN_A.load(Ordering::Relaxed),
        Some("calendar") => WIN_N.load(Ordering::Relaxed),
        Some("tray") => WIN_B.load(Ordering::Relaxed),
        _ => false,
    }
}

unsafe extern "system" fn hook(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    if code == HC_ACTION as i32 {
        let k = unsafe { &*(lparam.0 as *const KBDLLHOOKSTRUCT) };
        // Our own mask key and the shell's injected Win chords (shell::open) are not the user's.
        if !k.flags.contains(LLKHF_INJECTED) {
            let down = matches!(wparam.0 as u32, WM_KEYDOWN | WM_SYSKEYDOWN);
            let alive = ui_alive(now_ms(), HEARTBEAT.load(Ordering::Relaxed));
            let on = |vk: u32| alive && switch_for(vk);
            let act = TRACKER.lock().unwrap_or_else(|e| e.into_inner()).key(k.vkCode, down, &on);
            match act {
                Act::Combo(vk) => {
                    // Win is still down: the mask makes its release a combo, so Start stays shut.
                    mask();
                    match kind_for(vk) {
                        Some("search") => emit(true),
                        Some(kind) => emit_panel(kind),
                        None => {}
                    }
                    return LRESULT(1);
                }
                Act::Swallow => return LRESULT(1),
                Act::WinTap if alive && (WIN_MENU.load(Ordering::Relaxed) || WIN_SEARCH.load(Ordering::Relaxed)) => {
                    // Swallow the real Win up; masked_release sends it again behind the mask key.
                    let input = masked_release(k.vkCode);
                    unsafe { SendInput(&input, size_of::<INPUT>() as i32) };
                    emit(WIN_SEARCH.load(Ordering::Relaxed) && !WIN_MENU.load(Ordering::Relaxed));
                    return LRESULT(1);
                }
                Act::AltSpace if alive && ALT_SPACE.load(Ordering::Relaxed) => {
                    // Swallow the Space (no window menu); the mask keeps Alt's release from opening a menu bar.
                    mask();
                    emit(true);
                    return LRESULT(1);
                }
                _ => {}
            }
        }
    }
    unsafe { CallNextHookEx(None, code, wparam, lparam) }
}

/// Applies a changed Keys-page setting; anything else is ignored.
pub fn set(id: &str, v: &serde_json::Value) {
    let on = v.as_bool().unwrap_or(true);
    match id {
        "keys.win" => {
            let win = v.as_str().unwrap_or("Start menu");
            WIN_MENU.store(win != "Search" && win != "Windows Start", Ordering::Relaxed);
            WIN_SEARCH.store(win == "Search", Ordering::Relaxed);
        }
        "keys.winS" => WIN_S.store(on, Ordering::Relaxed),
        "keys.winA" => WIN_A.store(on, Ordering::Relaxed),
        "keys.winN" => WIN_N.store(on, Ordering::Relaxed),
        "keys.winB" => WIN_B.store(on, Ordering::Relaxed),
        "keys.altSpace" => ALT_SPACE.store(v.as_bool().unwrap_or(false), Ordering::Relaxed),
        _ => {}
    }
}

/// Once, for a settings file from before the Keys page: the old General switches become keys.* values.
/// Both old Win switches off was the old default; the Win key is now ours by default.
pub fn carry_over(store: &crate::settings::Store) {
    let all = store.all();
    if all.contains_key("keys.win") {
        return;
    }
    let old = |id: &str| all.get(id).and_then(|v| v.as_bool()).unwrap_or(false);
    let win = if old("general.winSearch") && !old("general.winMenu") { "Search" } else { "Start menu" };
    store.set("keys.win", serde_json::json!(win));
    if old("general.altSpace") {
        store.set("keys.altSpace", serde_json::json!(true));
    }
}

/// Every Keys-page id, for the setting dispatch and startup.
pub const IDS: [&str; 6] = ["keys.win", "keys.winS", "keys.winA", "keys.winN", "keys.winB", "keys.altSpace"];

pub fn install(app: AppHandle) {
    let beat = app.clone();
    let _ = APP.set(app);
    std::thread::spawn(move || loop {
        let _ = beat.run_on_main_thread(|| HEARTBEAT.store(now_ms(), Ordering::Relaxed));
        std::thread::sleep(std::time::Duration::from_secs(1));
    });
    std::thread::spawn(|| unsafe {
        THREAD.store(GetCurrentThreadId(), Ordering::SeqCst);
        let Ok(h) = SetWindowsHookExW(WH_KEYBOARD_LL, Some(hook), None, 0) else { return };
        let mut msg = MSG::default();
        while GetMessageW(&mut msg, None, 0, 0).0 > 0 {}
        let _ = UnhookWindowsHookEx(h);
    });
}

/// Ends the hook thread (exit and the panic hook); the hook also dies with the process.
pub fn uninstall() {
    let t = THREAD.swap(0, Ordering::SeqCst);
    if t != 0 {
        let _ = unsafe { PostThreadMessageW(t, WM_QUIT, WPARAM(0), LPARAM(0)) };
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    const WIN: u32 = 0x5B;
    const ALT: u32 = 0xA4;
    const E: u32 = 0x45;

    #[test]
    fn win_tap_only_lone_press() {
        assert!(win_tap(&[(WIN, true), (WIN, false)]));
        // Auto-repeat while held is still a lone press.
        assert!(win_tap(&[(WIN, true), (WIN, true), (WIN, false)]));
        assert!(!win_tap(&[(WIN, true), (E, true), (E, false), (WIN, false)]));
        assert!(!win_tap(&[(WIN, true), (ALT, true), (ALT, false), (WIN, false)]));
        // A later lone press after a combo counts again.
        assert!(win_tap(&[(WIN, true), (E, true), (E, false), (WIN, false), (WIN, true), (WIN, false)]));
    }

    #[test]
    fn alt_space_detected() {
        assert!(alt_space(&[(ALT, true), (SPACE, true)]));
        assert!(!alt_space(&[(SPACE, true)]));
        assert!(!alt_space(&[(ALT, true), (ALT, false), (SPACE, true)]));
        assert!(!alt_space(&[(WIN, true), (ALT, true), (SPACE, true)]));
        // AltGr (right Alt) types characters with Space on some layouts.
        assert!(!alt_space(&[(0xA5, true), (SPACE, true)]));
    }

    #[test]
    fn keys_pass_through_while_the_ui_hangs() {
        assert!(ui_alive(10_000, 9_000));
        assert!(!ui_alive(10_000, 7_000));
        // No heartbeat yet (the app is still starting): pass keys through.
        assert!(!ui_alive(10_000, 0));
        assert!(!ALT_SPACE.load(Ordering::Relaxed), "Alt+Space is opt-in");
    }

    const S: u32 = 0x53;
    const A: u32 = 0x41;
    const N: u32 = 0x4E;
    const B: u32 = 0x42;
    const ON: &dyn Fn(u32) -> bool = &|_| true;

    #[test]
    fn combo_detected() {
        for l in [S, A, N, B] {
            assert_eq!(run(&[(WIN, true), (l, true)], ON).last(), Some(&Act::Combo(l)));
        }
        assert_eq!(run(&[(S, true)], ON).last(), Some(&Act::Pass));
        assert_eq!(run(&[(WIN, true), (E, true)], ON).last(), Some(&Act::Pass));
    }

    #[test]
    fn combo_needs_bare_win() {
        // Win+Shift+S is the Snipping Tool; Ctrl and Alt combos belong to Windows too.
        for m in [0xA0, 0x10, 0xA2, 0x11, ALT] {
            assert_eq!(run(&[(WIN, true), (m, true), (S, true)], ON).last(), Some(&Act::Pass), "modifier {m:#x}");
        }
    }

    #[test]
    fn combo_repeat_is_swallowed_once() {
        assert_eq!(run(&[(WIN, true), (A, true), (A, true), (A, false)], ON), [Act::Pass, Act::Combo(A), Act::Swallow, Act::Swallow]);
    }

    #[test]
    fn combo_release_follows_its_press() {
        let mut t = Tracker::default();
        t.key(WIN, true, ON);
        assert_eq!(t.key(A, true, ON), Act::Combo(A));
        assert_eq!(t.key(A, false, &|_| false), Act::Swallow);
    }

    #[test]
    fn combo_passes_when_off_or_hung() {
        assert!(run(&[(WIN, true), (A, true), (A, false), (WIN, false)], &|_| false).iter().all(|a| *a == Act::Pass));
    }

    #[test]
    fn win_tap_after_combo() {
        let acts = run(&[(WIN, true), (A, true), (A, false), (WIN, false), (WIN, true), (WIN, false)], ON);
        assert_eq!(acts[3], Act::Pass);
        assert_eq!(acts.last(), Some(&Act::WinTap));
    }

    #[test]
    fn carry_over_old_settings() {
        use serde_json::json;
        let from = |pairs: &[(&str, serde_json::Value)]| {
            let s = crate::settings::Store::from_map(pairs.iter().map(|(k, v)| (k.to_string(), v.clone())).collect());
            carry_over(&s);
            s.all()
        };
        let m = from(&[]);
        assert_eq!(m.get("keys.win"), Some(&json!("Start menu")));
        assert_eq!(m.get("keys.altSpace"), None);
        assert_eq!(from(&[("general.winSearch", json!(true)), ("general.winMenu", json!(false))]).get("keys.win"), Some(&json!("Search")));
        assert_eq!(from(&[("general.winSearch", json!(true)), ("general.winMenu", json!(true))]).get("keys.win"), Some(&json!("Start menu")));
        assert_eq!(from(&[("general.altSpace", json!(true))]).get("keys.altSpace"), Some(&json!(true)));
        assert_eq!(from(&[("keys.win", json!("Windows Start")), ("general.winSearch", json!(true))]).get("keys.win"), Some(&json!("Windows Start")));
    }

    #[test]
    fn masked_release_orders_mask_before_win_up() {
        let keys: Vec<(u16, bool)> = masked_release(LWIN).iter()
            .map(|i| unsafe { (i.Anonymous.ki.wVk.0, i.Anonymous.ki.dwFlags.contains(KEYEVENTF_KEYUP)) }).collect();
        assert_eq!(keys, [(MASK, false), (MASK, true), (LWIN as u16, true)]);
    }

    #[test]
    fn kind_for_letters() {
        assert_eq!([S, A, N, B, E].map(kind_for), [Some("search"), Some("quick"), Some("calendar"), Some("tray"), None]);
    }

    #[test]
    fn set_reads_new_ids() {
        let (menu, search) = (WIN_MENU.load(Ordering::Relaxed), WIN_SEARCH.load(Ordering::Relaxed));
        set("keys.win", &serde_json::json!("Search"));
        assert!(WIN_SEARCH.load(Ordering::Relaxed) && !WIN_MENU.load(Ordering::Relaxed));
        set("keys.win", &serde_json::json!("Windows Start"));
        assert!(!WIN_SEARCH.load(Ordering::Relaxed) && !WIN_MENU.load(Ordering::Relaxed));
        set("keys.win", &serde_json::json!("Start menu"));
        assert!(WIN_MENU.load(Ordering::Relaxed) && !WIN_SEARCH.load(Ordering::Relaxed));
        set("keys.winA", &serde_json::json!(false));
        assert!(!WIN_A.load(Ordering::Relaxed));
        set("keys.winA", &serde_json::json!(true));
        WIN_MENU.store(menu, Ordering::Relaxed);
        WIN_SEARCH.store(search, Ordering::Relaxed);
    }
}
