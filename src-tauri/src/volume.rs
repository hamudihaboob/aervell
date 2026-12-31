//! Mouse wheel over a running app's dock icon steps that app's audio session volume ("App volume step").

use windows::Win32::Foundation::{CloseHandle, HWND};
use windows::Win32::Media::Audio::*;
use windows::Win32::System::Com::{CLSCTX_ALL, CoCreateInstance};
use windows::Win32::System::Threading::{OpenProcess, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION, QueryFullProcessImageNameW};
use windows::Win32::UI::WindowsAndMessaging::GetWindowThreadProcessId;
use windows::core::{Interface, PWSTR};

/// The next session volume (0..=1) one wheel notch from `current`.
pub fn step_volume(current: f32, step_pct: u32, up: bool) -> f32 {
    let step = step_pct as f32 / 100.0;
    (current.clamp(0.0, 1.0) + if up { step } else { -step }).clamp(0.0, 1.0)
}

/// The process's exe path, lowercased; None when it cannot be read.
pub(crate) fn exe_of(pid: u32) -> Option<String> {
    unsafe {
        let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
        let mut buf = [0u16; 1024];
        let mut len = buf.len() as u32;
        let r = QueryFullProcessImageNameW(h, PROCESS_NAME_WIN32, PWSTR(buf.as_mut_ptr()), &mut len);
        let _ = CloseHandle(h);
        r.ok()?;
        Some(String::from_utf16_lossy(&buf[..len as usize]).to_lowercase())
    }
}

/// Steps every audio session of the window's app: its own process, or another process of the same exe
/// (browsers play sound from a child process). Returns the new volume of the first session, if any.
pub fn app_volume(hwnd: isize, step_pct: u32, up: bool) -> Result<Option<f32>, String> {
    let mut pid = 0;
    unsafe { GetWindowThreadProcessId(HWND(hwnd as _), Some(&mut pid)); }
    if pid == 0 { return Err("no such window".into()); }
    let exe = exe_of(pid);
    let mut first = None;
    visit_sessions(|spid, key, vol| unsafe {
        if spid == 0 || (spid != pid && exe.as_ref() != Some(&key)) { return; }
        let Ok(now) = vol.GetMasterVolume() else { return };
        let next = step_volume(now, step_pct, up);
        if vol.SetMasterVolume(next, std::ptr::null()).is_ok() && first.is_none() {
            first = Some(next);
        }
    })?;
    Ok(first)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn step_volume_clamps() {
        assert!((step_volume(0.5, 5, true) - 0.55).abs() < 1e-6);
        assert!((step_volume(0.5, 5, false) - 0.45).abs() < 1e-6);
        assert_eq!(step_volume(0.98, 5, true), 1.0);
        assert_eq!(step_volume(0.02, 5, false), 0.0);
        assert_eq!(step_volume(1.0, 20, true), 1.0);
        // Out-of-range input (a buggy session) still lands in range.
        assert_eq!(step_volume(1.7, 5, false), 0.95);
    }
}

#[derive(serde::Serialize)]
pub struct MixerApp {
    id: String,
    name: String,
    level: u32,
    muted: bool,
}

fn visit_sessions(mut visit: impl FnMut(u32, String, ISimpleAudioVolume)) -> Result<(), String> {
    let _com = crate::icons::ComApartment::enter();
    let e = |e: windows::core::Error| e.message();
    unsafe {
        let devices: IMMDeviceEnumerator = CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL).map_err(e)?;
        let device = devices.GetDefaultAudioEndpoint(eRender, eMultimedia).map_err(e)?;
        let manager: IAudioSessionManager2 = device.Activate(CLSCTX_ALL, None).map_err(e)?;
        let sessions = manager.GetSessionEnumerator().map_err(e)?;
        for i in 0..sessions.GetCount().map_err(e)? {
            let Ok(control) = sessions.GetSession(i) else { continue };
            if control.GetState().is_ok_and(|s| s == AudioSessionStateExpired) { continue; }
            let Ok(session) = control.cast::<IAudioSessionControl2>() else { continue };
            let Ok(pid) = session.GetProcessId() else { continue };
            let Ok(volume) = control.cast::<ISimpleAudioVolume>() else { continue };
            visit(pid, exe_of(pid).unwrap_or_else(|| format!("pid:{pid}")), volume);
        }
    }
    Ok(())
}

#[tauri::command(async)]
pub fn mixer_apps() -> Result<Vec<MixerApp>, String> {
    let mut apps = std::collections::BTreeMap::new();
    visit_sessions(|_, id, vol| unsafe {
        let (Ok(level), Ok(mute)) = (vol.GetMasterVolume(), vol.GetMute()) else { return };
        let row = apps.entry(id.clone()).or_insert_with(|| {
            let name = match id.strip_prefix("pid:") {
                Some("0") => "System sounds".into(),
                Some(n) => format!("Process {n}"),
                None => std::path::Path::new(&id).file_stem().unwrap_or_default().to_string_lossy().into_owned(),
            };
            MixerApp { id, name, level: 0, muted: true }
        });
        row.level = row.level.max((level * 100.).round() as u32);
        row.muted &= mute.as_bool();
    })?;
    let mut rows: Vec<_> = apps.into_values().collect();
    rows.sort_by(|a,b| a.name.cmp(&b.name));
    Ok(rows)
}

#[tauri::command(async)]
pub fn set_mixer(id: String, level: Option<u32>, muted: bool) -> Result<(), String> {
    let mut changed = false;
    visit_sessions(|_, key, vol| unsafe {
        if key != id { return; }
        if let Some(n) = level {
            if vol.SetMasterVolume(n.min(100) as f32 / 100., std::ptr::null()).is_err() { return; }
        }
        changed |= vol.SetMute(muted, std::ptr::null()).is_ok();
    })?;
    changed.then_some(()).ok_or_else(|| "Audio session unavailable".into())
}
