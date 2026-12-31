//! DXGI desktop duplication of the strip behind the bar, full resolution, handed to the page.
//!
//! The bar window is excluded from capture (WDA_EXCLUDEFROMCAPTURE), so the strip shows what is behind it.
//! Frames whose dirty and move rects miss the strip are skipped; the GPU copy runs per changed frame,
//! CPU readback and page events run at up to the desktop's 60 Hz refresh rate (14 ms minimum interval).

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, LazyLock, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};
use crate::shell::Position;
use windows::Win32::Foundation::{HMODULE, RECT};
use windows::Win32::Graphics::Direct3D::D3D_DRIVER_TYPE_UNKNOWN;
use windows::Win32::Graphics::Direct3D11::*;
use windows::Win32::Graphics::Dxgi::Common::{DXGI_FORMAT_B8G8R8A8_UNORM, DXGI_FORMAT_R16G16B16A16_FLOAT, DXGI_SAMPLE_DESC};
use windows::Win32::Graphics::Dxgi::*;
use windows::core::{Interface, Result};

// Odd generations disable desktop sampling (Solid or visible in captures). Changing generation also retires any in-flight DXGI read.
static GENERATION: AtomicU64 = AtomicU64::new(1);
static SLOW: AtomicBool = AtomicBool::new(false);

pub fn saving() -> bool { SLOW.load(Ordering::Acquire) }

pub fn set_mode(app: &AppHandle, disabled: bool, eco: bool) {
    SLOW.store(eco, Ordering::Release);
    if (GENERATION.load(Ordering::Acquire) % 2 == 1) == disabled { return; }
    GENERATION.fetch_add(1, Ordering::AcqRel);
    if disabled {
        WANT.lock().unwrap().clear();
        FRAMES.lock().unwrap().clear();
        let _ = app.run_on_main_thread(|| {
            if GENERATION.load(Ordering::Acquire) % 2 == 0 { return; }
            SHARED.lock().unwrap().clear();
            BUFFERS.with(|b| for (_, buf) in b.borrow_mut().drain() {
                unsafe { let _ = buf.Close(); }
            });
        });
    }
}

/// Latest frame per bar window label: width u32 LE, height u32 LE, then BGRA rows.
static FRAMES: LazyLock<Mutex<HashMap<String, Vec<u8>>>> = LazyLock::new(Default::default);

/// `glass://<label>`: the latest strip behind that bar.
pub fn response(path: &str) -> tauri::http::Response<Vec<u8>> {
    let label = path.trim_matches('/');
    tauri::http::Response::builder()
        .header("Access-Control-Allow-Origin", "*")
        .header("Content-Type", "application/octet-stream")
        .body(FRAMES.lock().unwrap().get(label).cloned().unwrap_or_default())
        .unwrap()
}

/// Per dock, the WebView2 shared buffer its page reads frames from: (address, size). glass:// copied every
/// frame through the UI thread (two docks, 60 fps, 850 KB: ~70 % of a core under an animated wallpaper).
/// Layout: seq u32, width u32, height u32, unused u32, then BGRA rows. A writer holds the lock for the whole
/// write; the UI thread swaps an entry under it before closing the old buffer.
static SHARED: LazyLock<Mutex<HashMap<String, (usize, usize)>>> = LazyLock::new(Default::default);
/// The size each dock's capture needs now.
static WANT: LazyLock<Mutex<HashMap<String, usize>>> = LazyLock::new(Default::default);
const HEADER: usize = 16;

thread_local! {
    /// UI thread only: keeps each dock's buffer alive.
    static BUFFERS: std::cell::RefCell<HashMap<String, webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2SharedBuffer>> = Default::default();
}

/// Creates (or grows) the dock's shared buffer and posts it to its page. Safe to repeat: a page that
/// loads after the post asks again with `glass_shared`.
pub fn share(app: &AppHandle, label: &str) {
    use tauri::Manager;
    use webview2_com::Microsoft::Web::WebView2::Win32::*;
    let Some(win) = app.get_webview_window(label) else { return };
    let label = label.to_string();
    let _ = win.with_webview(move |pw| unsafe {
        if GENERATION.load(Ordering::Acquire) % 2 == 1 { return; }
        let want = WANT.lock().unwrap().get(&label).copied().unwrap_or(0);
        if want == 0 { return; }
        let posted = (|| -> Result<()> {
            let have = SHARED.lock().unwrap().get(&label).map_or(0, |s| s.1);
            if have < want {
                let new = pw.environment().cast::<ICoreWebView2Environment12>()?.CreateSharedBuffer(want as u64)?;
                let mut p = std::ptr::null_mut();
                new.Buffer(&mut p)?;
                SHARED.lock().unwrap().insert(label.clone(), (p as usize, want));
                if let Some(old) = BUFFERS.with(|b| b.borrow_mut().insert(label.clone(), new)) {
                    let _ = old.Close();
                }
            }
            let Some(buf) = BUFFERS.with(|b| b.borrow().get(&label).cloned()) else { return Ok(()) };
            let json = windows::core::HSTRING::from(format!("{{\"label\":\"{label}\"}}"));
            pw.controller().CoreWebView2()?.cast::<ICoreWebView2_17>()?
                .PostSharedBufferToScript(&buf, COREWEBVIEW2_SHARED_BUFFER_ACCESS_READ_ONLY, &json)
        })();
        if let Err(e) = posted {
            eprintln!("glass share: {e}");
        }
    });
}

/// The page is listening: post its buffer (again).
#[tauri::command]
pub fn glass_shared(app: AppHandle, window: tauri::WebviewWindow) {
    share(&app, window.label());
}

/// Writes a frame (BGRA rows) into the dock's shared buffer, if it has one big enough. The number goes on from the
/// one in the buffer: counted per run, the first frame after a restart looked like one the page already had, and a
/// black first frame then stayed on a still screen.
fn write_shared(label: &str, w: u32, h: u32, px: &[u8]) {
    let shared = SHARED.lock().unwrap();
    let Some(&(p, len)) = shared.get(label) else { return };
    if len < HEADER + px.len() { return; }
    unsafe {
        let p = p as *mut u8;
        let seq = p.cast::<u32>().read_unaligned().wrapping_add(1).max(1);
        std::ptr::copy_nonoverlapping(px.as_ptr(), p.add(HEADER), px.len());
        std::ptr::copy_nonoverlapping(w.to_le_bytes().as_ptr(), p.add(4), 4);
        std::ptr::copy_nonoverlapping(h.to_le_bytes().as_ptr(), p.add(8), 4);
        // Last: the page uploads when this changes.
        std::ptr::copy_nonoverlapping(seq.to_le_bytes().as_ptr(), p, 4);
    }
}

/// A paused dock still supplies its own popup, never another output's.
fn needs_rider(strip: &Mutex<RECT>) -> bool {
    use windows::Win32::Graphics::Gdi::{MonitorFromRect, MONITOR_DEFAULTTONEAREST};
    let Some((_, rect)) = *RIDER.lock().unwrap_or_else(|e| e.into_inner()) else { return false };
    let band = *strip.lock().unwrap_or_else(|e| e.into_inner());
    unsafe { MonitorFromRect(&band, MONITOR_DEFAULTTONEAREST) == MonitorFromRect(&rect, MONITOR_DEFAULTTONEAREST) }
}

/// `strip` is re-read on every rebuild; run() returns when it changes (the dock was resized or moved).
/// `alive`: the thread ends when it turns false (the bar's screen went away).
pub fn start(app: AppHandle, label: String, strip: Arc<Mutex<RECT>>, paused: Arc<AtomicBool>, alive: Arc<AtomicBool>) {
    std::thread::spawn(move || {
        while alive.load(Ordering::SeqCst) {
            let generation = GENERATION.load(Ordering::Acquire);
            if generation % 2 == 1 || (paused.load(Ordering::Acquire) && !needs_rider(&strip)) {
                std::thread::sleep(Duration::from_millis(100));
                continue;
            }
            // Returns on any DXGI error (access lost on UAC or a mode change): rebuild and go on.
            if let Err(e) = run(&app, &label, &strip, &paused, &alive, generation) {
                eprintln!("capture: {e}");
                std::thread::sleep(Duration::from_millis(500));
            }
        }
    });
}

fn intersects(a: &RECT, b: &RECT) -> bool {
    a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom
}

fn find_output(strip: RECT) -> Result<(IDXGIAdapter1, IDXGIOutput)> {
    unsafe {
        let factory: IDXGIFactory1 = CreateDXGIFactory1()?;
        for a in 0.. {
            let adapter = factory.EnumAdapters1(a)?;
            for o in 0.. {
                let Ok(output) = adapter.EnumOutputs(o) else { break };
                if intersects(&output.GetDesc()?.DesktopCoordinates, &strip) {
                    return Ok((adapter, output));
                }
            }
        }
        unreachable!()
    }
}

fn turned(rotation: windows::Win32::Graphics::Dxgi::Common::DXGI_MODE_ROTATION) -> bool {
    rotation.0 > windows::Win32::Graphics::Dxgi::Common::DXGI_MODE_ROTATION_IDENTITY.0
}

fn texture(device: &ID3D11Device, w: u32, h: u32, staging: bool) -> Result<ID3D11Texture2D> {
    let desc = D3D11_TEXTURE2D_DESC {
        Width: w,
        Height: h,
        MipLevels: 1,
        ArraySize: 1,
        Format: DXGI_FORMAT_B8G8R8A8_UNORM,
        SampleDesc: DXGI_SAMPLE_DESC { Count: 1, Quality: 0 },
        Usage: if staging { D3D11_USAGE_STAGING } else { D3D11_USAGE_DEFAULT },
        CPUAccessFlags: if staging { D3D11_CPU_ACCESS_READ.0 as u32 } else { 0 },
        ..Default::default()
    };
    let mut t = None;
    unsafe { device.CreateTexture2D(&desc, None, Some(&mut t))? };
    Ok(t.unwrap())
}

/// True when this frame changed any pixel of `strip` (output coordinates).
fn touches(dup: &IDXGIOutputDuplication, info: &DXGI_OUTDUPL_FRAME_INFO, strip: &RECT) -> bool {
    let size = info.TotalMetadataBufferSize as usize;
    if size == 0 {
        return false;
    }
    let mut need = 0;
    let mut moves = vec![DXGI_OUTDUPL_MOVE_RECT::default(); size / size_of::<DXGI_OUTDUPL_MOVE_RECT>() + 1];
    let bytes = (moves.len() * size_of::<DXGI_OUTDUPL_MOVE_RECT>()) as u32;
    if unsafe { dup.GetFrameMoveRects(bytes, moves.as_mut_ptr(), &mut need) }.is_err() {
        return true;
    }
    if moves[..need as usize / size_of::<DXGI_OUTDUPL_MOVE_RECT>()].iter().any(|m| intersects(&m.DestinationRect, strip)) {
        return true;
    }
    let mut dirty = vec![RECT::default(); size / size_of::<RECT>() + 1];
    let bytes = (dirty.len() * size_of::<RECT>()) as u32;
    if unsafe { dup.GetFrameDirtyRects(bytes, dirty.as_mut_ptr(), &mut need) }.is_err() {
        return true;
    }
    dirty[..need as usize / size_of::<RECT>()].iter().any(|r| intersects(r, strip))
}

/// Byte LUT re-encoding linear values as gamma 2.2. Duplication of an FP16 (advanced colour) desktop
/// hands back linear values (measured: GDI 174 = DDA 108^(1/2.2)), which made the glass far too dark.
fn gamma_lut() -> [u8; 256] {
    std::array::from_fn(|v| ((v as f64 / 255.0).powf(1.0 / 2.2) * 255.0).round() as u8)
}

/// A second region read from a dock's duplication: Windows allows one duplication per screen per process,
/// so a dock panel's backdrop rides on the capture of the dock on its screen. (window label, screen rect);
/// panels.rs sets it while a panel is shown.
pub static RIDER: Mutex<Option<(String, RECT)>> = Mutex::new(None);

/// GPU-filter the wallpaper before it crosses into the WebView. A 1080p
/// desktop sends 480 x 270 BGRA (about 0.5 MB instead of 8 MB).
fn preview_level(w: u32, h: u32) -> u32 {
    if w.max(h) > 2560 { 3 } else { 2 }
}

struct DesktopPreview {
    full: ID3D11Texture2D,
    view: ID3D11ShaderResourceView,
    stage: ID3D11Texture2D,
    level: u32,
    w: u32,
    h: u32,
}

impl DesktopPreview {
    unsafe fn new(device: &ID3D11Device, w: u32, h: u32) -> Result<Self> {
        let level = preview_level(w, h);
        let desc = D3D11_TEXTURE2D_DESC {
            Width: w, Height: h, MipLevels: level + 1, ArraySize: 1,
            Format: DXGI_FORMAT_B8G8R8A8_UNORM,
            SampleDesc: DXGI_SAMPLE_DESC { Count: 1, Quality: 0 },
            Usage: D3D11_USAGE_DEFAULT,
            BindFlags: (D3D11_BIND_RENDER_TARGET | D3D11_BIND_SHADER_RESOURCE).0 as u32,
            MiscFlags: D3D11_RESOURCE_MISC_GENERATE_MIPS.0 as u32,
            ..Default::default()
        };
        let mut full = None;
        unsafe { device.CreateTexture2D(&desc, None, Some(&mut full))?; }
        let full = full.unwrap();
        let mut view = None;
        unsafe { device.CreateShaderResourceView(&full, None, Some(&mut view))?; }
        let (w,h) = (w >> level, h >> level);
        Ok(Self { full, view: view.unwrap(), stage: texture(device, w, h, true)?, level, w, h })
    }
}

#[test]
fn desktop_preview_bounds_readback_on_hd_and_uhd() {
    for (w, h) in [(1920,1080), (3840,2160)] {
        let level = preview_level(w,h);
        assert_eq!((w >> level, h >> level), (480,270));
    }
}

#[derive(Clone)]
pub struct WallpaperRequest {
    pub label: String,
    /// Live wallpaper: stays until replaced and takes a frame this often. Otherwise one frame answers it.
    pub every: Option<Duration>,
    pub screen: RECT,
    // Monitor-local physical pixels, checked for overlapping windows.
    pub regions: Vec<RECT>,
}

pub static SNAPS: Mutex<Vec<WallpaperRequest>> = Mutex::new(Vec::new());

// Never cache the whole desktop as wallpaper. Even a window well away from
// the clock would otherwise show up when moving it or opening a new menu.
fn update_wallpaper(dst: &mut Vec<u8>, src: &mut [u8], w: u32, h: u32, level: u32, regions: &[RECT]) -> bool {
    let stride = w as usize * 4;
    let mut changed = dst.len() != src.len() || dst[..8] != src[..8];
    if changed {
        dst.clear();
        dst.extend_from_slice(&src[..8]);
        dst.resize(src.len(), 0);
    }
    for r in regions {
        let x = |n: i32| ((n.max(0) as u32 >> level).min(w) as usize) * 4;
        let y = |n: i32| (n.max(0) as u32 >> level).min(h) as usize;
        let (left, right) = (x(r.left), x(r.right));
        if left >= right { continue; }
        for row in y(r.top)..y(r.bottom) {
            let start = 8 + row * stride;
            let range = start + left..start + right;
            // DXGI alpha is unspecified. The widget shader uses it as a validity mask.
            for pixel in src[range.clone()].chunks_exact_mut(4) { pixel[3] = 255; }
            if dst[range.clone()] != src[range.clone()] {
                dst[range.clone()].copy_from_slice(&src[range]);
                changed = true;
            }
        }
    }
    changed
}

#[test]
fn desktop_preview_only_updates_checked_wallpaper_regions() {
    let mut src = vec![0; 8 + 4 * 3 * 4];
    src[8..].fill(42);
    let mut dst = Vec::new();
    let regions = [RECT { left: -20, top: 4, right: 8, bottom: 60 }];
    assert!(update_wallpaper(&mut dst, &mut src, 4, 3, 2, &regions));
    assert_eq!(&dst[24..32], &[42,42,42,255,42,42,42,255]);
    assert_eq!(&dst[32..40], &[0; 8]);
    src[32] = 170;
    assert!(!update_wallpaper(&mut dst, &mut src, 4, 3, 2, &regions));
    assert_eq!(dst[32], 0);
}

/// Whether `label`'s last frame has wallpaper under all of `r` (its screen's own physical pixels, `sw` x `sh`).
pub fn desktop_frame_covers(label: &str, r: &RECT, sw: u32, sh: u32) -> bool {
    FRAMES.lock().unwrap().get(label).is_some_and(|f| covers(f, r, preview_level(sw, sh)))
}

fn covers(frame: &[u8], r: &RECT, level: u32) -> bool {
    if frame.len() <= 8 { return false; }
    let at = |i: usize| u32::from_le_bytes(frame[i..i + 4].try_into().unwrap());
    let (w, h) = (at(0), at(4));
    let span = |a: i32, b: i32, max: u32| (a.max(0) as u32 >> level).min(max)..(b.max(0) as u32 >> level).min(max);
    span(r.top, r.bottom, h).all(|y| span(r.left, r.right, w).all(|x| frame[8 + ((y * w + x) * 4 + 3) as usize] == 255))
}

#[test]
fn a_still_frame_covers_only_what_was_captured() {
    // 4 x 2 at a quarter: only the left half was open wallpaper.
    let mut f = [4u32.to_le_bytes(), 2u32.to_le_bytes()].concat();
    f.extend((0..8).flat_map(|i| [9, 9, 9, if i % 4 < 2 { 255 } else { 0 }]));
    let r = |left, right| RECT { left, top: 0, right, bottom: 8 };
    assert!(covers(&f, &r(0, 8), 2));
    assert!(!covers(&f, &r(4, 12), 2));
    assert!(!covers(&[], &r(0, 8), 2));
}

pub fn has_desktop_frame(label: &str) -> bool {
    FRAMES.lock().unwrap().contains_key(label)
}

pub fn forget_desktop_frame(label: &str) {
    FRAMES.lock().unwrap().remove(label);
}

// Keep the sampling clock independent of display refresh (e.g. 24 FPS on 60 Hz).
// Allow small presentation jitter and discard missed periods after a pause.
fn sample_tick(last: Option<Instant>, now: Instant, gap: Duration) -> Option<Instant> {
    let Some(last) = last else { return Some(now) };
    let due = last + gap;
    if now + Duration::from_millis(1) < due { return None; }
    Some(if now >= due + gap { now } else { due })
}

/// The snapshot requests due now on output `o`, with a sampling clock per label.
fn snaps_for(o: &RECT, taken: &mut HashMap<String, Instant>) -> Vec<(WallpaperRequest, RECT)> {
    let mut all = SNAPS.lock().unwrap_or_else(|e| e.into_inner());
    let mut mine = Vec::new();
    let mut i = 0;
    while i < all.len() {
        if let Some((local, _)) = clip(&all[i].screen, o) {
            let Some(gap) = all[i].every else {
                mine.push((all.swap_remove(i), local));
                continue;
            };
            if let Some(tick) = sample_tick(taken.get(&all[i].label).copied(), Instant::now(), gap) {
                taken.insert(all[i].label.clone(), tick);
                mine.push((all[i].clone(), local));
            }
            i += 1;
        } else {
            i += 1;
        }
    }
    mine
}

struct Ride {
    label: String,
    rect: RECT,
    /// The on-screen part of `rect` in output coordinates, as a copy box, and where it lands in the
    /// rider's frame (a panel's shadow room may hang off the screen edge).
    local: RECT,
    src: D3D11_BOX,
    dst: (u32, u32),
    w: u32,
    h: u32,
    full: ID3D11Texture2D,
    staging: ID3D11Texture2D,
    have: bool,
    pending: bool,
    last: Instant,
    seq: u64,
}

/// The part of `rect` (screen px) that output `o` captures: that part in output coordinates and its
/// offset inside `rect`. None when `rect` is empty or its centre is on another output (one rider per rect).
fn clip(rect: &RECT, o: &RECT) -> Option<(RECT, (u32, u32))> {
    let (cx, cy) = ((rect.left + rect.right) / 2, (rect.top + rect.bottom) / 2);
    if rect.right <= rect.left || rect.bottom <= rect.top || cx < o.left || cx >= o.right || cy < o.top || cy >= o.bottom {
        return None;
    }
    let (l, t) = (rect.left.max(o.left), rect.top.max(o.top));
    let (r, b) = (rect.right.min(o.right), rect.bottom.min(o.bottom));
    let local = RECT { left: l - o.left, top: t - o.top, right: r - o.left, bottom: b - o.top };
    Some((local, ((l - rect.left) as u32, (t - rect.top) as u32)))
}

/// Fills the frame (w x h BGRA rows) outside its on-screen part `on` (x, y, width, height) with that
/// part's nearest edge pixels, so blur near a screen edge does not pull in the blank off-screen strip.
fn smear(px: &mut [u8], w: u32, h: u32, on: (u32, u32, u32, u32)) {
    let (w, h) = (w as usize, h as usize);
    let (x0, y0) = (on.0 as usize, on.1 as usize);
    let (x1, y1) = ((x0 + on.2 as usize).min(w), (y0 + on.3 as usize).min(h));
    if x0 >= x1 || y0 >= y1 || (x0 == 0 && y0 == 0 && x1 == w && y1 == h) {
        return;
    }
    let row = w * 4;
    for y in y0..y1 {
        let line = &mut px[y * row..(y + 1) * row];
        let (first, last) = ([line[x0 * 4], line[x0 * 4 + 1], line[x0 * 4 + 2], line[x0 * 4 + 3]], {
            let i = (x1 - 1) * 4;
            [line[i], line[i + 1], line[i + 2], line[i + 3]]
        });
        line[..x0 * 4].chunks_exact_mut(4).for_each(|p| p.copy_from_slice(&first));
        line[x1 * 4..].chunks_exact_mut(4).for_each(|p| p.copy_from_slice(&last));
    }
    for y in 0..y0 {
        px.copy_within(y0 * row..(y0 + 1) * row, y * row);
    }
    for y in y1..h {
        px.copy_within((y1 - 1) * row..y1 * row, y * row);
    }
}

/// The rider for this output (`o`, screen coordinates): kept while unchanged, rebuilt when the panel moved
/// or resized, dropped when it closed or lies on another screen.
unsafe fn ride_for(app: &AppHandle, device: &ID3D11Device, o: &RECT, ride: &mut Option<Ride>) -> Result<()> {
    let want = RIDER.lock().unwrap_or_else(|e| e.into_inner()).clone();
    let want = want.filter(|(_, r)| clip(r, o).is_some());
    if want.as_ref().map(|(l, r)| (l.as_str(), *r)) == ride.as_ref().map(|r| (r.label.as_str(), r.rect)) {
        return Ok(());
    }
    *ride = None;
    let Some((label, rect)) = want else { return Ok(()) };
    let (local, dst) = clip(&rect, o).expect("filtered above");
    let (w, h) = ((rect.right - rect.left) as u32, (rect.bottom - rect.top) as u32);
    let src = D3D11_BOX { left: local.left as u32, top: local.top as u32, front: 0, right: local.right as u32, bottom: local.bottom as u32, back: 1 };
    let (full, staging) = (texture(device, w, h, false)?, texture(device, w, h, true)?);
    WANT.lock().unwrap().insert(label.clone(), HEADER + (w * h * 4) as usize);
    share(app, &label);
    *ride = Some(Ride { label, rect, local, src, dst, w, h, full, staging, have: false, pending: false, last: Instant::now(), seq: 0 });
    Ok(())
}

/// Reads `staging` (w x h BGRA, after `full` was copied into it) into `out`: width, height, then rows.
unsafe fn read_rows(ctx: &ID3D11DeviceContext, staging: &ID3D11Texture2D, w: u32, h: u32, lut: Option<&[u8; 256]>, out: &mut Vec<u8>) -> Result<()> {
    let mut m = D3D11_MAPPED_SUBRESOURCE::default();
    unsafe { ctx.Map(staging, 0, D3D11_MAP_READ, 0, Some(&mut m))? };
    out.clear();
    out.extend_from_slice(&w.to_le_bytes());
    out.extend_from_slice(&h.to_le_bytes());
    for row in 0..h as usize {
        let src = unsafe { std::slice::from_raw_parts((m.pData as *const u8).add(row * m.RowPitch as usize), w as usize * 4) };
        match lut {
            Some(l) => out.extend(src.iter().map(|&b| l[b as usize])),
            None => out.extend_from_slice(src),
        }
    }
    unsafe { ctx.Unmap(staging, 0) };
    Ok(())
}

fn run(app: &AppHandle, label: &str, shared: &Mutex<RECT>, paused: &AtomicBool, alive: &AtomicBool, generation: u64) -> Result<()> {
    let strip = *shared.lock().unwrap_or_else(|e| e.into_inner());
    unsafe {
        let (adapter, output) = find_output(strip)?;
        // shortcut: a turned (portrait) screen arrives unturned, and its glass would show the wrong place. The page keeps
        // its plain look without frames; turn the rects and pixels here when people ask for live glass there.
        if turned(output.GetDesc()?.Rotation) {
            std::thread::sleep(Duration::from_secs(2));
            return Ok(());
        }
        let (mut device, mut ctx) = (None, None);
        D3D11CreateDevice(
            &adapter,
            D3D_DRIVER_TYPE_UNKNOWN,
            HMODULE::default(),
            D3D11_CREATE_DEVICE_BGRA_SUPPORT,
            None,
            D3D11_SDK_VERSION,
            Some(&mut device),
            None,
            Some(&mut ctx),
        )?;
        let (device, ctx) = (device.unwrap(), ctx.unwrap());
        // DuplicateOutput1 with an explicit BGRA8 format: DXGI converts an FP16 (auto colour managed / HDR)
        // desktop for us. The legacy DuplicateOutput handed back linear values here and the glass came out dark.
        let dup = match output.cast::<IDXGIOutput5>() {
            Ok(o5) => o5.DuplicateOutput1(&device, 0, &[DXGI_FORMAT_B8G8R8A8_UNORM])?,
            Err(_) => output.cast::<IDXGIOutput1>()?.DuplicateOutput(&device)?,
        };
        let o = output.GetDesc()?.DesktopCoordinates;
        // An FP16 (auto colour managed) desktop converted to BGRA8 arrives linear, not gamma encoded.
        let lut = (dup.GetDesc().ModeDesc.Format == DXGI_FORMAT_R16G16B16A16_FLOAT).then(gamma_lut);
        let local = RECT { left: strip.left - o.left, top: strip.top - o.top, right: strip.right - o.left, bottom: strip.bottom - o.top };
        let (w, h) = ((local.right - local.left) as u32, (local.bottom - local.top) as u32);
        let full = texture(&device, w, h, false)?;
        // Full resolution: the rim refraction and the cursor lens magnify the backdrop, and a half-res copy
        // showed as 2x2 blocks on a 1080p screen.
        let staging = texture(&device, w, h, true)?;
        WANT.lock().unwrap().insert(label.to_string(), HEADER + (w * h * 4) as usize);
        share(app, label);
        let src_box = D3D11_BOX { left: local.left as u32, top: local.top as u32, front: 0, right: local.right as u32, bottom: local.bottom as u32, back: 1 };

        let (mut have, mut pending, mut last, mut seq) = (false, false, Instant::now(), 0u64);
        // Safety net for a missed dirty rect (a wallpaper swap left a stale strip once): recopy at least every second.
        // shortcut: needs a new present to run; a miss followed by a fully idle desktop stays stale until the next present.
        let mut copied = Instant::now();
        let (mut next, mut shown, mut held) = (Vec::new(), [0u32; BANDS], None::<Instant>);
        let edge = crate::shell::position();
        let mut ride: Option<Ride> = None;
        let mut ride_px = Vec::new();
        let mut preview: Option<DesktopPreview> = None;
        let mut preview_px = Vec::new();
        let mut taken = HashMap::new();
        let mut acquired = None::<Instant>;
        loop {
            if GENERATION.load(Ordering::Acquire) != generation || !alive.load(Ordering::SeqCst) || *shared.lock().unwrap_or_else(|e| e.into_inner()) != strip {
                return Ok(());
            }
            ride_for(app, &device, &o, &mut ride)?;
            if paused.load(Ordering::SeqCst) {
                // Updates taken while paused were dropped: take the next presented frame whole.
                have = false;
                if ride.is_none() || !needs_rider(shared) {
                    return Ok(());
                }
            }
            let eco = SLOW.load(Ordering::Acquire);
            // Pace duplication itself, including GPU copies for the panel/menu rider.
            if eco {
                if let Some(t) = acquired {
                    std::thread::sleep(frame_gap(true).saturating_sub(t.elapsed()));
                }
            }
            if GENERATION.load(Ordering::Acquire) != generation { return Ok(()); }
            acquired = Some(Instant::now());
            let mut info = DXGI_OUTDUPL_FRAME_INFO::default();
            let mut res = None;
            match dup.AcquireNextFrame(16, &mut info, &mut res) {
                Ok(()) => {
                    // The first acquired frame can be blank (no present yet): wait for a presented one, take it whole.
                    let fresh = info.LastPresentTime != 0;
                    let strip_due = !paused.load(Ordering::SeqCst) && fresh && (!have || copied.elapsed() >= Duration::from_secs(1) || touches(&dup, &info, &local));
                    let ride_due = fresh && ride.as_ref().is_some_and(|r| !r.have || touches(&dup, &info, &r.local));
                    let snaps = if fresh { snaps_for(&o, &mut taken) } else { Vec::new() };
                    if strip_due || ride_due || !snaps.is_empty() {
                        let tex: ID3D11Texture2D = res.unwrap().cast()?;
                        let mut td = D3D11_TEXTURE2D_DESC::default();
                        tex.GetDesc(&mut td);
                        // A copy across formats is a silent no-op: never publish stale pixels as a new frame.
                        if td.Format == DXGI_FORMAT_B8G8R8A8_UNORM {
                            if strip_due {
                                ctx.CopySubresourceRegion(&full, 0, 0, 0, 0, &tex, 0, Some(&src_box));
                                (have, pending, copied) = (true, true, Instant::now());
                            }
                            if let Some(r) = ride.as_mut().filter(|_| ride_due) {
                                ctx.CopySubresourceRegion(&r.full, 0, r.dst.0, r.dst.1, 0, &tex, 0, Some(&r.src));
                                (r.have, r.pending) = (true, true);
                            }
                            let looked = Instant::now();
                            for (request, local) in &snaps {
                                let label = &request.label;
                                let (sw, sh) = ((local.right - local.left) as u32, (local.bottom - local.top) as u32);
                                if preview.is_none() {
                                    preview = DesktopPreview::new(&device, sw, sh).ok();
                                }
                                let Some(p) = &preview else { continue };
                                let src = D3D11_BOX { left: local.left as u32, top: local.top as u32, front: 0, right: local.right as u32, bottom: local.bottom as u32, back: 1 };
                                ctx.CopySubresourceRegion(&p.full, 0, 0, 0, 0, &tex, 0, Some(&src));
                                ctx.GenerateMips(&p.view);
                                ctx.CopySubresourceRegion(&p.stage, 0, 0, 0, 0, &p.full, p.level, None);
                                if read_rows(&ctx, &p.stage, p.w, p.h, lut.as_ref(), &mut preview_px).is_err()
                                    || preview_px[8..].iter().all(|&b| b == 0) { continue; }
                                if !crate::desk::wallpaper_valid(looked) { continue; }
                                let mut frames = FRAMES.lock().unwrap();
                                let dst = frames.entry(label.clone()).or_default();
                                if !update_wallpaper(dst, &mut preview_px, p.w, p.h, p.level, &request.regions) { continue; }
                                let need = HEADER + dst.len() - 8;
                                write_shared(label, p.w, p.h, &dst[8..]);
                                drop(frames);
                                if WANT.lock().unwrap().insert(label.clone(), need) != Some(need) { share(app, label); }
                                let _ = app.emit_to(label.as_str(), "glass:frame", 0u64);
                            }
                        }
                    }
                    dup.ReleaseFrame()?;
                }
                Err(e) if e.code() == DXGI_ERROR_WAIT_TIMEOUT => {}
                Err(e) => return Err(e),
            }
            if GENERATION.load(Ordering::Acquire) != generation { return Ok(()); }
            if let Some(r) = ride.as_mut().filter(|r| r.pending && (r.seq == 0 || r.last.elapsed() >= frame_gap(eco))) {
                r.last = Instant::now();
                acquired = Some(r.last);
                ctx.CopySubresourceRegion(&r.staging, 0, 0, 0, 0, &r.full, 0, None);
                read_rows(&ctx, &r.staging, r.w, r.h, lut.as_ref(), &mut ride_px)?;
                let on = (r.dst.0, r.dst.1, (r.local.right - r.local.left) as u32, (r.local.bottom - r.local.top) as u32);
                smear(&mut ride_px[8..], r.w, r.h, on);
                r.pending = false;
                let mut frames = FRAMES.lock().unwrap();
                if GENERATION.load(Ordering::Acquire) != generation { return Ok(()); }
                // Drawing the glass is itself a screen change: sending the same pixels again would never end.
                if r.seq > 0 && frames.get(&r.label) == Some(&ride_px) { continue; }
                r.seq += 1;
                write_shared(&r.label, r.w, r.h, &ride_px[8..]);
                frames.insert(r.label.clone(), std::mem::take(&mut ride_px));
                drop(frames);
                let _ = app.emit_to(r.label.as_str(), "glass:frame", r.seq);
            }
            // 60 Hz cap: the 30 Hz cap alone added up to 33 ms of trailing behind moving content.
            // Measured from the start of the previous readback, with slack, so a 60 Hz desktop is not halved.
            if pending && last.elapsed() >= frame_gap(eco) {
                last = Instant::now();
                acquired = Some(last);
                ctx.CopySubresourceRegion(&staging, 0, 0, 0, 0, &full, 0, None);
                read_rows(&ctx, &staging, w, h, lut.as_ref(), &mut next)?;
                let sig = bands(&next[8..], w as usize, h as usize, edge);
                // A restored window gets its drop shadow while still full size, darkening the whole strip
                // for 20-150 ms (the stock taskbar covers it). Hold such frames; a real change shows after
                // HOLD_MAX at most. A held frame leaves pending set, so the next tick looks again.
                let hold = shadow_dip(&shown, &sig) && held.get_or_insert_with(Instant::now).elapsed() < HOLD_MAX;
                let mut frames = FRAMES.lock().unwrap();
                if GENERATION.load(Ordering::Acquire) != generation { return Ok(()); }
                let current = frames.entry(label.to_string()).or_default();
                // A dirty rect does not mean changed pixels: an unchanged frame costs the page nothing.
                if *current == next {
                    (held, pending) = (None, false);
                } else if !hold {
                    std::mem::swap(current, &mut next);
                    seq += 1;
                    write_shared(label, w, h, &current[8..]);
                    drop(frames);
                    (shown, held) = (sig, None);
                    let _ = app.emit_to(label, "glass:frame", seq);
                    pending = false;
                }
            }
        }
    }
}

const BANDS: usize = 16;
const HOLD_MAX: Duration = Duration::from_millis(200);

/// Mean brightness (0-255) of BANDS sections along a BGRA strip, sampled sparsely, from the outer 40 %
/// of its thickness only: the rows at the screen edge lie in the reserved band, where nothing but wallpaper
/// (and a passing shadow) shows. The inner rows see the windows above the dock come and go.
fn bands(px: &[u8], w: usize, h: usize, pos: Position) -> [u32; BANDS] {
    let (mut sum, mut n) = ([0u32; BANDS], [0u32; BANDS]);
    let (ys, xs) = match pos {
        Position::Bottom => (h - h * 2 / 5..h, 0..w),
        Position::Top => (0..h * 2 / 5, 0..w),
        Position::Left => (0..h, 0..w * 2 / 5),
        Position::Right => (0..h, w - w * 2 / 5..w),
    };
    let along_x = matches!(pos, Position::Bottom | Position::Top);
    for y in ys.step_by(2) {
        for x in xs.clone().step_by(2) {
            let i = (y * w + x) * 4;
            let Some(p) = px.get(i..i + 3) else { continue };
            let b = if along_x { x * BANDS / w } else { y * BANDS / h };
            sum[b] += (p[0] as u32 + p[1] as u32 + p[2] as u32) / 3;
            n[b] += 1;
        }
    }
    std::array::from_fn(|b| sum[b] / n[b].max(1))
}

/// True when `next` is at least 7 % darker than `shown` in every band bright enough to tell:
/// a shadow sweeping the whole strip, not a window moving over part of it.
fn shadow_dip(shown: &[u32; BANDS], next: &[u32; BANDS]) -> bool {
    let lit: Vec<usize> = (0..BANDS).filter(|&b| shown[b] >= 12).collect();
    lit.len() >= BANDS / 2 && lit.iter().all(|&b| next[b] * 100 <= shown[b] * 93)
}


/// The least time between two readbacks.
pub fn frame_gap(slow: bool) -> Duration {
    Duration::from_millis(if slow { 67 } else { 14 })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wallpaper_rate_tracks_display_frames_without_catching_up_after_idle() {
        let start = Instant::now();
        for fps in [1, 15, 24, 30, 60] {
            let gap = Duration::from_secs_f64(1. / fps as f64);
            let mut last = None;
            let mut count = 0;
            for frame in 0..60 {
                let now = start + Duration::from_secs_f64(frame as f64 / 60.);
                if let Some(tick) = sample_tick(last, now, gap) {
                    last = Some(tick);
                    count += 1;
                }
            }
            assert_eq!(count, fps);
            let resume = start + Duration::from_secs(5);
            assert_eq!(sample_tick(last, resume, gap), Some(resume));
            assert_eq!(sample_tick(Some(resume), resume, gap), None);
        }
    }

    const SCREEN: RECT = RECT { left: 0, top: 0, right: 1920, bottom: 1080 };
    const LEFT: RECT = RECT { left: -1920, top: 0, right: 0, bottom: 1080 };

    #[test]
    fn a_restarted_capture_never_repeats_a_frame_number() {
        let mut buffer = [0u32; 5];
        SHARED.lock().unwrap().insert("numbers".into(), (buffer.as_mut_ptr() as usize, 20));
        let number = |px: u8| {
            write_shared("numbers", 1, 1, &[px; 4]);
            unsafe { std::ptr::read_volatile(buffer.as_ptr()) }
        };
        // Black before the restart, the real picture after it: both the first frame of their run.
        let (black, real) = (number(0), number(90));
        SHARED.lock().unwrap().remove("numbers");
        assert!(black != 0 && real != black);
    }

    #[test]
    fn a_panel_hanging_off_the_screen_edge_still_rides_its_screen() {
        // The Quick Settings window flush with the tray: its shadow room runs 18 px past the edge.
        let panel = RECT { left: 1530, top: 577, right: 1938, bottom: 1046 };
        let (local, dst) = clip(&panel, &SCREEN).unwrap();
        assert_eq!((local.left, local.top, local.right, local.bottom), (1530, 577, 1920, 1046));
        assert_eq!(dst, (0, 0));
        assert!(clip(&panel, &LEFT).is_none());
    }

    #[test]
    fn the_clipped_part_lands_at_its_offset() {
        let panel = RECT { left: -18, top: 100, right: 390, bottom: 569 };
        let (local, dst) = clip(&panel, &SCREEN).unwrap();
        assert_eq!((local.left, local.right), (0, 390));
        assert_eq!(dst, (18, 0));
        // On the screen to the left, in that output's coordinates.
        let (local, dst) = clip(&RECT { left: -400, top: 100, right: 8, bottom: 569 }, &LEFT).unwrap();
        assert_eq!((local.left, local.right, dst), (1520, 1920, (0, 0)));
    }

    #[test]
    fn the_off_screen_strip_repeats_the_screen_edge() {
        // 4 x 2 frame, the right 1 column off screen and blank.
        let mut px = vec![1, 1, 1, 255, 2, 2, 2, 255, 3, 3, 3, 255, 0, 0, 0, 0, 4, 4, 4, 255, 5, 5, 5, 255, 6, 6, 6, 255, 0, 0, 0, 0];
        smear(&mut px, 4, 2, (0, 0, 3, 2));
        assert_eq!(&px[12..16], &[3, 3, 3, 255]);
        assert_eq!(&px[28..32], &[6, 6, 6, 255]);
        // Left column and top row off screen.
        let mut px = vec![0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 9, 9, 9, 255];
        smear(&mut px, 2, 2, (1, 1, 1, 1));
        assert_eq!(px, [9, 9, 9, 255].repeat(4));
    }

    #[test]
    fn empty_rects_never_ride() {
        assert!(clip(&RECT { left: 10, top: 10, right: 10, bottom: 50 }, &SCREEN).is_none());
    }

    #[test]
    fn eco_frame_gap_is_15fps() {
        assert_eq!(frame_gap(false), Duration::from_millis(14));
        assert_eq!(frame_gap(true), Duration::from_millis(67));
    }

    fn strip(w: usize, h: usize, px: impl Fn(usize, usize) -> u8) -> Vec<u8> {
        (0..h).flat_map(|y| (0..w).map(move |x| (x, y))).flat_map(|(x, y)| [px(x, y); 4]).collect()
    }

    #[test]
    fn restore_shadow_across_the_strip_is_a_dip() {
        // Measured on restore: the whole strip 10-16 % darker, darkest at the top.
        let shown = bands(&strip(320, 44, |x, _| if x < 160 { 90 } else { 32 }), 320, 44, Position::Bottom);
        let next = bands(&strip(320, 44, |x, y| { let b = if x < 160 { 90.0 } else { 32.0 }; (b * (0.80 + 0.1 * y as f32 / 44.0)) as u8 }), 320, 44, Position::Bottom);
        assert!(shadow_dip(&shown, &next));
    }

    #[test]
    fn local_or_brighter_changes_are_not_dips() {
        let shown = bands(&strip(320, 44, |_, _| 90), 320, 44, Position::Bottom);
        // A window darkening only part of the strip.
        assert!(!shadow_dip(&shown, &bands(&strip(320, 44, |x, _| if x < 200 { 40 } else { 90 }), 320, 44, Position::Bottom)));
        // Brighter everywhere.
        assert!(!shadow_dip(&shown, &bands(&strip(320, 44, |_, _| 120), 320, 44, Position::Bottom)));
        // Noise-level change.
        assert!(!shadow_dip(&shown, &bands(&strip(320, 44, |_, _| 87), 320, 44, Position::Bottom)));
        // A black strip has nothing to darken.
        let black = bands(&strip(320, 44, |_, _| 3), 320, 44, Position::Bottom);
        assert!(!shadow_dip(&black, &bands(&strip(320, 44, |_, _| 1), 320, 44, Position::Bottom)));
    }

    #[test]
    fn only_the_rows_at_the_screen_edge_count() {
        // A 110 px strip: a maximized window fills the inner 66 rows, wallpaper the outer 44.
        let maximized = bands(&strip(320, 110, |_, y| if y < 66 { 190 } else { 90 }), 320, 110, Position::Bottom);
        // Restoring reveals wallpaper above the band: much darker inside, the band itself unchanged.
        let restored = bands(&strip(320, 110, |_, _| 90), 320, 110, Position::Bottom);
        assert!(!shadow_dip(&maximized, &restored));
        // The restored window's shadow falls into the band at the screen edge.
        let shadow = bands(&strip(320, 110, |_, y| if y < 66 { 190 } else { 75 }), 320, 110, Position::Bottom);
        assert!(shadow_dip(&maximized, &shadow));
        // A top dock: the screen edge is row 0.
        let top = bands(&strip(320, 110, |_, y| if y >= 44 { 190 } else { 90 }), 320, 110, Position::Top);
        assert!(!shadow_dip(&top, &bands(&strip(320, 110, |_, _| 90), 320, 110, Position::Top)));
        // A left dock: columns, with bands along y.
        let left = bands(&strip(110, 320, |x, _| if x >= 44 { 190 } else { 90 }), 110, 320, Position::Left);
        assert!(!shadow_dip(&left, &bands(&strip(110, 320, |_, _| 90), 110, 320, Position::Left)));
        assert!(shadow_dip(&left, &bands(&strip(110, 320, |x, _| if x >= 44 { 190 } else { 75 }), 110, 320, Position::Left)));
    }
}
