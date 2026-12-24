//! The settings file: one JSON object of feature id -> value, owned by the backend.
//! Every page reads it through `get_settings` and writes through `set_setting`; each change is
//! broadcast as `settings:changed` and saved atomically 250 ms after the last one.

use serde_json::{Map, Value};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::sync::mpsc::{RecvTimeoutError, Sender, channel};
use std::time::Duration;
use tauri::{AppHandle, Emitter, State};

pub type Settings = Map<String, Value>;

pub fn path() -> PathBuf {
    let base = std::env::var_os("LOCALAPPDATA").map(PathBuf::from).unwrap_or_else(std::env::temp_dir);
    base.join("TaskbarStudioGlassSpike").join("settings.json")
}

/// Never fails: a missing file is empty; an unreadable or non-object file is set aside as
/// `settings.json.bad` so the defaults apply and the user's data is not lost.
#[cfg(test)]
pub fn load(path: &Path) -> Settings {
    load_checked(path).0
}

#[derive(Debug, PartialEq)]
pub enum Loaded {
    /// Read, or no file yet.
    Fine,
    /// The file was not usable and was set aside as settings.json.bad.
    SetAside,
    /// The file exists but could not be read now (locked, denied): it must not be overwritten.
    Unreadable,
}

/// As load(), and how the file was found (callers pick their safest defaults when it was not Fine).
pub fn load_checked(path: &Path) -> (Settings, Loaded) {
    let bytes = match std::fs::read(path) {
        Ok(b) => b,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return (Settings::new(), Loaded::Fine),
        Err(_) => return (Settings::new(), Loaded::Unreadable),
    };
    match serde_json::from_slice::<Value>(&bytes) {
        Ok(Value::Object(m)) => (m, Loaded::Fine),
        _ => {
            let _ = std::fs::rename(path, path.with_extension("json.bad"));
            (Settings::new(), Loaded::SetAside)
        }
    }
}

/// Writes a temp file beside the target, then renames it over the target.
pub fn save_atomic(path: &Path, map: &Settings) -> std::io::Result<()> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, serde_json::to_vec_pretty(map)?)?;
    std::fs::rename(&tmp, path)
}

pub struct Store {
    map: Arc<Mutex<Settings>>,
    save: Option<Mutex<Sender<()>>>,
    path: Option<PathBuf>,
}

impl Store {
    /// Loads the file and starts the debounced writer.
    pub fn open(path: PathBuf) -> Self {
        let (map, loaded) = load_checked(&path);
        if loaded == Loaded::Unreadable {
            // Never overwrite what we could not read: this run changes memory only.
            return Self { map: Arc::new(Mutex::new(map)), save: None, path: None };
        }
        let (tx, rx) = channel::<()>();
        let map = Arc::new(Mutex::new(map));
        let shared = map.clone();
        let file = path.clone();
        std::thread::spawn(move || {
            while rx.recv().is_ok() {
                // Wait until changes stop for 250 ms, then write once.
                loop {
                    match rx.recv_timeout(Duration::from_millis(250)) {
                        Ok(()) => continue,
                        Err(RecvTimeoutError::Timeout) => break,
                        Err(RecvTimeoutError::Disconnected) => break,
                    }
                }
                // Saved under the map lock: flush() writes the same temp file.
                let now = shared.lock().unwrap_or_else(|e| e.into_inner());
                if let Err(e) = save_atomic(&file, &now) {
                    eprintln!("settings: save failed: {e}");
                }
            }
        });
        Self { map, save: Some(Mutex::new(tx)), path: Some(path) }
    }

    /// Writes now, without the debounce: called before the app exits.
    pub fn flush(&self) {
        if let Some(path) = &self.path {
            let now = self.map.lock().unwrap_or_else(|e| e.into_inner());
            if let Err(e) = save_atomic(path, &now) {
                eprintln!("settings: save failed: {e}");
            }
        }
    }

    #[cfg(test)]
    pub fn from_map(map: Settings) -> Self {
        Self { map: Arc::new(Mutex::new(map)), save: None, path: None }
    }

    pub fn all(&self) -> Settings {
        self.map.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }

    pub fn set(&self, id: &str, value: Value) {
        let mut m = self.map.lock().unwrap_or_else(|e| e.into_inner());
        m.insert(id.to_owned(), value);
        if let Some(tx) = &self.save {
            let _ = tx.lock().unwrap_or_else(|e| e.into_inner()).send(());
        }
    }

    pub fn remove(&self, id: &str) {
        let mut m = self.map.lock().unwrap_or_else(|e| e.into_inner());
        if m.remove(id).is_some() {
            if let Some(tx) = &self.save {
                let _ = tx.lock().unwrap_or_else(|e| e.into_inner()).send(());
            }
        }
    }

    fn get(&self, id: &str) -> Option<Value> {
        self.map.lock().unwrap_or_else(|e| e.into_inner()).get(id).cloned()
    }

    pub fn get_str(&self, id: &str, allowed: &[&str], default: &str) -> String {
        match self.get(id) {
            Some(Value::String(s)) if allowed.contains(&s.as_str()) => s,
            _ => default.to_owned(),
        }
    }

    pub fn get_f64(&self, id: &str, min: f64, max: f64, default: f64) -> f64 {
        self.get(id).and_then(|v| v.as_f64()).filter(|x| x.is_finite()).map_or(default, |x| x.clamp(min, max))
    }

    pub fn get_bool(&self, id: &str, default: bool) -> bool {
        self.get(id).and_then(|v| v.as_bool()).unwrap_or(default)
    }
}

#[derive(Clone, serde::Serialize, serde::Deserialize)]
pub struct Changed {
    pub id: String,
    pub value: Value,
    /// A temporary change. Look previews also update the capture controller.
    #[serde(default)]
    pub preview: bool,
}

#[tauri::command]
pub fn get_settings(store: State<'_, Store>) -> Settings {
    store.all()
}

/// Stores a value and tells every window. `preview` skips the store (live slider drags).
#[tauri::command]
pub fn set_setting(app: AppHandle, store: State<'_, Store>, id: String, value: Value, preview: Option<bool>) -> Result<(), String> {
    let preview = preview.unwrap_or(false);
    if !preview {
        if id == "general.launchAtSignIn" {
            crate::autostart::set(value.as_bool().ok_or("Expected a sign-in switch")?)?;
        }
        store.set(&id, value.clone());
    }
    crate::look::changed(&app, &id, &value, preview);
    app.emit("settings:changed", Changed { id, value, preview }).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn dir(name: &str) -> std::path::PathBuf {
        let d = std::env::temp_dir().join(format!("ts-settings-test-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn load_missing_file_is_empty() {
        assert!(load(&dir("missing").join("settings.json")).is_empty());
    }

    #[test]
    fn load_corrupt_json_is_empty_and_renames_bad() {
        let d = dir("corrupt");
        let p = d.join("settings.json");
        std::fs::write(&p, "{ not json").unwrap();
        assert!(load(&p).is_empty());
        assert!(d.join("settings.json.bad").exists());
        assert!(!p.exists());
    }

    #[test]
    fn load_invalid_utf8_renames_bad_and_reports_it() {
        let d = dir("utf8");
        let p = d.join("settings.json");
        std::fs::write(&p, [0x7b, 0xff, 0xfe, 0x7d]).unwrap();
        let (map, loaded) = load_checked(&p);
        assert!(map.is_empty());
        assert_eq!(loaded, Loaded::SetAside);
        assert!(d.join("settings.json.bad").exists());
    }

    #[test]
    fn load_missing_is_not_recovered() {
        assert_eq!(load_checked(&dir("fresh").join("settings.json")).1, Loaded::Fine);
    }

    #[test]
    fn flush_writes_before_the_debounce() {
        let p = dir("flush").join("settings.json");
        let store = Store::open(p.clone());
        store.set("general.taskbar", json!("Keep"));
        store.flush();
        assert_eq!(load(&p).get("general.taskbar"), Some(&json!("Keep")));
    }

    #[test]
    fn unreadable_file_is_never_overwritten() {
        use std::os::windows::fs::OpenOptionsExt;
        let p = dir("unreadable").join("settings.json");
        std::fs::write(&p, r#"{"general.position":"Left"}"#).unwrap();
        // Another program holds it with no sharing (a scanner, a sync tool): the read fails.
        let lock = std::fs::OpenOptions::new().read(true).share_mode(0).open(&p).unwrap();
        let store = Store::open(p.clone());
        drop(lock);
        // Nothing could be read, so memory starts from defaults.
        assert_eq!(store.get_str("general.position", &["Left", "Top"], "Top"), "Top");
        store.set("general.position", json!("Top"));
        store.flush();
        std::thread::sleep(Duration::from_millis(400));
        assert_eq!(load(&p).get("general.position"), Some(&json!("Left")));
    }

    #[test]
    fn get_str_rejects_unknown_choice() {
        let s = Store::from_map(json!({ "general.taskbar": "Gone" }).as_object().unwrap().clone());
        assert_eq!(s.get_str("general.taskbar", &["Hidden", "Auto-hide", "Keep"], "Hidden"), "Hidden");
        let s = Store::from_map(json!({ "general.taskbar": "Keep" }).as_object().unwrap().clone());
        assert_eq!(s.get_str("general.taskbar", &["Hidden", "Auto-hide", "Keep"], "Hidden"), "Keep");
    }

    #[test]
    fn get_f64_clamps() {
        let s = Store::from_map(json!({ "appearance.height": 500 }).as_object().unwrap().clone());
        assert_eq!(s.get_f64("appearance.height", 40.0, 72.0, 52.0), 72.0);
    }

    #[test]
    fn get_bool_wrong_type_is_default() {
        let s = Store::from_map(json!({ "general.launchAtSignIn": "yes" }).as_object().unwrap().clone());
        assert!(s.get_bool("general.launchAtSignIn", true));
        assert!(!s.get_bool("general.launchAtSignIn", false));
    }

    #[test]
    fn save_then_load_roundtrip() {
        let p = dir("roundtrip").join("settings.json");
        let m = json!({ "general.position": "Top", "appearance.height": 60 }).as_object().unwrap().clone();
        save_atomic(&p, &m).unwrap();
        assert_eq!(load(&p), m);
    }

    #[test]
    fn save_atomic_leaves_no_temp_file() {
        let d = dir("atomic");
        let p = d.join("settings.json");
        save_atomic(&p, &serde_json::Map::new()).unwrap();
        let names: Vec<_> = std::fs::read_dir(&d).unwrap().map(|e| e.unwrap().file_name()).collect();
        assert_eq!(names, vec![std::ffi::OsString::from("settings.json")]);
    }
}
