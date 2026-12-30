use std::{io::Read, path::PathBuf};
use tauri::{AppHandle, WebviewWindow};
use windows::Win32::{
    Foundation::{ERROR_CANCELLED, HWND},
    System::Com::{
        CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED, CoCreateInstance, CoInitializeEx,
        CoTaskMemFree, CoUninitialize,
    },
    UI::Shell::{
        Common::COMDLG_FILTERSPEC, FOS_FORCEFILESYSTEM, FOS_PICKFOLDERS, FileOpenDialog,
        FileSaveDialog, IFileDialog, IFileOpenDialog, IFileSaveDialog, SIGDN_FILESYSPATH,
    },
};
use windows::core::{HSTRING, Interface, w};

#[derive(Clone, Copy, PartialEq)]
enum Pick {
    Folder,
    Open,
    Save,
}

fn choose(window: &WebviewWindow, pick: Pick) -> Result<Option<PathBuf>, String> {
    let owner = window.hwnd().map_err(|e| e.to_string())?.0 as isize;
    std::thread::spawn(move || unsafe {
        CoInitializeEx(None, COINIT_APARTMENTTHREADED)
            .ok()
            .map_err(|e| e.to_string())?;
        let result = dialog(HWND(owner as _), pick);
        CoUninitialize();
        match result {
            Ok(path) => Ok(Some(path)),
            Err(e) if e.code() == ERROR_CANCELLED.to_hresult() => Ok(None),
            Err(e) => Err(e.to_string()),
        }
    })
    .join()
    .map_err(|_| "File picker closed unexpectedly")?
}

fn dialog(owner: HWND, pick: Pick) -> windows::core::Result<PathBuf> {
    unsafe {
        let d: IFileDialog = if pick == Pick::Save {
            let save: IFileSaveDialog =
                CoCreateInstance(&FileSaveDialog, None, CLSCTX_INPROC_SERVER)?;
            save.SetFileName(w!("Desktop.aervell"))?;
            save.cast()?
        } else {
            let open: IFileOpenDialog =
                CoCreateInstance(&FileOpenDialog, None, CLSCTX_INPROC_SERVER)?;
            open.cast()?
        };
        d.SetOptions(d.GetOptions()? | FOS_FORCEFILESYSTEM)?;
        if pick == Pick::Folder {
            d.SetOptions(d.GetOptions()? | FOS_PICKFOLDERS)?;
            d.SetTitle(w!("Choose a dock folder"))?;
        } else {
            d.SetFileTypes(&[COMDLG_FILTERSPEC {
                pszName: w!("Aervell desktop preset"),
                pszSpec: w!("*.aervell"),
            }])?;
            d.SetDefaultExtension(w!("aervell"))?;
            d.SetTitle(&HSTRING::from(if pick == Pick::Save {
                "Save desktop preset"
            } else {
                "Open desktop preset"
            }))?;
        }
        d.Show(Some(owner))?;
        let ptr = d.GetResult()?.GetDisplayName(SIGDN_FILESYSPATH)?;
        let path = PathBuf::from(String::from_utf16_lossy(ptr.as_wide()));
        CoTaskMemFree(Some(ptr.0 as _));
        Ok(path)
    }
}

#[tauri::command(async)]
pub fn choose_folder(window: WebviewWindow) -> Result<Option<String>, String> {
    Ok(choose(&window, Pick::Folder)?.map(|p| p.to_string_lossy().into_owned()))
}

const LIMIT: usize = 256 * 1024;

#[tauri::command(async)]
pub fn preset_file(
    window: WebviewWindow,
    contents: Option<String>,
) -> Result<Option<String>, String> {
    let pick = if contents.is_some() {
        Pick::Save
    } else {
        Pick::Open
    };
    let Some(path) = choose(&window, pick)? else {
        return Ok(None);
    };
    if !path
        .extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("aervell"))
    {
        return Err("Choose an .aervell file.".into());
    }
    let too_large = "This preset exceeds 256 KB.";
    if let Some(data) = contents {
        if data.len() > LIMIT {
            return Err(too_large.into());
        }
        std::fs::write(path, data).map_err(|e| e.to_string())?;
        return Ok(Some(String::new()));
    }
    let mut data = String::new();
    std::fs::File::open(path)
        .map_err(|e| e.to_string())?
        .take((LIMIT + 1) as u64)
        .read_to_string(&mut data)
        .map_err(|e| e.to_string())?;
    if data.len() > LIMIT {
        return Err(too_large.into());
    }
    Ok(Some(data))
}

#[tauri::command]
pub fn preset_screens(app: AppHandle) -> Result<Vec<(String, f64, f64)>, String> {
    let (mut screens, primary) = crate::bars::monitors(&app).map_err(|e| e.to_string())?;
    screens.sort_by_key(|m| (Some(&m.device) != primary.as_ref(), m.rect.left, m.rect.top));
    Ok(screens
        .into_iter()
        .map(|m| {
            let scale = 96.0 / f64::from(m.dpi);
            (
                m.device,
                f64::from(m.rect.right - m.rect.left) * scale,
                f64::from(m.rect.bottom - m.rect.top) * scale,
            )
        })
        .collect())
}

#[tauri::command(async)]
pub fn folder_items(path: String) -> Result<Vec<(String, String, bool)>, String> {
    use std::os::windows::fs::MetadataExt;
    use windows::Win32::Storage::FileSystem::{FILE_ATTRIBUTE_HIDDEN, FILE_ATTRIBUTE_SYSTEM};
    let entries = std::fs::read_dir(path).map_err(|e| e.to_string())?;
    let mut items: Vec<_> = entries
        .flatten()
        .filter_map(|entry| {
            let meta = entry.metadata().ok()?;
            if meta.file_attributes() & (FILE_ATTRIBUTE_HIDDEN.0 | FILE_ATTRIBUTE_SYSTEM.0) != 0 {
                return None;
            }
            Some((
                entry.file_name().to_string_lossy().into_owned(),
                entry.path().to_string_lossy().into_owned(),
                meta.is_dir(),
            ))
        })
        .take(121)
        .collect();
    items.sort_by_cached_key(|(name, _, dir)| (!*dir, name.to_lowercase()));
    Ok(items)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn folder_grid_lists_children_and_reports_missing_folders() {
        let path = env!("CARGO_MANIFEST_DIR");
        let items = folder_items(path.into()).unwrap();
        assert!(items.iter().any(|(name, _, dir)| name == "Cargo.toml" && !dir));
        assert!(items.iter().any(|(name, _, dir)| name == "src" && *dir));
        assert!(items.windows(2).all(|pair| pair[0].2 || !pair[1].2));
        assert!(folder_items(format!("{path}/Cargo.toml")).is_err());
    }
}
