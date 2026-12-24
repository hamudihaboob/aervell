//! AirPods status from their own Bluetooth LE broadcasts (Apple's "proximity pairing" message). Listening needs no
//! driver and never touches the connection. Levels come in steps of 10%.

use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{RecvTimeoutError, Sender, channel};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager};
use windows::Devices::Bluetooth::Advertisement::{
    BluetoothLEAdvertisementReceivedEventArgs as Received, BluetoothLEAdvertisementWatcher as Watcher,
    BluetoothLEAdvertisementWatcherStatus as State,
};
use windows::Foundation::TypedEventHandler;

const APPLE: u16 = 0x004C;
/// Weaker than this is somebody else's pair across the room.
const NEAR_DBM: i16 = -75;
/// Another address counts only after ours was silent this long (addresses change about every 15 minutes).
const SILENT: Duration = Duration::from_secs(10);
/// With both buds out this long, putting one back no longer starts the music.
const RESUME: Duration = Duration::from_secs(15);

#[derive(Clone, Copy, Debug, PartialEq, serde::Serialize)]
pub struct Level {
    pub pct: u8,
    pub charging: bool,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Status {
    /// Apple's Bluetooth product ID, the same number Windows has for the paired device.
    model: u16,
    pub left: Option<Level>,
    pub right: Option<Level>,
    pub case: Option<Level>,
    /// Buds in an ear, 0 to 2.
    worn: u8,
}

#[cfg(test)]
impl Status {
    pub fn sample(left: Option<Level>, right: Option<Level>, case: Option<Level>) -> Self {
        Self { model: 0x2027, left, right, case, worn: 0 }
    }
}

/// `data` is the manufacturer data after Apple's company ID: type 7, length 25, 1 = paired, model (2 bytes), status,
/// bud levels, charging flags and case level, lid, colour, then bytes only the owner's devices can read.
fn parse(data: &[u8]) -> Option<Status> {
    if data.len() != 27 || data[..3] != [0x07, 25, 0x01] { return None; }
    let (status, buds, rest) = (data[5], data[6], data[7]);
    let level = |n: u8, flag: u8| (n <= 10).then_some(Level { pct: n * 10, charging: rest >> 4 & flag != 0 });
    // The bud that broadcasts comes first; status bit 5 says it is the left one.
    let (first, second) = (level(buds & 15, 1), level(buds >> 4, 2));
    let (left, right) = if status & 0x20 != 0 { (first, second) } else { (second, first) };
    Some(Status {
        model: u16::from_le_bytes([data[3], data[4]]),
        left,
        right,
        case: level(rest & 15, 4),
        worn: (status >> 1 & 1) + (status >> 3 & 1),
    })
}

fn apple_data(args: &Received) -> windows::core::Result<Vec<Vec<u8>>> {
    use windows::Storage::Streams::DataReader;
    let mut out = Vec::new();
    for m in args.Advertisement()?.GetManufacturerDataByCompanyId(APPLE)? {
        let buffer = m.Data()?;
        let mut bytes = vec![0; buffer.Length()? as usize];
        DataReader::FromBuffer(&buffer)?.ReadBytes(&mut bytes)?;
        out.push(bytes);
    }
    Ok(out)
}

/// AirPods connected to this PC.
#[derive(Clone, Debug, PartialEq)]
struct Pair {
    name: String,
    model: u16,
    /// As in Windows' device IDs: 12 hex digits.
    address: String,
}

/// The connected pair and the last levels it sent.
static NOW: Mutex<Option<(Pair, Option<Status>)>> = Mutex::new(None);
/// Windows was asked at least once, so no pair in NOW means that none is connected.
static ASKED: AtomicBool = AtomicBool::new(false);

/// The connected pair's name and its levels, if it sent any. The outer None: not known yet.
pub fn pair() -> Option<Option<(String, Option<Status>)>> {
    let now = NOW.lock().unwrap();
    ASKED.load(Ordering::SeqCst).then(|| now.as_ref().map(|(p, s)| (p.name.clone(), *s)))
}

/// The connected pair's name and levels, once it has sent some.
pub fn status() -> Option<(String, Status)> {
    let now = NOW.lock().unwrap();
    let (pair, status) = now.as_ref()?;
    Some((pair.name.clone(), (*status)?))
}

/// The model in a service node's ID, for Apple devices.
fn apple_model(id: &str) -> Option<u16> {
    u16::from_str_radix(id.split_once("VID&0001004C_PID&")?.1.get(..4)?, 16).ok()
}

/// Windows keeps one Bluetooth node per device (name, connected) and one per service, whose ID holds the maker and
/// model: `BTHENUM\{..}_VID&0001004C_PID&2027\..&<address>_C00000000`.
fn connected() -> windows::core::Result<Option<Pair>> {
    use windows::Win32::Devices::DeviceAndDriverInstallation::*;
    use windows::Win32::Devices::Properties::{DEVPKEY_Device_FriendlyName, DEVPROPTYPE};
    use windows::Win32::Foundation::DEVPROPKEY;
    use windows::core::{GUID, w};
    const CONNECTED: DEVPROPKEY = DEVPROPKEY { fmtid: GUID::from_u128(0x83da6326_97a6_4088_9453_a1923f573b29), pid: 15 };
    let (mut devices, mut models) = (Vec::new(), Vec::new());
    unsafe {
        let set = SetupDiGetClassDevsW(None, w!("BTHENUM"), None, DIGCF_PRESENT | DIGCF_ALLCLASSES)?;
        let mut data = SP_DEVINFO_DATA { cbSize: std::mem::size_of::<SP_DEVINFO_DATA>() as u32, ..Default::default() };
        let mut i = 0;
        while SetupDiEnumDeviceInfo(set, i, &mut data).is_ok() {
            i += 1;
            let mut id = [0u16; 400];
            if SetupDiGetDeviceInstanceIdW(set, &data, Some(&mut id), None).is_err() { continue; }
            let id = String::from_utf16_lossy(&id).trim_end_matches('\0').to_uppercase();
            if let Some(m) = apple_model(&id) {
                models.push((m, id));
                continue;
            }
            let Some(address) = id.strip_prefix(r"BTHENUM\DEV_").and_then(|r| r.get(..12)) else { continue };
            let mut ty = DEVPROPTYPE::default();
            let mut on = [0u8; 1];
            if SetupDiGetDevicePropertyW(set, &data, &CONNECTED, &mut ty, Some(&mut on), None, 0).is_err() || on[0] == 0 { continue; }
            let (mut buf, mut size) = ([0u8; 512], 0u32);
            if SetupDiGetDevicePropertyW(set, &data, &DEVPKEY_Device_FriendlyName, &mut ty, Some(&mut buf), Some(&mut size), 0).is_err() { continue; }
            let wide: Vec<u16> = buf[..size as usize].chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).take_while(|&c| c != 0).collect();
            devices.push((address.to_owned(), String::from_utf16_lossy(&wide)));
        }
        let _ = SetupDiDestroyDeviceInfoList(set);
    }
    // shortcut: the first connected pair only, extend when someone uses two pairs on one PC at once.
    Ok(devices.into_iter().find_map(|(address, name)| {
        let model = models.iter().find(|(_, id)| id.contains(&address))?.0;
        Some(Pair { name, model, address })
    }))
}

/// Whose broadcast to believe: the message has no owner a normal app can check, so a near pair of the right model is
/// taken and then kept for as long as its address is heard.
#[derive(Default)]
struct Source(Option<(u64, Instant)>);

impl Source {
    fn accept(&mut self, address: u64, dbm: i16, now: Instant) -> bool {
        let ours = match self.0 {
            Some((a, seen)) => a == address || (dbm >= NEAR_DBM && now.duration_since(seen) > SILENT),
            None => dbm >= NEAR_DBM,
        };
        if ours { self.0 = Some((address, now)); }
        ours
    }
}

/// Pauses when a bud leaves an ear, and plays again when one returns if the pause was ours.
#[derive(Default)]
struct Ears {
    worn: Option<u8>,
    paused: bool,
    out: Option<Instant>,
}

impl Ears {
    fn step(&mut self, worn: u8, playing: bool, now: Instant) -> Option<&'static str> {
        let before = self.worn.replace(worn)?;
        // Started again by the person, or left lying: the pause is no longer ours to end.
        if playing || self.out.is_some_and(|t| now.duration_since(t) > RESUME) { self.paused = false; }
        self.out = if worn == 0 { self.out.or(Some(now)) } else { None };
        if worn < before && playing {
            self.paused = true;
            return Some("pause");
        }
        (worn > before && std::mem::take(&mut self.paused)).then_some("play")
    }
}

/// Sound goes to this pair: its output is named "Headphones (AirPods Pro)".
fn is_output(pair: &Pair) -> bool {
    crate::toggles::outputs().is_ok_and(|all| all.iter().any(|o| o.default && o.name.contains(&pair.name)))
}

fn listen(tx: Sender<(u64, i16, Status)>) -> windows::core::Result<Watcher> {
    let w = Watcher::new()?;
    w.Received(&TypedEventHandler::<Watcher, Received>::new(move |_, args| {
        if let Some(args) = args.as_ref() {
            for status in apple_data(args)?.iter().filter_map(|d| parse(d)) {
                let _ = tx.send((args.BluetoothAddress()?, args.RawSignalStrengthInDBm()?, status));
            }
        }
        Ok(())
    }))?;
    w.Start()?;
    Ok(w)
}

/// Listens while AirPods are connected and keeps `status()` current.
pub fn watch(app: AppHandle) {
    std::thread::spawn(move || {
        let _com = crate::icons::ComApartment::enter();
        let (tx, rx) = channel();
        let mut watcher: Option<Watcher> = None;
        let (mut source, mut ears) = (Source::default(), Ears::default());
        let mut checked: Option<Instant> = None;
        loop {
            if checked.is_none_or(|t| t.elapsed() >= Duration::from_secs(5)) {
                checked = Some(Instant::now());
                let pair = connected().ok().flatten();
                {
                    let mut now = NOW.lock().unwrap();
                    if now.as_ref().map(|n| &n.0) != pair.as_ref() {
                        *now = pair.clone().map(|p| (p, None));
                        (source, ears) = Default::default();
                    }
                    ASKED.store(true, Ordering::SeqCst);
                }
                // A watcher stops by itself when Bluetooth is switched off: start a new one then.
                let alive = watcher.as_ref().is_some_and(|w| w.Status().is_ok_and(|s| s == State::Created || s == State::Started));
                if pair.is_none() || !alive {
                    if let Some(w) = watcher.take() { let _ = w.Stop(); }
                    if pair.is_some() { watcher = listen(tx.clone()).ok(); }
                }
            }
            let (address, dbm, mut status): (u64, i16, Status) = match rx.recv_timeout(Duration::from_secs(5)) {
                Ok(m) => m,
                Err(RecvTimeoutError::Timeout) => continue,
                Err(RecvTimeoutError::Disconnected) => return,
            };
            let pair = {
                let mut now = NOW.lock().unwrap();
                let Some((pair, last)) = now.as_mut() else { continue };
                if status.model != pair.model || !source.accept(address, dbm, Instant::now()) { continue; }
                // The case only reports while a bud is in it: keep its last level.
                status.case = status.case.or(last.and_then(|l| l.case).map(|c| Level { charging: false, ..c }));
                *last = Some(status);
                pair.clone()
            };
            if let Some(what) = ears.step(status.worn, crate::media::playing(), Instant::now()) {
                if app.state::<crate::settings::Store>().get_bool("general.earPause", true) && is_output(&pair) {
                    crate::media::media_do(what.into());
                }
            }
        }
    });
}

/// Asks Windows' sound drivers to let the pair go, like "Disconnect" in its settings. They only start doing it.
#[tauri::command(async)]
pub fn airpods_disconnect() -> Result<(), String> {
    use std::os::windows::{fs::OpenOptionsExt, io::AsRawHandle};
    use windows::Win32::Devices::DeviceAndDriverInstallation::*;
    use windows::Win32::Foundation::HANDLE;
    use windows::Win32::System::IO::DeviceIoControl;
    use windows::core::{GUID, HSTRING, w};
    const KS_AUDIO: GUID = GUID::from_u128(0x6994AD04_93EF_11D0_A3CC_00A0C9223196);
    const KS_BT_AUDIO: GUID = GUID::from_u128(0x7FA06C40_B8F6_4C7E_8556_E8C33A12E54D);
    const IOCTL_KS_PROPERTY: u32 = 0x2F0003;
    /// KSPROPERTY: the set, the property, and that we read it.
    #[repr(C)]
    struct Ask(GUID, u32, u32);
    /// KSPROPERTY_ONESHOT_DISCONNECT.
    const LET_GO: Ask = Ask(KS_BT_AUDIO, 1, 1);
    let address = NOW.lock().unwrap().as_ref().map(|n| n.0.address.clone()).ok_or("They are not connected.")?;
    let texts = |b: Vec<u16>| b.split(|&c| c == 0).filter(|s| !s.is_empty()).map(String::from_utf16_lossy).collect::<Vec<_>>();
    let flags = CM_GETIDLIST_FILTER_ENUMERATOR | CM_GETIDLIST_FILTER_PRESENT;
    let mut asked = false;
    unsafe {
        let mut size = 0;
        let _ = CM_Get_Device_ID_List_SizeW(&mut size, w!("BTHENUM"), flags);
        let mut ids = vec![0u16; size as usize];
        if CM_Get_Device_ID_ListW(w!("BTHENUM"), &mut ids, flags) != CR_SUCCESS { return Err("Windows did not list its Bluetooth devices.".into()); }
        // Its services: sound and hands-free, each with its own driver.
        for id in texts(ids).iter().filter(|id| id.to_ascii_uppercase().contains(&format!("&{address}_"))) {
            let id = HSTRING::from(id);
            let mut size = 0;
            if CM_Get_Device_Interface_List_SizeW(&mut size, &KS_AUDIO, &id, CM_GET_DEVICE_INTERFACE_LIST_PRESENT) != CR_SUCCESS { continue; }
            let mut found = vec![0u16; size as usize];
            if CM_Get_Device_Interface_ListW(&KS_AUDIO, &id, &mut found, CM_GET_DEVICE_INTERFACE_LIST_PRESENT) != CR_SUCCESS { continue; }
            for path in texts(found) {
                let Ok(f) = std::fs::OpenOptions::new().read(true).write(true).share_mode(3).open(path) else { continue };
                let mut n = 0;
                asked |= DeviceIoControl(HANDLE(f.as_raw_handle()), IOCTL_KS_PROPERTY, Some(&LET_GO as *const _ as _), size_of::<Ask>() as u32, None, 0, Some(&mut n), None).is_ok();
            }
        }
    }
    if asked { Ok(()) } else { Err("Windows could not disconnect them.".into()) }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn advert(status: u8, buds: u8, rest: u8) -> Vec<u8> {
        let mut d = vec![0x07, 25, 0x01, 0x27, 0x20, status, buds, rest];
        d.resize(27, 0);
        d
    }

    #[test]
    fn levels_follow_the_broadcasting_bud() {
        // Left broadcasts: low nibble is left (90%, charging), high nibble right (70%); case unknown (15).
        let s = parse(&advert(0x20 | 0x02, 0x79, 0x1F)).unwrap();
        assert_eq!(s.model, 0x2027);
        assert_eq!(s.left, Some(Level { pct: 90, charging: true }));
        assert_eq!(s.right, Some(Level { pct: 70, charging: false }));
        assert_eq!((s.case, s.worn), (None, 1));
        // Right broadcasts: the same nibbles swap sides.
        let s = parse(&advert(0x0A, 0x79, 0x45)).unwrap();
        assert_eq!((s.left.unwrap().pct, s.right.unwrap().pct, s.worn), (70, 90, 2));
        assert_eq!(s.case, Some(Level { pct: 50, charging: true }));
    }

    #[test]
    fn other_apple_messages_are_ignored() {
        assert_eq!(parse(&[0x10, 5, 1, 2, 3, 4, 5]), None);
        assert_eq!(parse(&[]), None);
        let mut pairing = advert(0, 0, 0);
        pairing[2] = 0;
        assert_eq!(parse(&pairing), None);
    }

    #[test]
    fn a_bud_taken_out_pauses_and_putting_it_back_plays() {
        let t = Instant::now();
        let mut e = Ears::default();
        assert_eq!(e.step(2, true, t), None);
        assert_eq!(e.step(1, true, t), Some("pause"));
        assert_eq!(e.step(1, false, t), None);
        assert_eq!(e.step(2, false, t), Some("play"));
        // Paused by the person: nothing starts by itself.
        assert_eq!(e.step(1, false, t), None);
        assert_eq!(e.step(2, false, t), None);
    }

    #[test]
    fn both_out_for_long_does_not_start_music_later() {
        let t = Instant::now();
        let mut e = Ears::default();
        e.step(2, true, t);
        assert_eq!(e.step(0, true, t), Some("pause"));
        assert_eq!(e.step(1, false, t + Duration::from_secs(5)), Some("play"));
        assert_eq!(e.step(0, true, t + Duration::from_secs(6)), Some("pause"));
        assert_eq!(e.step(0, false, t + Duration::from_secs(20)), None);
        assert_eq!(e.step(2, false, t + Duration::from_secs(40)), None);
    }

    #[test]
    fn a_strangers_airpods_do_not_replace_ours() {
        let t = Instant::now();
        let mut s = Source::default();
        assert!(!s.accept(1, -90, t));
        assert!(s.accept(2, -56, t));
        assert!(!s.accept(3, -50, t + Duration::from_secs(2)));
        assert!(s.accept(2, -88, t + Duration::from_secs(3)));
        assert!(s.accept(3, -50, t + Duration::from_secs(14)));
    }

    #[test]
    fn the_model_is_read_from_apple_ids_only() {
        assert_eq!(apple_model(r"BTHENUM\{0000110B-0000-1000-8000-00805F9B34FB}_VID&0001004C_PID&2027\4&1&0&001122334455_C00000000"), Some(0x2027));
        assert_eq!(apple_model(r"BTHENUM\{0000110B-0000-1000-8000-00805F9B34FB}_VID&00010075_PID&A013\4&1"), None);
    }

    /// Reads the real pair for 8 s: cargo test live_airpods -- --ignored --nocapture
    #[test]
    #[ignore]
    fn live_airpods() {
        let _com = crate::icons::ComApartment::enter();
        let pair = connected().unwrap();
        println!("{pair:?} output {:?}", pair.as_ref().map(is_output));
        let (tx, rx) = channel();
        let w = listen(tx).unwrap();
        let end = Instant::now() + Duration::from_secs(8);
        while let Ok(m) = rx.recv_timeout(end.saturating_duration_since(Instant::now())) { println!("{} dBm {:?}", m.1, m.2); }
        let _ = w.Stop();
    }
}
