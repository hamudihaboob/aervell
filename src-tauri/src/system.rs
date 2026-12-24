//! The system menu's quick toggles and power buttons: radios (Windows.Devices.Radios), Ethernet link
//! state, and lock / sleep / restart / shut down.

use windows::Devices::Radios::{Radio, RadioAccessStatus, RadioKind, RadioState};

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Power {
    Lock,
    Sleep,
    Restart,
    Shutdown,
    SignOut,
}

pub fn parse_power(what: &str) -> Result<Power, String> {
    match what {
        "lock" => Ok(Power::Lock),
        "sleep" => Ok(Power::Sleep),
        "restart" => Ok(Power::Restart),
        "shutdown" => Ok(Power::Shutdown),
        "signout" => Ok(Power::SignOut),
        _ => Err(format!("unknown power action {what:?}")),
    }
}

fn radio_kind(kind: &str) -> Result<RadioKind, String> {
    match kind {
        "wifi" => Ok(RadioKind::WiFi),
        "bluetooth" => Ok(RadioKind::Bluetooth),
        _ => Err(format!("unknown radio {kind:?}")),
    }
}

fn find_radio(kind: RadioKind) -> Option<Radio> {
    let radios = Radio::GetRadiosAsync().ok()?.join().ok()?;
    radios.into_iter().find(|r| r.Kind().is_ok_and(|k| k == kind))
}

/// On or off; None when this PC has no such radio (the menu hides its toggle).
pub fn radio_state(kind: &str) -> Option<bool> {
    let r = find_radio(radio_kind(kind).ok()?)?;
    Some(r.State().ok()? == RadioState::On)
}

fn radio_access() -> Result<(), String> {
    let e = |e: windows::core::Error| e.message();
    let access = Radio::RequestAccessAsync().map_err(e)?.join().map_err(e)?;
    if access != RadioAccessStatus::Allowed {
        return Err(format!("radio access {access:?}"));
    }
    Ok(())
}

pub fn set_radio(kind: &str, on: bool) -> Result<(), String> {
    radio_access()?;
    switch(&find_radio(radio_kind(kind)?).ok_or("no such radio")?, on)
}

fn radios() -> Result<Vec<Radio>, String> {
    let e = |e: windows::core::Error| e.message();
    Ok(Radio::GetRadiosAsync().map_err(e)?.join().map_err(e)?.into_iter().collect())
}

/// Airplane mode: flag flips Windows' own switch, then every radio that was on goes off. Leaving it
/// brings back only those.
// shortcut: remembered until this app restarts, save it with the settings if that proves too short.
pub fn airplane_radios(on: bool, flag: impl Fn() -> Result<(), String>) -> Result<(), String> {
    static SILENCED: std::sync::Mutex<Vec<RadioKind>> = std::sync::Mutex::new(Vec::new());
    let mut silenced = SILENCED.lock().unwrap_or_else(|e| e.into_inner());
    radio_access()?;
    let lit: Vec<RadioKind> = if on {
        radios()?.iter().filter(|r| r.State().is_ok_and(|s| s == RadioState::On)).filter_map(|r| r.Kind().ok()).collect()
    } else { Vec::new() };
    flag()?;
    let change = if on { silenced.extend(lit.iter().copied()); lit } else { std::mem::take(&mut *silenced) };
    change.into_iter().try_for_each(|kind| settle(kind, !on))
}

/// Windows switches some radios itself around airplane mode, and refuses others ("in use") meanwhile.
fn settle(kind: RadioKind, on: bool) -> Result<(), String> {
    let want = if on { RadioState::On } else { RadioState::Off };
    let mut last = Ok(());
    for _ in 0..12 {
        let Some(r) = find_radio(kind) else { return Ok(()) };
        if r.State().is_ok_and(|s| s == want) { return Ok(()); }
        last = switch(&r, on);
        if last.is_err() { std::thread::sleep(std::time::Duration::from_millis(250)); }
    }
    last
}

fn switch(r: &Radio, on: bool) -> Result<(), String> {
    let e = |e: windows::core::Error| e.message();
    let got = r.SetStateAsync(if on { RadioState::On } else { RadioState::Off }).map_err(e)?.join().map_err(e)?;
    if got == RadioAccessStatus::Allowed { Ok(()) } else { Err(format!("radio refused: {got:?}")) }
}

/// A wired adapter has a network (read-only: the menu shows link state).
pub fn ethernet_up() -> bool {
    use windows::Networking::Connectivity::{NetworkConnectivityLevel, NetworkInformation};
    const ETHERNET: u32 = 6;
    let Ok(profiles) = NetworkInformation::GetConnectionProfiles() else { return false };
    profiles.into_iter().any(|p| {
        p.NetworkAdapter().and_then(|a| a.IanaInterfaceType()).is_ok_and(|t| t == ETHERNET)
            && p.GetNetworkConnectivityLevel().is_ok_and(|l| l != NetworkConnectivityLevel::None)
    })
}

/// Restart and shut down need SeShutdownPrivilege enabled in our token.
fn enable_shutdown_privilege() -> windows::core::Result<()> {
    use windows::Win32::Foundation::{CloseHandle, HANDLE, LUID};
    use windows::Win32::Security::*;
    use windows::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};
    unsafe {
        let mut token = HANDLE::default();
        OpenProcessToken(GetCurrentProcess(), TOKEN_ADJUST_PRIVILEGES | TOKEN_QUERY, &mut token)?;
        let mut luid = LUID::default();
        let r = LookupPrivilegeValueW(None, SE_SHUTDOWN_NAME, &mut luid).and_then(|()| {
            let tp = TOKEN_PRIVILEGES { PrivilegeCount: 1, Privileges: [LUID_AND_ATTRIBUTES { Luid: luid, Attributes: SE_PRIVILEGE_ENABLED }] };
            AdjustTokenPrivileges(token, false, Some(&tp), 0, None, None)
        });
        let _ = CloseHandle(token);
        r
    }
}

/// Runs a power action. Restart and shut down are confirmed in the menu first (power.ts).
pub fn power(what: &str) -> Result<(), String> {
    use windows::Win32::System::Shutdown::*;
    let act = parse_power(what)?;
    unsafe {
        match act {
            Power::Lock => LockWorkStation().map_err(|e| e.message()),
            Power::Sleep => {
                if windows::Win32::System::Power::SetSuspendState(false, false, false) { Ok(()) } else { Err("sleep refused".into()) }
            }
            Power::Restart | Power::Shutdown => {
                enable_shutdown_privilege().map_err(|e| e.message())?;
                let flags = if act == Power::Restart { SHUTDOWN_RESTART } else { SHUTDOWN_POWEROFF };
                // No grace period and no forced close: apps with unsaved work can still ask to save.
                match InitiateShutdownW(None, None, 0, flags, SHTDN_REASON_MAJOR_OTHER | SHTDN_REASON_FLAG_PLANNED) {
                    0 => Ok(()),
                    code => Err(format!("shutdown refused ({code})")),
                }
            }
            // Confirmed in the menu first; apps with unsaved work can still ask to save (no EWX_FORCE).
            Power::SignOut => {
                ExitWindowsEx(EWX_LOGOFF, SHTDN_REASON_MAJOR_OTHER | SHTDN_REASON_FLAG_PLANNED).map_err(|e| e.message())
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn power_parse_rejects_unknown() {
        assert_eq!(parse_power("lock"), Ok(Power::Lock));
        assert_eq!(parse_power("sleep"), Ok(Power::Sleep));
        assert_eq!(parse_power("restart"), Ok(Power::Restart));
        assert_eq!(parse_power("shutdown"), Ok(Power::Shutdown));
        assert!(parse_power("hibernate").is_err());
        assert!(parse_power("").is_err());
        assert!(parse_power("Shutdown").is_err());
    }

    #[test]
    fn signout_parses() {
        assert_eq!(parse_power("signout"), Ok(Power::SignOut));
    }
}
