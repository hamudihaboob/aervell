//! Data for the desktop widgets after MacShell's ExtraWidgets.qml (MIT, (c) 2026 Rickky): Notes and Reminders
//! files you can edit anywhere, pictures for Photos and Image, device batteries and stock quotes.
use serde::Serialize;
use std::path::{Path, PathBuf};

fn dir() -> PathBuf {
    crate::settings::path().parent().map(Path::to_path_buf).unwrap_or_else(std::env::temp_dir)
}

/// The two plain files the widgets show: notes.md and reminders.md beside settings.json.
fn text_path(name: &str) -> Option<PathBuf> {
    matches!(name, "notes" | "reminders").then(|| dir().join(format!("{name}.md")))
}

const NOTES: &str = "Write anything here. It shows up on the desktop.\nClick the Notes widget to open this file.\n";
const REMINDERS: &str = "- [ ] Try the new widgets\n- [x] Install Aervell\n- [ ] Click a circle to tick it off\n";

fn read_or_create(path: &Path, seed: &str) -> std::io::Result<String> {
    use std::io::{ErrorKind, Write};
    match std::fs::read_to_string(path) {
        Err(e) if e.kind() == ErrorKind::NotFound => {
            if let Some(parent) = path.parent() { std::fs::create_dir_all(parent)?; }
            // Another editor or display may have created it since the read.
            match std::fs::File::create_new(path) {
                Ok(mut file) => {
                    file.write_all(seed.as_bytes())?;
                    Ok(seed.to_owned())
                }
                Err(e) if e.kind() == ErrorKind::AlreadyExists => std::fs::read_to_string(path),
                Err(e) => Err(e),
            }
        }
        result => result,
    }
}

#[tauri::command(async)]
pub fn desk_text(name: String) -> Result<String, String> {
    let path = text_path(&name).ok_or("unknown file")?;
    read_or_create(&path, if name == "notes" { NOTES } else { REMINDERS }).map_err(|e| e.to_string())
}

// Hold the same exclusive Windows handle from comparison through commit.
// Never truncate on open or recreate a file an editor has removed.
fn replace_if_current(path: &Path, expected: &str, next: &str) -> std::io::Result<bool> {
    use std::io::{Read, Seek, Write};
    use std::os::windows::fs::OpenOptionsExt;
    let mut file = std::fs::OpenOptions::new().read(true).write(true).share_mode(0).open(path)?;
    let mut current = String::new();
    file.read_to_string(&mut current)?;
    if current != expected { return Ok(false); }
    let mut write = |text: &str| -> std::io::Result<()> {
        file.rewind()?;
        file.write_all(text.as_bytes())?;
        file.set_len(text.len() as u64)?;
        file.sync_data()
    };
    if let Err(e) = write(next) {
        write(&current)?;
        return Err(e);
    }
    Ok(true)
}

#[tauri::command(async)]
pub fn desk_text_set(name: Option<String>, expected: String, text: String) -> Result<bool, String> {
    let path = text_path(name.as_deref().unwrap_or("reminders")).ok_or("unknown file")?;
    replace_if_current(&path, &expected, &text).map_err(|e| e.to_string())
}

/// Opens notes.md or reminders.md in the default editor.
#[tauri::command]
pub fn desk_text_open(name: String) -> Result<(), String> {
    desk_text(name.clone())?;
    crate::shell::launch(&text_path(&name).ok_or("unknown file")?.to_string_lossy());
    Ok(())
}

const IMAGE_EXT: [&str; 8] = ["jpg", "jpeg", "jfif", "png", "webp", "avif", "gif", "bmp"];
fn is_image(p: &Path) -> bool {
    p.extension().and_then(|e| e.to_str()).is_some_and(|e| IMAGE_EXT.contains(&e.to_ascii_lowercase().as_str()))
}

/// Pictures for the Photos widget: up to 60 from `folder` (one the user chose) or else the Pictures folder, four
/// levels deep, in a shuffled order. From Pictures, screenshots, wallpapers and small files are left out.
#[tauri::command(async)]
pub fn desk_photos(folder: Option<String>) -> Vec<String> {
    let chosen = folder.filter(|f| !f.trim().is_empty()).map(PathBuf::from);
    let picky = chosen.is_none();
    // The Pictures known folder: it may have moved (OneDrive).
    let pictures = || crate::tray::known_folder("{33E28130-4E1E-4676-835A-98395C3BC3BB}").map(PathBuf::from);
    let root = match chosen { Some(f) => f, None => match pictures() { Some(p) => p, None => return Vec::new() } };
    let mut found = Vec::new();
    let mut stack = vec![(root, 0)];
    while let Some((d, depth)) = stack.pop() {
        let Ok(entries) = std::fs::read_dir(&d) else { continue };
        for e in entries.flatten() {
            let p = e.path();
            let lower = p.to_string_lossy().to_lowercase();
            if lower.contains("\\.") || picky && (lower.contains("screenshot") || lower.contains("wallpaper")) { continue; }
            let Ok(meta) = e.metadata() else { continue };
            if meta.is_dir() { if depth < 4 { stack.push((p, depth + 1)); } }
            else if is_image(&p) && (!picky || meta.len() > 60_000) { found.push(p.to_string_lossy().into_owned()); }
        }
        if found.len() >= 2000 { break; }
    }
    // Fisher-Yates with a time seed: no rand crate.
    let mut seed = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(1, |d| d.as_nanos() as u64) | 1;
    for i in (1..found.len()).rev() {
        seed ^= seed << 13; seed ^= seed >> 7; seed ^= seed << 17;
        found.swap(i, (seed % (i as u64 + 1)) as usize);
    }
    found.truncate(60);
    found
}

fn decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' && i + 2 < b.len() {
            if let Ok(v) = u8::from_str_radix(&s[i + 1..i + 3], 16) { out.push(v); i += 3; continue; }
        }
        out.push(b[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// deskimg://localhost/<encoded path>: a picture file for Photos and Image. Pictures only.
pub fn image_response(path: &str) -> tauri::http::Response<Vec<u8>> {
    let file = PathBuf::from(decode(path.trim_start_matches('/')));
    let body = (is_image(&file) && std::fs::metadata(&file).is_ok_and(|m| m.len() < 64 << 20))
        .then(|| std::fs::read(&file).ok()).flatten();
    let (status, body) = match body { Some(b) => (200, b), None => (404, Vec::new()) };
    tauri::http::Response::builder().status(status).header("Access-Control-Allow-Origin", "*").body(body).unwrap()
}

/// The Windows file picker for the Image widget; None when cancelled.
#[tauri::command(async)]
pub fn desk_pick_image(window: tauri::WebviewWindow, folder: Option<bool>) -> Option<String> {
    use windows::core::{w, HSTRING};
    use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CoTaskMemFree, CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED};
    use windows::Win32::UI::Shell::Common::COMDLG_FILTERSPEC;
    use windows::Win32::UI::Shell::{FileOpenDialog, IFileOpenDialog, FOS_PICKFOLDERS, SIGDN_FILESYSPATH};
    // In edit mode the layer is topmost: a dialog it owns stays above it.
    let owner = crate::desk::desk_editing(window.clone()).then(|| window.hwnd().ok().map(|h| h.0 as isize)).flatten();
    std::thread::spawn(move || unsafe {
        let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
        let dialog: IFileOpenDialog = CoCreateInstance(&FileOpenDialog, None, CLSCTX_INPROC_SERVER).ok()?;
        if folder.unwrap_or(false) {
            // A folder of pictures for the Photos widget.
            dialog.SetOptions(dialog.GetOptions().ok()? | FOS_PICKFOLDERS).ok()?;
            dialog.SetTitle(&HSTRING::from("Choose a Folder of Pictures")).ok()?;
        } else {
            let spec = [COMDLG_FILTERSPEC { pszName: w!("Pictures"), pszSpec: w!("*.jpg;*.jpeg;*.jfif;*.png;*.webp;*.avif;*.gif;*.bmp") }];
            dialog.SetFileTypes(&spec).ok()?;
            dialog.SetTitle(&HSTRING::from("Choose a Picture")).ok()?;
        }
        dialog.Show(owner.map(|h| windows::Win32::Foundation::HWND(h as _))).ok()?;
        let p = dialog.GetResult().ok()?.GetDisplayName(SIGDN_FILESYSPATH).ok()?;
        let s = p.to_string().ok();
        CoTaskMemFree(Some(p.0 as _));
        s
    }).join().ok().flatten()
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Battery {
    name: String,
    pct: u8,
    charging: bool,
    kind: &'static str,
    /// This PC only: minutes left on battery (None while plugged in or still estimating) and Battery saver.
    minutes: Option<u32>,
    plugged: bool,
    saver: bool,
    /// AirPods only: left, right and case, those that are known.
    parts: Vec<(&'static str, crate::airpods::Level)>,
}

/// MacShell's device kinds, guessed from the name.
fn kind_of(name: &str) -> &'static str {
    let n = name.to_lowercase();
    if ["head", "buds", "pods", "ear", "cloud"].iter().any(|k| n.contains(k)) { "headphones" }
    else if n.contains("mouse") { "mouse" }
    else if n.contains("keyboard") { "keyboard" }
    else if n.contains("controller") || n.contains("gamepad") { "controller" }
    else { "device" }
}

/// This PC's battery, then every device that reports a Bluetooth battery level.
#[tauri::command(async)]
pub fn desk_batteries() -> Vec<Battery> {
    let mut out = Vec::new();
    if let Some((pct, plugged)) = crate::shell::battery() {
        use windows::Win32::System::Power::{GetSystemPowerStatus, SYSTEM_POWER_STATUS};
        let mut s = SYSTEM_POWER_STATUS::default();
        let _ = unsafe { GetSystemPowerStatus(&mut s) };
        // BatteryFlag 8 = charging; BatteryLifeTime u32::MAX = unknown or on AC.
        let charging = plugged && s.BatteryFlag & 8 != 0;
        let minutes = (!plugged && s.BatteryLifeTime != u32::MAX).then_some(s.BatteryLifeTime / 60);
        out.push(Battery { name: "This PC".into(), pct, charging, kind: "laptop", minutes, plugged, saver: s.SystemStatusFlag == 1, parts: Vec::new() });
    }
    let airpods = crate::airpods::status().and_then(|(name, s)| airpods_battery(name, &s));
    // Windows may know one level for them too: ours says more.
    out.extend(bluetooth_batteries().unwrap_or_default().into_iter().filter(|b| airpods.as_ref().is_none_or(|a| a.name != b.name)));
    out.extend(airpods);
    out
}

/// The bar shows the emptier bud, as an iPhone does; the case stands in while neither bud reports.
pub(crate) fn airpods_battery(name: String, s: &crate::airpods::Status) -> Option<Battery> {
    let parts: Vec<_> = [("Left", s.left), ("Right", s.right), ("Case", s.case)].into_iter().filter_map(|(n, l)| Some((n, l?))).collect();
    let main = [s.left, s.right].into_iter().flatten().min_by_key(|l| l.pct).or(s.case)?;
    Some(Battery { name, pct: main.pct, charging: main.charging, kind: "headphones", minutes: None, plugged: false, saver: false, parts })
}

/// Devices with a battery level (Bluetooth's DEVPKEY_Bluetooth_Battery, the one Windows Settings shows). Read
/// through SetupAPI: the WinRT route needs a string collection type this build does not link.
fn bluetooth_batteries() -> windows::core::Result<Vec<Battery>> {
    use windows::core::GUID;
    use windows::Win32::Devices::DeviceAndDriverInstallation::*;
    use windows::Win32::Devices::Properties::{DEVPKEY_Device_FriendlyName, DEVPROPTYPE};
    use windows::Win32::Foundation::DEVPROPKEY;
    const LEVEL: DEVPROPKEY = DEVPROPKEY { fmtid: GUID::from_u128(0x104ea319_6ee2_4701_bd47_8ddbf425bbe5), pid: 2 };
    let mut out = Vec::new();
    unsafe {
        let set = SetupDiGetClassDevsW(None, None, None, DIGCF_PRESENT | DIGCF_ALLCLASSES)?;
        let mut data = SP_DEVINFO_DATA { cbSize: std::mem::size_of::<SP_DEVINFO_DATA>() as u32, ..Default::default() };
        let mut i = 0;
        while SetupDiEnumDeviceInfo(set, i, &mut data).is_ok() {
            i += 1;
            let mut ty = DEVPROPTYPE::default();
            let mut pct = [0u8; 1];
            if SetupDiGetDevicePropertyW(set, &data, &LEVEL, &mut ty, Some(&mut pct), None, 0).is_err() { continue; }
            let mut buf = [0u8; 512];
            let mut size = 0u32;
            if SetupDiGetDevicePropertyW(set, &data, &DEVPKEY_Device_FriendlyName, &mut ty, Some(&mut buf), Some(&mut size), 0).is_err() { continue; }
            let wide: Vec<u16> = buf[..size as usize].chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).take_while(|&c| c != 0).collect();
            let name = String::from_utf16_lossy(&wide);
            if name.is_empty() || out.iter().any(|b: &Battery| b.name == name) { continue; }
            out.push(Battery { kind: kind_of(&name), name, pct: pct[0].min(100), charging: false, minutes: None, plugged: false, saver: false, parts: Vec::new() });
        }
        let _ = SetupDiDestroyDeviceInfoList(set);
    }
    Ok(out)
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Quote {
    symbol: String,
    price: f64,
    previous: f64,
    closes: Vec<f64>,
}

/// "EUR/USD" from the European Central Bank's list: how much of the second one buys one of the first. The bank gives
/// everything per euro, newest day first; other pairs are worked out from that.
fn rate(symbol: &str, list: &str) -> Option<Quote> {
    let (base, quote) = symbol.split_once('/')?;
    let per_euro = |day: &str, c: &str| if c == "EUR" { Some(1.) } else {
        day.split_once(&format!("currency='{c}' rate='")).or_else(|| day.split_once(&format!("currency=\"{c}\" rate=\"")))?.1.split(['\'', '"']).next()?.parse::<f64>().ok().filter(|r| *r > 0.)
    };
    let mut closes: Vec<f64> = list.split("<Cube time=").skip(1).take(30).filter_map(|day| Some(per_euro(day, quote)? / per_euro(day, base)?)).collect();
    closes.reverse();
    let [.., previous, price] = closes[..] else { return None };
    Some(Quote { symbol: symbol.into(), price, previous, closes })
}

pub(crate) fn get(url: &str) -> windows::core::Result<String> {
    use windows::core::HSTRING;
    use windows::Foundation::Uri;
    use windows::Web::Http::HttpClient;
    let client = HttpClient::new()?;
    let _ = client.DefaultRequestHeaders()?.UserAgent()?.TryParseAdd(&HSTRING::from("Mozilla/5.0"));
    Ok(client.GetStringAsync(&Uri::CreateUri(&HSTRING::from(url))?)?.join()?.to_string())
}

/// The bank asks to be named (Settings, Widgets, and the licences) and allows selling what uses its rates.
#[tauri::command(async)]
pub fn desk_rates(symbols: Vec<String>) -> Result<Vec<Quote>, String> {
    let list = get("https://www.ecb.europa.eu/stats/eurofxref/eurofxref-hist-90d.xml").map_err(|e| e.message())?;
    Ok(symbols.iter().take(8).filter_map(|s| rate(s, &list)).collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn text_creation_never_replaces_unreadable_data() {
        let path = std::env::temp_dir().join(format!("studio-notes-{}.md", std::process::id()));
        assert!(!path.exists());
        assert_eq!(read_or_create(&path, "seed").unwrap(), "seed");
        std::fs::write(&path, [0xff, 0xfe, 0x41, 0]).unwrap();
        assert!(read_or_create(&path, "seed").is_err());
        assert_eq!(std::fs::read(&path).unwrap(), [0xff, 0xfe, 0x41, 0]);
        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn stale_edits_cannot_delete_or_tick_a_different_reminder() {
        let path = std::env::temp_dir().join(format!("studio-reminders-{}.md", std::process::id()));
        let original = "- [ ] Bread";
        let newer = "- [ ] Milk\n- [ ] Bread";
        assert!(!path.exists());
        read_or_create(&path, newer).unwrap();
        for edit in ["", "- [x] Bread"] {
            assert!(!replace_if_current(&path, original, edit).unwrap());
            assert_eq!(std::fs::read_to_string(&path).unwrap(), newer);
        }
        assert!(replace_if_current(&path, newer, original).unwrap());
        assert_eq!(std::fs::read_to_string(&path).unwrap(), original);
        std::fs::remove_file(&path).unwrap();
        assert!(replace_if_current(&path, original, "").is_err());
        assert!(!path.exists());
    }

    #[test]
    fn only_the_two_files_and_pictures_are_served() {
        assert!(text_path("notes").is_some() && text_path("reminders").is_some());
        assert!(text_path("../settings").is_none() && text_path("settings").is_none());
        assert!(is_image(Path::new(r"C:\a\b.JPG")) && !is_image(Path::new(r"C:\a\settings.json")));
        assert_eq!(decode("C%3A%5CUsers%5Cx%20y.png"), r"C:\Users\x y.png");
    }

    #[test]
    fn airpods_show_the_emptier_bud_and_every_part() {
        let level = |pct| Some(crate::airpods::Level { pct, charging: false });
        let b = airpods_battery("Pods".into(), &crate::airpods::Status::sample(level(70), level(40), level(90))).unwrap();
        assert_eq!((b.pct, b.parts.len(), b.parts[2].0), (40, 3, "Case"));
        let b = airpods_battery("Pods".into(), &crate::airpods::Status::sample(None, None, level(90))).unwrap();
        assert_eq!((b.pct, b.parts.len()), (90, 1));
        assert_eq!(airpods_battery("Pods".into(), &crate::airpods::Status::sample(None, None, None)), None);
    }

    #[test]
    fn rates_come_from_the_banks_list_and_other_pairs_from_the_euro() {
        let list = r#"<Cube><Cube time="2026-12-23"><Cube currency="USD" rate="1.2"/><Cube currency="GBP" rate="0.8"/></Cube><Cube time="2026-12-22"><Cube currency="USD" rate="1.1"/><Cube currency="GBP" rate="0.88"/></Cube></Cube>"#;
        let q = rate("EUR/USD", list).unwrap();
        assert_eq!((q.price, q.previous, q.closes), (1.2, 1.1, vec![1.1, 1.2]));
        assert!((rate("GBP/USD", list).unwrap().price - 1.5).abs() < 1e-9);
        assert_eq!(rate("EUR/USD", &list.replace('"', "'")).unwrap().price, 1.2);
        assert!(rate("EUR/XXX", list).is_none() && rate("AAPL", list).is_none());
    }

    #[test]
    fn devices_are_told_apart_by_name() {
        assert_eq!(kind_of("Xbox Wireless Controller"), "controller");
        assert_eq!(kind_of("WH-1000XM5 Headphones"), "headphones");
    }
}
