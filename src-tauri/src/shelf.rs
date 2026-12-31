//! Session-only file references shared by all Island windows.
use std::{path::Path, sync::Mutex};
use tauri::{Emitter, Manager, WebviewWindow};
use windows::Win32::{
    System::{Com::IDataObject, Ole::DROPEFFECT_COPY},
    UI::{
        Input::KeyboardAndMouse::{GetAsyncKeyState, VK_LBUTTON},
        Shell::{BHID_DataObject, IShellItem, SHCreateItemFromParsingName, SHDoDragDrop},
    },
};
use windows::core::HSTRING;

pub(crate) const LIMIT: usize = 32;

#[derive(Default, Clone, serde::Serialize)]
pub struct Shelf {
    revision: u64,
    paths: Vec<String>,
}

static SHELF: Mutex<Shelf> = Mutex::new(Shelf {
    revision: 0,
    paths: Vec::new(),
});

impl Shelf {
    fn add(&mut self, paths: Vec<String>) -> Result<(), String> {
        if paths.len() > LIMIT {
            return Err(format!("Drop up to {LIMIT} items at once."));
        }
        let mut next = self.paths.clone();
        for path in paths {
            if !Path::new(&path).is_absolute() || path.contains('\0') {
                return Err("Choose files or folders from File Explorer.".into());
            }
            if !next.iter().any(|p| p.eq_ignore_ascii_case(&path)) {
                if next.len() == LIMIT {
                    return Err(format!(
                        "Shelf holds {LIMIT} items. Remove some and try again."
                    ));
                }
                next.push(path);
            }
        }
        self.paths = next;
        Ok(())
    }
}

#[tauri::command]
pub fn shelf(
    window: WebviewWindow,
    add: Option<Vec<String>>,
    remove: Option<String>,
    clear: Option<bool>,
) -> Result<Shelf, String> {
    if !window.label().starts_with("island-") {
        return Err("Island only".into());
    }
    let snapshot = {
        let mut state = SHELF.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(paths) = add {
            state.add(paths)?;
        } else if let Some(path) = remove {
            state.paths.retain(|p| p != &path);
        } else if clear == Some(true) {
            state.paths.clear();
        } else {
            return Ok(state.clone());
        }
        state.revision += 1;
        state.clone()
    };
    for label in window
        .app_handle()
        .webview_windows()
        .keys()
        .filter(|l| l.starts_with("island-"))
    {
        let _ = window.emit_to(label.as_str(), "shelf:changed", &snapshot);
    }
    Ok(snapshot)
}

// Give Explorer the original shell item (including a shortcut itself), with copy as the only allowed effect.
fn data_object(path: &str) -> windows::core::Result<IDataObject> {
    unsafe {
        let item: IShellItem = SHCreateItemFromParsingName(&HSTRING::from(path), None)?;
        item.BindToHandler(None, &BHID_DataObject)
    }
}

#[tauri::command(async)]
pub fn shelf_drag(window: WebviewWindow, path: String) -> Result<(), String> {
    if !window.label().starts_with("island-")
        || !SHELF
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .paths
            .contains(&path)
    {
        return Err("This item is no longer on the shelf.".into());
    }
    let hwnd = window.hwnd().map_err(|e| e.to_string())?.0 as isize;
    let (tx, rx) = std::sync::mpsc::channel();
    window
        .run_on_main_thread(move || {
            let drag = || -> windows::core::Result<()> {
                let data = data_object(&path)?;
                unsafe {
                    if GetAsyncKeyState(VK_LBUTTON.0.into()) < 0 {
                        SHDoDragDrop(
                            Some(windows::Win32::Foundation::HWND(hwnd as _)),
                            &data,
                            None,
                            DROPEFFECT_COPY,
                        )?;
                    }
                }
                Ok(())
            };
            let _ = tx.send(
                drag().map_err(|_| "Can’t drag this item. Check that it still exists.".to_string()),
            );
        })
        .map_err(|e| e.to_string())?;
    rx.recv().map_err(|_| "Drag ended unexpectedly.")?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_original_paths_and_rejects_partial_drops() {
        let mut shelf = Shelf::default();
        shelf
            .add(vec![r"C:\a.txt".into(), r"c:\A.txt".into()])
            .unwrap();
        assert_eq!(shelf.paths, [r"C:\a.txt"]);
        assert!(shelf.add(vec![r"C:\b".into(), "relative".into()]).is_err());
        assert!(
            shelf
                .add((0..LIMIT).map(|i| format!(r"C:\{i}")).collect())
                .is_err()
        );
        assert_eq!(shelf.paths, [r"C:\a.txt"]);
    }

    #[test]
    fn native_drag_exposes_the_file_itself() {
        let _com = crate::icons::ComApartment::enter();
        let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("Cargo.toml");
        let data = data_object(path.to_str().unwrap()).unwrap();
        let paths = crate::bin_target::shelf_paths(&data).unwrap();
        assert_eq!(paths, [path.to_string_lossy().to_string()]);
    }
}
