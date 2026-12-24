//! The dock's apps: the user's pinned taskbar shortcuts, then windows that would show on the taskbar,
//! and their shell icons as raw RGBA.

use std::collections::HashSet;
use std::ffi::c_void;
use std::os::windows::fs::MetadataExt;
use windows::Win32::Foundation::{CloseHandle, HWND, LPARAM, MAX_PATH};
use windows::Win32::Graphics::Dwm::{DWMWA_CLOAKED, DwmGetWindowAttribute};
use windows::Win32::Graphics::Gdi::*;
use windows::Win32::Storage::EnhancedStorage::PKEY_AppUserModel_ID;
use windows::Win32::Storage::FileSystem::FILE_FLAGS_AND_ATTRIBUTES;
use windows::Win32::System::Com::StructuredStorage::{PropVariantClear, PropVariantToString};
use windows::Win32::System::Com::{CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED, CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, IPersistFile, STGM_READ};
use windows::Win32::System::Threading::{GetCurrentProcessId, OpenProcess, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION, QueryFullProcessImageNameW};
use windows::Win32::UI::Controls::{ILD_TRANSPARENT, IImageList};
use windows::Win32::UI::Shell::PropertiesSystem::{IPropertyStore, SHGetPropertyStoreForWindow};
use windows::Win32::UI::Shell::*;
use windows::Win32::UI::WindowsAndMessaging::*;
use windows::core::{BOOL, HSTRING, Interface, PCWSTR, PWSTR};

#[derive(serde::Serialize)]
pub struct App {
    pub(crate) id: String,
    pub(crate) name: String,
    /// What a click launches (a pinned .lnk, exe or shell item); also the icon source.
    pub(crate) path: String,
    running: bool,
    count: usize,
    /// A window of the app to bring forward, 0 when not running.
    pub(crate) hwnd: isize,
    /// A pinned taskbar shortcut (listed first).
    pub(crate) pinned: bool,
    /// The screen of the app's window (HMONITOR), 0 when not running ("Apps on dock").
    monitor: isize,
}

fn monitor_of(hwnd: isize) -> isize {
    use windows::Win32::Graphics::Gdi::{MONITOR_DEFAULTTONEAREST, MonitorFromWindow};
    if hwnd == 0 { 0 } else { unsafe { MonitorFromWindow(HWND(hwnd as _), MONITOR_DEFAULTTONEAREST).0 as isize } }
}

pub(crate) struct ComApartment(bool);

impl ComApartment {
    pub(crate) fn enter() -> Self {
        Self(unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) }.is_ok())
    }
}

impl Drop for ComApartment {
    fn drop(&mut self) {
        if self.0 {
            unsafe { CoUninitialize() };
        }
    }
}

#[derive(Default)]
pub(crate) struct Identity {
    pub(crate) exe: String,
    pub(crate) aumid: String,
}

impl Identity {
    fn key(&self) -> String {
        if self.aumid.is_empty() { &self.exe } else { &self.aumid }.to_ascii_lowercase()
    }
}

struct RunningWindow {
    hwnd: HWND,
    title: String,
    identity: Identity,
}

pub(crate) fn read_aumid(store: IPropertyStore) -> String {
    property_text(store, &PKEY_AppUserModel_ID)
}

pub(crate) fn property_text(store: IPropertyStore, key: &windows::Win32::Foundation::PROPERTYKEY) -> String {
    unsafe {
        let Ok(mut value) = store.GetValue(key) else { return String::new() };
        let mut buf = [0u16; 256];
        let result = PropVariantToString(&value, &mut buf);
        let _ = PropVariantClear(&mut value);
        let n = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
        if result.is_ok() { String::from_utf16_lossy(&buf[..n]) } else { String::new() }
    }
}


pub(crate) fn lnk_identity(lnk: &std::path::Path) -> Identity {
    unsafe {
        let Ok(link) = CoCreateInstance::<_, IShellLinkW>(&ShellLink, None, CLSCTX_INPROC_SERVER) else { return Identity::default() };
        let Ok(file) = link.cast::<IPersistFile>() else { return Identity::default() };
        if file.Load(&HSTRING::from(lnk.as_os_str()), STGM_READ).is_err() {
            return Identity::default();
        }
        let aumid = link.cast::<IPropertyStore>().map(read_aumid).unwrap_or_default();
        let mut buf = [0u16; MAX_PATH as usize];
        let _ = link.GetPath(&mut buf, std::ptr::null_mut(), 0);
        let n = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
        Identity { aumid, exe: String::from_utf16_lossy(&buf[..n]) }
    }
}

pub(crate) fn exe_of(hwnd: HWND) -> String {
    unsafe {
        let mut pid = 0;
        GetWindowThreadProcessId(hwnd, Some(&mut pid));
        let Ok(p) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) else { return String::new() };
        let mut buf = [0u16; 1024];
        let mut len = buf.len() as u32;
        let ok = QueryFullProcessImageNameW(p, PROCESS_NAME_WIN32, PWSTR(buf.as_mut_ptr()), &mut len).is_ok();
        let _ = CloseHandle(p);
        if ok { String::from_utf16_lossy(&buf[..len as usize]) } else { String::new() }
    }
}

pub fn z_order() -> Vec<HWND> {
    unsafe extern "system" fn each(h: HWND, out: LPARAM) -> BOOL {
        let out = unsafe { &mut *(out.0 as *mut Vec<HWND>) };
        out.push(h);
        true.into()
    }
    let mut all: Vec<HWND> = Vec::new();
    unsafe {
        let _ = EnumWindows(Some(each), LPARAM(&mut all as *mut _ as isize));
    }
    all
}

/// Windows the Windows taskbar would show a button for.
fn taskbar_windows() -> Vec<RunningWindow> {
    let own = unsafe { GetCurrentProcessId() };
    z_order().into_iter()
        .filter_map(|h| unsafe {
            let ex = GetWindowLongPtrW(h, GWL_EXSTYLE) as u32;
            let mut cloaked = 0u32;
            let _ = DwmGetWindowAttribute(h, DWMWA_CLOAKED, &mut cloaked as *mut _ as *mut c_void, 4);
            let mut pid = 0;
            GetWindowThreadProcessId(h, Some(&mut pid));
            let app_window = ex & WS_EX_APPWINDOW.0 != 0;
            let shows = IsWindowVisible(h).as_bool()
                && (app_window || (GetWindow(h, GW_OWNER).is_err() && ex & WS_EX_TOOLWINDOW.0 == 0))
                && cloaked == 0
                && pid != own
                && GetWindowTextLengthW(h) > 0;
            if !shows {
                return None;
            }
            let class = crate::shell::class_name(h);
            if crate::shell::is_shell_class(&class) {
                return None;
            }
            let mut exe = exe_of(h);
            if exe.rsplit('\\').next().is_some_and(|name| name.eq_ignore_ascii_case("ApplicationFrameHost.exe")) {
                exe.clear();
            }
            let mut aumid = SHGetPropertyStoreForWindow(h).map(read_aumid).unwrap_or_default();
            // Explorer's namespace pin has no exe target and its windows can omit the property.
            if aumid.is_empty() && matches!(class.as_str(), "CabinetWClass" | "ExploreWClass") {
                aumid = "Microsoft.Windows.Explorer".into();
            }
            if exe.is_empty() && aumid.is_empty() {
                return None;
            }
            let mut title = [0u16; 256];
            let n = GetWindowTextW(h, &mut title).max(0) as usize;
            Some(RunningWindow {
                hwnd: h,
                title: String::from_utf16_lossy(&title[..n]),
                identity: Identity { exe, aumid },
            })
        })
        .collect()
}

/// Use the same grouping as the dock even if another window came to the front.
pub(crate) fn dock_group(hwnd: isize) -> Vec<(isize,String)> {
    let windows = taskbar_windows();
    let Some(active) = windows.iter().find(|w| w.hwnd.0 as isize == hwnd) else { return vec![] };
    let key = active.identity.key();
    windows.into_iter().filter(|w| w.identity.key() == key)
        .map(|w| (w.hwnd.0 as isize,w.title)).collect()
}

fn match_pin<'a>(pin: &Identity, windows: &'a [RunningWindow]) -> Option<&'a RunningWindow> {
    windows.iter()
        .find(|window| !pin.aumid.is_empty() && pin.aumid.eq_ignore_ascii_case(&window.identity.aumid))
        .or_else(|| {
            windows.iter().find(|window| {
                let id = &window.identity;
                !pin.exe.is_empty() && pin.exe.eq_ignore_ascii_case(&id.exe)
                    && (pin.aumid.is_empty() || id.aumid.is_empty())
            })
        })
}

/// The pinned shortcuts' file names in taskbar order, from the Taskband `Favorites` blob. The format is
/// undocumented: a run of shell item ID lists, one per pin, in order; each file item carries its long
/// name as UTF-16 (BEEF0004 extension). So: every UTF-16LE "*.lnk" run, at either byte alignment, by offset.
pub fn pin_order(favorites: &[u8]) -> Vec<String> {
    let mut found: Vec<(usize, String)> = Vec::new();
    for align in 0..2 {
        let units: Vec<(usize, u16)> = favorites[align.min(favorites.len())..]
            .chunks_exact(2)
            .enumerate()
            .map(|(i, c)| (align + 2 * i, u16::from_le_bytes([c[0], c[1]])))
            .collect();
        let mut start = 0;
        while start < units.len() {
            // A name is a run of printable units; controls (C0, DEL, C1) and surrogates end it.
            let end = (start..units.len()).find(|&i| { let u = units[i].1; u < 0x20 || (0x7f..0xa0).contains(&u) || u >= 0xd800 }).unwrap_or(units.len());
            if end > start {
                let text = String::from_utf16_lossy(&units[start..end].iter().map(|u| u.1).collect::<Vec<_>>());
                if text.len() > 4 && text.to_ascii_lowercase().ends_with(".lnk") {
                    found.push((units[start].0, text));
                }
            }
            start = end + 1;
        }
    }
    found.sort_by_key(|f| f.0);
    let mut seen = HashSet::new();
    found.into_iter().map(|f| f.1).filter(|n| seen.insert(n.to_lowercase())).collect()
}

fn favorites() -> Vec<u8> {
    use windows::Win32::System::Registry::{HKEY_CURRENT_USER, RRF_RT_REG_BINARY, RegGetValueW};
    let key = windows::core::w!(r"Software\Microsoft\Windows\CurrentVersion\Explorer\Taskband");
    let value = windows::core::w!("Favorites");
    let mut size = 0u32;
    unsafe {
        if RegGetValueW(HKEY_CURRENT_USER, key, value, RRF_RT_REG_BINARY, None, None, Some(&mut size)).is_err() {
            return Vec::new();
        }
        let mut buf = vec![0u8; size as usize];
        if RegGetValueW(HKEY_CURRENT_USER, key, value, RRF_RT_REG_BINARY, None, Some(buf.as_mut_ptr().cast()), Some(&mut size)).is_err() {
            return Vec::new();
        }
        buf.truncate(size as usize);
        buf
    }
}

pub fn apps() -> Vec<App> {
    let _com = ComApartment::enter();
    let dir = std::path::PathBuf::from(std::env::var_os("APPDATA").unwrap_or_default())
        .join(r"Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar");
    let mut pins: Vec<_> = std::fs::read_dir(&dir)
        .map(|d| d.flatten().filter(|e| e.path().extension().is_some_and(|x| x.eq_ignore_ascii_case("lnk"))).collect())
        .unwrap_or_default();
    // The taskbar's own order; pins it does not list go last, oldest first.
    let order: Vec<String> = pin_order(&favorites()).into_iter().map(|n| n.to_lowercase()).collect();
    pins.sort_by_key(|e| {
        let name = e.file_name().to_string_lossy().to_lowercase();
        (order.iter().position(|o| *o == name).unwrap_or(usize::MAX), e.metadata().map(|m| m.creation_time()).unwrap_or(0))
    });
    let windows = taskbar_windows();
    let mut out: Vec<App> = Vec::new();
    let mut counts = std::collections::HashMap::<String, usize>::new();
    for window in &windows {
        *counts.entry(window.identity.key()).or_default() += 1;
    }
    let mut claimed = HashSet::new();
    for e in pins {
        let path = e.path();
        let (hwnd, count) = match_pin(&lnk_identity(&path), &windows).map_or((0, 0), |window| {
            let key = window.identity.key();
            let count = counts[&key];
            claimed.insert(key);
            (window.hwnd.0 as isize, count)
        });
        let name = path.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
        let path = path.to_string_lossy().into_owned();
        out.push(App { id: path.clone(), name, path, running: hwnd != 0, count, hwnd, pinned: true, monitor: monitor_of(hwnd) });
    }
    for window in windows {
        let id = window.identity;
        let key = id.key();
        if !claimed.insert(key.clone()) {
            continue;
        }
        let path = if id.exe.is_empty() { format!(r"shell:AppsFolder\{}", id.aumid) } else { id.exe };
        out.push(App { count: counts[&key], id: key, name: window.title, path, running: true, hwnd: window.hwnd.0 as isize, pinned: false, monitor: monitor_of(window.hwnd.0 as isize) });
    }
    out
}


/// Width u32 LE, height u32 LE, RGBA rows; empty on failure.
pub fn icon(path: &str) -> Vec<u8> {
    let _com = ComApartment::enter();
    unsafe {
        let mut sfi = SHFILEINFOW::default();
        let path_text = HSTRING::from(path);
        let mut pidl = std::ptr::null_mut();
        let (source, flags) = if path.starts_with("shell:") {
            if SHParseDisplayName(&path_text, None, &mut pidl, 0, None).is_err() || pidl.is_null() {
                return Vec::new();
            }
            (PCWSTR(pidl.cast()), SHGFI_SYSICONINDEX | SHGFI_PIDL)
        } else {
            (PCWSTR(path_text.as_ptr()), SHGFI_SYSICONINDEX)
        };
        let result = SHGetFileInfoW(source, FILE_FLAGS_AND_ATTRIBUTES(0), Some(&mut sfi), size_of::<SHFILEINFOW>() as u32, flags);
        if !pidl.is_null() {
            CoTaskMemFree(Some(pidl.cast()));
        }
        if result == 0 {
            return Vec::new();
        }
        let jumbo = pixels(SHIL_JUMBO, sfi.iIcon);
        // Apps without a 256 px icon come back as a 48 px icon in the corner of a 256 px frame.
        let small_in_jumbo = jumbo.as_ref().is_some_and(|(w, _, px)| {
            px.chunks(4).enumerate().all(|(i, c)| c[3] == 0 || ((i as u32 % w) < 48 && (i as u32 / w) < 48))
        });
        let best = if small_in_jumbo || jumbo.is_none() { pixels(SHIL_EXTRALARGE, sfi.iIcon) } else { jumbo };
        let Some((w, h, px)) = best else { return Vec::new() };
        encode_pixels((w, h, px))
    }
}

fn encode_pixels((w,h,px): (u32,u32,Vec<u8>)) -> Vec<u8> {
    let mut out = Vec::with_capacity(8 + px.len());
    out.extend_from_slice(&w.to_le_bytes());
    out.extend_from_slice(&h.to_le_bytes());
    out.extend(px);
    out
}

/// Read the resource selected by a shell link, preserving signed resource IDs.
pub(crate) fn resource_icon(file: &str, index: i32, size: u32) -> Option<Vec<u8>> {
    if !matches!(std::path::Path::new(file).components().next(),
        Some(std::path::Component::Prefix(p)) if matches!(p.kind(), std::path::Prefix::Disk(_))) {
        return None;
    }
    unsafe {
        let mut icon = HICON::default();
        let result = SHDefExtractIconW(&HSTRING::from(file), index, 0, Some(&mut icon), None, size.clamp(16, 48));
        if result.is_err() || icon.is_invalid() { return None; }
        icon_pixels(icon).map(encode_pixels)
    }
}

pub(crate) fn item_icon(item: &IShellItem) -> Option<Vec<u8>> {
    unsafe {
        let pidl = SHGetIDListFromObject(item).ok()?;
        let mut info = SHFILEINFOW::default();
        let result = SHGetFileInfoW(PCWSTR(pidl.cast()), FILE_FLAGS_AND_ATTRIBUTES(0), Some(&mut info),
            size_of::<SHFILEINFOW>() as u32, SHGFI_PIDL | SHGFI_ICON | SHGFI_SMALLICON);
        CoTaskMemFree(Some(pidl.cast()));
        if result == 0 || info.hIcon.is_invalid() { return None; }
        icon_pixels(info.hIcon).map(encode_pixels)
    }
}

unsafe fn pixels(list: u32, index: i32) -> Option<(u32, u32, Vec<u8>)> {
    unsafe {
        let images: IImageList = SHGetImageList(list as i32).ok()?;
        let icon: HICON = images.GetIcon(index, ILD_TRANSPARENT.0).ok()?;
        icon_pixels(icon)
    }
}

/// Consumes the owned HICON, even when bitmap conversion fails.
unsafe fn icon_pixels(icon: HICON) -> Option<(u32, u32, Vec<u8>)> {
    unsafe {
        let mut ii = ICONINFO::default();
        let got = GetIconInfo(icon, &mut ii);
        let _ = DestroyIcon(icon);
        got.ok()?;
        let mut bm = BITMAP::default();
        GetObjectW(ii.hbmColor.into(), size_of::<BITMAP>() as i32, Some(&mut bm as *mut _ as *mut c_void));
        let (w, h) = (bm.bmWidth, bm.bmHeight);
        let mut bi = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: w,
                biHeight: -h,
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB.0,
                ..Default::default()
            },
            ..Default::default()
        };
        let mut px = vec![0u8; (w * h * 4).max(0) as usize];
        let dc = GetDC(None);
        let lines = GetDIBits(dc, ii.hbmColor, 0, h as u32, Some(px.as_mut_ptr() as *mut c_void), &mut bi, DIB_RGB_COLORS);
        ReleaseDC(None, dc);
        let _ = DeleteObject(ii.hbmColor.into());
        let _ = DeleteObject(ii.hbmMask.into());
        if lines == 0 || w <= 0 {
            return None;
        }
        for c in px.chunks_mut(4) {
            c.swap(0, 2);
        }
        Some((w as u32, h as u32, px))
    }
}

#[cfg(test)]
mod pin_order_tests {
    use super::*;
    #[test]
    fn pin_order_matches_fixture() {
        // Captured from this machine's Taskband\Favorites (reg value, 773 bytes).
        let blob = include_bytes!("../tests/fixtures/favorites.bin");
        assert_eq!(pin_order(blob), vec!["File Explorer.lnk".to_string(), "Firefox.lnk".to_string()]);
    }
    #[test]
    fn pin_order_of_garbage_is_empty() {
        assert!(pin_order(&[0xff; 64]).is_empty());
        assert!(pin_order(&[]).is_empty());
    }
}
