//! Notifications for the clock panel through UserNotificationListener. Needs package identity
//! (scripts/identity.ps1); without it the panel keeps the row that opens Windows' own list.

use serde::Serialize;
use std::collections::HashMap;
use std::sync::Mutex;
use tauri::AppHandle;
use windows::Foundation::Size;
use windows::Storage::Streams::DataReader;
use windows::UI::Notifications::Management::{UserNotificationListener, UserNotificationListenerAccessStatus as Access};
use windows::UI::Notifications::{KnownNotificationBindings, NotificationKinds, UserNotification};

/// WinRT DateTime (100 ns ticks since 1601) to Unix milliseconds.
fn unix_ms(ticks: i64) -> i64 {
    (ticks - 116_444_736_000_000_000) / 10_000
}

/// A toast's text lines: the first non-blank is the title, the rest form the body.
fn split(lines: Vec<String>) -> (String, String) {
    let mut lines = lines.into_iter().map(|l| l.trim().to_string()).filter(|l| !l.is_empty());
    let title = lines.next().unwrap_or_default();
    (title, lines.collect::<Vec<_>>().join("\n"))
}

/// A Win32 app's AUMID is often its exe path with a known-folder prefix ("{GUID}/Vendor/App.exe").
fn exe_of(aumid: &str, folder: impl Fn(&str) -> Option<String>) -> Option<String> {
    aumid.to_lowercase().ends_with(".exe").then(|| crate::tray::promoted::resolve(&aumid.replace('/', "\\"), folder))
}

#[derive(Serialize)]
pub struct Note {
    id: u32,
    /// Key for `notes_icon` (the app's AUMID).
    app: String,
    /// The exe for the `icon` command when Windows has no logo for the app (plain Win32 apps).
    exe: Option<String>,
    name: String,
    title: String,
    body: String,
    time: i64,
}

#[derive(Serialize)]
pub struct Notes {
    /// "allowed" | "denied" | "unspecified" | "unpackaged"
    access: &'static str,
    items: Vec<Note>,
}

/// App logos by AUMID, filled while listing.
static LOGOS: Mutex<Option<HashMap<String, Vec<u8>>>> = Mutex::new(None);

fn logo(info: &windows::ApplicationModel::AppInfo) -> Option<Vec<u8>> {
    let r = info.DisplayInfo().ok()?.GetLogo(Size { Width: 32.0, Height: 32.0 }).ok()?;
    let stream = r.OpenReadAsync().ok()?.join().ok()?;
    let size = u32::try_from(stream.Size().ok()?).ok().filter(|&n| n > 0 && n <= 1 << 20)?;
    let reader = DataReader::CreateDataReader(&stream).ok()?;
    reader.LoadAsync(size).ok()?.join().ok()?;
    let mut buf = vec![0u8; size as usize];
    reader.ReadBytes(&mut buf).ok()?;
    Some(buf)
}

fn note(n: &UserNotification, logos: &mut HashMap<String, Vec<u8>>) -> Option<Note> {
    let info = n.AppInfo().ok()?;
    let app = info.AppUserModelId().map(|s| s.to_string()).unwrap_or_default();
    let name = info.DisplayInfo().and_then(|d| d.DisplayName()).map(|s| s.to_string()).unwrap_or_default();
    if !logos.contains_key(&app) {
        logos.insert(app.clone(), logo(&info).unwrap_or_default());
    }
    let binding = n.Notification().ok()?.Visual().ok()?.GetBinding(&KnownNotificationBindings::ToastGeneric().ok()?).ok()?;
    let lines = binding.GetTextElements().ok()?.into_iter().filter_map(|t| t.Text().ok().map(|s| s.to_string())).collect();
    let (title, body) = split(lines);
    let exe = exe_of(&app, crate::tray::known_folder);
    Some(Note { id: n.Id().ok()?, app, exe, name, title, body, time: unix_ms(n.CreationTime().ok()?.UniversalTime) })
}

/// Newest first. Async so the blocking WinRT waits run off the main thread.
#[tauri::command]
pub async fn notes_list(app: AppHandle) -> Notes {
    let Ok(listener) = UserNotificationListener::Current() else { return Notes { access: "unpackaged", items: vec![] } };
    let access = match listener.GetAccessStatus() {
        Ok(Access::Allowed) => "allowed",
        Ok(Access::Denied) => "denied",
        _ => "unspecified",
    };
    if access == "unspecified" {
        // Windows wants the request from the UI thread; the panel's next poll sees the answer.
        let _ = app.run_on_main_thread(|| {
            if let Ok(l) = UserNotificationListener::Current() {
                let _ = l.RequestAccessAsync();
            }
        });
    }
    if access != "allowed" {
        return Notes { access, items: vec![] };
    }
    let Ok(list) = listener.GetNotificationsAsync(NotificationKinds::Toast).and_then(|op| op.join()) else {
        return Notes { access, items: vec![] };
    };
    let mut logos = LOGOS.lock().unwrap();
    let logos = logos.get_or_insert_with(HashMap::new);
    let mut items: Vec<Note> = list.into_iter().filter_map(|n| note(&n, logos)).collect();
    items.sort_by(|a, b| b.time.cmp(&a.time));
    Notes { access, items }
}

#[tauri::command]
pub fn notes_icon(app: String) -> tauri::ipc::Response {
    let logos = LOGOS.lock().unwrap();
    tauri::ipc::Response::new(logos.as_ref().and_then(|m| m.get(&app)).cloned().unwrap_or_default())
}

/// One id, or every notification when `id` is None.
#[tauri::command]
pub fn notes_dismiss(id: Option<u32>) -> Result<(), String> {
    let l = UserNotificationListener::Current().map_err(|e| e.message())?;
    match id {
        Some(id) => l.RemoveNotification(id),
        None => l.ClearNotifications(),
    }
    .map_err(|e| e.message())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn converts_ticks() {
        assert_eq!(unix_ms(116_444_736_000_000_000), 0);
        assert_eq!(unix_ms(116_444_736_000_000_000 + 12_345 * 10_000), 12_345);
    }

    #[test]
    fn finds_win32_exe_in_aumid() {
        let folder = |id: &str| (id == "{7C5A40EF-A0FB-4BFC-874A-C0F2E0B9FA8E}").then(|| r"C:\Program Files (x86)".to_string());
        assert_eq!(exe_of("{7C5A40EF-A0FB-4BFC-874A-C0F2E0B9FA8E}/FanControl/FanControl.exe", folder).as_deref(), Some(r"c:\program files (x86)\fancontrol\fancontrol.exe"));
        assert_eq!(exe_of("Claude_pzs8sxrjxfjjc!Claude", folder), None);
        assert_eq!(exe_of("Microsoft.Windows.Explorer", folder), None);
    }

    #[test]
    fn splits_title_and_body() {
        let s = |v: &[&str]| v.iter().map(|x| x.to_string()).collect::<Vec<_>>();
        assert_eq!(split(s(&["Alex", "are you on tonight?", "bring snacks"])), ("Alex".into(), "are you on tonight?\nbring snacks".into()));
        assert_eq!(split(s(&["Only title"])), ("Only title".into(), String::new()));
        assert_eq!(split(s(&["  ", "Body only"])), ("Body only".into(), String::new()));
        assert_eq!(split(vec![]), (String::new(), String::new()));
    }
}
