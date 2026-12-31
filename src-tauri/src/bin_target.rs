//! Small, nonactivating OLE targets over the Bin and File Shelf. Explorer
//! picks its target before the dock's click-through polling can catch up.
use std::{
    cell::{Cell, RefCell},
    collections::HashMap,
};
use tauri::{Emitter, WebviewWindow};
use windows::Win32::{
    Foundation::{COLORREF, HWND, POINTL},
    System::{
        Com::{CoTaskMemFree, IDataObject},
        Ole::*,
        SystemServices::MODIFIERKEYS_FLAGS,
    },
    UI::{
        Shell::{IShellItemArray, SHCreateShellItemArrayFromDataObject, SIGDN_FILESYSPATH},
        WindowsAndMessaging::*,
    },
};
use windows::core::{Ref, Result as WinResult, implement, w};

pub(crate) fn paths(data: &IDataObject) -> WinResult<Vec<String>> {
    unsafe {
        let items: IShellItemArray = SHCreateShellItemArrayFromDataObject(data)?;
        (0..items.GetCount()?)
            .map(|i| {
                // The filesystem name of the item itself, never a resolved link target.
                let p = items.GetItemAt(i)?.GetDisplayName(SIGDN_FILESYSPATH)?;
                let name = p.to_string();
                CoTaskMemFree(Some(p.0.cast()));
                Ok(name?)
            })
            .collect()
    }
}

// Some drag sources provide only the standard Windows file list, without Shell item IDs.
pub(crate) fn shelf_paths(data: &IDataObject) -> WinResult<Vec<String>> {
    use windows::Win32::System::Com::{DVASPECT_CONTENT, FORMATETC, TYMED_HGLOBAL};
    use windows::Win32::UI::Shell::{DragQueryFileW, HDROP};
    let format = FORMATETC {
        cfFormat: CF_HDROP.0,
        dwAspect: DVASPECT_CONTENT.0,
        lindex: -1,
        tymed: TYMED_HGLOBAL.0 as u32,
        ..Default::default()
    };
    unsafe {
        let Ok(mut medium) = data.GetData(&format) else {
            return paths(data);
        };
        let drop = HDROP(medium.u.hGlobal.0);
        let count = DragQueryFileW(drop, u32::MAX, None);
        let mut files = Vec::new();
        for index in 0..count.min(crate::shelf::LIMIT as u32 + 1) {
            let len = DragQueryFileW(drop, index, None) as usize;
            let mut buf = vec![0; len + 1];
            let read = DragQueryFileW(drop, index, Some(&mut buf)) as usize;
            files.push(String::from_utf16_lossy(&buf[..read]));
        }
        ReleaseStgMedium(&mut medium);
        if files.is_empty() {
            paths(data)
        } else {
            Ok(files)
        }
    }
}

#[implement(IDropTarget)]
struct Target {
    accepting: Cell<bool>,
    hover: Option<WebviewWindow>,
    receive: Box<dyn Fn(Vec<String>)>,
}

impl IDropTarget_Impl for Target_Impl {
    fn DragEnter(
        &self,
        data: Ref<IDataObject>,
        _: MODIFIERKEYS_FLAGS,
        _: &POINTL,
        effect: *mut DROPEFFECT,
    ) -> WinResult<()> {
        // Never tell Explorer to move or delete the source. Our confirmation owns that step.
        let accept = unsafe { (*effect & DROPEFFECT_COPY) != DROPEFFECT_NONE }
            && data
                .as_ref()
                .and_then(|d| {
                    if self.hover.is_some() {
                        shelf_paths(d)
                    } else {
                        paths(d)
                    }
                    .ok()
                })
                .is_some_and(|p| !p.is_empty());
        self.accepting.set(accept);
        if let Some(win) = &self.hover {
            let _ = win.emit_to(win.label(), "shelf:hover", accept);
        }
        unsafe {
            *effect = if accept {
                DROPEFFECT_COPY
            } else {
                DROPEFFECT_NONE
            };
        }
        Ok(())
    }
    fn DragOver(
        &self,
        _: MODIFIERKEYS_FLAGS,
        _: &POINTL,
        effect: *mut DROPEFFECT,
    ) -> WinResult<()> {
        unsafe {
            *effect = if self.accepting.get() {
                DROPEFFECT_COPY
            } else {
                DROPEFFECT_NONE
            };
        }
        Ok(())
    }
    fn DragLeave(&self) -> WinResult<()> {
        self.accepting.set(false);
        if let Some(win) = &self.hover {
            let _ = win.emit_to(win.label(), "shelf:hover", false);
        }
        Ok(())
    }
    fn Drop(
        &self,
        data: Ref<IDataObject>,
        _: MODIFIERKEYS_FLAGS,
        _: &POINTL,
        effect: *mut DROPEFFECT,
    ) -> WinResult<()> {
        unsafe {
            *effect = DROPEFFECT_NONE;
        }
        if let Some(win) = &self.hover {
            let _ = win.emit_to(win.label(), "shelf:hover", false);
        }
        if self.accepting.replace(false) {
            if let Some(paths) = data
                .as_ref()
                .and_then(|d| {
                    if self.hover.is_some() {
                        shelf_paths(d)
                    } else {
                        paths(d)
                    }
                    .ok()
                })
                .filter(|p| !p.is_empty())
            {
                (self.receive)(paths);
                unsafe {
                    *effect = DROPEFFECT_COPY;
                }
            }
        }
        Ok(())
    }
}

// Create and revoke on the same thread that owns the dock's OLE apartment.
thread_local! { static TARGETS:RefCell<HashMap<String,HWND>>=RefCell::new(HashMap::new()); }

pub(crate) fn show(window: WebviewWindow, rect: Option<[f64; 4]>) -> Result<(), String> {
    let label = window.label().to_string();
    let shelf = label.starts_with("island-");
    let old = TARGETS.with(|slots| slots.borrow_mut().remove(&label));
    if let (true, Some(hwnd), Some([x, y, w, h])) = (shelf, old, rect) {
        // Keep the active OLE session alive as the Island expands under the pointer.
        let pos = window.inner_position().map_err(|e| e.to_string())?;
        let scale = window.scale_factor().map_err(|e| e.to_string())?;
        let px = |v: f64| (v * scale).round() as i32;
        TARGETS.with(|slots| slots.borrow_mut().insert(label, hwnd));
        return unsafe {
            SetWindowPos(
                hwnd,
                Some(HWND_TOPMOST),
                pos.x + px(x),
                pos.y + px(y),
                px(w),
                px(h),
                SWP_NOACTIVATE,
            )
        }
        .map_err(|e| e.message());
    }
    if let Some(hwnd) = old {
        unsafe {
            let _ = RevokeDragDrop(hwnd);
            let _ = DestroyWindow(hwnd);
        }
    }
    let Some([x, y, wid, hei]) = rect else {
        return Ok(());
    };
    let pos = window.inner_position().map_err(|e| e.to_string())?;
    let scale = window.scale_factor().map_err(|e| e.to_string())?;
    let size = window.inner_size().map_err(|e| e.to_string())?;
    let px = |v: f64| (v * scale).round() as i32;
    let limit = if shelf { 460. } else { 220. };
    if !(1.0..=limit).contains(&wid)
        || !(1.0..=limit).contains(&hei)
        || px(x + wid) <= 0
        || px(y + hei) <= 0
        || px(x) >= size.width as i32
        || px(y) >= size.height as i32
    {
        return Ok(());
    }
    let owner = window.hwnd().map_err(|e| e.to_string())?;
    let target: IDropTarget = Target {
        accepting: Cell::new(false),
        hover: shelf.then(|| window.clone()),
        receive: Box::new(move |paths| {
            let _ = window.emit_to(
                window.label(),
                if shelf { "shelf:drop" } else { "bin:drop" },
                paths,
            );
        }),
    }
    .into();
    unsafe {
        let h = CreateWindowExW(
            WS_EX_LAYERED | WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW | WS_EX_TOPMOST,
            w!("STATIC"),
            w!(""),
            // A plain STATIC returns HTTRANSPARENT, so OLE can skip its drop target.
            WS_POPUP | WINDOW_STYLE(windows::Win32::System::SystemServices::SS_NOTIFY.0),
            pos.x + px(x),
            pos.y + px(y),
            px(wid),
            px(hei),
            Some(owner),
            None,
            None,
            None,
        )
        .map_err(|e| e.message())?;
        // Zero alpha is click-through. One is enough for OLE without covering the artwork.
        if let Err(e) = SetLayeredWindowAttributes(h, COLORREF(0), 1, LWA_ALPHA)
            .and_then(|_| RegisterDragDrop(h, &target))
        {
            let _ = DestroyWindow(h);
            return Err(e.message());
        }
        TARGETS.with(|slots| slots.borrow_mut().insert(label, h));
        let _ = ShowWindow(h, SW_SHOWNOACTIVATE);
    }
    Ok(())
}

#[tauri::command]
pub fn bin_target(window: WebviewWindow, rect: Option<[f64; 4]>) -> Result<(), String> {
    if !crate::bars::all()
        .iter()
        .any(|b| b.win.label() == window.label())
    {
        return Err("Dock only".into());
    }
    show(window, rect)
}

#[cfg(test)]
mod tests {
    use super::*;
    use windows::Win32::System::Com::{CLSCTX_INPROC_SERVER, CoCreateInstance, IPersistFile};
    use windows::Win32::UI::Shell::{
        BHID_DataObject, IShellItem, IShellLinkW, SHCreateItemFromParsingName, ShellLink,
    };
    use windows::core::{HSTRING, Interface};

    #[test]
    fn shortcut_drop_passes_the_link_to_confirmation_not_its_target() {
        let _com = crate::icons::ComApartment::enter();
        let file = std::env::temp_dir().join(format!(
            "studio-drop-{}-{}.lnk",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let path = HSTRING::from(file.as_os_str());
        let target_path = std::env::current_exe().unwrap();
        unsafe {
            let link: IShellLinkW =
                CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER).unwrap();
            link.SetPath(&HSTRING::from(target_path.as_os_str()))
                .unwrap();
            link.cast::<IPersistFile>()
                .unwrap()
                .Save(&path, true)
                .unwrap();
            let item: IShellItem = SHCreateItemFromParsingName(&path, None).unwrap();
            let data: IDataObject = item.BindToHandler(None, &BHID_DataObject).unwrap();
            let (send, recv) = std::sync::mpsc::channel();
            let bin: IDropTarget = Target {
                accepting: Cell::new(false),
                hover: None,
                receive: Box::new(move |p| send.send(p).unwrap()),
            }
            .into();
            let mut effect = DROPEFFECT_COPY | DROPEFFECT_MOVE;
            bin.DragEnter(&data, MODIFIERKEYS_FLAGS(0), POINTL::default(), &mut effect)
                .unwrap();
            assert_eq!(effect.0, DROPEFFECT_COPY.0);
            bin.Drop(&data, MODIFIERKEYS_FLAGS(0), POINTL::default(), &mut effect)
                .unwrap();
            let received = recv.try_recv().unwrap();
            assert_eq!(received.len(), 1);
            assert!(received[0].eq_ignore_ascii_case(&file.to_string_lossy()));
        }
        std::fs::remove_file(file).unwrap();
        assert!(target_path.exists());
    }
}
