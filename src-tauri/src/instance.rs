//! One running dock: later launches forward their arguments to it and exit.
//! The first instance owns a named mutex and a message-only window; a later one finds that window and
//! sends its arguments (joined by U+001F) with WM_COPYDATA.

use std::sync::OnceLock;
use windows::Win32::Foundation::{ERROR_ALREADY_EXISTS, GetLastError, HWND, LPARAM, LRESULT, WPARAM};
use windows::Win32::System::DataExchange::COPYDATASTRUCT;
use windows::Win32::System::Threading::CreateMutexW;
use windows::Win32::UI::WindowsAndMessaging::*;
use windows::core::w;

const CLASS: windows::core::PCWSTR = w!("TaskbarStudioGlassSpikeIpc");
const SEP: char = '\u{1f}';

pub fn encode(args: &[String]) -> Vec<u16> {
    args.join(&SEP.to_string()).encode_utf16().collect()
}

pub fn decode(data: &[u16]) -> Vec<String> {
    if data.is_empty() {
        return Vec::new();
    }
    String::from_utf16_lossy(data).split(SEP).map(String::from).collect()
}

/// A recovery helper must never forward --restore to a replacement dock.
/// Hold the instance guard only for the actual recovery.
pub fn recovery_guard() -> Option<windows::Win32::Foundation::HANDLE> {
    unsafe {
        let handle = CreateMutexW(None, false, w!("Local\\TaskbarStudioGlassSpike.Instance")).ok()?;
        if GetLastError() == ERROR_ALREADY_EXISTS {
            let _ = windows::Win32::Foundation::CloseHandle(handle);
            None
        } else {
            Some(handle)
        }
    }
}

/// True when this process is the first instance. Otherwise forwards `args` to it and returns false.
pub fn claim_or_forward(args: &[String]) -> bool {
    unsafe {
        // The first instance may still be starting: wait up to 5 s for its window.
        for _ in 0..50 {
            let Ok(held) = CreateMutexW(None, false, w!("Local\\TaskbarStudioGlassSpike.Instance")) else {
                return true;
            };
            if GetLastError() != ERROR_ALREADY_EXISTS {
                // HANDLE has no Drop: the mutex is held until the process exits.
                return true;
            }
            // Asked again each time: a recovery helper (recovery_guard) or an ending dock lets go of it.
            let _ = windows::Win32::Foundation::CloseHandle(held);
            if let Ok(target) = FindWindowExW(Some(HWND_MESSAGE), None, CLASS, None) {
                let data = encode(args);
                let cds = COPYDATASTRUCT { dwData: 1, cbData: (data.len() * 2) as u32, lpData: data.as_ptr() as _ };
                let mut ok = 0usize;
                SendMessageTimeoutW(target, WM_COPYDATA, WPARAM(0), LPARAM(&cds as *const _ as isize), SMTO_ABORTIFHUNG, 5000, Some(&mut ok));
                // Delivered: this process is done. Not delivered: only a --restore goes on, to restore itself.
                return ok != 1 && restore_unsent(args);
            }
            std::thread::sleep(std::time::Duration::from_millis(100));
        }
        restore_unsent(args)
    }
}

/// For the installer: ends a running dock the clean way and waits until it is gone. False when it does not end.
pub fn quit() -> bool {
    let running = || match recovery_guard() {
        Some(free) => { let _ = unsafe { windows::Win32::Foundation::CloseHandle(free) }; false }
        None => true,
    };
    if !running() { return true; }
    let deaf = claim_or_forward(&["--restore".into()]);
    // A dock that does not take the message is not waited for: the installer ends it.
    if deaf { return !running(); }
    for _ in 0..100 {
        if !running() { return true; }
        std::thread::sleep(std::time::Duration::from_millis(100));
    }
    false
}

/// The running dock never took the arguments (it crashed before listening, or hangs). A --restore must
/// still happen: true when the caller should go on and restore itself (claim_or_forward returns it).
fn restore_unsent(args: &[String]) -> bool {
    args.iter().any(|a| a == "--restore")
}

static ON_ARGS: OnceLock<Box<dyn Fn(Vec<String>) + Send + Sync>> = OnceLock::new();

/// Creates the message-only window that receives forwarded arguments. Call once, on the main thread.
pub fn listen(on_args: impl Fn(Vec<String>) + Send + Sync + 'static) {
    let _ = ON_ARGS.set(Box::new(on_args));
    unsafe {
        let wc = WNDCLASSW { lpfnWndProc: Some(proc), lpszClassName: CLASS, ..Default::default() };
        RegisterClassW(&wc);
        let _ = CreateWindowExW(Default::default(), CLASS, None, Default::default(), 0, 0, 0, 0, Some(HWND_MESSAGE), None, None, None);
    }
}

unsafe extern "system" fn proc(hwnd: HWND, msg: u32, wp: WPARAM, lp: LPARAM) -> LRESULT {
    if msg == WM_COPYDATA {
        let cds = unsafe { &*(lp.0 as *const COPYDATASTRUCT) };
        // Only our tag and whole UTF-16 payloads; anything else is refused (0).
        if cds.dwData != 1 || cds.lpData.is_null() || cds.cbData % 2 != 0 {
            return LRESULT(0);
        }
        let data = unsafe { std::slice::from_raw_parts(cds.lpData as *const u16, cds.cbData as usize / 2) };
        if let Some(f) = ON_ARGS.get() {
            f(decode(data));
        }
        return LRESULT(1);
    }
    unsafe { DefWindowProcW(hwnd, msg, wp, lp) }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn encode_decode_args_roundtrip() {
        let args = vec!["--settings".to_string(), "C:\\a b\\\u{fc}".to_string()];
        assert_eq!(decode(&encode(&args)), args);
        assert!(decode(&encode(&[])).is_empty());
    }
}
