//! Sound and screen brightness as they really are: read back from Windows and the screen, and sent to
//! the open panel while it shows, so a change made anywhere else moves the sliders too.
//! A laptop's own screen goes through Windows' brightness (WMI). A screen that answers DDC/CI has its backlight set. One that does not has its picture dimmed
//! through its gamma ramp.

use std::collections::HashMap;
use std::sync::Mutex;
use std::sync::atomic::{AtomicU32, Ordering};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};
use windows::Win32::Devices::Display::*;
use windows::Win32::Foundation::{HANDLE, LPARAM, RECT};
use windows::Win32::Graphics::Gdi::*;
use windows::Win32::UI::ColorSystem::{GetDeviceGammaRamp, SetDeviceGammaRamp};
use windows::core::{BOOL, PCWSTR};

const VOLUME_EVERY: Duration = Duration::from_millis(60);
/// A DDC/CI read takes about 50 ms on the monitor's own slow link.
const BRIGHTNESS_EVERY: Duration = Duration::from_millis(500);

/// Headphones can also be switched with their own stem.

/// DDC/CI: a monitor may ignore what reaches it sooner than this after a write.
const WRITE_GAP: Duration = Duration::from_millis(50);
/// For this long after a write another reading means the monitor dropped it, not that someone else changed it.
const SETTLE: Duration = Duration::from_millis(1100);

/// The last level written to a backlight: (screen, level, when).
static WANTED: Mutex<Option<(isize, u32, Instant)>> = Mutex::new(None);

#[derive(Clone, Copy, Debug, PartialEq)]
enum How {
    /// The backlight, in the monitor's own units.
    Ddc { lo: u32, hi: u32 },
    /// A laptop's own screen.
    Panel,
    Dim,
}

/// How each screen (HMONITOR) is set, and its last known level. Windows hands out new handles when the
/// screens change, so each is asked again then.
static SCREENS: Mutex<Option<HashMap<isize, (How, u32)>>> = Mutex::new(None);

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

fn percent(lo: u32, cur: u32, hi: u32) -> u32 {
    ((cur.clamp(lo, hi) - lo) * 100 + (hi - lo) / 2) / (hi - lo)
}

fn units(lo: u32, level: u32, hi: u32) -> u32 {
    lo + (level.min(100) * (hi - lo) + 50) / 100
}

type Ramp = [u16; 768];

/// Windows refuses a ramp that takes away more than half of the light, so 0 is half and 100 is all of it.
fn dim_level(ramp: &Ramp) -> u32 {
    let top = u32::from(*ramp.iter().max().unwrap_or(&0));
    ((top * 200 + 32767) / 65535).saturating_sub(100)
}

/// The same ramp (a colour calibration keeps its shape) at another level.
fn dimmed(ramp: &Ramp, level: u32) -> Ramp {
    let top = u64::from(*ramp.iter().max().unwrap_or(&0));
    let want = 65535 * u64::from(100 + level.min(100)) / 200;
    std::array::from_fn(|i| {
        let v = if top == 0 { (i % 256 * 257) as u64 * want / 65535 } else { u64::from(ramp[i]) * want / top };
        v as u16
    })
}

/// Runs `f` with a device context of this screen alone.
fn with_dc<T>(screen: isize, f: impl FnOnce(HDC) -> Option<T>) -> Option<T> {
    let mut info = MONITORINFOEXW::default();
    info.monitorInfo.cbSize = size_of::<MONITORINFOEXW>() as u32;
    unsafe {
        GetMonitorInfoW(HMONITOR(screen as _), (&mut info as *mut MONITORINFOEXW).cast()).ok().ok()?;
        let name = PCWSTR(info.szDevice.as_ptr());
        let dc = CreateDCW(name, name, None, None);
        if dc.is_invalid() { return None; }
        let r = f(dc);
        let _ = DeleteDC(dc);
        r
    }
}

fn ramp(dc: HDC) -> Option<Ramp> {
    let mut r: Ramp = [0; 768];
    unsafe { GetDeviceGammaRamp(dc, r.as_mut_ptr().cast()) }.as_bool().then_some(r)
}

/// Windows can report success and still drop a ramp: only what reads back counts.
fn set_dim(screen: isize, level: u32) -> Option<()> {
    with_dc(screen, |dc| {
        let next = dimmed(&ramp(dc)?, level);
        unsafe { SetDeviceGammaRamp(dc, next.as_ptr().cast()) }.as_bool().then_some(())?;
        (dim_level(&ramp(dc)?) == level.min(100)).then_some(())
    })
}

fn built_in(tech: DISPLAYCONFIG_VIDEO_OUTPUT_TECHNOLOGY) -> bool {
    [DISPLAYCONFIG_OUTPUT_TECHNOLOGY_INTERNAL, DISPLAYCONFIG_OUTPUT_TECHNOLOGY_LVDS,
        DISPLAYCONFIG_OUTPUT_TECHNOLOGY_DISPLAYPORT_EMBEDDED, DISPLAYCONFIG_OUTPUT_TECHNOLOGY_UDI_EMBEDDED].contains(&tech)
}

/// Whether this is the laptop's own screen.
fn is_panel(screen: isize) -> bool {
    let mut info = MONITORINFOEXW::default();
    info.monitorInfo.cbSize = size_of::<MONITORINFOEXW>() as u32;
    unsafe {
        if !GetMonitorInfoW(HMONITOR(screen as _), (&mut info as *mut MONITORINFOEXW).cast()).as_bool() { return false; }
        let (mut np, mut nm) = (0, 0);
        if GetDisplayConfigBufferSizes(QDC_ONLY_ACTIVE_PATHS, &mut np, &mut nm).is_err() { return false; }
        let mut paths = vec![DISPLAYCONFIG_PATH_INFO::default(); np as usize];
        let mut modes = vec![DISPLAYCONFIG_MODE_INFO::default(); nm as usize];
        if QueryDisplayConfig(QDC_ONLY_ACTIVE_PATHS, &mut np, paths.as_mut_ptr(), &mut nm, modes.as_mut_ptr(), None).is_err() { return false; }
        paths[..np as usize].iter().filter(|p| built_in(p.targetInfo.outputTechnology)).any(|p| {
            let mut name = DISPLAYCONFIG_SOURCE_DEVICE_NAME::default();
            name.header.r#type = DISPLAYCONFIG_DEVICE_INFO_GET_SOURCE_NAME;
            name.header.size = size_of::<DISPLAYCONFIG_SOURCE_DEVICE_NAME>() as u32;
            name.header.adapterId = p.sourceInfo.adapterId;
            name.header.id = p.sourceInfo.id;
            DisplayConfigGetDeviceInfo(&mut name.header) == 0 && name.viewGdiDeviceName == info.szDevice
        })
    }
}

/// The laptop screen's brightness in percent, after setting it to `to` if given. None when Windows cannot do it.
fn panel(to: Option<u32>) -> Option<u32> {
    use windows::Win32::System::Com::{CLSCTX_INPROC_SERVER, CoCreateInstance, CoSetProxyBlanket, EOLE_AUTHENTICATION_CAPABILITIES, RPC_C_AUTHN_LEVEL_CALL, RPC_C_IMP_LEVEL_IMPERSONATE};
    use windows::Win32::System::Variant::VARIANT;
    use windows::Win32::System::Wmi::*;
    use windows::core::{BSTR, w};
    let _com = crate::icons::ComApartment::enter();
    unsafe {
        let locator: IWbemLocator = CoCreateInstance(&WbemLocator, None, CLSCTX_INPROC_SERVER).ok()?;
        let none = BSTR::new();
        let wmi = locator.ConnectServer(&BSTR::from(r"root\wmi"), &none, &none, &none, 0, &none, None).ok()?;
        // 10: Windows' own sign-in (RPC_C_AUTHN_WINNT).
        CoSetProxyBlanket(&wmi, 10, 0, None, RPC_C_AUTHN_LEVEL_CALL, RPC_C_IMP_LEVEL_IMPERSONATE, None, EOLE_AUTHENTICATION_CAPABILITIES(0)).ok()?;
        let first = |class: &str| {
            let query = BSTR::from(format!("SELECT * FROM {class} WHERE Active=TRUE"));
            let all = wmi.ExecQuery(&BSTR::from("WQL"), &query, WBEM_FLAG_FORWARD_ONLY | WBEM_FLAG_RETURN_IMMEDIATELY, None).ok()?;
            CoSetProxyBlanket(&all, 10, 0, None, RPC_C_AUTHN_LEVEL_CALL, RPC_C_IMP_LEVEL_IMPERSONATE, None, EOLE_AUTHENTICATION_CAPABILITIES(0)).ok()?;
            let (mut row, mut n) = ([None], 0);
            all.Next(2000, &mut row, &mut n).ok().ok()?;
            row[0].take()
        };
        let get = |o: &IWbemClassObject, name| { let mut v = VARIANT::default(); o.Get(name, 0, &mut v, None, None).ok()?; Some(v) };
        if let Some(level) = to {
            const CLASS: &str = "WmiMonitorBrightnessMethods";
            let path = BSTR::try_from(&get(&first(CLASS)?, w!("__PATH"))?).ok()?;
            let mut class = None;
            wmi.GetObject(&BSTR::from(CLASS), WBEM_GENERIC_FLAG_TYPE(0), None, Some(&mut class), None).ok()?;
            let mut takes = None;
            class?.GetMethod(w!("WmiSetBrightness"), 0, &mut takes, std::ptr::null_mut()).ok()?;
            let ask = takes?.SpawnInstance(0).ok()?;
            ask.Put(w!("Timeout"), 0, &VARIANT::from(0i32), 0).ok()?;
            ask.Put(w!("Brightness"), 0, &VARIANT::from(level.min(100) as u8), 0).ok()?;
            wmi.ExecMethod(&path, &BSTR::from("WmiSetBrightness"), WBEM_GENERIC_FLAG_TYPE(0), None, &ask, None, None).ok()?;
            return Some(level.min(100));
        }
        u32::try_from(&get(&first("WmiMonitorBrightness")?, w!("CurrentBrightness"))?).ok()
    }
}

/// Runs `f` on the screen's physical monitors (DDC/CI) until one answers. One at a time: the
/// monitor's I2C link takes no overlapping requests.
fn with_monitors<T>(screen: isize, mut f: impl FnMut(HANDLE) -> Option<T>) -> Option<T> {
    static DDC: Mutex<()> = Mutex::new(());
    let _one = lock(&DDC);
    let m = HMONITOR(screen as _);
    let mut n = 0u32;
    unsafe { GetNumberOfPhysicalMonitorsFromHMONITOR(m, &mut n) }.ok()?;
    if n == 0 {
        return None;
    }
    let mut list = vec![PHYSICAL_MONITOR::default(); n as usize];
    unsafe { GetPhysicalMonitorsFromHMONITOR(m, &mut list) }.ok()?;
    let r = list.iter().find_map(|p| f(p.hPhysicalMonitor));
    let _ = unsafe { DestroyPhysicalMonitors(&list) };
    r
}

/// (lowest, current, highest)
fn backlight(screen: isize) -> Option<(u32, u32, u32)> {
    with_monitors(screen, |h| {
        let (mut lo, mut cur, mut hi) = (0u32, 0u32, 0u32);
        (unsafe { GetMonitorBrightness(h, &mut lo, &mut cur, &mut hi) } != 0 && hi > lo).then_some((lo, cur, hi))
    })
}

fn known(screen: isize) -> Option<(How, u32)> {
    lock(&SCREENS).as_ref()?.get(&screen).copied()
}

fn remember(screen: isize, how: How, level: u32) -> u32 {
    lock(&SCREENS).get_or_insert_default().insert(screen, (how, level));
    level
}

/// The last level read, without asking a slow monitor.
pub fn cached(screen: isize) -> Option<u32> {
    known(screen).map(|k| k.1)
}

/// The screen's brightness now, in percent. None when it takes neither way.
pub fn brightness(screen: isize) -> Option<u32> {
    let before = known(screen);
    if before.map_or_else(|| is_panel(screen), |(how, _)| how == How::Panel) {
        if let Some(level) = panel(None) { return Some(remember(screen, How::Panel, level)); }
        if let Some((_, level)) = before { return Some(level); }
    }
    if before.is_none_or(|(how, _)| how != How::Dim) {
        // A monitor drops a request now and then: one lost answer is not a missing feature.
        if let Some((lo, cur, hi)) = (0..3).find_map(|_| backlight(screen)) {
            let how = How::Ddc { lo, hi };
            let wanted = lock(&WANTED).filter(|w| w.0 == screen && w.2.elapsed() < SETTLE).map(|w| w.1);
            if let Some(level) = wanted.filter(|&l| units(lo, l, hi) != cur) {
                write(screen, units(lo, level, hi));
                return Some(remember(screen, how, level));
            }
            return Some(remember(screen, how, percent(lo, cur, hi)));
        }
        if let Some((_, level)) = before { return Some(level); }
    }
    let level = with_dc(screen, |dc| Some(dim_level(&ramp(dc)?)))?;
    Some(remember(screen, How::Dim, level))
}

fn write(screen: isize, units: u32) -> bool {
    (0..3).any(|_| with_monitors(screen, |h| {
        let done = unsafe { SetMonitorBrightness(h, units) } != 0;
        std::thread::sleep(WRITE_GAP);
        done.then_some(())
    }).is_some())
}

pub fn set_brightness(screen: isize, level: u32) -> Result<(), String> {
    if known(screen).is_none() { brightness(screen); }
    let (how, _) = known(screen).ok_or("this screen does not take brightness changes")?;
    let level = level.min(100);
    let done = match how {
        How::Ddc { lo, hi } => {
            *lock(&WANTED) = Some((screen, level, Instant::now()));
            write(screen, units(lo, level, hi))
        }
        How::Panel => panel(Some(level)).is_some(),
        How::Dim => set_dim(screen, level).is_some(),
    };
    if !done { return Err("the screen did not take the brightness change".into()); }
    if how == How::Dim && level < 100 { let _ = std::fs::write(dim_mark(), ""); }
    remember(screen, how, level);
    Ok(())
}

fn screens() -> Vec<isize> {
    unsafe extern "system" fn add(m: HMONITOR, _: HDC, _: *mut RECT, out: LPARAM) -> BOOL {
        unsafe { (*(out.0 as *mut Vec<isize>)).push(m.0 as isize) };
        true.into()
    }
    let mut all = Vec::new();
    unsafe { let _ = EnumDisplayMonitors(None, None, Some(add), LPARAM(&mut all as *mut Vec<isize> as isize)); }
    all
}

/// At startup: learns every screen, so the first panel opens with its slider already right.
pub fn warm() {
    std::thread::spawn(|| for s in screens() { brightness(s); });
}

/// Exists while a picture may be dimmed: the ramp outlives a crash.
fn dim_mark() -> std::path::PathBuf {
    crate::settings::path().with_file_name("dimmed")
}

/// After a crash: brightens every picture this app dimmed.
pub fn recover_dim() {
    if !dim_mark().exists() { return; }
    for s in screens() {
        if with_dc(s, |dc| Some(dim_level(&ramp(dc)?))).is_some_and(|level| level < 100) { let _ = set_dim(s, 100); }
    }
    let _ = std::fs::remove_file(dim_mark());
}

/// On quit: a dimmed picture must not outlive the only slider that brightens it.
pub fn undim() {
    for s in screens() {
        if known(s).is_some_and(|(how, level)| how == How::Dim && level < 100) { let _ = set_dim(s, 100); }
    }
    let _ = std::fs::remove_file(dim_mark());
}

/// Sends the panel the volume, and for Control Center its screen's brightness, for as long as it is open.
pub fn follow(app: &AppHandle, screen: Option<isize>) {
    static TURN: AtomicU32 = AtomicU32::new(0);
    let turn = TURN.fetch_add(1, Ordering::SeqCst) + 1;
    let open = move || TURN.load(Ordering::SeqCst) == turn && crate::panels::is_open();
    let to = app.clone();
    std::thread::spawn(move || {
        let _com = crate::icons::ComApartment::enter();
        while open() {
            let _ = to.emit_to("panel", "level:volume", crate::sysinfo::volume());
            std::thread::sleep(VOLUME_EVERY);
        }
    });
    let Some(screen) = screen else { return };
    let to = app.clone();
    std::thread::spawn(move || while open() {
        if let Some(level) = brightness(screen) { let _ = to.emit_to("panel", "level:brightness", level); }
        std::thread::sleep(BRIGHTNESS_EVERY);
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn plain() -> Ramp {
        std::array::from_fn(|i| (i % 256 * 257) as u16)
    }

    #[test]
    fn a_level_reads_back_as_it_was_set() {
        for level in 0..=100 {
            assert_eq!(dim_level(&dimmed(&plain(), level)), level);
            assert_eq!(percent(0, units(0, level, 255), 255), level);
            assert_eq!(percent(20, units(20, level, 220), 220), level);
        }
    }

    #[test]
    fn dimming_starts_from_the_ramp_the_screen_has_now() {
        let low = dimmed(&plain(), 0);
        assert_eq!(low[255], 32767);
        let back = dimmed(&low, 100);
        assert_eq!(back[255], 65535);
        assert!(back.iter().zip(plain()).all(|(a, b)| a.abs_diff(b) <= 2));
        // Damaged to black: a readable picture again.
        assert_eq!(dimmed(&[0; 768], 100), plain());
    }

    #[test]
    #[ignore = "dims every screen for a moment and puts it back; run by hand"]
    fn every_screen_takes_and_keeps_a_level() {
        for s in screens() {
            let t = std::time::Instant::now();
            let was = brightness(s);
            eprintln!("screen {s}: {:?} read in {:?}", known(s), t.elapsed());
            let Some(was) = was else { continue };
            let set = set_brightness(s, 60);
            std::thread::sleep(Duration::from_millis(700));
            let got = brightness(s);
            set_brightness(s, was).unwrap();
            assert_eq!((set, got), (Ok(()), Some(60)));
        }
        let _com = crate::icons::ComApartment::enter();
        let t = std::time::Instant::now();
        for _ in 0..100 { crate::sysinfo::volume(); }
        eprintln!("volume read: {:?}", t.elapsed() / 100);
    }
}

#[test]
fn only_a_built_in_screen_uses_windows_brightness() {
    assert!(built_in(DISPLAYCONFIG_OUTPUT_TECHNOLOGY_INTERNAL) && built_in(DISPLAYCONFIG_OUTPUT_TECHNOLOGY_DISPLAYPORT_EMBEDDED));
    assert!(!built_in(DISPLAYCONFIG_OUTPUT_TECHNOLOGY_HDMI) && !built_in(DISPLAYCONFIG_OUTPUT_TECHNOLOGY_DISPLAYPORT_EXTERNAL));
}

/// Shows what this PC answers: cargo test real_screens -- --ignored --nocapture
#[test]
#[ignore]
fn real_screens() {
    for s in screens() { eprintln!("{s:x} built in {} level {:?}", is_panel(s), brightness(s)); }
    eprintln!("panel {:?}", panel(None));
}
