//! The Win menu's backend: settings carry-over, pins, recent files, account, admin launch, reveal, file search.

use crate::settings::Store;

/// Once: the menu's old "Bulge effect" toggle leaves. Off becomes the Dock page's hover sliders at 0
/// (the toggle stopped both the glass bulge and the icon zoom).
pub fn carry_over(store: &Store) {
    let Some(old) = store.all().get("menu.bulge").cloned() else { return };
    if old.as_bool() == Some(false) {
        store.set("dock.bulge", serde_json::json!(0));
        store.set("dock.zoom", serde_json::json!(0));
    }
    store.remove("menu.bulge");
}

#[derive(Clone, Debug, PartialEq, serde::Serialize)]
pub struct RecentItem {
    pub name: String,
    pub path: String,
    pub modified_ms: u64,
    pub dir: bool,
}

/// A Store (packaged) app: its Apps folder id is an AUMID, `<family>!<app>`.
pub fn is_packaged(id: &str) -> bool {
    id.strip_prefix(r"shell:AppsFolder\").is_some_and(|aumid| aumid.contains('!'))
}

/// Newest first, one per path, only files that still exist.
pub fn pick_recent(mut items: Vec<RecentItem>, exists: impl Fn(&str) -> bool, limit: usize) -> Vec<RecentItem> {
    items.sort_by(|a, b| b.modified_ms.cmp(&a.modified_ms));
    let mut seen = std::collections::HashSet::new();
    items
        .into_iter()
        .filter(|i| !i.dir && seen.insert(i.path.to_lowercase()) && exists(&i.path))
        .take(limit)
        .collect()
}

/// Taskbar pins `(name, target, lnk)` to Apps folder ids, given the folder's `(id, name, target)`:
/// by target, else by name, else the pin's own .lnk. One entry per id, in pin order.
pub fn match_pins(pins: &[(String, String, String)], folder: &[(String, String, String)]) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for (name, target, lnk) in pins {
        // A pin's target is its AppUserModelID when it has one (the folder id is then that AUMID), else its exe.
        let hit = |f: &&(String, String, String)| {
            f.2.eq_ignore_ascii_case(target) || f.0.strip_prefix(r"shell:AppsFolder\").is_some_and(|id| id.eq_ignore_ascii_case(target))
        };
        let by_target = (!target.is_empty()).then(|| folder.iter().find(hit)).flatten();
        let by_name = || folder.iter().find(|f| f.1.eq_ignore_ascii_case(name));
        let id = by_target.or_else(by_name).map_or_else(|| lnk.clone(), |f| f.0.clone());
        if !out.iter().any(|o| o.eq_ignore_ascii_case(&id)) {
            out.push(id);
        }
    }
    out
}

/// First run only: Pinned starts as the taskbar's pins. Once saved (even emptied), it is the person's list.
pub fn seed_pins(store: &Store) {
    if store.all().contains_key("menu.pins") {
        return;
    }
    let pins = {
        let _com = crate::icons::ComApartment::enter();
        crate::icons::apps()
            .into_iter()
            .filter(|a| a.pinned)
            .map(|a| {
                let id = crate::icons::lnk_identity(std::path::Path::new(&a.path));
                (a.name, if id.aumid.is_empty() { id.exe } else { id.aumid }, a.path)
            })
            .collect()
    };
    seed_from(store, pins, crate::apps::apps_folder_targets());
}

pub fn seed_from(store: &Store, pins: Vec<(String, String, String)>, folder: Vec<(String, String, String)>) {
    if !store.all().contains_key("menu.pins") {
        store.set("menu.pins", serde_json::json!(match_pins(&pins, &folder)));
    }
}

/// The account's full name, else its user name.
pub fn display_name(full: Option<String>, user: String) -> String {
    full.filter(|f| !f.trim().is_empty()).unwrap_or(user)
}

// Commands: COM and shell work, checked live. Each runs off the main thread.

use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};
use windows::core::{HSTRING, PCWSTR, PWSTR, w};

#[derive(Clone, Debug, PartialEq, serde::Serialize)]
pub struct FileHit {
    pub name: String,
    pub path: String,
    pub folder: String,
    pub dir: bool,
}

#[derive(serde::Serialize)]
pub struct Account {
    pub name: String,
    /// The account picture's bytes (JPEG), when Windows has one.
    pub picture: Option<Vec<u8>>,
}

/// Every app, A–Z, for the All apps view (start_apps caps its matches at 60).
#[tauri::command]
pub async fn all_apps() -> Vec<crate::apps::AppEntry> {
    tauri::async_runtime::spawn_blocking(|| {
        let mut all = crate::apps::all_apps();
        all.sort_by_key(|a| a.name.to_lowercase());
        all
    })
    .await
    .unwrap_or_default()
}

/// The newest files from the user's Recent folder.
#[tauri::command]
pub async fn recent_files(limit: u32) -> Vec<RecentItem> {
    tauri::async_runtime::spawn_blocking(move || recent(limit.min(50) as usize)).await.unwrap_or_default()
}

fn recent(limit: usize) -> Vec<RecentItem> {
    let Some(base) = std::env::var_os("APPDATA") else { return Vec::new() };
    let Ok(rd) = std::fs::read_dir(PathBuf::from(base).join(r"Microsoft\Windows\Recent")) else { return Vec::new() };
    let mut lnks: Vec<(PathBuf, u64)> = rd
        .flatten()
        .filter_map(|e| {
            let p = e.path();
            if !p.extension().is_some_and(|x| x.eq_ignore_ascii_case("lnk")) {
                return None;
            }
            let ms = e.metadata().ok()?.modified().ok()?.duration_since(std::time::UNIX_EPOCH).ok()?.as_millis() as u64;
            Some((p, ms))
        })
        .collect();
    lnks.sort_by(|a, b| b.1.cmp(&a.1));
    let _com = crate::icons::ComApartment::enter();
    // Resolving a link costs a little: only the newest few hundred. Game Bar and ms-settings protocol links
    // (no file target) can outnumber real files many times over.
    let items = lnks
        .into_iter()
        .take(300)
        .filter_map(|(p, ms)| {
            let target = crate::icons::lnk_identity(&p).exe;
            let t = Path::new(&target);
            let name = t.file_name()?.to_string_lossy().into_owned();
            Some(RecentItem { name, dir: t.is_dir(), path: target, modified_ms: ms })
        })
        .collect();
    pick_recent(items, |p| Path::new(p).exists(), limit)
}

#[tauri::command]
pub async fn account() -> Account {
    tauri::async_runtime::spawn_blocking(|| Account {
        name: display_name(full_name(), std::env::var("USERNAME").unwrap_or_default()),
        picture: picture_path().and_then(|p| std::fs::read(p).ok()),
    })
    .await
    .unwrap_or(Account { name: String::new(), picture: None })
}

fn full_name() -> Option<String> {
    use windows::Win32::Security::Authentication::Identity::{GetUserNameExW, NameDisplay};
    let mut buf = [0u16; 256];
    let mut n = buf.len() as u32;
    unsafe { GetUserNameExW(NameDisplay, Some(PWSTR(buf.as_mut_ptr())), &mut n) }
        .then(|| String::from_utf16_lossy(&buf[..(n as usize).min(buf.len())]))
}

pub(crate) fn user_sid() -> Option<String> {
    use windows::Win32::Foundation::{CloseHandle, HANDLE, HLOCAL, LocalFree};
    use windows::Win32::Security::Authorization::ConvertSidToStringSidW;
    use windows::Win32::Security::{GetTokenInformation, TOKEN_QUERY, TOKEN_USER, TokenUser};
    use windows::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};
    unsafe {
        let mut token = HANDLE::default();
        OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token).ok()?;
        // u64s keep TOKEN_USER's pointer aligned.
        let mut buf = vec![0u64; 64];
        let mut len = 0u32;
        let got = GetTokenInformation(token, TokenUser, Some(buf.as_mut_ptr() as _), (buf.len() * 8) as u32, &mut len);
        let _ = CloseHandle(token);
        got.ok()?;
        let user = &*(buf.as_ptr() as *const TOKEN_USER);
        let mut s = PWSTR::null();
        ConvertSidToStringSidW(user.User.Sid, &mut s).ok()?;
        let out = s.to_string().ok();
        let _ = LocalFree(Some(HLOCAL(s.0 as _)));
        out
    }
}

/// Where Windows keeps the account picture it shows on Start (per user, by SID).
fn picture_path() -> Option<String> {
    use windows::Win32::System::Registry::{HKEY_LOCAL_MACHINE, RRF_RT_REG_SZ, RegGetValueW};
    let key = HSTRING::from(format!(r"SOFTWARE\Microsoft\Windows\CurrentVersion\AccountPicture\Users\{}", user_sid()?));
    let mut buf = [0u16; 520];
    let mut size = (buf.len() * 2) as u32;
    unsafe { RegGetValueW(HKEY_LOCAL_MACHINE, &key, w!("Image192"), RRF_RT_REG_SZ, None, Some(buf.as_mut_ptr() as _), Some(&mut size)) }
        .ok()
        .ok()?;
    let n = buf.iter().position(|&c| c == 0).unwrap_or(0);
    (n > 0).then(|| String::from_utf16_lossy(&buf[..n]))
}

/// The file behind a desktop app's Apps folder id (its shortcut's target), else the path itself.
fn target_of(path: &str) -> String {
    if path.starts_with(r"shell:AppsFolder\") && !is_packaged(path) {
        let found = crate::apps::apps_folder_targets().into_iter().find(|f| f.0.eq_ignore_ascii_case(path));
        if let Some(t) = found.map(|f| f.2).filter(|t| !t.is_empty()) {
            return t;
        }
    }
    path.to_owned()
}

/// Run as administrator: Windows shows its elevation prompt.
#[tauri::command]
pub async fn launch_admin(path: String) {
    let _ = tauri::async_runtime::spawn_blocking(move || {
        use windows::Win32::UI::Shell::ShellExecuteW;
        use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;
        let _com = crate::icons::ComApartment::enter();
        let t = HSTRING::from(target_of(&path));
        unsafe { ShellExecuteW(None, w!("runas"), &t, PCWSTR::null(), PCWSTR::null(), SW_SHOWNORMAL) };
    })
    .await;
}

/// Open file location: Explorer with the file selected.
#[tauri::command]
pub async fn reveal(path: String) {
    let _ = tauri::async_runtime::spawn_blocking(move || {
        use std::os::windows::process::CommandExt;
        let t = {
            let _com = crate::icons::ComApartment::enter();
            target_of(&path)
        };
        // Explorer wants the path quoted after the comma, so the argument is passed as written.
        let _ = std::process::Command::new("explorer.exe").raw_arg(format!("/select,\"{t}\"")).spawn();
    })
    .await;
}

/// Files and folders under the user profile whose name contains `q`, from a shell search folder (served by
/// the Windows index where the profile is indexed). `seq` comes back so the
/// page can drop an answer that a newer query has overtaken.
#[tauri::command]
pub async fn search_files(q: String, seq: u32) -> (u32, Vec<FileHit>) {
    let hits = tauri::async_runtime::spawn_blocking(move || find_files(&q)).await.unwrap_or_default();
    (seq, hits)
}

fn find_files(q: &str) -> Vec<FileHit> {
    use windows::Win32::Storage::EnhancedStorage::PKEY_ItemNameDisplay;
    use windows::Win32::System::Com::{CoCreateInstance, CoTaskMemFree, CLSCTX_INPROC_SERVER};
    use windows::Win32::System::Search::{ConditionFactory, ICondition, IConditionFactory2, CONDITION_CREATION_DEFAULT};
    use windows::Win32::System::Search::Common::COP_VALUE_CONTAINS;
    use windows::Win32::System::SystemServices::{SFGAO_FILESYSTEM, SFGAO_FOLDER};
    use windows::Win32::UI::Shell::*;
    let q = q.trim();
    if q.is_empty() {
        return Vec::new();
    }
    let _com = crate::icons::ComApartment::enter();
    let start = Instant::now();
    let take = |p: PWSTR| unsafe {
        let s = p.to_string().ok();
        CoTaskMemFree(Some(p.0 as _));
        s
    };
    let mut out = Vec::new();
    unsafe {
        // The Windows SDK SearchFolder sample: a name-contains condition, scoped to the profile.
        let folder = (|| -> windows::core::Result<IShellItem> {
            let conditions: IConditionFactory2 = CoCreateInstance(&ConditionFactory, None, CLSCTX_INPROC_SERVER)?;
            let cond: ICondition =
                conditions.CreateStringLeaf(&PKEY_ItemNameDisplay, COP_VALUE_CONTAINS, &HSTRING::from(q), None, CONDITION_CREATION_DEFAULT)?;
            let search: ISearchFolderItemFactory = CoCreateInstance(&SearchFolderItemFactory, None, CLSCTX_INPROC_SERVER)?;
            let profile: IShellItem = SHGetKnownFolderItem(&FOLDERID_Profile, KF_FLAG_DEFAULT, None)?;
            search.SetScope(&SHCreateShellItemArrayFromShellItem::<_, IShellItemArray>(&profile)?)?;
            search.SetCondition(&cond)?;
            search.GetShellItem()
        })();
        let Ok(folder) = folder else { return out };
        let Ok(items) = folder.BindToHandler::<_, IEnumShellItems>(None, &BHID_EnumItems) else { return out };
        while out.len() < 8 && start.elapsed() < Duration::from_secs(2) {
            let mut one = [None];
            let mut n = 0;
            if items.Next(&mut one, Some(&mut n)).is_err() || n == 0 {
                break;
            }
            let Some(item) = one[0].take() else { break };
            // File-system items only: the index also holds mail and other stores.
            let Ok(attrs) = item.GetAttributes(SFGAO_FILESYSTEM | SFGAO_FOLDER) else { continue };
            if attrs.0 & SFGAO_FILESYSTEM.0 == 0 {
                continue;
            }
            let Some(path) = item.GetDisplayName(SIGDN_FILESYSPATH).ok().and_then(take) else { continue };
            let name = item.GetDisplayName(SIGDN_NORMALDISPLAY).ok().and_then(take).unwrap_or_else(|| path.clone());
            let folder = Path::new(&path).parent().map(|p| p.to_string_lossy().into_owned()).unwrap_or_default();
            out.push(FileHit { name, path, folder, dir: attrs.0 & SFGAO_FOLDER.0 != 0 });
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn item(path: &str, ms: u64) -> RecentItem {
        RecentItem { name: path.into(), path: path.into(), modified_ms: ms, dir: false }
    }

    #[test]
    fn packaged_ids() {
        assert!(is_packaged(r"shell:AppsFolder\Microsoft.WindowsCalculator_8wekyb3d8bbwe!App"));
        assert!(!is_packaged(r"shell:AppsFolder\{6D809377-6AF0-444B-8957-A3773F02200E}\app.exe"));
        assert!(!is_packaged(r"C:\x.lnk"));
    }

    #[test]
    fn recent_newest_first_no_dupes() {
        let items = vec![item("a", 1), item("b", 3), item("c", 2), item("b", 0), item("gone", 9),
            RecentItem { dir: true, ..item("folder", 8) }];
        let got = pick_recent(items, |p| p != "gone", 2);
        assert_eq!(got.iter().map(|i| i.path.as_str()).collect::<Vec<_>>(), ["b", "c"]);
    }

    #[test]
    fn pins_match_target_then_name() {
        let s = |x: &str| x.to_string();
        let pins = [(s("Firefox"), s(r"C:\FF\firefox.exe"), s(r"P\Firefox.lnk")), (s("Calculator"), s(""), s(r"P\Calc.lnk")),
            (s("Old"), s(r"C:\old.exe"), s(r"P\Old.lnk")), (s("Firefox copy"), s(r"c:\ff\FIREFOX.exe"), s(r"P\FF2.lnk")),
            (s("Calc renamed"), s("CALC!App"), s(r"P\Calc2.lnk"))];
        let folder = [(s(r"shell:AppsFolder\ff"), s("Firefox"), s(r"C:\FF\firefox.exe")),
            (s(r"shell:AppsFolder\calc!App"), s("Calculator"), s(""))];
        assert_eq!(match_pins(&pins, &folder), [r"shell:AppsFolder\ff", r"shell:AppsFolder\calc!App", r"P\Old.lnk"]);
    }


    #[test]
    fn display_name_falls_back() {
        assert_eq!(display_name(Some("".into()), "sam".into()), "sam");
        assert_eq!(display_name(None, "sam".into()), "sam");
        assert_eq!(display_name(Some("Sam Q".into()), "sam".into()), "Sam Q");
    }

    fn store(v: serde_json::Value) -> Store {
        Store::from_map(v.as_object().unwrap().clone())
    }

    #[test]
    fn seed_keeps_existing() {
        let t = |a: &str, b: &str, c: &str| (a.to_string(), b.to_string(), c.to_string());
        let pins = vec![t("Firefox", r"C:\ff.exe", r"P\Firefox.lnk")];
        let folder = vec![t(r"shell:AppsFolder\ff", "Firefox", r"C:\ff.exe")];
        let kept = store(json!({ "menu.pins": ["x"] }));
        seed_from(&kept, pins.clone(), folder.clone());
        assert_eq!(kept.all().get("menu.pins"), Some(&json!(["x"])));
        let empty = store(json!({}));
        seed_from(&empty, pins, folder);
        assert_eq!(empty.all().get("menu.pins"), Some(&json!([r"shell:AppsFolder\ff"])));
    }

    #[test]
    fn bulge_off_carries_to_dock() {
        let s = store(json!({ "menu.bulge": false, "dock.bulge": 70 }));
        carry_over(&s);
        let all = s.all();
        assert_eq!(all.get("dock.bulge"), Some(&json!(0)));
        assert_eq!(all.get("dock.zoom"), Some(&json!(0)));
        assert!(!all.contains_key("menu.bulge"));
    }

    #[test]
    fn bulge_on_leaves_dock() {
        let s = store(json!({ "menu.bulge": true, "dock.bulge": 70 }));
        carry_over(&s);
        let all = s.all();
        assert_eq!(all.get("dock.bulge"), Some(&json!(70)));
        assert!(!all.contains_key("dock.zoom"));
        assert!(!all.contains_key("menu.bulge"));
    }

    #[test]
    fn no_bulge_no_change() {
        let s = store(json!({ "dock.zoom": 30 }));
        carry_over(&s);
        assert_eq!(s.all(), json!({ "dock.zoom": 30 }).as_object().unwrap().clone());
    }
}
