//! Commands only for the foreground window retained by the menu bar.
use super::{app_window, lock, pid_of, windows_of};
use std::sync::Mutex;
use windows::Win32::Foundation::{HWND, LPARAM, RECT, WPARAM};
use windows::Win32::UI::WindowsAndMessaging::*;

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn halves_and_quarters_share_the_seam_on_negative_displays() {
        let area = RECT {
            left: -1919,
            top: 24,
            right: 0,
            bottom: 1015,
        };
        let a = tile(area, area, "tl").unwrap();
        let b = tile(area, area, "br").unwrap();
        assert_eq!((a.right, a.bottom), (b.left, b.top));
        assert_eq!((a.left, a.top, b.right, b.bottom), (-1919, 24, 0, 1015));
        assert!(tile(area, area, "invalid").is_none());
    }
    #[test]
    fn native_labels_strip_mnemonics_and_preserve_shortcut_hints() {
        assert_eq!(
            caption("&Save && Close\tCtrl+S"),
            ("Save & Close".into(), "Ctrl+S".into())
        );
        assert_eq!(group("Bearbeiten"), Some("edit"));
        assert_eq!(group("Unknown"), None);
    }
}

fn caption(raw: &str) -> (String, String) {
    let (label, hint) = raw.split_once('\t').unwrap_or((raw, ""));
    (
        label
            .replace("&&", "\0")
            .replace('&', "")
            .replace('\0', "&")
            .trim()
            .into(),
        hint.into(),
    )
}
fn group(label: &str) -> Option<&'static str> {
    match label.to_lowercase().as_str() {
        "file" | "datei" | "fichier" | "archivo" => Some("file"),
        "edit" | "bearbeiten" | "édition" | "edición" => Some("edit"),
        "view" | "ansicht" | "affichage" | "ver" => Some("view"),
        _ => None,
    }
}
#[derive(Clone, serde::Serialize)]
pub(super) struct Native {
    group: &'static str,
    label: String,
    id: u32,
    hint: String,
    enabled: bool,
}
fn item(menu: HMENU, pos: i32) -> (String, String) {
    let mut buf = [0; 300];
    let len = unsafe { GetMenuStringW(menu, pos as u32, Some(&mut buf), MF_BYPOSITION) }.max(0);
    caption(&String::from_utf16_lossy(&buf[..len as usize]))
}
// Only export real menu items. Never guess a shortcut or send arbitrary IDs.
pub(super) fn native(h: HWND) -> Vec<Native> {
    let mut rows = Vec::new();
    unsafe {
        let bar = GetMenu(h);
        if bar.is_invalid() {
            return rows;
        }
        for i in 0..GetMenuItemCount(Some(bar)).min(32) {
            let Some(section) = group(&item(bar, i).0) else {
                continue;
            };
            let menu = GetSubMenu(bar, i);
            if menu.is_invalid() {
                continue;
            }
            for j in 0..GetMenuItemCount(Some(menu)).min(64) {
                let id = GetMenuItemID(menu, j);
                if id == 0 || id > 65535 {
                    continue;
                }
                let state = GetMenuState(menu, j as u32, MF_BYPOSITION);
                if state == u32::MAX || state & MF_SEPARATOR.0 != 0 {
                    continue;
                }
                let (label, hint) = item(menu, j);
                if label.is_empty() {
                    continue;
                }
                let key = label.trim_end_matches(['.', '…']).to_lowercase();
                if matches!(key.as_str(), "exit" | "quit" | "beenden" | "close window") {
                    continue;
                }
                let g = if matches!(key.as_str(), "preferences" | "settings" | "einstellungen") {
                    "app"
                } else {
                    section
                };
                rows.push(Native {
                    group: g,
                    label,
                    id,
                    hint,
                    enabled: state & (MF_DISABLED | MF_GRAYED).0 == 0,
                });
            }
        }
    }
    rows
}

#[derive(Clone, serde::Serialize)]
pub(super) struct Window {
    hwnd: isize,
    title: String,
}
pub(super) fn list(pid: u32) -> Vec<Window> {
    windows_of(pid)
        .into_iter()
        .map(|h| {
            let mut buf = [0; 256];
            let n = unsafe { GetWindowTextW(h, &mut buf) }.max(0) as usize;
            Window {
                hwnd: h.0 as isize,
                title: String::from_utf16_lossy(&buf[..n]),
            }
        })
        .collect()
}
pub(super) fn area(h: HWND) -> RECT {
    use windows::Win32::Graphics::Gdi::*;
    let mut info = MONITORINFO {
        cbSize: size_of::<MONITORINFO>() as u32,
        ..Default::default()
    };
    unsafe {
        let _ = GetMonitorInfoW(MonitorFromWindow(h, MONITOR_DEFAULTTONEAREST), &mut info);
    }
    info.rcWork
}
pub(crate) fn tile(a: RECT, r: RECT, position: &str) -> Option<RECT> {
    let (width, height) = (a.right - a.left, a.bottom - a.top);
    if width <= 0 || height <= 0 {
        return None;
    }
    if position == "center" {
        let w = (r.right - r.left).min(width);
        let h = (r.bottom - r.top).min(height);
        let x = a.left + (width - w) / 2;
        let y = a.top + (height - h) / 2;
        return Some(RECT {
            left: x,
            top: y,
            right: x + w,
            bottom: y + h,
        });
    }
    if position == "fill" {
        return Some(a);
    }
    if !matches!(position, "l" | "r" | "t" | "b" | "tl" | "tr" | "bl" | "br") {
        return None;
    }
    let mut out = a;
    if position.contains('l') {
        out.right = a.left + width / 2
    }
    if position.contains('r') {
        out.left = a.left + width / 2
    }
    if position.contains('t') {
        out.bottom = a.top + height / 2
    }
    if position.contains('b') {
        out.top = a.top + height / 2
    }
    Some(out)
}
pub(super) fn run(h: HWND, pid: u32, what: &str) -> Result<(), String> {
    let (action, value) = what.split_once(':').unwrap_or((what, ""));
    unsafe {
        match action {
            "native" => {
                let id = value.parse::<u32>().map_err(|_| "Invalid command")?;
                if !native(h).iter().any(|a| a.id == id && a.enabled) {
                    return Err("Command unavailable".into());
                }
                let _ = SetForegroundWindow(h);
                PostMessageW(Some(h), WM_COMMAND, WPARAM(id as usize), LPARAM(0))
                    .map_err(|e| e.message())?;
            }
            "tile" => {
                let a = area(h);
                if IsZoomed(h).as_bool() {
                    let _ = ShowWindow(h, SW_RESTORE);
                }
                let mut r = RECT::default();
                GetWindowRect(h, &mut r).map_err(|e| e.message())?;
                let t = tile(a, r, value).ok_or("Invalid placement")?;
                SetWindowPos(
                    h,
                    None,
                    t.left,
                    t.top,
                    t.right - t.left,
                    t.bottom - t.top,
                    SWP_NOZORDER | SWP_NOACTIVATE,
                )
                .map_err(|e| e.message())?;
            }
            "display" => super::to_display(h, Some(value.parse().map_err(|_| "Invalid display")?))?,
            "topmost" => {
                let on = GetWindowLongW(h, GWL_EXSTYLE) as u32 & WS_EX_TOPMOST.0 != 0;
                SetWindowPos(
                    h,
                    Some(if on { HWND_NOTOPMOST } else { HWND_TOPMOST }),
                    0,
                    0,
                    0,
                    0,
                    SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
                )
                .map_err(|e| e.message())?;
            }
            "select" | "bring" => {
                let wins = windows_of(pid);
                let mut target = h;
                if action == "select" {
                    let id = value.parse::<isize>().map_err(|_| "Invalid window")?;
                    target = *wins
                        .iter()
                        .find(|w| w.0 as isize == id)
                        .ok_or("Window closed")?;
                }
                for w in wins
                    .into_iter()
                    .rev()
                    .filter(|w| action == "bring" || *w == target)
                {
                    if IsIconic(w).as_bool() {
                        let _ = ShowWindowAsync(w, SW_RESTORE);
                    }
                    let _ = SetWindowPos(
                        w,
                        Some(HWND_TOP),
                        0,
                        0,
                        0,
                        0,
                        SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
                    );
                }
                let _ = SetForegroundWindow(target);
            }
            "others" => {
                for w in crate::icons::z_order() {
                    let p = pid_of(w);
                    if p != pid
                        && p != std::process::id()
                        && app_window(w)
                        && !IsIconic(w).as_bool()
                    {
                        lock(&HIDDEN).push((w.0 as isize, p));
                        let _ = ShowWindowAsync(w, SW_MINIMIZE);
                    }
                }
            }
            _ => return Err("Unknown window command".into()),
        }
    }
    Ok(())
}
static HIDDEN: Mutex<Vec<(isize, u32)>> = Mutex::new(Vec::new());
pub(super) fn hide(h: HWND, pid: u32) {
    unsafe {
        if !IsIconic(h).as_bool() {
            lock(&HIDDEN).push((h.0 as isize, pid));
            let _ = ShowWindowAsync(h, SW_MINIMIZE);
        }
    }
}
pub(super) fn restore() {
    for (id, pid) in std::mem::take(&mut *lock(&HIDDEN)) {
        let w = HWND(id as _);
        if pid_of(w) == pid && unsafe { IsIconic(w) }.as_bool() {
            unsafe {
                let _ = ShowWindowAsync(w, SW_RESTORE);
            }
        }
    }
}

// Read only on an explicit Clipboard History click. Return short text previews,
// never store clipboard data in settings or the command search index.
#[tauri::command]
pub async fn clipboard_menu(
    window: tauri::WebviewWindow,
    pick: Option<String>,
) -> Result<Vec<(String, String)>, String> {
    use windows::ApplicationModel::DataTransfer::{Clipboard, SetHistoryItemAsContentStatus};
    if !matches!(window.label(), "panel" | "menu") {
        return Err("Only available from Edit or Windows Search".into());
    }
    let _com = crate::icons::ComApartment::enter();
    if !Clipboard::IsHistoryEnabled().unwrap_or(false) {
        return Err("Clipboard history is off".into());
    }
    let items = Clipboard::GetHistoryItemsAsync()
        .and_then(|op| op.join())
        .and_then(|r| r.Items())
        .map_err(|e| e.message())?;
    let mut rows = Vec::new();
    for item in items.into_iter().take(20) {
        let Ok(id) = item.Id() else { continue };
        if let Some(ref target) = pick {
            if id.to_string_lossy() == *target {
                return match Clipboard::SetHistoryItemAsContent(&item) {
                    Ok(SetHistoryItemAsContentStatus::Success) => Ok(rows),
                    _ => Err("Clipboard item unavailable".into()),
                };
            }
        } else if let Ok(text) = item
            .Content()
            .and_then(|c| c.GetTextAsync())
            .and_then(|op| op.join())
        {
            rows.push((
                id.to_string_lossy(),
                text.to_string_lossy().chars().take(75).collect(),
            ));
        }
    }
    if pick.is_some() {
        return Err("Clipboard item expired".into());
    }
    Ok(rows)
}

#[tauri::command]
pub fn app_dark(change: Option<bool>) -> Result<bool, String> {
    use windows::Win32::System::Registry::*;
    use windows::core::w;
    let path = w!(r"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize");
    let name = w!("AppsUseLightTheme");
    let mut value = 1u32;
    let mut size = 4;
    unsafe {
        if let Some(dark) = change {
            value = u32::from(!dark);
            RegSetKeyValueW(
                HKEY_CURRENT_USER,
                path,
                name,
                REG_DWORD.0,
                Some((&value as *const u32).cast()),
                4,
            )
            .ok()
            .map_err(|e| e.message())?;
            let _ = SendMessageTimeoutW(
                HWND_BROADCAST,
                WM_SETTINGCHANGE,
                WPARAM(0),
                LPARAM(w!("ImmersiveColorSet").as_ptr() as isize),
                SMTO_ABORTIFHUNG,
                100,
                None,
            );
        } else {
            RegGetValueW(
                HKEY_CURRENT_USER,
                path,
                name,
                RRF_RT_REG_DWORD,
                None,
                Some((&mut value as *mut u32).cast()),
                Some(&mut size),
            )
            .ok()
            .map_err(|e| e.message())?;
        }
    }
    Ok(value == 0)
}
