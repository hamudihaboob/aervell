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
    appearance: &'static str,
    policy: &'static str,
}

fn resolve(s: &Settings, transparency: bool) -> Look {
    let appearance = if s.get("general.look").and_then(|v| v.as_str()) == Some("Solid") {
        "Solid"
    } else {
        "Glass"
    };
    let (mode, reason) = if !transparency {
        ("Solid", "transparency")
    } else if appearance == "Solid" {
        ("Solid", "manual")
    } else {
        ("Glass", "normal")
    };
    Look {
        backdrop: mode != "Solid" && s.get("menu.captures").and_then(|v| v.as_bool()) != Some(true),
        mode,
        reason,
        appearance,
        policy: "Never",
    }
}

#[derive(Default)]
struct State {
    transparency: Option<bool>,
    preview: Settings,
    current: Option<Look>,
}
pub static DIRTY: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
static STATE: LazyLock<Mutex<State>> = LazyLock::new(Default::default);

impl State {
    fn effective(&self, mut settings: Settings) -> Look {
        settings.extend(self.preview.clone());
        resolve(&settings, self.transparency.unwrap_or(true))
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
    let next = state.effective(app.state::<Store>().all());
    if state.current == Some(next) {
        return;
    }
    state.current = Some(next);
    crate::capture::set_mode(app, !next.backdrop, false);
    let _ = app.emit("look:changed", next);
    drop(state);
}

pub fn changed(app: &AppHandle, id: &str, value: &serde_json::Value, preview: bool) {
    if !matches!(id, "general.look" | "menu.captures") {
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
    fn preview_overlay_reverts_without_changing_saved_preferences() {
        let saved = Settings::from_iter([("general.look".into(), json!("Glass"))]);
        let mut state = State::default();
        state.preview.insert("general.look".into(), json!("Solid"));
        assert_eq!(state.effective(saved.clone()).mode, "Solid");
        state.preview.clear();
        assert_eq!(state.effective(saved).mode, "Glass");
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
        assert_eq!(resolve(&s, true).mode, "Solid");
        assert_eq!(resolve(&s, false).reason, "transparency");
    }

    #[test]
    fn visibility_does_not_replace_the_selected_material() {
        let mut s = Settings::new();
        s.insert("menu.captures".into(), json!(true));
        for (choice, mode) in [("Glass", "Glass"), ("Solid", "Solid"), ("Glass", "Glass")] {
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
