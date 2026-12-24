//! The system menu's app search: the shell's Apps folder (Start's own list, Store apps included), plus
//! shortcuts in both Start Menu "Programs" folders.

use std::path::{Path, PathBuf};

#[derive(Clone, Debug, PartialEq, serde::Serialize)]
pub struct AppEntry {
    pub name: String,
    pub path: String,
}

/// Every .lnk and .url under `dirs`, one per name (the first folder wins), sorted by name.
pub fn collect(dirs: &[PathBuf]) -> Vec<AppEntry> {
    fn walk(dir: &Path, out: &mut Vec<AppEntry>, seen: &mut std::collections::HashSet<String>) {
        let Ok(rd) = std::fs::read_dir(dir) else { return };
        for entry in rd.flatten() {
            let p = entry.path();
            if p.is_dir() {
                walk(&p, out, seen);
                continue;
            }
            let ext = p.extension().map(|x| x.to_string_lossy().to_lowercase());
            if !matches!(ext.as_deref(), Some("lnk" | "url")) {
                continue;
            }
            let Some(name) = p.file_stem().map(|n| n.to_string_lossy().into_owned()) else { continue };
            if seen.insert(name.to_lowercase()) {
                out.push(AppEntry { name, path: p.to_string_lossy().into_owned() });
            }
        }
    }
    let (mut out, mut seen) = (Vec::new(), std::collections::HashSet::new());
    for d in dirs {
        walk(d, &mut out, &mut seen);
    }
    out.sort_by_key(|a| a.name.to_lowercase());
    out
}

/// The user's and the all-users Start Menu Programs folders.
pub fn start_dirs() -> Vec<PathBuf> {
    ["APPDATA", "ProgramData"]
        .iter()
        .filter_map(|v| std::env::var_os(v))
        .map(|base| PathBuf::from(base).join(r"Microsoft\Windows\Start Menu\Programs"))
        .collect()
}

/// Every app in the shell's Apps folder, launchable as `shell:AppsFolder\<id>`.
pub fn apps_folder() -> Vec<AppEntry> {
    use windows::Win32::System::Com::CoTaskMemFree;
    use windows::Win32::UI::Shell::*;
    let _com = crate::icons::ComApartment::enter();
    let name_of = |item: &IShellItem, kind: SIGDN| unsafe {
        let p = item.GetDisplayName(kind).ok()?;
        let s = p.to_string().ok();
        CoTaskMemFree(Some(p.0 as _));
        s
    };
    let mut out = Vec::new();
    unsafe {
        let Ok(folder) = SHGetKnownFolderItem::<IShellItem>(&FOLDERID_AppsFolder, KF_FLAG_DEFAULT, None) else { return out };
        let Ok(items) = folder.BindToHandler::<_, IEnumShellItems>(None, &BHID_EnumItems) else { return out };
        loop {
            let mut one = [None];
            let mut n = 0;
            if items.Next(&mut one, Some(&mut n)).is_err() || n == 0 {
                break;
            }
            let Some(item) = one[0].take() else { break };
            if let (Some(name), Some(id)) = (name_of(&item, SIGDN_NORMALDISPLAY), name_of(&item, SIGDN_PARENTRELATIVEPARSING)) {
                out.push(AppEntry { name, path: format!(r"shell:AppsFolder\{id}") });
            }
        }
    }
    out
}

/// The Apps folder as `(id, name, link target)`: the target is empty for Store apps and folder entries
/// without a shortcut behind them. The Win menu matches taskbar pins against it.
pub fn apps_folder_targets() -> Vec<(String, String, String)> {
    use windows::Win32::Storage::EnhancedStorage::PKEY_Link_TargetParsingPath;
    use windows::Win32::System::Com::CoTaskMemFree;
    use windows::Win32::UI::Shell::*;
    use windows::core::Interface;
    let _com = crate::icons::ComApartment::enter();
    let take = |p: windows::core::PWSTR| unsafe {
        let s = p.to_string().ok();
        CoTaskMemFree(Some(p.0 as _));
        s
    };
    let mut out = Vec::new();
    unsafe {
        let Ok(folder) = SHGetKnownFolderItem::<IShellItem>(&FOLDERID_AppsFolder, KF_FLAG_DEFAULT, None) else { return out };
        let Ok(items) = folder.BindToHandler::<_, IEnumShellItems>(None, &BHID_EnumItems) else { return out };
        loop {
            let mut one = [None];
            let mut n = 0;
            if items.Next(&mut one, Some(&mut n)).is_err() || n == 0 {
                break;
            }
            let Some(item) = one[0].take() else { break };
            let name = item.GetDisplayName(SIGDN_NORMALDISPLAY).ok().and_then(take);
            let id = item.GetDisplayName(SIGDN_PARENTRELATIVEPARSING).ok().and_then(take);
            let target = item.cast::<IShellItem2>().ok()
                .and_then(|i2| i2.GetString(&PKEY_Link_TargetParsingPath).ok()).and_then(take).unwrap_or_default();
            if let (Some(name), Some(id)) = (name, id) {
                out.push((format!(r"shell:AppsFolder\{id}"), name, target));
            }
        }
    }
    out
}

/// The Apps folder, then shortcuts it does not already name.
pub fn all_apps() -> Vec<AppEntry> {
    let mut all = apps_folder();
    let seen: std::collections::HashSet<String> = all.iter().map(|a| a.name.to_lowercase()).collect();
    all.extend(collect(&start_dirs()).into_iter().filter(|a| !seen.contains(&a.name.to_lowercase())));
    all
}

/// Matches for `q`: names that start with it, then a word that does, then any containing it.
pub fn filter_apps<'a>(list: &'a [AppEntry], q: &str) -> Vec<&'a AppEntry> {
    let q = q.trim().to_lowercase();
    let rank = |a: &AppEntry| {
        let n = a.name.to_lowercase();
        if q.is_empty() || n.starts_with(&q) {
            Some(0)
        } else if n.split(|c: char| !c.is_alphanumeric()).any(|w| w.starts_with(&q)) {
            Some(1)
        } else if n.contains(&q) {
            Some(2)
        } else {
            None
        }
    };
    let mut hits: Vec<(u8, String, &AppEntry)> = list.iter().filter_map(|a| rank(a).map(|r| (r, a.name.to_lowercase(), a))).collect();
    hits.sort_by(|x, y| (x.0, &x.1).cmp(&(y.0, &y.1)));
    hits.into_iter().map(|h| h.2).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn e(name: &str) -> AppEntry {
        AppEntry { name: name.into(), path: format!(r"C:\{name}.lnk") }
    }

    #[test]
    fn filter_prefers_word_prefix() {
        let list = [e("Keynote"), e("Sticky Notes"), e("Notepad"), e("Paint")];
        let names: Vec<&str> = filter_apps(&list, "note").iter().map(|a| a.name.as_str()).collect();
        assert_eq!(names, ["Notepad", "Sticky Notes", "Keynote"]);
    }

    #[test]
    fn filter_empty_query_is_all_sorted() {
        let list = [e("paint"), e("Calculator"), e("Notepad")];
        let names: Vec<&str> = filter_apps(&list, "  ").iter().map(|a| a.name.as_str()).collect();
        assert_eq!(names, ["Calculator", "Notepad", "paint"]);
    }

    #[test]
    fn apps_folder_lists_store_apps() {
        let got = apps_folder();
        assert!(got.iter().any(|a| a.path.starts_with(r"shell:AppsFolder\") && a.path.contains('!')), "no packaged app in {} entries", got.len());
    }

    #[test]
    fn start_apps_dedupes_by_name() {
        let root = std::env::temp_dir().join(format!("ts-apps-{}", std::process::id()));
        let (user, common) = (root.join("user"), root.join("common"));
        std::fs::create_dir_all(user.join("Tools")).unwrap();
        std::fs::create_dir_all(&common).unwrap();
        std::fs::write(user.join("Tools").join("Notepad.lnk"), b"").unwrap();
        std::fs::write(common.join("notepad.lnk"), b"").unwrap();
        std::fs::write(common.join("Site.url"), b"").unwrap();
        std::fs::write(common.join("readme.txt"), b"").unwrap();
        let got = collect(&[user.clone(), common.clone()]);
        let _ = std::fs::remove_dir_all(&root);
        assert_eq!(got.iter().map(|a| a.name.as_str()).collect::<Vec<_>>(), ["Notepad", "Site"]);
        assert!(got[0].path.ends_with(r"Tools\Notepad.lnk"));
    }
}
