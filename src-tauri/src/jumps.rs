// Windows Jump Lists. The shell's private interfaces are isolated here.
// Bind only the specific Windows 10/11 IIDs. Fall back to the public document
// lists API when an interface isn't available. Only explicit pin/unpin/remove actions edit lists.
use crate::icons;
use std::{
    collections::HashSet,
    ffi::c_void,
    hash::{DefaultHasher, Hash, Hasher},
    ptr::null_mut,
};
use windows::core::*;
use windows::Win32::{
    Foundation::HWND,
    Storage::EnhancedStorage::PKEY_Title,
    System::Com::{CoCreateInstance, CoTaskMemFree, CLSCTX_INPROC_SERVER},
    UI::{
        Shell::{Common::IObjectArray, PropertiesSystem::*, *},
        WindowsAndMessaging::SW_SHOWNORMAL,
    },
};

type Raw = *mut c_void;
#[repr(C)]
struct Category {
    kind: u32,
    detail: usize,
    count: u32,
    reserved: [usize; 10],
}

#[interface("507101cd-f6ad-46c8-8e20-eeb9e6bac47f")]
unsafe trait Custom: IUnknown {
    fn unused0(&self) -> HRESULT;
    fn set_id(&self, id: PCWSTR) -> HRESULT;
    fn unused2(&self) -> HRESULT;
    fn count(&self, out: *mut u32) -> HRESULT;
    fn category(&self, index: u32, flags: u32, out: *mut Category) -> HRESULT;
    fn unused5(&self) -> HRESULT;
    fn items(&self, index: u32, iid: *const GUID, out: *mut Raw) -> HRESULT;
}
#[interface("e9c5ef8d-fd41-4f72-ba87-eb03bad5817c")]
unsafe trait AutoList: IUnknown {
    fn init(&self, id: PCWSTR, path: PCWSTR, other: PCWSTR) -> HRESULT;
    fn unused1(&self) -> HRESULT;
    fn list(&self, kind: i32, max: u32, flags: u32, iid: *const GUID, out: *mut Raw) -> HRESULT;
    fn unused3(&self) -> HRESULT;
    fn pin(&self, item: Raw, index: i32) -> HRESULT;
    fn unused5(&self) -> HRESULT;
    fn remove(&self, item: Raw) -> HRESULT;
}
#[interface("de25675a-72de-44b4-9373-05170450c140")]
unsafe trait Resolver: IUnknown {
    fn shortcut(&self, item: Raw, id: *mut PWSTR) -> HRESULT;
    fn unused1(&self) -> HRESULT;
    fn window(&self, h: HWND, id: *mut PWSTR, a: Raw, b: Raw, c: Raw) -> HRESULT;
}

fn take(p: PWSTR) -> String {
    if p.is_null() {
        return String::new();
    }
    unsafe {
        let s = p.to_string().unwrap_or_default();
        CoTaskMemFree(Some(p.0.cast()));
        s
    }
}
fn wide(buf: &[u16]) -> String {
    String::from_utf16_lossy(&buf[..buf.iter().position(|&x| x == 0).unwrap_or(buf.len())])
}
fn localize(text: String) -> String {
    if !text.starts_with('@') {
        return text;
    }
    let mut buf = [0; 512];
    if unsafe { SHLoadIndirectString(&HSTRING::from(&text), &mut buf, None) }.is_ok() {
        wide(&buf)
    } else {
        text
    }
}
fn app_id(path: &str, hwnd: isize) -> String {
    if let Some(id) = path.strip_prefix(r"shell:AppsFolder\") {
        return id.to_owned();
    }
    let link = path.to_ascii_lowercase().ends_with(".lnk");
    let h = HWND(hwnd as _);
    unsafe {
        if link {
            let id = icons::lnk_identity(path.as_ref()).aumid;
            if !id.is_empty() {
                return id;
            }
        }
        if hwnd != 0 {
            let id = SHGetPropertyStoreForWindow(h)
                .map(icons::read_aumid)
                .unwrap_or_default();
            if !id.is_empty() {
                return id;
            }
        }
        let cls = GUID::from_u128(0x660b90c8_73a9_4b58_8cae_355b7f55341b);
        if let Ok(r) = CoCreateInstance::<_, Resolver>(&cls, None, CLSCTX_INPROC_SERVER) {
            let mut p = PWSTR::null();
            if hwnd != 0
                && r.window(h, &mut p, null_mut(), null_mut(), null_mut())
                    .is_ok()
            {
                return take(p);
            }
            if link {
                if let Ok(item) =
                    SHCreateItemFromParsingName::<_, _, IShellItem>(&HSTRING::from(path), None)
                {
                    if r.shortcut(item.as_raw(), &mut p).is_ok() {
                        return take(p);
                    }
                }
            }
        }
    }
    String::new()
}

#[derive(serde::Serialize)]
pub struct Entry {
    group: String,
    name: String,
    key: String,
    icon: Option<Vec<u8>>,
    #[serde(skip)]
    path: String,
    #[serde(skip)]
    args: String,
    #[serde(skip)]
    dir: String,
}

fn entry(obj: IUnknown, group: &str) -> Option<Entry> {
    let (name, path, args, dir) = unsafe {
        if let Ok(link) = obj.cast::<IShellLinkW>() {
            let mut path = vec![0; 32768];
            let mut args = vec![0; 32768];
            let mut dir = [0; 1024];
            link.GetPath(&mut path, null_mut(), 0).ok()?;
            let _ = link.GetArguments(&mut args);
            let _ = link.GetWorkingDirectory(&mut dir);
            let mut name = icons::property_text(link.cast().ok()?, &PKEY_Title);
            if name.is_empty() {
                let mut desc = [0; 512];
                let _ = link.GetDescription(&mut desc);
                name = wide(&desc);
            }
            (localize(name), wide(&path), wide(&args), wide(&dir))
        } else {
            let item = obj.cast::<IShellItem>().ok()?;
            (
                take(item.GetDisplayName(SIGDN_NORMALDISPLAY).ok()?),
                take(item.GetDisplayName(SIGDN_DESKTOPABSOLUTEPARSING).ok()?),
                String::new(),
                String::new(),
            )
        }
    };
    if name.is_empty() || path.is_empty() {
        return None;
    }
    let mut hash = DefaultHasher::new();
    (&path, &args, &dir).hash(&mut hash);
    Some(Entry {
        icon: None,
        group: group.into(),
        name,
        path,
        args,
        dir,
        key: hash.finish().to_string(),
    })
}

#[test]
#[ignore = "requires a Firefox Jump List on the live Windows dock"]
fn firefox_tasks_have_distinct_shell_icons() {
    let _com = icons::ComApartment::enter();
    for a in icons::apps() {
        let rows = collect(&app_id(&a.path, a.hwnd));
        let tasks: Vec<_> = rows
            .iter()
            .filter(|(r, _)| r.group == "Tasks" && r.path.to_lowercase().ends_with("firefox.exe"))
            .collect();
        if tasks.len() != 3 {
            continue;
        }
        let mut distinct = HashSet::new();
        for (_, obj) in tasks {
            let rgba = jump_icon(obj, 16).expect("missing task image");
            assert!(rgba[8..].chunks_exact(4).any(|p| p[3] != 0));
            distinct.insert(rgba);
        }
        assert_eq!(distinct.len(), 3);
        return;
    }
    panic!("expected Firefox with three tasks");
}
fn collect(id: &str) -> Vec<(Entry, IUnknown)> {
    if id.is_empty() {
        return vec![];
    }
    let id = HSTRING::from(id);
    let mut rows = vec![];
    let mut seen = HashSet::new();
    unsafe {
        let cls = GUID::from_u128(0xf0ae1542_f497_484b_a175_a20db09144ba);
        let auto = CoCreateInstance::<_, AutoList>(&cls, None, CLSCTX_INPROC_SERVER)
            .ok()
            .filter(|a| {
                a.init(PCWSTR(id.as_ptr()), PCWSTR::null(), PCWSTR::null())
                    .is_ok()
            });
        let automatic = |kind| -> Option<IObjectArray> {
            if let Some(a) = &auto {
                let mut p = null_mut();
                if a.list(kind, 32, 1, &IObjectArray::IID, &mut p).is_ok() && !p.is_null() {
                    return Some(IObjectArray::from_raw(p));
                }
            }
            if kind == 0 {
                return None;
            }
            let lists = CoCreateInstance::<_, IApplicationDocumentLists>(
                &ApplicationDocumentLists,
                None,
                CLSCTX_INPROC_SERVER,
            )
            .ok()?;
            lists.SetAppID(&id).ok()?;
            lists
                .GetList(
                    if kind == 1 {
                        ADLT_RECENT
                    } else {
                        ADLT_FREQUENT
                    },
                    16,
                )
                .ok()
        };
        let mut add = |group: &str, items: Option<IObjectArray>| {
            if let Some(items) = items {
                for i in 0..items.GetCount().unwrap_or(0).min(128) {
                    let Ok(obj) = items.GetAt::<IUnknown>(i) else {
                        continue;
                    };
                    if let Some(row) = entry(obj.clone(), group) {
                        if seen.insert(row.key.clone()) {
                            rows.push((row, obj))
                        }
                    }
                }
            }
        };
        add("Pinned", automatic(0));
        let mut count = 0;
        if let Ok(list) =
            CoCreateInstance::<_, Custom>(&DestinationList, None, CLSCTX_INPROC_SERVER)
        {
            if list.set_id(PCWSTR(id.as_ptr())).is_ok() && list.count(&mut count).is_ok() {
                for i in 0..count.min(32) {
                    let mut cat: Category = std::mem::zeroed();
                    if list.category(i, 1, &mut cat).is_err() {
                        continue;
                    }
                    let group = match cat.kind {
                        0 => localize(take(PWSTR(cat.detail as _))),
                        1 => {
                            match cat.detail as u32 {
                                1 => add("Frequent", automatic(2)),
                                2 => add("Recent", automatic(1)),
                                _ => {}
                            }
                            continue;
                        }
                        2 => "Tasks".into(),
                        _ => continue,
                    };
                    let mut p = null_mut();
                    if list.items(i, &IObjectArray::IID, &mut p).is_ok() && !p.is_null() {
                        add(&group, Some(IObjectArray::from_raw(p)));
                    }
                }
            }
        }
        if count == 0 {
            add("Recent", automatic(1))
        }
    }
    rows
}

fn jump_icon(obj: &IUnknown, size: u32) -> Option<Vec<u8>> {
    let bytes = if let Ok(link) = obj.cast::<IShellLinkW>() {
        let mut file = [0; 1024];
        let mut index = 0;
        unsafe { link.GetIconLocation(&mut file, &mut index) }.ok()?;
        icons::resource_icon(&wide(&file), index, size)
    } else {
        icons::item_icon(&obj.cast().ok()?)
    }?;
    bytes[8..]
        .chunks_exact(4)
        .any(|p| p[3] != 0)
        .then_some(bytes)
}

#[tauri::command]
pub async fn dock_entries(path: String, hwnd: isize, size: u32) -> Vec<Entry> {
    let _com = icons::ComApartment::enter();
    collect(&app_id(&path, hwnd))
        .into_iter()
        .map(|(mut row, obj)| {
            row.icon = jump_icon(&obj, size);
            row
        })
        .collect()
}

#[tauri::command]
pub async fn dock_entry(
    path: String,
    hwnd: isize,
    key: String,
    action: String,
) -> std::result::Result<(), String> {
    // Resolve again in the shell. Never accept task arguments from the webview.
    let _com = icons::ComApartment::enter();
    let id = app_id(&path, hwnd);
    let (row, obj) = collect(&id)
        .into_iter()
        .find(|(r, _)| r.key == key)
        .ok_or("This item is no longer available.")?;
    if action != "open" {
        if !matches!(row.group.as_str(), "Pinned" | "Recent" | "Frequent") {
            return Err("Unsupported list.".into());
        }
        let cls = GUID::from_u128(0xf0ae1542_f497_484b_a175_a20db09144ba);
        unsafe {
            let auto = CoCreateInstance::<_, AutoList>(&cls, None, CLSCTX_INPROC_SERVER)
                .map_err(|e| e.message())?;
            let id = HSTRING::from(id);
            auto.init(PCWSTR(id.as_ptr()), PCWSTR::null(), PCWSTR::null())
                .ok()
                .map_err(|e| e.message())?;
            let result = match action.as_str() {
                "pin" if row.group != "Pinned" => auto.pin(obj.as_raw(), -1),
                "unpin" if row.group == "Pinned" => auto.pin(obj.as_raw(), -2),
                "remove" if row.group != "Pinned" => auto.remove(obj.as_raw()),
                _ => return Err("This list has changed.".into()),
            };
            return result.ok().map_err(|e| e.message());
        }
    }
    let result = unsafe {
        ShellExecuteW(
            None,
            PCWSTR::null(),
            &HSTRING::from(row.path),
            &HSTRING::from(row.args),
            &HSTRING::from(row.dir),
            SW_SHOWNORMAL,
        )
    };
    if result.0 as isize <= 32 {
        Err("Windows couldn't open this item.".into())
    } else {
        Ok(())
    }
}
