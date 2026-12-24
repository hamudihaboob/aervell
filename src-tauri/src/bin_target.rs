//! Small, nonactivating OLE target over the Bin for desktop drags. Explorer
//! picks its target before the dock's click-through polling can catch up.
use std::{
    cell::{Cell, RefCell},
    collections::HashMap,
};
use tauri::{Emitter, WebviewWindow};
use windows::core::{implement, w, Ref, Result as WinResult};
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

fn paths(data: &IDataObject) -> WinResult<Vec<String>> {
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

#[implement(IDropTarget)]
struct Bin {
    accepting: Cell<bool>,
    receive: Box<dyn Fn(Vec<String>)>,
}

impl IDropTarget_Impl for Bin_Impl {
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
                .and_then(|d| paths(d).ok())
                .is_some_and(|p| !p.is_empty());
        self.accepting.set(accept);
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
        if self.accepting.replace(false) {
            if let Some(paths) = data
                .as_ref()
                .and_then(|d| paths(d).ok())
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

fn show(window: WebviewWindow, rect: Option<[f64; 4]>) -> Result<(), String> {
    let label = window.label().to_string();
    let old = TARGETS.with(|slots| slots.borrow_mut().remove(&label));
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
    if !(1.0..=220.).contains(&wid)
        || !(1.0..=220.).contains(&hei)
        || px(x + wid) <= 0
        || px(y + hei) <= 0
        || px(x) >= size.width as i32
        || px(y) >= size.height as i32
    {
        return Ok(());
    }
    let owner = window.hwnd().map_err(|e| e.to_string())?;
    let target: IDropTarget = Bin {
        accepting: Cell::new(false),
        receive: Box::new(move |paths| {
            let _ = window.emit_to(window.label(), "bin:drop", paths);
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
    use windows::core::{Interface, HSTRING};
    use windows::Win32::System::Com::{CoCreateInstance, IPersistFile, CLSCTX_INPROC_SERVER};
    use windows::Win32::UI::Shell::{
        BHID_DataObject, IShellItem, IShellLinkW, SHCreateItemFromParsingName, ShellLink,
    };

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
            let bin: IDropTarget = Bin {
                accepting: Cell::new(false),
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
