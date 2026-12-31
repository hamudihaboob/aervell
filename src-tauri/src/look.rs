//! One material policy shared by all capture workers and WebViews.
use crate::settings::{Settings, Store};
use std::sync::{LazyLock, Mutex};
use tauri::{AppHandle, Emitter, Manager};
use windows::core::w;
use windows::Win32::System::Registry::{RegGetValueW, HKEY_CURRENT_USER, RRF_RT_REG_DWORD};

#[derive(Clone, Copy, PartialEq, serde::Serialize)]
pub struct Look {
    mode: &'static str,
    backdrop: bool,
    reason: &'static str,
    saving: bool,
    policy: &'static str,
}

#[cfg(test)]
fn resolve(s: &Settings, transparency: bool) -> Look {
    resolve_power(s, transparency, false)
}

fn resolve_power(s: &Settings, transparency: bool, on_battery_or_saver: bool) -> Look {
    let (policy, saving) = match s.get("general.batterySaver").and_then(|v| v.as_str()) {
        Some("Always") => ("Always", true),
        Some("Off") => ("Off", false),
        _ => ("Automatic", on_battery_or_saver),
    };
    let (mode, reason) = if !transparency {
        ("Solid", "transparency")
    } else {
        ("Glass", "normal")
    };
    Look {
        backdrop: mode != "Solid" && s.get("menu.captures").and_then(|v| v.as_bool()) != Some(true),
        mode,
        reason,
        policy, saving,
    }
}

#[derive(Default)]
struct State {
    low_power: bool,
    transparency: Option<bool>,
    preview: Settings,
    current: Option<Look>,
}
pub static DIRTY: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
static STATE: LazyLock<Mutex<State>> = LazyLock::new(Default::default);

impl State {
    fn effective(&self, mut settings: Settings) -> Look {
        settings.extend(self.preview.clone());
        resolve_power(&settings, self.transparency.unwrap_or(true), self.low_power)
    }
}

pub fn refresh(app: &AppHandle) {
    let mut state = STATE.lock().unwrap();
    // Read the explicit preference, independent of temporary effects suspension.
    let mut value = 1u32;
    let mut size = 4;
    let result = unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            w!("Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize"),
            w!("EnableTransparency"),
            RRF_RT_REG_DWORD,
            None,
            Some((&mut value as *mut u32).cast()),
            Some(&mut size),
        )
    };
    if result.is_ok() || result == windows::Win32::Foundation::ERROR_FILE_NOT_FOUND {
        state.transparency = Some(result.is_err() || value != 0);
    }
    use windows::Win32::System::Power::{GetSystemPowerStatus, SYSTEM_POWER_STATUS};
    let mut power = SYSTEM_POWER_STATUS::default();
    if unsafe { GetSystemPowerStatus(&mut power) }.is_ok() {
        state.low_power = power.SystemStatusFlag == 1 || (power.ACLineStatus == 0 && power.BatteryFlag & 128 == 0);
    }
    let next = state.effective(app.state::<Store>().all());
    if state.current == Some(next) {
        return;
    }
    state.current = Some(next);
    crate::capture::set_mode(app, !next.backdrop, next.saving);
    let _ = app.emit("look:changed", next);
    drop(state);
}

pub fn changed(app: &AppHandle, id: &str, value: &serde_json::Value, preview: bool) {
    if id != "menu.captures" && id != "general.batterySaver" {
        return;
    }
    let mut state = STATE.lock().unwrap();
    if preview && !value.is_null() {
        state.preview.insert(id.into(), value.clone());
    } else {
        state.preview.remove(id);
    }
    drop(state);
    refresh(app);
}

#[tauri::command]
pub fn cancel_look_preview(app: AppHandle) {
    let mut state = STATE.lock().unwrap();
    if state.preview.is_empty() {
        return;
    }
    state.preview.clear();
    drop(state);
    refresh(&app);
}

#[tauri::command]
pub fn current_look(app: AppHandle) -> Look {
    refresh(&app);
    STATE.lock().unwrap().current.unwrap()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn power_policy_preserves_glass() {
        let mut s = Settings::new();
        assert!(!resolve_power(&s, true, false).saving);
        assert!(resolve_power(&s, true, true).saving);
        s.insert("general.batterySaver".into(), json!("Off"));
        assert!(!resolve_power(&s, true, true).saving);
        s.insert("general.batterySaver".into(), json!("Always"));
        assert!(resolve(&s, false).saving);
        assert!(resolve(&s, true).backdrop);
    }
    #[test]
    fn preview_overlay_reverts_without_changing_saved_preferences() {
        let mut state = State::default();
        state.preview.insert("menu.captures".into(), json!(true));
        assert!(!state.effective(Settings::new()).backdrop);
        state.preview.clear();
        assert!(state.effective(Settings::new()).backdrop);
    }

    #[test]
    fn retired_eco_settings_cannot_override_glass() {
        for value in ["Always", "Automatic", "Never"] {
            let s = Settings::from_iter([("general.ecoGlass".into(), json!(value))]);
            assert_eq!(resolve(&s, true).mode, "Glass");
        }
    }

    #[test]
    fn solid_blocks_capture_even_when_eco_forced() {
        let mut s = Settings::new();
        s.insert("general.ecoGlass".into(), json!("Always"));
        assert_eq!(resolve(&s, true).mode, "Glass");
        assert_eq!(resolve(&s, false).mode, "Solid");
        s.insert("general.look".into(), json!("Solid"));
        assert_eq!(resolve(&s, true).mode, "Glass");
        assert_eq!(resolve(&s, false).reason, "transparency");
    }

    #[test]
    fn visibility_does_not_replace_the_selected_material() {
        let mut s = Settings::new();
        s.insert("menu.captures".into(), json!(true));
        for (choice, mode) in [("Glass", "Glass"), ("Solid", "Glass"), ("Glass", "Glass")] {
            s.insert("general.look".into(), json!(choice));
            assert_eq!(resolve(&s, true).mode, mode);
            assert!(!resolve(&s, true).backdrop);
        }
        s.insert("general.ecoGlass".into(), json!("Always"));
        assert_eq!(resolve(&s, true).mode, "Glass");
        s.remove("menu.captures");
        assert!(resolve(&s, true).backdrop);
    }
}
