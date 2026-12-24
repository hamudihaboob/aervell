//! Per-user interactive sign-in task. Older installs may still use HKCU Run.
use windows::Win32::System::{Com::{CLSCTX_INPROC_SERVER, CoCreateInstance}, TaskScheduler::*, Variant::VARIANT};
use windows::core::BSTR;

use windows::Win32::System::Registry::{HKEY, HKEY_CURRENT_USER, KEY_READ, KEY_SET_VALUE, REG_SZ, RegCloseKey, RegDeleteValueW, RegOpenKeyExW, RegQueryValueExW, RegSetValueExW};
use windows::core::w;

const RUN: windows::core::PCWSTR = w!(r"Software\Microsoft\Windows\CurrentVersion\Run");
const NAME: windows::core::PCWSTR = w!("TaskbarStudioGlassSpike");
const RECOVERY: windows::core::PCWSTR = w!("Aervell taskbar recovery");

/// The Run value for `exe`: the quoted path, so a path with spaces starts the right program.
pub fn run_value(exe: &str) -> String {
    format!("\"{exe}\"")
}

fn open(access: windows::Win32::System::Registry::REG_SAM_FLAGS) -> Option<HKEY> {
    let mut key = HKEY::default();
    unsafe { RegOpenKeyExW(HKEY_CURRENT_USER, RUN, None, access, &mut key) }.is_ok().then_some(key)
}

/// Adds or removes the Run value for the running exe.
fn set_run(on: bool) {
    set_value(NAME, on, "");
}

/// While the taskbar is hidden: the next sign-in puts it back if this program and its watcher were both ended.
/// With the app running again by then it does nothing.
pub fn recover_at_sign_in(on: bool) {
    set_value(RECOVERY, on, " --watch-exit 0");
}

fn set_value(name: windows::core::PCWSTR, on: bool, args: &str) {
    let Some(key) = open(KEY_SET_VALUE) else { return };
    unsafe {
        if on {
            if let Ok(exe) = std::env::current_exe() {
                let wide: Vec<u16> = (run_value(&exe.to_string_lossy()) + args).encode_utf16().chain([0]).collect();
                let bytes = std::slice::from_raw_parts(wide.as_ptr().cast::<u8>(), wide.len() * 2);
                let _ = RegSetValueExW(key, name, None, REG_SZ, Some(bytes));
            }
        } else {
            let _ = RegDeleteValueW(key, name);
        }
        let _ = RegCloseKey(key);
    }
}

/// Whether the Run value exists.
fn has_run() -> bool {
    let Some(key) = open(KEY_READ) else { return false };
    unsafe {
        let found = RegQueryValueExW(key, NAME, None, None, None, None).is_ok();
        let _ = RegCloseKey(key);
        found
    }
}

/// Normal. A task without this gets 7: the CPU, disk and memory go to every other program first, so the app and
/// its web views stood still while the other startup programs loaded (measured 2026-12-24).
const PRIORITY: i32 = 4;

fn task_xml(sid: &str, exe: &str) -> String {
    let path = exe.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;");
    format!(r#"<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
<Triggers><LogonTrigger><UserId>{sid}</UserId></LogonTrigger></Triggers>
<Principals><Principal id="User"><UserId>{sid}</UserId><LogonType>InteractiveToken</LogonType><RunLevel>LeastPrivilege</RunLevel></Principal></Principals>
<Settings><MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
<DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries><StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
<Priority>{PRIORITY}</Priority><ExecutionTimeLimit>PT0S</ExecutionTimeLimit></Settings>
<Actions Context="User"><Exec><Command>{path}</Command><Arguments>--sign-in</Arguments></Exec></Actions>
</Task>"#)
}

fn task(change: Option<bool>) -> windows::core::Result<bool> {
    let _com = crate::icons::ComApartment::enter();
    let sid = crate::menu::user_sid().ok_or_else(windows::core::Error::from_thread)?;
    let name = BSTR::from(format!("TaskbarStudioGlassSpike-{sid}"));
    let empty = VARIANT::default();
    unsafe {
        let service: ITaskService = CoCreateInstance(&TaskScheduler, None, CLSCTX_INPROC_SERVER)?;
        service.Connect(&empty, &empty, &empty, &empty)?;
        let folder = service.GetFolder(&BSTR::from(r"\"))?;
        if change == Some(true) {
            let exe = std::env::current_exe().map_err(|_| windows::core::Error::from_thread())?;
            let xml = BSTR::from(task_xml(&sid, &exe.to_string_lossy()));
            folder.RegisterTask(&name, &xml, TASK_CREATE_OR_UPDATE.0, &empty, &empty,
                TASK_LOGON_INTERACTIVE_TOKEN, &empty)?;
            return Ok(true);
        }
        let existing = match folder.GetTask(&name) {
            Ok(t) => t,
            Err(e) if e.code() == windows::Win32::Foundation::ERROR_FILE_NOT_FOUND.to_hresult() => return Ok(false),
            Err(e) => return Err(e),
        };
        if change == Some(false) {
            folder.DeleteTask(&name, 0)?;
            return Ok(false);
        }
        Ok(existing.Enabled()?.as_bool())
    }
}

/// Gives a task registered before PRIORITY was set the right one, for the next sign-in.
pub fn repair() {
    if task_priority().is_ok_and(|p| p != PRIORITY) {
        if let Err(e) = task(Some(true)) { eprintln!("sign-in task: {e}"); }
    }
}

fn task_priority() -> windows::core::Result<i32> {
    let _com = crate::icons::ComApartment::enter();
    let sid = crate::menu::user_sid().ok_or_else(windows::core::Error::from_thread)?;
    let empty = VARIANT::default();
    let mut priority = 0;
    unsafe {
        let service: ITaskService = CoCreateInstance(&TaskScheduler, None, CLSCTX_INPROC_SERVER)?;
        service.Connect(&empty, &empty, &empty, &empty)?;
        service.GetFolder(&BSTR::from(r"\"))?.GetTask(&BSTR::from(format!("TaskbarStudioGlassSpike-{sid}")))?
            .Definition()?.Settings()?.Priority(&mut priority)?;
    }
    Ok(priority)
}

pub fn get() -> bool {
    has_run() || task(None).unwrap_or(false)
}

pub fn set(on: bool) -> Result<(), String> {
    match task(Some(on)) {
        Ok(_) => set_run(false),
        Err(_) if on => set_run(true),
        Err(e) => return Err(e.to_string()),
    }
    if get() != on { return Err("Could not change launch at sign-in".into()); }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn sign_in_is_immediate_interactive_and_unlimited() {
        let xml = task_xml("S-1-5-21-123", r"C:\A & B\Studio.exe");
        assert!(xml.contains(r"<Command>C:\A &amp; B\Studio.exe</Command>"));
        assert!(!xml.contains("<Delay>"));
        assert!(xml.contains("<Priority>4</Priority>"));
        assert_eq!(xml.matches("<UserId>S-1-5-21-123</UserId>").count(), 2);
        assert!(xml.contains("InteractiveToken") && xml.contains("LeastPrivilege"));
        assert!(xml.contains("<ExecutionTimeLimit>PT0S"));
        assert!(xml.contains("<DisallowStartIfOnBatteries>false"));
    }

    #[test]
    fn autostart_value_is_quoted_exe_path() {
        assert_eq!(run_value(r"C:\Program Files\Glass\glass-spike.exe"), r#""C:\Program Files\Glass\glass-spike.exe""#);
    }
}
