//! The tray host: a hidden `Shell_TrayWnd`
//! kept first in z-order receives every app's Shell_NotifyIcon call, mirrors the icons into the dock,
//! and forwards each message to Explorer's own tray, which stays complete.

/// The wire forms shell32 sends in WM_COPYDATA. Handles are 32-bit on the wire.
pub mod wire {
    pub const SIGNATURE: u32 = 0x3475_3423;
    pub const NIM_ADD: u32 = 0;
    pub const NIM_MODIFY: u32 = 1;
    pub const NIM_DELETE: u32 = 2;
    pub const NIM_SETVERSION: u32 = 4;
    pub const NIF_MESSAGE: u32 = 0x01;
    pub const NIF_ICON: u32 = 0x02;
    pub const NIF_TIP: u32 = 0x04;
    pub const NIF_STATE: u32 = 0x08;
    pub const NIF_GUID: u32 = 0x20;
    pub const NIS_HIDDEN: u32 = 0x01;

    // NOTIFYICONDATAW with 32-bit handles, as it sits after the 8-byte SHELLTRAYDATA header.
    const HWND: usize = 4;
    const UID: usize = 8;
    const FLAGS: usize = 12;
    const CALLBACK: usize = 16;
    const ICON: usize = 20;
    const TIP: usize = 24; // 128 UTF-16 units
    const STATE: usize = 280;
    const STATE_MASK: usize = 284;
    const VERSION: usize = 800; // the uTimeout / uVersion union
    const GUID: usize = 936;
    /// Header (signature, message) + NOTIFYICONDATAW up to the end of guidItem.
    pub const MIN_TRAY: usize = 8 + GUID + 16;

    #[derive(Debug, Clone, PartialEq, Default)]
    pub struct Nid {
        pub hwnd: u32,
        pub uid: u32,
        pub flags: u32,
        pub callback: u32,
        pub icon: u32,
        pub tip: String,
        pub state: u32,
        pub state_mask: u32,
        pub version: u32,
        pub guid: Option<[u8; 16]>,
    }

    fn u32_at(b: &[u8], at: usize) -> u32 {
        u32::from_le_bytes([b[at], b[at + 1], b[at + 2], b[at + 3]])
    }

    fn text_at(b: &[u8], at: usize, units: usize) -> String {
        let s: Vec<u16> = (0..units).map(|i| u16::from_le_bytes([b[at + 2 * i], b[at + 2 * i + 1]])).take_while(|&u| u != 0).collect();
        String::from_utf16_lossy(&s)
    }

    /// dwData 1: `(dwMessage, data)`, or None if it is not a tray message this host understands.
    /// Only the fields the flags name are meaningful; the rest are read as they are.
    pub fn notify(b: &[u8]) -> Option<(u32, Nid)> {
        if b.len() < MIN_TRAY || u32_at(b, 0) != SIGNATURE {
            return None;
        }
        let n = &b[8..];
        let flags = u32_at(n, FLAGS);
        let mut guid = [0u8; 16];
        guid.copy_from_slice(&n[GUID..GUID + 16]);
        Some((u32_at(b, 4), Nid {
            hwnd: u32_at(n, HWND),
            uid: u32_at(n, UID),
            flags,
            callback: u32_at(n, CALLBACK),
            icon: u32_at(n, ICON),
            tip: text_at(n, TIP, 128),
            state: u32_at(n, STATE),
            state_mask: u32_at(n, STATE_MASK),
            version: u32_at(n, VERSION),
            guid: (flags & NIF_GUID != 0 && guid != [0; 16]).then_some(guid),
        }))
    }

    /// dwData 3 (Shell_NotifyIconGetRect): `(which, hwnd, uid, guid)`; which 1 asks for the top left
    /// corner, 2 for the bottom right.
    pub fn ident(b: &[u8]) -> Option<(u32, u32, u32, Option<[u8; 16]>)> {
        if b.len() < 40 || u32_at(b, 0) != SIGNATURE {
            return None;
        }
        let mut guid = [0u8; 16];
        guid.copy_from_slice(&b[24..40]);
        Some((u32_at(b, 4), u32_at(b, 16), u32_at(b, 20), (guid != [0; 16]).then_some(guid)))
    }

    /// The point Shell_NotifyIconGetRect's caller unpacks: x in the low word, y in the high word.
    pub fn point(x: i32, y: i32) -> isize {
        ((x as u16 as u32) | ((y as u16 as u32) << 16)) as i32 as isize
    }
}

/// How a click reaches the icon's owner, as Explorer posts it.
pub mod click {
    pub const WM_CONTEXTMENU: u32 = 0x007B;
    pub const WM_LBUTTONDOWN: u32 = 0x0201;
    pub const WM_LBUTTONUP: u32 = 0x0202;
    pub const WM_LBUTTONDBLCLK: u32 = 0x0203;
    pub const WM_RBUTTONDOWN: u32 = 0x0204;
    pub const WM_RBUTTONUP: u32 = 0x0205;
    pub const NIN_SELECT: u32 = 0x0400;

    #[derive(Debug, Clone, Copy, PartialEq)]
    pub enum Kind {
        Left,
        Double,
        Right,
    }

    /// The events of one click, in order. Version 3+ icons also get NIN_SELECT / WM_CONTEXTMENU.
    pub fn events(kind: Kind, version: u32) -> Vec<u32> {
        let modern = version >= 3;
        match kind {
            Kind::Left => [WM_LBUTTONDOWN, WM_LBUTTONUP].into_iter().chain(modern.then_some(NIN_SELECT)).collect(),
            Kind::Double => vec![WM_LBUTTONDBLCLK, WM_LBUTTONUP],
            Kind::Right => [WM_RBUTTONDOWN, WM_RBUTTONUP].into_iter().chain(modern.then_some(WM_CONTEXTMENU)).collect(),
        }
    }

    /// (wParam, lParam) of the callback message. Version 4: x, y in wParam, event and uID in lParam.
    /// Older: uID in wParam, the event in lParam.
    pub fn params(event: u32, uid: u32, version: u32, x: i32, y: i32) -> (usize, isize) {
        if version >= 4 {
            (((x as u16 as u32) | ((y as u16 as u32) << 16)) as usize, ((event & 0xffff) | ((uid & 0xffff) << 16)) as isize)
        } else {
            (uid as usize, event as isize)
        }
    }
}

/// Windows' own choice of which tray icons show on the taskbar
/// (Settings > Personalization > Taskbar > Other system tray icons).
pub mod promoted {
    #[derive(Debug, Clone, PartialEq, Default)]
    pub struct Entry {
        /// Full, lower-case path with the known-folder prefix resolved.
        pub exe: String,
        pub uid: Option<u32>,
        pub guid: Option<[u8; 16]>,
        pub promoted: bool,
    }

    /// `{GUID}\rest` with the known folder's path put in, lower case. `folder` resolves a GUID
    /// in its braces form ("{6D809377-...}").
    pub fn resolve(path: &str, folder: impl Fn(&str) -> Option<String>) -> String {
        let out = match path.strip_prefix('{').and_then(|p| p.split_once('}')) {
            Some((id, rest)) => match folder(&format!("{{{id}}}")) {
                Some(base) => format!("{}{}", base.trim_end_matches('\\'), rest),
                None => path.to_string(),
            },
            None => path.to_string(),
        };
        out.to_lowercase()
    }

    /// Whether an icon (owner exe, uID, GUID) is promoted. A GUID match wins; else exe + uID.
    pub fn is_promoted(entries: &[Entry], exe: &str, uid: u32, guid: Option<[u8; 16]>) -> bool {
        let exe = exe.to_lowercase();
        if let Some(g) = guid {
            if let Some(e) = entries.iter().find(|e| e.guid == Some(g)) {
                return e.promoted;
            }
        }
        entries.iter().any(|e| e.promoted && e.exe == exe && e.uid.is_none_or(|u| u == uid))
    }
}

use serde::Serialize;
use std::sync::atomic::{AtomicIsize, AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use tauri::{AppHandle, Emitter};
use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, RECT, WPARAM};
use windows::Win32::System::DataExchange::COPYDATASTRUCT;
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::UI::WindowsAndMessaging::*;
use windows::core::{PCWSTR, w};

/// Window property that marks our host, so lookups of Explorer's tray skip it (shell::primary_tray).
pub const MARK: PCWSTR = w!("TaskbarStudio.TrayHost");

pub fn is_host(h: HWND) -> bool {
    unsafe { !GetPropW(h, MARK).is_invalid() }
}

/// One app icon as the host keeps it. `icon` is our own copy (CopyIcon) of the app's HICON.
struct Icon {
    id: u64,
    hwnd: u32,
    uid: u32,
    guid: Option<[u8; 16]>,
    callback: u32,
    version: u32,
    icon: isize,
    tip: String,
    hidden: bool,
    rev: u64,
    exe: String,
    studio: bool,
    /// Screen rect (physical px) where the dock last showed it; answers Shell_NotifyIconGetRect.
    rect: Option<[i32; 4]>,
}

/// What the pages get: everything but the handles.
#[derive(Serialize, Clone, PartialEq)]
pub struct View {
    pub id: u64,
    pub tip: String,
    pub pinned: bool,
    /// Changes when the picture changes; pages fetch `tray_icon` again then.
    pub rev: u64,
}

static APP: OnceLock<AppHandle> = OnceLock::new();
static HOST: AtomicIsize = AtomicIsize::new(0);
static EXPLORER: AtomicIsize = AtomicIsize::new(0);
static NEXT: AtomicU64 = AtomicU64::new(1);
static ICONS: Mutex<Vec<Icon>> = Mutex::new(Vec::new());
static PROMOTED: Mutex<Vec<promoted::Entry>> = Mutex::new(Vec::new());
static LAST: Mutex<Vec<View>> = Mutex::new(Vec::new());

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

/// Starts the host on its own thread. Running apps are asked (TaskbarCreated) to add their icons again.
pub fn start(app: AppHandle) {
    let _ = APP.set(app);
    std::thread::Builder::new().name("tray-host".into()).spawn(run).ok();
}

fn run() {
    unsafe {
        let inst = GetModuleHandleW(None).unwrap_or_default().into();
        for class in [w!("Shell_TrayWnd"), w!("TrayNotifyWnd")] {
            RegisterClassW(&WNDCLASSW { lpfnWndProc: Some(proc), hInstance: inst, lpszClassName: class, ..Default::default() });
        }
        EXPLORER.store(crate::shell::primary_tray().0 as isize, Ordering::SeqCst);
        let Ok(host) = CreateWindowExW(WS_EX_TOPMOST | WS_EX_TOOLWINDOW, w!("Shell_TrayWnd"), PCWSTR::null(), WS_POPUP, 0, 0, 0, 0, None, None, Some(inst), None) else {
            return;
        };
        let _ = SetPropW(host, MARK, Some(windows::Win32::Foundation::HANDLE(1 as _)));
        let _ = CreateWindowExW(WINDOW_EX_STYLE(0), w!("TrayNotifyWnd"), PCWSTR::null(), WS_CHILD, 0, 0, 0, 0, Some(host), None, Some(inst), None);
        HOST.store(host.0 as isize, Ordering::SeqCst);
        load_promoted();
        tick(host);
        SetTimer(Some(host), 1, 250, None);
        let _ = SendNotifyMessageW(HWND_BROADCAST, taskbar_created(), WPARAM(0), LPARAM(0));
        let mut msg = MSG::default();
        while GetMessageW(&mut msg, None, 0, 0).0 > 0 {
            DispatchMessageW(&msg);
        }
    }
}

fn explorer() -> HWND {
    HWND(EXPLORER.load(Ordering::SeqCst) as _)
}

/// Keeps the host first among Shell_TrayWnd windows (FindWindow takes the first in z-order), at
/// Explorer's tray rectangle for anyone who measures it; re-finds Explorer's after a restart.
unsafe fn tick(host: HWND) {
    unsafe {
        refind();
        tick_order(host);
        // A new Explorer may have taken icons straight while its tray sat above ours: ask again,
        // once ours is first.
        if ASK_AGAIN.swap(false, Ordering::SeqCst) {
            let _ = SendNotifyMessageW(HWND_BROADCAST, taskbar_created(), WPARAM(0), LPARAM(0));
        }
    }
}

static ASK_AGAIN: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

fn taskbar_created() -> u32 {
    static ID: OnceLock<u32> = OnceLock::new();
    *ID.get_or_init(|| unsafe { RegisterWindowMessageW(w!("TaskbarCreated")) })
}

/// Re-finds Explorer's tray when it is gone (Explorer restarted); a new one asks apps again.
fn refind() {
    if unsafe { IsWindow(Some(explorer())) }.as_bool() {
        return;
    }
    let now = crate::shell::primary_tray();
    EXPLORER.store(now.0 as isize, Ordering::SeqCst);
    if !now.is_invalid() {
        ASK_AGAIN.store(true, Ordering::SeqCst);
    }
}

unsafe fn tick_order(host: HWND) {
    unsafe {
        let mut r = RECT::default();
        let _ = GetWindowRect(explorer(), &mut r);
        let mut mine = RECT::default();
        let _ = GetWindowRect(host, &mut mine);
        let first = FindWindowW(w!("Shell_TrayWnd"), None).unwrap_or_default() == host;
        if !first || mine != r {
            let keep = if mine == r { SWP_NOMOVE | SWP_NOSIZE } else { SET_WINDOW_POS_FLAGS(0) };
            let _ = SetWindowPos(host, Some(HWND_TOPMOST), r.left, r.top, r.right - r.left, r.bottom - r.top, keep | SWP_NOACTIVATE);
        }
    }
}

unsafe fn forward(msg: u32, wp: WPARAM, lp: LPARAM) -> LRESULT {
    unsafe {
        // Explorer restarting: its new tray may already be there before the next tick.
        refind();
        let to = explorer();
        if to.is_invalid() {
            return LRESULT(0);
        }
        if !InSendMessage().as_bool() {
            let _ = PostMessageW(Some(to), msg, wp, lp);
            return LRESULT(0);
        }
        let mut out = 0usize;
        SendMessageTimeoutW(to, msg, wp, lp, SMTO_ABORTIFHUNG, 3000, Some(&mut out));
        LRESULT(out as isize)
    }
}

unsafe extern "system" fn proc(hwnd: HWND, msg: u32, wp: WPARAM, lp: LPARAM) -> LRESULT {
    unsafe {
        if hwnd.0 as isize != HOST.load(Ordering::SeqCst) {
            return DefWindowProcW(hwnd, msg, wp, lp);
        }
        match msg {
            WM_COPYDATA => {
                let cds = &*(lp.0 as *const COPYDATASTRUCT);
                let data = if cds.lpData.is_null() { &[][..] } else { std::slice::from_raw_parts(cds.lpData as *const u8, cds.cbData as usize) };
                match cds.dwData {
                    1 => {
                        let ours = wire::notify(data).is_some_and(|(m, nid)| on_notify(m, nid));
                        let theirs = forward(msg, wp, lp);
                        if ours { LRESULT(1) } else { theirs }
                    }
                    3 => match wire::ident(data).and_then(|(which, h, uid, guid)| rect_of(h, uid, guid).map(|r| (which, r))) {
                        Some((2, r)) => LRESULT(wire::point(r[2], r[3])),
                        Some((_, r)) => LRESULT(wire::point(r[0], r[1])),
                        None => forward(msg, wp, lp),
                    },
                    _ => forward(msg, wp, lp),
                }
            }
            WM_TIMER => {
                tick(hwnd);
                reap();
                static N: AtomicU64 = AtomicU64::new(0);
                if N.fetch_add(1, Ordering::Relaxed) % 8 == 7 {
                    load_promoted();
                    publish();
                }
                LRESULT(0)
            }
            // The broadcast that asks apps to add their icons (ours, or a new Explorer's): not Explorer's to get.
            m if m == taskbar_created() => {
                refind();
                LRESULT(0)
            }
            WM_COMMAND | WM_ACTIVATEAPP => forward(msg, wp, lp),
            m if m >= WM_USER => forward(msg, wp, lp),
            _ => DefWindowProcW(hwnd, msg, wp, lp),
        }
    }
}

/// A 32-bit handle from the wire: Windows sign-extends handles to 64 bits.
fn wide(v: u32) -> *mut std::ffi::c_void {
    v as i32 as isize as _
}

fn same(i: &Icon, hwnd: u32, uid: u32, guid: Option<[u8; 16]>) -> bool {
    match (guid, i.guid) {
        (Some(g), Some(h)) => g == h,
        _ => i.hwnd == hwnd && i.uid == uid,
    }
}

/// Applies one Shell_NotifyIcon call to our icons. True when it changed (or confirmed) an icon.
fn on_notify(m: u32, nid: wire::Nid) -> bool {
    use wire::*;
    let ok = {
        let mut icons = lock(&ICONS);
        let at = icons.iter().position(|i| same(i, nid.hwnd, nid.uid, nid.guid));
        match m {
            NIM_ADD | NIM_MODIFY => {
                // A modify for an icon we never saw adds it: apps that ignore TaskbarCreated still show.
                if nid.hwnd == 0 || !unsafe { IsWindow(Some(HWND(wide(nid.hwnd)))) }.as_bool() {
                    return false;
                }
                let i = match at {
                    Some(i) => i,
                    None => {
                        let mut pid = 0;
                        unsafe { GetWindowThreadProcessId(HWND(wide(nid.hwnd)), Some(&mut pid)); }
                        icons.push(Icon {
                            studio: pid == std::process::id(),
                            id: NEXT.fetch_add(1, Ordering::SeqCst),
                            hwnd: nid.hwnd,
                            uid: nid.uid,
                            guid: nid.guid,
                            callback: 0,
                            version: 0,
                            icon: 0,
                            tip: String::new(),
                            hidden: false,
                            rev: 0,
                            exe: crate::icons::exe_of(HWND(wide(nid.hwnd))),
                            rect: None,
                        });
                        icons.len() - 1
                    }
                };
                let icon = &mut icons[i];
                icon.hwnd = nid.hwnd;
                if nid.flags & NIF_MESSAGE != 0 {
                    icon.callback = nid.callback;
                }
                if nid.flags & NIF_TIP != 0 {
                    icon.tip = nid.tip;
                }
                if nid.flags & NIF_STATE != 0 && nid.state_mask & NIS_HIDDEN != 0 {
                    icon.hidden = nid.state & NIS_HIDDEN != 0;
                }
                if nid.flags & NIF_ICON != 0 {
                    unsafe {
                        if icon.icon != 0 {
                            let _ = DestroyIcon(HICON(icon.icon as _));
                        }
                        icon.icon = if nid.icon == 0 { 0 } else { CopyIcon(HICON(wide(nid.icon))).map_or(0, |h| h.0 as isize) };
                    }
                    icon.rev += 1;
                }
                true
            }
            NIM_DELETE => match at {
                Some(i) => {
                    let gone = icons.remove(i);
                    if gone.icon != 0 {
                        let _ = unsafe { DestroyIcon(HICON(gone.icon as _)) };
                    }
                    true
                }
                None => false,
            },
            NIM_SETVERSION => {
                if let Some(i) = at {
                    icons[i].version = nid.version;
                }
                at.is_some()
            }
            _ => false,
        }
    };
    publish();
    ok
}

/// Drops icons whose owner window is gone (apps that quit without NIM_DELETE).
fn reap() {
    let gone = {
        let mut icons = lock(&ICONS);
        let before = icons.len();
        icons.retain(|i| {
            let alive = unsafe { IsWindow(Some(HWND(wide(i.hwnd)))) }.as_bool();
            if !alive && i.icon != 0 {
                let _ = unsafe { DestroyIcon(HICON(i.icon as _)) };
            }
            alive
        });
        icons.len() != before
    };
    if gone {
        publish();
    }
}

fn rect_of(hwnd: u32, uid: u32, guid: Option<[u8; 16]>) -> Option<[i32; 4]> {
    lock(&ICONS).iter().find(|i| same(i, hwnd, uid, guid)).and_then(|i| i.rect)
}

// Real IDs start at 1. Keep Studio reachable even if Explorer received its
// registration before our host started, or the native icon could not be copied.
const STUDIO: u64 = 0;

fn studio_first(icons: impl Iterator<Item = (bool, View)>) -> Vec<View> {
    let mut list = vec![View { id: STUDIO, tip: "Aervell".into(), pinned: false, rev: 0 }];
    for (studio, view) in icons {
        if studio {
            list[0].pinned |= view.pinned;
            if !view.tip.is_empty() {
                list[0].tip = view.tip;
            }
        } else {
            list.push(view);
        }
    }
    list
}

pub fn views() -> Vec<View> {
    let promoted = lock(&PROMOTED);
    let icons = lock(&ICONS);
    studio_first(icons.iter()
        .filter(|i| i.studio || (!i.hidden && i.icon != 0))
        .map(|i| (i.studio, View {
            id: i.id, tip: i.tip.clone(), pinned: promoted::is_promoted(&promoted, &i.exe, i.uid, i.guid), rev: i.rev,
        })))
}

/// Sends the icon list to every page when it changed.
fn publish() {
    let now = views();
    let mut last = lock(&LAST);
    if *last != now {
        *last = now.clone();
        if let Some(app) = APP.get() {
            let _ = app.emit("tray:icons", now);
        }
    }
}

fn load_promoted() {
    use windows::Win32::System::Registry::*;
    let mut out = Vec::new();
    unsafe {
        let mut root = HKEY::default();
        if RegOpenKeyExW(HKEY_CURRENT_USER, w!(r"Control Panel\NotifyIconSettings"), Some(0), KEY_READ, &mut root).is_err() {
            return;
        }
        let mut name = [0u16; 64];
        let mut index = 0;
        loop {
            let mut len = name.len() as u32;
            if RegEnumKeyExW(root, index, Some(windows::core::PWSTR(name.as_mut_ptr())), &mut len, None, None, None, None).is_err() {
                break;
            }
            index += 1;
            let sub = PCWSTR(name.as_ptr());
            let dword = |value: PCWSTR| {
                let mut v = 0u32;
                let mut size = 4u32;
                RegGetValueW(root, sub, value, RRF_RT_REG_DWORD, None, Some(&mut v as *mut u32 as _), Some(&mut size)).is_ok().then_some(v)
            };
            let bytes = |value: PCWSTR, rt| {
                let mut size = 0u32;
                if RegGetValueW(root, sub, value, rt, None, None, Some(&mut size)).is_err() {
                    return None;
                }
                let mut buf = vec![0u8; size as usize];
                RegGetValueW(root, sub, value, rt, None, Some(buf.as_mut_ptr().cast()), Some(&mut size)).ok().ok()?;
                buf.truncate(size as usize);
                Some(buf)
            };
            let path = bytes(w!("ExecutablePath"), RRF_RT_REG_SZ).map(|b| {
                let units: Vec<u16> = b.chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).take_while(|&u| u != 0).collect();
                String::from_utf16_lossy(&units)
            });
            let Some(path) = path else { continue };
            let guid = bytes(w!("IconGuid"), RRF_RT_REG_BINARY).and_then(|b| <[u8; 16]>::try_from(b.as_slice()).ok());
            out.push(promoted::Entry {
                exe: promoted::resolve(&path, known_folder),
                uid: dword(w!("UID")),
                guid,
                promoted: dword(w!("IsPromoted")) == Some(1),
            });
        }
        let _ = RegCloseKey(root);
    }
    *lock(&PROMOTED) = out;
}

/// The path of a known folder given as "{GUID}".
pub(crate) fn known_folder(id: &str) -> Option<String> {
    use windows::Win32::UI::Shell::{KNOWN_FOLDER_FLAG, SHGetKnownFolderPath};
    let hex: String = id.chars().filter(|c| c.is_ascii_hexdigit()).collect();
    let guid = windows::core::GUID::from_u128(u128::from_str_radix(&hex, 16).ok()?);
    unsafe {
        let p = SHGetKnownFolderPath(&guid, KNOWN_FOLDER_FLAG(0), None).ok()?;
        let s = p.to_string().ok();
        windows::Win32::System::Com::CoTaskMemFree(Some(p.0 as _));
        s
    }
}

/// The icon's picture: width u32 LE, height u32 LE, RGBA rows (the `icon` command's format).
pub fn picture(id: u64) -> Vec<u8> {
    let icon = lock(&ICONS).iter().find(|i| i.id == id).map(|i| i.icon).unwrap_or(0);
    if icon == 0 {
        return Vec::new();
    }
    let Some((w, h, px)) = (unsafe { pixels(HICON(icon as _)) }) else { return Vec::new() };
    let mut out = Vec::with_capacity(8 + px.len());
    out.extend_from_slice(&w.to_le_bytes());
    out.extend_from_slice(&h.to_le_bytes());
    out.extend(px);
    out
}

/// RGBA of an icon; icons without alpha take it from their mask.
unsafe fn pixels(icon: HICON) -> Option<(u32, u32, Vec<u8>)> {
    use windows::Win32::Graphics::Gdi::*;
    unsafe {
        let mut ii = ICONINFO::default();
        GetIconInfo(icon, &mut ii).ok()?;
        let read = |bmp: HBITMAP| -> Option<(i32, i32, Vec<u8>)> {
            let mut bm = BITMAP::default();
            GetObjectW(bmp.into(), size_of::<BITMAP>() as i32, Some(&mut bm as *mut _ as _));
            let (w, h) = (bm.bmWidth, bm.bmHeight);
            if w <= 0 || h <= 0 {
                return None;
            }
            let mut bi = BITMAPINFO {
                bmiHeader: BITMAPINFOHEADER { biSize: size_of::<BITMAPINFOHEADER>() as u32, biWidth: w, biHeight: -h, biPlanes: 1, biBitCount: 32, biCompression: BI_RGB.0, ..Default::default() },
                ..Default::default()
            };
            let mut px = vec![0u8; (w * h * 4) as usize];
            let dc = GetDC(None);
            let lines = GetDIBits(dc, bmp, 0, h as u32, Some(px.as_mut_ptr() as _), &mut bi, DIB_RGB_COLORS);
            ReleaseDC(None, dc);
            (lines > 0).then_some((w, h, px))
        };
        let color = if ii.hbmColor.is_invalid() { None } else { read(ii.hbmColor) };
        let mask = read(ii.hbmMask);
        if !ii.hbmColor.is_invalid() {
            let _ = DeleteObject(ii.hbmColor.into());
        }
        let _ = DeleteObject(ii.hbmMask.into());
        let (w, h, mut px) = color?;
        if px.chunks(4).all(|c| c[3] == 0) {
            let (_, _, m) = mask?;
            for (c, k) in px.chunks_mut(4).zip(m.chunks(4)) {
                c[3] = if k[0] == 0 { 255 } else { 0 };
            }
        }
        for c in px.chunks_mut(4) {
            c.swap(0, 2);
        }
        Some((w as u32, h as u32, px))
    }
}

/// Clicks an icon like Explorer does. `rect` is where the dock shows it (physical screen px).
fn click(id: u64, kind: click::Kind, rect: [i32; 4], [x, y]: [i32; 2]) {
    let target = {
        let mut icons = lock(&ICONS);
        let Some(i) = icons.iter_mut().find(|i| i.id == id) else { return };
        i.rect = Some(rect);
        (i.hwnd, i.uid, i.callback, i.version)
    };
    let (hwnd, uid, callback, version) = target;
    if callback == 0 {
        return;
    }
    unsafe {
        let mut pid = 0;
        GetWindowThreadProcessId(HWND(wide(hwnd)), Some(&mut pid));
        let _ = windows::Win32::UI::WindowsAndMessaging::AllowSetForegroundWindow(pid);
        for e in click::events(kind, version) {
            let (wp, lp) = click::params(e, uid, version, x, y);
            let _ = PostMessageW(Some(HWND(wide(hwnd))), callback, WPARAM(wp), LPARAM(lp));
        }
    }
}

#[tauri::command]
pub fn tray_icons() -> Vec<View> {
    views()
}

#[tauri::command]
pub fn tray_icon(id: u64) -> tauri::ipc::Response {
    tauri::ipc::Response::new(picture(id))
}

/// `rect`: the icon in the calling page, CSS px (x, y, w, h); made a screen rect here.
#[tauri::command]
pub async fn tray_click(id: u64, kind: String, rect: [f64; 4], point: Option<[f64; 2]>, window: tauri::WebviewWindow) {
    let kind = match kind.as_str() {
        "right" => click::Kind::Right,
        "double" => click::Kind::Double,
        _ => click::Kind::Left,
    };
    let [cx, cy] = point.unwrap_or([rect[0] + rect[2] / 2., rect[1] + rect[3] / 2.]);
    if kind == click::Kind::Right && window.label() == "panel" {
        crate::panels::tray_context();
    }
    if id == STUDIO {
        use tauri::Manager;
        let app = window.app_handle();
        match kind {
            click::Kind::Left => { let _ = crate::show_settings_on_main(app, None); }
            click::Kind::Right => {
                if let Some(menu) = app.try_state::<tauri::menu::Menu<tauri::Wry>>() {
                    let at = tauri::LogicalPosition::new(cx, cy);
                    let _ = window.popup_menu_at(menu.inner(), at);
                }
            }
            click::Kind::Double => {} // First click already opened settings.
        }
        return;
    }
    let (Ok(pos), Ok(s)) = (window.inner_position(), window.scale_factor()) else { return };
    let x = |v: f64| pos.x + (v * s).round() as i32;
    let y = |v: f64| pos.y + (v * s).round() as i32;
    click(id, kind, [x(rect[0]), y(rect[1]), x(rect[0]+rect[2]), y(rect[1]+rect[3])], [x(cx), y(cy)]);
}

#[cfg(test)]
mod tests {
    use super::click::{self, Kind};
    use super::promoted::{self, Entry};
    use super::wire;

    #[test]
    fn studio_first_even_before_registration_and_only_once_afterwards() {
        use super::{studio_first, View};
        let initial = studio_first(std::iter::empty());
        assert_eq!(initial.len(), 1);
        assert_eq!(initial[0].id, 0);
        assert!(!initial[0].pinned);
        let other = View { id: 7, tip: "Aervell".into(), pinned: false, rev: 1 };
        let own = View { id: 9, tip: "Aervell\nWarning".into(), pinned: true, rev: 2 };
        let list = studio_first([(false, other), (true, own.clone()), (true, own)].into_iter());
        assert_eq!(list.len(), 2);
        assert_eq!(list[0].id, 0);
        assert!(list[0].pinned);
        assert!(list[0].tip.contains("Warning"));
        assert_eq!(list[1].id, 7);
    }

    fn tray_message(msg: u32, f: impl FnOnce(&mut [u8])) -> Vec<u8> {
        let mut b = vec![0u8; 8 + 956];
        b[0..4].copy_from_slice(&wire::SIGNATURE.to_le_bytes());
        b[4..8].copy_from_slice(&msg.to_le_bytes());
        f(&mut b[8..]);
        b
    }

    fn put(b: &mut [u8], at: usize, v: u32) {
        b[at..at + 4].copy_from_slice(&v.to_le_bytes());
    }

    #[test]
    fn reads_an_add_with_tip_icon_and_callback() {
        let b = tray_message(wire::NIM_ADD, |n| {
            put(n, 0, 956);
            put(n, 4, 0x0004_1a2c);
            put(n, 8, 7);
            put(n, 12, wire::NIF_MESSAGE | wire::NIF_ICON | wire::NIF_TIP);
            put(n, 16, 0x8001);
            put(n, 20, 0x0003_0f11);
            for (i, u) in "Steam".encode_utf16().enumerate() {
                n[24 + 2 * i..26 + 2 * i].copy_from_slice(&u.to_le_bytes());
            }
        });
        let (msg, nid) = wire::notify(&b).unwrap();
        assert_eq!(msg, wire::NIM_ADD);
        assert_eq!((nid.hwnd, nid.uid, nid.callback, nid.icon), (0x0004_1a2c, 7, 0x8001, 0x0003_0f11));
        assert_eq!(nid.tip, "Steam");
        assert_eq!(nid.guid, None);
    }

    #[test]
    fn reads_state_version_and_guid() {
        let b = tray_message(wire::NIM_SETVERSION, |n| {
            put(n, 12, wire::NIF_STATE | wire::NIF_GUID);
            put(n, 280, wire::NIS_HIDDEN);
            put(n, 284, wire::NIS_HIDDEN);
            put(n, 800, 4);
            n[936..952].copy_from_slice(&[9; 16]);
        });
        let (msg, nid) = wire::notify(&b).unwrap();
        assert_eq!(msg, wire::NIM_SETVERSION);
        assert_eq!((nid.state, nid.state_mask, nid.version), (1, 1, 4));
        assert_eq!(nid.guid, Some([9; 16]));
    }

    #[test]
    fn refuses_short_or_foreign_data() {
        assert!(wire::notify(&[0u8; 100]).is_none());
        let mut b = tray_message(0, |_| {});
        b[0] = 0;
        assert!(wire::notify(&b).is_none());
    }

    #[test]
    fn reads_a_get_rect_request() {
        let mut b = vec![0u8; 40];
        b[0..4].copy_from_slice(&wire::SIGNATURE.to_le_bytes());
        put(&mut b, 4, 2);
        put(&mut b, 8, 40);
        put(&mut b, 16, 0x1234);
        put(&mut b, 20, 5);
        assert_eq!(wire::ident(&b), Some((2, 0x1234, 5, None)));
    }

    #[test]
    fn wire_handles_are_sign_extended() {
        assert_eq!(super::wide(0x0004_1a2c) as isize, 0x0004_1a2c);
        assert_eq!(super::wide(0xffff_ff00) as isize, -256);
    }

    #[test]
    fn packs_points_like_makelparam() {
        assert_eq!(wire::point(1800, 1040), (1800 | (1040 << 16)) as isize);
        // A left screen at negative x keeps its sign through GET_X_LPARAM.
        let p = wire::point(-100, 20) as i32;
        assert_eq!(((p & 0xffff) as i16, (p >> 16) as i16), (-100, 20));
    }

    #[test]
    fn click_events_follow_the_version() {
        assert_eq!(click::events(Kind::Left, 0), vec![click::WM_LBUTTONDOWN, click::WM_LBUTTONUP]);
        assert_eq!(click::events(Kind::Left, 4), vec![click::WM_LBUTTONDOWN, click::WM_LBUTTONUP, click::NIN_SELECT]);
        assert_eq!(click::events(Kind::Right, 3), vec![click::WM_RBUTTONDOWN, click::WM_RBUTTONUP, click::WM_CONTEXTMENU]);
    }

    #[test]
    fn click_params_follow_the_version() {
        assert_eq!(click::params(click::WM_LBUTTONUP, 7, 0, 10, 20), (7, click::WM_LBUTTONUP as isize));
        assert_eq!(click::params(click::WM_CONTEXTMENU, 7, 4, 10, 20), ((10 | (20 << 16)) as usize, (click::WM_CONTEXTMENU | (7 << 16)) as isize));
    }

    #[test]
    fn resolves_known_folder_paths() {
        let folder = |id: &str| (id == "{6D809377-6AF0-444B-8957-A3773F02200E}").then(|| r"C:\Program Files".to_string());
        assert_eq!(promoted::resolve(r"{6D809377-6AF0-444B-8957-A3773F02200E}\Steam\steam.exe", folder), r"c:\program files\steam\steam.exe");
        assert_eq!(promoted::resolve(r"C:\Tools\App.exe", folder), r"c:\tools\app.exe");
        assert_eq!(promoted::resolve(r"{00000000-0000-0000-0000-000000000000}\x.exe", folder), r"{00000000-0000-0000-0000-000000000000}\x.exe");
    }

    #[test]
    fn promoted_matches_guid_first_then_exe_and_uid() {
        let entries = vec![
            Entry { exe: r"c:\a\one.exe".into(), uid: Some(1), guid: None, promoted: true },
            Entry { exe: r"c:\a\one.exe".into(), uid: Some(2), guid: None, promoted: false },
            Entry { exe: r"c:\a\two.exe".into(), uid: None, guid: Some([3; 16]), promoted: false },
        ];
        assert!(promoted::is_promoted(&entries, r"C:\A\One.exe", 1, None));
        assert!(!promoted::is_promoted(&entries, r"C:\A\One.exe", 2, None));
        assert!(!promoted::is_promoted(&entries, r"c:\a\two.exe", 0, Some([3; 16])));
        assert!(!promoted::is_promoted(&entries, r"c:\a\three.exe", 1, None));
    }
}
