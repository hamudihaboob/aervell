//! Quick Settings switches Windows has no public API for, done the way its own Quick Settings does:
//! Night light (the CloudStore state blob the shell watches) and Airplane mode (RmSvc's IRadioManager).

use std::ffi::c_void;
use std::time::{SystemTime, UNIX_EPOCH};

/// Little-endian base-128: seven bits a byte, the high bit set on every byte but the last.
fn vlq(mut v: u64, out: &mut Vec<u8>) {
    loop {
        let b = (v & 0x7f) as u8;
        v >>= 7;
        if v == 0 {
            out.push(b);
            return;
        }
        out.push(b | 0x80);
    }
}

/// Reads a VLQ at `*at`, moving `*at` past it.
fn read_vlq(b: &[u8], at: &mut usize) -> Option<u64> {
    let mut v = 0u64;
    for shift in (0..64).step_by(7) {
        let byte = *b.get(*at)?;
        *at += 1;
        v |= u64::from(byte & 0x7f) << shift;
        if byte & 0x80 == 0 {
            return Some(v);
        }
    }
    None
}

const INNER: [u8; 3] = [0x43, 0x42, 0x01];
const ACTIVE: [u8; 2] = [0x10, 0x00];
const STAMP: [u8; 2] = [0xc6, 0x14];

/// The blob's parts: everything before the epoch field, the epoch, and the inner record after its
/// `43 42 01 00` (flags, the FILETIME stamp, trailer).
struct Blob<'a> {
    head: &'a [u8],
    epoch: u64,
    inner: &'a [u8],
}

fn split(b: &[u8]) -> Option<Blob<'_>> {
    let e = b.windows(2).position(|w| w == [0x2a, 0x06])?;
    let mut at = e + 2;
    let epoch = read_vlq(b, &mut at)?;
    if b.get(at..at + 3)? != [0x2a, 0x2b, 0x0e] {
        return None;
    }
    at += 3;
    let len = read_vlq(b, &mut at)? as usize;
    if b.get(at..at + 4)? != [INNER[0], INNER[1], INNER[2], 0x00] || b.len() != at + 3 + len {
        return None;
    }
    Some(Blob { head: &b[..e], epoch, inner: &b[at + 4..] })
}

/// Night light is on now; None when the blob is not the layout this knows.
pub fn night_light_active(blob: &[u8]) -> Option<bool> {
    Some(split(blob)?.inner.starts_with(&ACTIVE))
}

/// The blob that turns Night light on or off: the flag set or cleared, a later epoch (the shell
/// ignores a write whose epoch is not newer) and `filetime` as the change's stamp.
pub fn night_light_blob(prev: &[u8], on: bool, now_secs: u64, filetime: u64) -> Option<Vec<u8>> {
    let b = split(prev)?;
    let rest = b.inner.strip_prefix(&ACTIVE[..]).unwrap_or(b.inner);
    let s = rest.windows(2).position(|w| w == STAMP)?;
    let mut at = s + 2;
    read_vlq(rest, &mut at)?;
    let mut body = vec![0x00];
    if on {
        body.extend_from_slice(&ACTIVE);
    }
    body.extend_from_slice(&rest[..s + 2]);
    vlq(filetime, &mut body);
    body.extend_from_slice(&rest[at..]);

    let mut out = b.head.to_vec();
    out.extend_from_slice(&[0x2a, 0x06]);
    vlq(now_secs.max(b.epoch + 1), &mut out);
    out.extend_from_slice(&[0x2a, 0x2b, 0x0e]);
    vlq(body.len() as u64, &mut out);
    out.extend_from_slice(&INNER);
    out.extend_from_slice(&body);
    Some(out)
}

const NIGHT_KEY: windows::core::PCWSTR = windows::core::w!(
    r"Software\Microsoft\Windows\CurrentVersion\CloudStore\Store\DefaultAccount\Current\default$windows.data.bluelightreduction.bluelightreductionstate\windows.data.bluelightreduction.bluelightreductionstate"
);

fn night_blob() -> Option<Vec<u8>> {
    use windows::Win32::System::Registry::{HKEY_CURRENT_USER, RRF_RT_REG_BINARY, RegGetValueW};
    let value = windows::core::w!("Data");
    let mut size = 0u32;
    unsafe {
        RegGetValueW(HKEY_CURRENT_USER, NIGHT_KEY, value, RRF_RT_REG_BINARY, None, None, Some(&mut size)).ok().ok()?;
        let mut buf = vec![0u8; size as usize];
        RegGetValueW(HKEY_CURRENT_USER, NIGHT_KEY, value, RRF_RT_REG_BINARY, None, Some(buf.as_mut_ptr().cast()), Some(&mut size)).ok().ok()?;
        buf.truncate(size as usize);
        Some(buf)
    }
}

/// On or off; None when Night light has never been set up here (no blob) or the layout is unknown.
pub fn night_light() -> Option<bool> {
    night_light_active(&night_blob()?)
}

pub fn set_night_light(on: bool) -> Result<(), String> {
    use windows::Win32::System::Registry::{HKEY_CURRENT_USER, REG_BINARY, RegSetKeyValueW};
    let prev = night_blob().ok_or("Night light has no state yet")?;
    let now = SystemTime::now().duration_since(UNIX_EPOCH).map_err(|e| e.to_string())?;
    let filetime = (now.as_nanos() / 100) as u64 + 116_444_736_000_000_000;
    let next = night_light_blob(&prev, on, now.as_secs(), filetime).ok_or("unknown Night light state layout")?;
    unsafe {
        RegSetKeyValueW(HKEY_CURRENT_USER, NIGHT_KEY, windows::core::w!("Data"), REG_BINARY.0, Some(next.as_ptr().cast()), next.len() as u32)
            .ok()
            .map_err(|e| e.message())
    }
}

/// RmSvc's radio manager, what Quick Settings' Airplane mode button calls. Undocumented: the
/// methods are declared here in vtable order.
#[repr(C)]
struct RadioManagerVtbl {
    unknown: [usize; 3],
    _is_rm_supported: usize,
    _get_ui_radio_instances: usize,
    get_system_radio_state: unsafe extern "system" fn(*mut c_void, *mut i32, *mut i32, *mut i32) -> windows::core::HRESULT,
    set_system_radio_state: unsafe extern "system" fn(*mut c_void, i32) -> windows::core::HRESULT,
}

const CLSID_RADIO_MANAGER: windows::core::GUID = windows::core::GUID::from_u128(0x581333f6_28db_41be_bc7a_ff201f12f3f6);
const IID_RADIO_MANAGER: windows::core::GUID = windows::core::GUID::from_u128(0xdb3afbfb_08e6_46c6_aa70_bf9a34c30ab7);

/// Runs `f` with an undocumented COM object, given its class, interface and vtable layout `V`.
/// Call inside a COM apartment.
fn with_raw<V, T>(
    clsid: &windows::core::GUID,
    iid: &windows::core::GUID,
    f: impl FnOnce(*mut c_void, &V) -> windows::core::Result<T>,
) -> windows::core::Result<T> {
    use windows::Win32::System::Com::{CLSCTX_ALL, CoCreateInstance};
    use windows::core::{IUnknown, Interface};
    unsafe {
        let unk: IUnknown = CoCreateInstance(clsid, None, CLSCTX_ALL)?;
        let mut raw = std::ptr::null_mut();
        unk.query(iid, &mut raw).ok()?;
        let owned = IUnknown::from_raw(raw); // releases it when dropped
        let r = f(raw, &**(raw as *const *const V));
        drop(owned);
        r
    }
}

fn with_radio_manager<T>(f: impl FnOnce(*mut c_void, &RadioManagerVtbl) -> windows::core::Result<T>) -> windows::core::Result<T> {
    with_raw(&CLSID_RADIO_MANAGER, &IID_RADIO_MANAGER, f)
}

/// Airplane mode is on; None when this PC has no radio manager.
pub fn airplane() -> Option<bool> {
    with_radio_manager(|this, v| unsafe {
        let (mut enabled, mut a, mut b) = (0i32, 0i32, 0i32);
        (v.get_system_radio_state)(this, &mut enabled, &mut a, &mut b).ok()?;
        // The manager reports whether radios are enabled: airplane mode is its opposite.
        Ok(enabled == 0)
    })
    .ok()
}

/// Windows' own switch leaves Bluetooth on (Windows 11), so the radios follow it here.
pub fn set_airplane(on: bool) -> Result<(), String> {
    let flag = || with_radio_manager(|this, v| unsafe { (v.set_system_radio_state)(this, i32::from(!on)).ok() }).map_err(|e| e.message());
    crate::system::airplane_radios(on, flag)
}

/// A speaker, headset or screen Windows can play to: Quick Settings' sound output list.
#[derive(serde::Serialize)]
pub struct Output {
    id: String,
    pub name: String,
    pub default: bool,
}

/// PKEY_Device_FriendlyName ("Speakers (Realtek(R) Audio)").
const FRIENDLY_NAME: windows::Win32::Foundation::PROPERTYKEY = windows::Win32::Foundation::PROPERTYKEY {
    fmtid: windows::core::GUID::from_u128(0xa45c254e_df1c_4efd_8020_67d146a850e0),
    pid: 14,
};

unsafe fn take(p: windows::core::PWSTR) -> Option<String> {
    let s = unsafe { p.to_string() }.ok();
    unsafe { windows::Win32::System::Com::CoTaskMemFree(Some(p.0 as _)) };
    s
}

/// The active outputs, the default one marked. Call inside a COM apartment.
pub fn outputs() -> windows::core::Result<Vec<Output>> {
    use windows::Win32::Media::Audio::{DEVICE_STATE_ACTIVE, IMMDeviceEnumerator, MMDeviceEnumerator, eConsole, eRender};
    use windows::Win32::System::Com::StructuredStorage::PropVariantToBSTR;
    use windows::Win32::System::Com::{CLSCTX_ALL, CoCreateInstance, STGM_READ};
    unsafe {
        let devices: IMMDeviceEnumerator = CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)?;
        let default = devices.GetDefaultAudioEndpoint(eRender, eConsole).ok().and_then(|d| take(d.GetId().ok()?));
        let all = devices.EnumAudioEndpoints(eRender, DEVICE_STATE_ACTIVE)?;
        let mut out = Vec::new();
        for i in 0..all.GetCount()? {
            let Ok(d) = all.Item(i) else { continue };
            let Some(id) = d.GetId().ok().and_then(|p| take(p)) else { continue };
            let name = d
                .OpenPropertyStore(STGM_READ)
                .and_then(|p| p.GetValue(&FRIENDLY_NAME))
                .and_then(|v| PropVariantToBSTR(&v))
                .map(|b| b.to_string())
                .unwrap_or_else(|_| id.clone());
            out.push(Output { default: default.as_deref() == Some(id.as_str()), id, name });
        }
        Ok(out)
    }
}

/// IPolicyConfig (Windows 7 and later), what the sound flyout calls: SetDefaultEndpoint is its
/// eleventh method.
#[repr(C)]
struct PolicyConfigVtbl {
    unknown: [usize; 3],
    _before: [usize; 10],
    set_default_endpoint: unsafe extern "system" fn(*mut c_void, windows::core::PCWSTR, i32) -> windows::core::HRESULT,
}

const CLSID_POLICY_CONFIG: windows::core::GUID = windows::core::GUID::from_u128(0x870af99c_171d_4f9e_af0d_e63df40c2bc9);
const IID_POLICY_CONFIG: windows::core::GUID = windows::core::GUID::from_u128(0xf8679f50_850a_41cf_9c72_430f290290c8);

/// Makes `id` the default output for every role (console, multimedia, communications), as the
/// flyout does. Call inside a COM apartment.
pub fn set_output(id: &str) -> Result<(), String> {
    let id = windows::core::HSTRING::from(id);
    with_raw(&CLSID_POLICY_CONFIG, &IID_POLICY_CONFIG, |this, v: &PolicyConfigVtbl| {
        for role in 0..3 {
            unsafe { (v.set_default_endpoint)(this, windows::core::PCWSTR(id.as_ptr()), role) }.ok()?;
        }
        Ok(())
    })
    .map_err(|e| e.message())
}

/// The notification platform's quiet hours (Do not disturb), what Windows' own button calls.
/// Undocumented: vtable order from github.com/riverar's quiethours.idl (MIT).
#[repr(C)]
struct QuietHoursVtbl {
    unknown: [usize; 3],
    get_user_selected_profile: unsafe extern "system" fn(*mut c_void, *mut windows::core::PWSTR) -> windows::core::HRESULT,
    put_user_selected_profile: unsafe extern "system" fn(*mut c_void, windows::core::PCWSTR) -> windows::core::HRESULT,
    _profiles: [usize; 4],
    get_off_profile_id: unsafe extern "system" fn(*mut c_void, *mut windows::core::PWSTR) -> windows::core::HRESULT,
    _moments: [usize; 2],
    get_active_profile: unsafe extern "system" fn(*mut c_void, *mut windows::core::PWSTR) -> windows::core::HRESULT,
}

const CLSID_QUIET_HOURS: windows::core::GUID = windows::core::GUID::from_u128(0xf53321fa_34f8_4b7f_b9a3_361877cb94cf);
const IID_QUIET_HOURS: windows::core::GUID = windows::core::GUID::from_u128(0x6bff4732_81ec_4ffb_ae67_b6c1bc29631f);

/// (user-selected, off, active) profile ids. Call inside a COM apartment.
fn quiet_profiles() -> windows::core::Result<(String, String, String)> {
    with_raw(&CLSID_QUIET_HOURS, &IID_QUIET_HOURS, |this, v: &QuietHoursVtbl| unsafe {
        let get = |f: unsafe extern "system" fn(*mut c_void, *mut windows::core::PWSTR) -> windows::core::HRESULT| -> windows::core::Result<String> {
            let mut p = windows::core::PWSTR::null();
            f(this, &mut p).ok()?;
            Ok(take(p).unwrap_or_default())
        };
        Ok((get(v.get_user_selected_profile)?, get(v.get_off_profile_id)?, get(v.get_active_profile)?))
    })
}

/// Do not disturb: (the person turned it on, a Windows rule holds notifications back while it is off).
/// Windows' rules (a full-screen app, a game) change only the active profile, and the switch cannot end
/// them. None without quiet hours.
pub fn dnd() -> Option<(bool, bool)> {
    quiet_profiles().ok().map(|(user, off, active)| quiet(&user, &off, &active))
}

fn quiet(user: &str, off: &str, active: &str) -> (bool, bool) {
    (user != off, user == off && active != off)
}

/// Windows 11's Do not disturb is the priority-only profile (priority notifications still show).
pub fn set_dnd(on: bool) -> Result<(), String> {
    let e = |e: windows::core::Error| e.message();
    let id = if on { "Microsoft.QuietHoursProfile.PriorityOnly".to_owned() } else { quiet_profiles().map_err(e)?.1 };
    let id = windows::core::HSTRING::from(id);
    with_raw(&CLSID_QUIET_HOURS, &IID_QUIET_HOURS, |this, v: &QuietHoursVtbl| unsafe {
        (v.put_user_selected_profile)(this, windows::core::PCWSTR(id.as_ptr())).ok()
    })
    .map_err(e)
}

/// Quick Settings' Accessibility page: the assistive apps run while they are on.
pub const ASSISTS: [(&str, &str); 3] = [("magnifier", "Magnify.exe"), ("narrator", "Narrator.exe"), ("live_captions", "LiveCaptions.exe")];

pub(crate) fn pids(exe: &str) -> Vec<u32> {
    use windows::Win32::Foundation::CloseHandle;
    use windows::Win32::System::Diagnostics::ToolHelp::{CreateToolhelp32Snapshot, PROCESSENTRY32W, Process32FirstW, Process32NextW, TH32CS_SNAPPROCESS};
    let mut out = Vec::new();
    unsafe {
        let Ok(snap) = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) else { return out };
        let mut e = PROCESSENTRY32W { dwSize: size_of::<PROCESSENTRY32W>() as u32, ..Default::default() };
        let mut more = Process32FirstW(snap, &mut e).is_ok();
        while more {
            let n = e.szExeFile.iter().position(|&c| c == 0).unwrap_or(e.szExeFile.len());
            if String::from_utf16_lossy(&e.szExeFile[..n]).eq_ignore_ascii_case(exe) {
                out.push(e.th32ProcessID);
            }
            more = Process32NextW(snap, &mut e).is_ok();
        }
        let _ = CloseHandle(snap);
    }
    out
}

pub fn assist_on(exe: &str) -> bool {
    !pids(exe).is_empty()
}

/// Starts the app, or ends every copy of it (they keep no unsaved work).
pub fn set_assist(exe: &str, on: bool) -> Result<(), String> {
    use windows::Win32::Foundation::CloseHandle;
    use windows::Win32::System::Threading::{OpenProcess, PROCESS_TERMINATE, TerminateProcess};
    if on {
        if !assist_on(exe) {
            crate::shell::launch(exe);
        }
        return Ok(());
    }
    for pid in pids(exe) {
        unsafe {
            let h = OpenProcess(PROCESS_TERMINATE, false, pid).map_err(|e| e.message())?;
            let r = TerminateProcess(h, 0);
            let _ = CloseHandle(h);
            r.map_err(|e| e.message())?;
        }
    }
    Ok(())
}

fn sticky() -> windows::core::Result<windows::Win32::UI::Accessibility::STICKYKEYS> {
    use windows::Win32::UI::Accessibility::STICKYKEYS;
    use windows::Win32::UI::WindowsAndMessaging::{SPI_GETSTICKYKEYS, SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS, SystemParametersInfoW};
    let mut sk = STICKYKEYS { cbSize: size_of::<STICKYKEYS>() as u32, ..Default::default() };
    unsafe { SystemParametersInfoW(SPI_GETSTICKYKEYS, sk.cbSize, Some((&mut sk as *mut STICKYKEYS).cast()), SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS(0))? };
    Ok(sk)
}

pub fn sticky_keys() -> Option<bool> {
    use windows::Win32::UI::Accessibility::SKF_STICKYKEYSON;
    Some(sticky().ok()?.dwFlags.contains(SKF_STICKYKEYSON))
}

pub fn set_sticky_keys(on: bool) -> Result<(), String> {
    use windows::Win32::UI::Accessibility::{SKF_STICKYKEYSON, STICKYKEYS};
    use windows::Win32::UI::WindowsAndMessaging::{SPI_SETSTICKYKEYS, SPIF_SENDCHANGE, SPIF_UPDATEINIFILE, SystemParametersInfoW};
    let mut sk = sticky().map_err(|e| e.message())?;
    if on { sk.dwFlags |= SKF_STICKYKEYSON } else { sk.dwFlags &= !SKF_STICKYKEYSON }
    unsafe { SystemParametersInfoW(SPI_SETSTICKYKEYS, sk.cbSize, Some((&mut sk as *mut STICKYKEYS).cast()), SPIF_SENDCHANGE | SPIF_UPDATEINIFILE) }.map_err(|e| e.message())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Read from this PC's registry (Night light off, last set by hand).
    const OFF: [u8; 41] = [
        0x43, 0x42, 0x01, 0x00, 0x0a, 0x02, 0x01, 0x00, 0x2a, 0x06, 0xe3, 0xe5, 0xc7, 0xd8, 0x06, 0x2a, 0x2b, 0x0e, 0x13, 0x43, 0x42,
        0x01, 0x00, 0xd0, 0x0a, 0x02, 0xc6, 0x14, 0xac, 0xc4, 0xa1, 0xc9, 0x91, 0xef, 0xe0, 0xee, 0x01, 0x00, 0x00, 0x00, 0x00,
    ];
    const EPOCH: u64 = 1_796_338_403;

    #[test]
    #[ignore = "reads this PC's quiet hours; run by hand"]
    fn probe_quiet_hours() {
        let _com = crate::icons::ComApartment::enter();
        eprintln!("quiet hours: {:?}", quiet_profiles());
    }

    #[test]
    fn a_windows_rule_is_not_the_persons_choice() {
        let (off, on, alarms) = ("Unrestricted", "PriorityOnly", "AlarmsOnly");
        assert_eq!(quiet(off, off, off), (false, false));
        assert_eq!(quiet(off, off, alarms), (false, true));
        assert_eq!(quiet(on, off, on), (true, false));
        assert_eq!(quiet(on, off, alarms), (true, false));
    }

    #[test]
    #[ignore = "turns airplane mode on for two seconds and off again; run by hand"]
    fn airplane_mode_silences_every_radio_and_brings_them_back() {
        let _com = crate::icons::ComApartment::enter();
        let state = || (airplane(), crate::system::radio_state("wifi"), crate::system::radio_state("bluetooth"));
        let before = state();
        let on = set_airplane(true);
        std::thread::sleep(std::time::Duration::from_secs(2));
        let during = state();
        let off = set_airplane(false);
        std::thread::sleep(std::time::Duration::from_secs(2));
        let after = state();
        eprintln!("before {before:?}\n on {on:?} {during:?}\n off {off:?} {after:?}");
        assert_eq!((on, off), (Ok(()), Ok(())));
        assert_eq!(during.0, Some(true));
        assert!(during.1 != Some(true) && during.2 != Some(true));
        assert_eq!(after, before);
    }

    #[test]
    fn vlq_round_trips() {
        for v in [0, 1, 127, 128, 300, EPOCH, 134_100_000_000_000_000, u64::MAX] {
            let mut b = Vec::new();
            vlq(v, &mut b);
            let mut at = 0;
            assert_eq!(read_vlq(&b, &mut at), Some(v));
            assert_eq!(at, b.len());
        }
        let mut b = Vec::new();
        vlq(EPOCH, &mut b);
        assert_eq!(b, [0xe3, 0xe5, 0xc7, 0xd8, 0x06]);
    }

    #[test]
    fn reads_the_off_blob() {
        assert_eq!(night_light_active(&OFF), Some(false));
        assert_eq!(split(&OFF).map(|b| b.epoch), Some(EPOCH));
    }

    #[test]
    fn turning_on_sets_the_flag_and_grows_the_length() {
        let on = night_light_blob(&OFF, true, EPOCH + 60, 1).unwrap();
        assert_eq!(night_light_active(&on), Some(true));
        let b = split(&on).unwrap();
        assert_eq!(b.epoch, EPOCH + 60);
        assert_eq!(&on[..8], &OFF[..8]);
        assert_eq!(b.inner, [0x10, 0x00, 0xd0, 0x0a, 0x02, 0xc6, 0x14, 0x01, 0x00, 0x00, 0x00, 0x00]);
    }

    #[test]
    fn turning_off_again_gives_the_original_record() {
        let on = night_light_blob(&OFF, true, EPOCH + 60, 1).unwrap();
        let ft = {
            let mut at = 28;
            read_vlq(&OFF, &mut at).unwrap()
        };
        let off = night_light_blob(&on, false, EPOCH, ft).unwrap();
        assert_eq!(night_light_active(&off), Some(false));
        // Same flags, stamp and trailer as the original; only the epoch moved on.
        assert_eq!(split(&off).unwrap().inner, split(&OFF).unwrap().inner);
        assert_eq!(off.len(), OFF.len());
    }

    #[test]
    fn the_epoch_always_moves_forward() {
        // A clock behind the stored epoch still writes a newer one, or the shell ignores it.
        let on = night_light_blob(&OFF, true, 5, 1).unwrap();
        assert_eq!(split(&on).unwrap().epoch, EPOCH + 1);
    }

    #[test]
    fn unknown_layouts_are_refused() {
        assert_eq!(night_light_active(&[]), None);
        assert_eq!(night_light_active(&OFF[..30]), None);
        assert!(night_light_blob(&OFF[..30], true, 0, 0).is_none());
        let mut bad = OFF;
        bad[18] = 0x14; // wrong length
        assert_eq!(night_light_active(&bad), None);
    }
}
