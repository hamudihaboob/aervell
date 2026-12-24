use crate::icons;
use std::path::Path;
use tauri::Manager;
use windows::core::{HSTRING, PCWSTR};
use windows::Win32::{
    Foundation::{HWND, LPARAM, WPARAM},
    Storage::FileSystem::{GetDriveTypeW, GetVolumePathNameW, FILE_FLAGS_AND_ATTRIBUTES},
    System::Com::{CoCreateInstance, CLSCTX_INPROC_SERVER},
    UI::{Shell::*, WindowsAndMessaging::*},
};

#[tauri::command]
pub async fn dock_close(app: tauri::AppHandle) -> Result<(), String> {
    app.get_webview_window("settings")
        .ok_or("Already closed")?
        .close()
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn winx_links() -> Vec<(u8, String, String)> {
    let Some(base) = std::env::var_os("LOCALAPPDATA") else {
        return vec![];
    };
    let _com = icons::ComApartment::enter();
    let mut links = vec![];
    for group in (1..=3).rev() {
        let dir = Path::new(&base).join(format!(r"Microsoft\Windows\WinX\Group{group}"));
        let Ok(entries) = std::fs::read_dir(dir) else {
            continue;
        };
        let mut files: Vec<_> = entries
            .flatten()
            .map(|e| e.path())
            .filter(|p| p.extension().is_some_and(|s| s.eq_ignore_ascii_case("lnk")))
            .collect();
        files.sort();
        for path in files.into_iter().rev() {
            let mut info = SHFILEINFOW::default();
            let path = path.to_string_lossy().into_owned();
            let ok = unsafe {
                SHGetFileInfoW(
                    &HSTRING::from(&path),
                    FILE_FLAGS_AND_ATTRIBUTES(0),
                    Some(&mut info),
                    size_of::<SHFILEINFOW>() as u32,
                    SHGFI_DISPLAYNAME,
                )
            };
            if ok == 0 {
                continue;
            }
            let buf = info.szDisplayName;
            let name = String::from_utf16_lossy(
                &buf[..buf.iter().position(|&x| x == 0).unwrap_or(buf.len())],
            );
            let label = name
                .split_once(" - ")
                .map_or(name.as_str(), |(_, s)| s)
                .trim_end_matches(".lnk");
            links.push((group, label.to_owned(), path));
        }
    }
    links
}

#[tauri::command]
pub async fn empty_bin(window: tauri::WebviewWindow) -> Result<(), String> {
    if window.label() != "panel" {
        return Err("Invalid caller".into());
    }
    let _com = icons::ComApartment::enter();
    // Keep the shell's native confirmation dialog.
    unsafe { SHEmptyRecycleBinW(None, PCWSTR::null(), 0) }.map_err(|e| e.message())
}

fn local_item(path: &str) -> bool {
    use std::path::{Component, Prefix};
    let mut parts = Path::new(path).components();
    matches!(parts.next(), Some(Component::Prefix(p)) if matches!(p.kind(), Prefix::Disk(_)))
        && matches!(parts.next(), Some(Component::RootDir))
        && parts.clone().next().is_some()
        && parts.all(|p| matches!(p, Component::Normal(_)))
        && !path.contains('\0')
}

fn shortcut_file(path: &Path, regular: bool) -> bool {
    regular
        && path
            .extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case("lnk") || ext.eq_ignore_ascii_case("url"))
}

#[tauri::command]
pub async fn recycle_drop(window: tauri::WebviewWindow, paths: Vec<String>) -> Result<(), String> {
    if !crate::bars::all()
        .iter()
        .any(|b| b.win.label() == window.label())
        || paths.is_empty()
        || !paths.iter().all(|p| local_item(p))
    {
        return Err("Only local files and folders can be recycled.".into());
    }
    // Dedicated STA for Explorer's file operation. Queue the whole selection before confirmation.
    std::thread::spawn(move || -> Result<(), String> {
        let _com = icons::ComApartment::enter();
        unsafe {
            let op: IFileOperation = CoCreateInstance(&FileOperation, None, CLSCTX_INPROC_SERVER)
                .map_err(|e| e.message())?;
            op.SetOperationFlags(FOFX_RECYCLEONDELETE | FOF_ALLOWUNDO | FOFX_ADDUNDORECORD)
                .map_err(|e| e.message())?;
            for path in &paths {
                let name = HSTRING::from(path);
                let mut root = [0u16; 1024];
                GetVolumePathNameW(&name, &mut root).map_err(|e| e.message())?;
                if GetDriveTypeW(PCWSTR(root.as_ptr())) != 3 {
                    return Err("Only files on fixed local drives can be recycled here.".into());
                }
                let item: IShellItem =
                    SHCreateItemFromParsingName(&name, None).map_err(|e| e.message())?;
                op.DeleteItem(&item, None).map_err(|e| e.message())?;
            }
            let shortcuts = paths.iter().all(|p| {
                let path = Path::new(p);
                shortcut_file(path, path.symlink_metadata().is_ok_and(|m| m.is_file()))
            });
            let mut question = format!("Move {} item(s) to the Recycle Bin?\n", paths.len());
            for path in paths.iter().take(6) {
                question.push_str("\n");
                question.push_str(path);
            }
            if paths.len() > 6 {
                question.push_str("\n…");
            }
            if shortcuts
                || MessageBoxW(
                    None,
                    &HSTRING::from(question),
                    &HSTRING::from("Recycle Bin"),
                    MB_YESNO | MB_DEFBUTTON2 | MB_ICONQUESTION | MB_TOPMOST,
                ) == IDYES
            {
                op.PerformOperations().map_err(|e| e.message())?;
                if op
                    .GetAnyOperationsAborted()
                    .map_err(|e| e.message())?
                    .as_bool()
                {
                    return Err("Windows did not recycle all selected items.".into());
                }
            }
        }
        Ok(())
    })
    .join()
    .map_err(|_| "Recycle Bin unavailable")?
}

fn active_window(group: &[(isize, String)]) -> Option<isize> {
    let foreground = unsafe { GetForegroundWindow() };
    group.iter().map(|row| row.0).find(|&handle| {
        let h = HWND(handle as _);
        (h == foreground || crate::topbar::was_front_before_dock(h, foreground))
            && !unsafe { IsIconic(h) }.as_bool()
    })
}

// Windows returns Z order. Cycling in that order would alternate between
// the two most recent windows forever. Handles stay stable across activation.
fn next_window(group: &[(isize, String)], active: Option<isize>) -> Option<isize> {
    let Some(current) = active else { return group.first().map(|row| row.0) };
    let handles = group.iter().map(|row| row.0);
    handles.clone().filter(|&h| h > current).min().or_else(|| handles.min())
}

#[tauri::command]
pub async fn dock_windows(hwnd: isize) -> (String, Vec<(isize, String)>, Option<isize>) {
    let _com = icons::ComApartment::enter();
    let h = HWND(hwnd as _);
    let name = crate::topbar::window_name(h, crate::topbar::pid_of(h), &icons::exe_of(h));
    let mut group = icons::dock_group(hwnd);
    let active = active_window(&group);
    group.sort_by_key(|row| row.0);
    (name, group, active)
}

#[tauri::command]
pub async fn dock_window(
    hwnd: isize,
    target: isize,
    action: String,
    shown: Vec<isize>,
) -> Result<(), String> {
    let _com = icons::ComApartment::enter();
    let group = icons::dock_group(hwnd);
    let target = if action == "cycle" {
        next_window(&group, active_window(&group)).ok_or("Window no longer available.")?
    } else { target };
    if !group.iter().any(|w| w.0 == target) {
        return Err("Window no longer available.".into());
    }
    if action == "switch" || action == "cycle" {
        unsafe { SwitchToThisWindow(HWND(target as _), true) };
        return Ok(());
    }
    if action != "close" && action != "all" {
        return Err("Unsupported window action.".into());
    }
    for (handle, _) in group {
        if (action == "all" && shown.contains(&handle)) || (action == "close" && handle == target) {
            unsafe { PostMessageW(Some(HWND(handle as _)), WM_CLOSE, WPARAM(0), LPARAM(0)) }
                .map_err(|e| e.message())?;
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn dock_properties(path: String) -> Result<(), String> {
    let _com = icons::ComApartment::enter();
    let file = HSTRING::from(path);
    let mut info = SHELLEXECUTEINFOW {
        cbSize: std::mem::size_of::<SHELLEXECUTEINFOW>() as u32,
        fMask: SEE_MASK_INVOKEIDLIST,
        lpVerb: windows::core::w!("properties"),
        lpFile: PCWSTR(file.as_ptr()),
        nShow: SW_SHOWNORMAL.0,
        ..Default::default()
    };
    unsafe { ShellExecuteExW(&mut info) }.map_err(|e| e.message())
}

/// A visual hint before OLE enters the dock. Only a native file drop can recycle anything.
#[derive(Default)]
pub struct DesktopDrag {
    down: bool,
    origin: Option<(i32, i32)>,
    active: bool,
}

impl DesktopDrag {
    pub fn poll(&mut self, p: windows::Win32::Foundation::POINT) -> Option<bool> {
        use windows::Win32::UI::Controls::LVM_GETSELECTEDCOUNT;
        use windows::Win32::UI::Input::KeyboardAndMouse::{
            GetAsyncKeyState, VK_LBUTTON, VK_RBUTTON,
        };
        unsafe {
            let key = if GetSystemMetrics(SM_SWAPBUTTON) != 0 {
                VK_RBUTTON
            } else {
                VK_LBUTTON
            };
            let down = GetAsyncKeyState(key.0 as i32) < 0;
            if down && !self.down {
                let view = WindowFromPoint(p);
                let root = GetAncestor(view, GA_ROOT);
                if matches!(
                    crate::shell::class_name(root).as_str(),
                    "Progman" | "WorkerW"
                ) && crate::shell::class_name(view) == "SysListView32"
                {
                    let mut count = 0usize;
                    SendMessageTimeoutW(
                        view,
                        LVM_GETSELECTEDCOUNT,
                        WPARAM(0),
                        LPARAM(0),
                        SMTO_ABORTIFHUNG,
                        10,
                        Some(&mut count),
                    );
                    if count > 0 {
                        self.origin = Some((p.x, p.y));
                    }
                }
            }
            self.down = down;
            self.update(down, p.x, p.y)
        }
    }

    fn update(&mut self, down: bool, x: i32, y: i32) -> Option<bool> {
        if !down {
            self.origin = None;
        }
        let active = down
            && (self.active
                || self
                    .origin
                    .is_some_and(|(a, b)| a.abs_diff(x) >= 5 || b.abs_diff(y) >= 5));
        if active == self.active {
            return None;
        }
        self.active = active;
        Some(active)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn cycle_reaches_every_window_even_when_focus_reorders_the_group() {
        let rows = |handles: [isize; 3]| handles.map(|h| (h, String::new()));
        assert_eq!(next_window(&rows([30, 20, 10]), None), Some(30));
        assert_eq!(next_window(&rows([30, 20, 10]), Some(30)), Some(10));
        assert_eq!(next_window(&rows([10, 30, 20]), Some(10)), Some(20));
        assert_eq!(next_window(&rows([20, 10, 30]), Some(20)), Some(30));
        assert_eq!(next_window(&[], None), None);
    }
    #[test]
    fn only_regular_shortcut_files_skip_confirmation() {
        assert!(shortcut_file(Path::new("Example.LNK"), true));
        assert!(shortcut_file(Path::new("Example.url"), true));
        assert!(!shortcut_file(Path::new("Folder.lnk"), false));
        assert!(!shortcut_file(Path::new("Example.lnk.txt"), true));
    }
    #[test]
    fn desktop_drag_emits_only_on_start_and_release() {
        let mut d = DesktopDrag::default();
        assert_eq!(d.update(true, 200, 200), None);
        d.origin = Some((-10, 5));
        assert_eq!(d.update(true, -9, 6), None);
        assert_eq!(d.update(true, 0, 6), Some(true));
        assert_eq!(d.update(true, -10, 5), None);
        assert_eq!(d.update(false, 0, 6), Some(false));
        assert_eq!(d.update(false, 0, 6), None);
    }

    #[test]
    fn rejects_roots_network_and_traversal() {
        for p in [
            r"C:\",
            r"\\server\share\a",
            r"C:\folder\..",
            "relative",
            "C:\\a\0b",
        ] {
            assert!(!local_item(p));
        }
        assert!(local_item(r"C:\Folder\item.txt"));
    }
}
