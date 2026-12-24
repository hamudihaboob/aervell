//! macOS-style minimize (Genie): smooth, without zigzags, and a restored window must be usable the moment the
//! effect ends.
//!
//! Windows does not let us draw or hide another app's window, but DWM can show a picture of any window (a
//! thumbnail), even a minimized one (its last picture). When a window minimizes, a click-through overlay shows
//! that picture where the window was for one frame and copies it off the screen (the snapshot). The snapshot is
//! then drawn warped, one pixel row at a time with soft edges, into a layered window: each row narrows toward
//! the dock icon and the picture slides down that funnel into it (the genie). The idea of drawing row by row
//! into a layered window is the Windhawk "macOS Minimize Animation" mod's classic mode (reference only, no
//! code). Only EVENT_SYSTEM_MINIMIZESTART is needed for minimizing: the title bar button, the dock and the menu
//! bar all end there. Restoring from the dock plays the snapshot backwards and shows the real window under it
//! during the final crossfade, so it is there and working when the effect ends. A window minimized before
//! Studio started has no snapshot: it scales out of its icon instead.
//!
//! Windows' own minimize/maximize animation would play on top, so it is off only while the experimental effect is enabled (SPI_SETANIMATION,
//! not written to the profile) and set back to the user's saved choice on exit and by `--restore`. If the
//! user turned Windows' animations off, nothing here runs. Opening and closing keep Windows' own animation.

use std::collections::{BTreeMap, VecDeque};
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::time::Instant;
use windows::Win32::Foundation::{COLORREF, HWND, LPARAM, LRESULT, POINT, RECT, SIZE, WPARAM};
use windows::Win32::Graphics::Dwm::*;
use windows::Win32::Graphics::Gdi::{
    BI_RGB, BITMAPINFO, BITMAPINFOHEADER, BLENDFUNCTION, BitBlt, CAPTUREBLT, CreateCompatibleDC, CreateDIBSection, DIB_RGB_COLORS, DeleteDC,
    DeleteObject, GetDC, GetMonitorInfoW, HBITMAP, HDC, HGDIOBJ, MONITOR_DEFAULTTONEAREST, MONITOR_DEFAULTTOPRIMARY, MONITORINFO, MonitorFromPoint,
    MonitorFromRect, MonitorFromWindow, ROP_CODE, ReleaseDC, SRCCOPY, SelectObject,
};
use windows::Win32::UI::WindowsAndMessaging::*;

/// x, y, width, height in screen pixels.
pub type Rect = [f64; 4];

/// The screen edge the dock sits on: the side windows pour toward.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Side { Bottom, Top, Left, Right }

/// MacShell a4144b3, MinimizeFx.qml default Magic Lamp clock.
const MS: f64 = 420.0;
/// Restoring: how long the picture fades into the real window at the end.
const FADE_MS: f64 = 180.0;

/// Cubic-bezier ease-out (0.22, 0.8, 0.28, 1): quick start, long soft landing.
pub fn ease(t: f64) -> f64 {
    let curve = |s: f64, a: f64, b: f64| 3.0 * a * s * (1.0 - s).powi(2) + 3.0 * b * s * s * (1.0 - s) + s.powi(3);
    let t = t.clamp(0.0, 1.0);
    if t == 0.0 || t == 1.0 { return t; }
    let (mut lo, mut hi) = (0.0, 1.0);
    for _ in 0..30 {
        let mid = (lo + hi) / 2.0;
        if curve(mid, 0.22, 0.28) < t { lo = mid } else { hi = mid }
    }
    curve((lo + hi) / 2.0, 0.8, 1.0)
}

fn handover_alpha(t: f64) -> u8 {
    // Remaining opacity under OutCubic.
    (255.0 * (1.0 - t.clamp(0.0, 1.0)).powi(3)).round() as u8
}

fn smooth(a: f64, b: f64, x: f64) -> f64 {
    let t = ((x - a) / (b - a)).clamp(0.0, 1.0);
    t * t * (3.0 - 2.0 * t)
}

fn mix(a: f64, b: f64, t: f64) -> f64 {
    a + (b - a) * t
}

/// Turns `r` so the dock is below it (`Side::Bottom`); `from_canon` turns it back.
fn to_canon(r: Rect, side: Side) -> Rect {
    match side {
        Side::Bottom => r,
        Side::Top => [r[0], -(r[1] + r[3]), r[2], r[3]],
        Side::Right => [r[1], r[0], r[3], r[2]],
        Side::Left => [r[1], -(r[0] + r[2]), r[3], r[2]],
    }
}

fn from_canon(r: Rect, side: Side) -> Rect {
    match side {
        Side::Bottom => r,
        Side::Top => [r[0], -(r[1] + r[3]), r[2], r[3]],
        Side::Right => [r[1], r[0], r[3], r[2]],
        Side::Left => [-(r[1] + r[3]), r[0], r[3], r[2]],
    }
}

/// Where pixel (x, y) of a w×h area lands once the area is turned like `to_canon`.
fn turn(side: Side, w: usize, h: usize, x: usize, y: usize) -> (usize, usize) {
    match side {
        Side::Bottom => (x, y),
        Side::Top => (x, h - 1 - y),
        Side::Right => (y, x),
        Side::Left => (y, w - 1 - x),
    }
}

/// A picture: premultiplied BGRA pixels (0xAARRGGBB, as in a 32-bit DIB), rows top to bottom.
#[derive(Clone, Debug, PartialEq)]
pub struct Image { pub w: usize, pub h: usize, pub px: Vec<u32> }

fn channels(p: u32) -> [f32; 4] {
    [(p & 255) as f32, (p >> 8 & 255) as f32, (p >> 16 & 255) as f32, (p >> 24) as f32]
}

fn pack(c: [f32; 4]) -> u32 {
    let b = |v: f32| (v.round().clamp(0.0, 255.0)) as u32;
    b(c[0]) | b(c[1]) << 8 | b(c[2]) << 16 | b(c[3]) << 24
}

/// Clears a window picture's rounded corners (radius `r` pixels), with soft edges.
pub fn round_corners(img: &mut Image, r: f64) {
    let n = (r.ceil().max(0.0) as usize).min(img.w / 2).min(img.h / 2);
    for y in 0..n {
        for x in 0..n {
            // How far the pixel's centre is from the corner circle's centre, inside the corner square.
            let (dx, dy) = ((r - x as f64 - 0.5).max(0.0), (r - y as f64 - 0.5).max(0.0));
            let cover = (r - dx.hypot(dy) + 0.5).clamp(0.0, 1.0) as f32;
            if cover >= 1.0 {
                continue;
            }
            for (cx, cy) in [(x, y), (img.w - 1 - x, y), (x, img.h - 1 - y), (img.w - 1 - x, img.h - 1 - y)] {
                let p = &mut img.px[cy * img.w + cx];
                *p = pack(channels(*p).map(|c| c * cover));
            }
        }
    }
}

/// The genie for one snapshot: everything that does not change between frames.
pub struct Warp {
    side: Side,
    /// The window and the icon, turned so the dock is below.
    win: Rect,
    icon: Rect,
    /// The turned picture's size, and its rows as running sums of each channel (w + 1 per row), so any span of a
    /// row averages in two lookups: narrowed rows stay smooth instead of shimmering.
    w: usize,
    h: usize,
    sums: Vec<[f32; 4]>,
    /// Turned area every frame fits in: x, y, width, height.
    canvas: [i64; 4],
    shadow: Option<f64>,
    opening_edge: Option<EdgeBlend>,
    profile: Option<ShadowProfile>,
}

// A short-lived feathered edge for the compositor handoff. Only the
// narrow exterior band is retained, never in the saved restore image.
#[derive(Debug)]
struct EdgeBlend {
    runs: Vec<(i64, i64, Vec<(u32, u32)>)>,
}

fn edge_rect(win: Rect, scale: f64) -> RECT {
    let pad = (40. * scale).ceil() as i32;
    let r = to_rect(win);
    RECT { left: r.left-pad, top: r.top-pad, right: r.right+pad, bottom: r.bottom+pad }
}

fn blend_pixel(a: u32, b: u32, t: u32) -> u32 {
    let lanes = |x: u32, y: u32| {
        let mask = 0x00ff00ff;
        (((x & mask) * (256-t) + (y & mask) * t + 0x00800080) >> 8) & mask
    };
    lanes(a,b) | (lanes(a>>8,b>>8)<<8)
}

// Physical-pixel opacity samples, left/top/right/bottom. No background
// colors survive calibration. Limit retention to the last few window IDs.
type ShadowProfile = [Vec<u8>; 4];
static PROFILES: Mutex<Vec<(isize,u32,u32,ShadowProfile)>> = Mutex::new(Vec::new());

fn profile_key(h: HWND) -> (isize,u32,u32) {
    (h.0 as isize, pid_of(h), GetDpiForWindowSafe(h) as u32)
}

fn remember_profile(h: HWND, profile: ShadowProfile) {
    let (id,pid,dpi) = profile_key(h);
    let mut list = lock(&PROFILES);
    list.retain(|entry| entry.0 != id);
    list.push((id,pid,dpi,profile));
    if list.len() > 12 { list.remove(0); }
}

impl EdgeBlend {
    fn measure(&self, win: Rect, room: RECT, bg: &Image) -> Option<ShadowProfile> {
        let r = to_rect(win);
        let depth = (r.left - room.left) as usize;
        let mut bins: [Vec<Vec<u8>>;4] = std::array::from_fn(|_| vec![Vec::new();depth]);
        let mx = (r.right-r.left)/5;
        let my = (r.bottom-r.top)/5;
        for (start, y, run) in &self.runs {
            let y = *y as i32;
            let row = (y-room.top) as usize * bg.w;
            let stride = if (r.top..r.bottom).contains(&y) { 1 } else { (run.len()/80).max(1) };
            for i in (0..run.len()).step_by(stride) {
                let x = *start as i32 + i as i32;
                let (side,d) = if (r.top+my..r.bottom-my).contains(&y) {
                    if x<r.left { (0,r.left-1-x) } else { (2,x-r.right) }
                } else if (r.left+mx..r.right-mx).contains(&x) {
                    if y<r.top { (1,r.top-1-y) } else { (3,y-r.bottom) }
                } else { continue };
                let Some(bin) = bins[side].get_mut(d as usize) else { continue };
                let dark = run[i].0;
                let light = bg.px[row+(x-room.left) as usize];
                let sum = |p:u32| (p&255)+((p>>8)&255)+((p>>16)&255);
                let b = sum(light);
                if dark>>24 == 0 || b<90 || sum(dark)>b+6 { continue; }
                let a = (b.saturating_sub(sum(dark))*255+b/2)/b;
                // Reject changed content: a black shadow attenuates all channels equally.
                if a<=125 && [0,8,16].iter().all(|n| {
                    let predicted = (((light>>n)&255)*(255-a)+127)/255;
                    predicted.abs_diff((dark>>n)&255)<=5
                }) { bin.push(a as u8); }
            }
        }
        let profile = bins.map(|bins| {
            let mut curve = Vec::new();
            for mut samples in bins {
                if samples.len()<8 { break; }
                let mid = samples.len()/2;
                let a = *samples.select_nth_unstable(mid).1;
                // Discard incoherent samples from video, moving windows or occlusion.
                if samples.iter().filter(|v| v.abs_diff(a)<=5).count()*2 < samples.len() { break; }
                curve.push(a.min(curve.last().copied().unwrap_or(255)));
            }
            if curve.len()<8 { return Vec::new(); }
            let n = curve.len();
            for (i,a) in curve.iter_mut().rev().take(6.min(n)).enumerate() {
                *a = (*a as usize * i / 6) as u8;
            }
            curve
        });
        (profile.iter().filter(|c| !c.is_empty()).count()>=2).then_some(profile)
    }

    fn new([x,y,w,_]: [i64;4], win: Rect, scale: f64, pixels: &mut [u32]) -> Self {
        let [l,t,width,height] = win;
        let mut runs = Vec::new();
        for (j,row) in pixels.chunks_mut(w as usize).enumerate() {
            let py = (y+j as i64) as f64 + 0.5;
            let dy = (t-py).max(py-t-height).max(0.) / scale;
            let ranges = if dy > 0. {
                [0..w as usize, 0..0]
            } else {
                [0..(l-x as f64) as usize, (l+width-x as f64) as usize..w as usize]
            };
            for range in ranges {
                if range.is_empty() { continue; }
                let mut run = Vec::with_capacity(range.len());
                for i in range.clone() {
                    let px = (x+i as i64) as f64 + 0.5;
                    let dx = (l-px).max(px-l-width).max(0.) / scale;
                    let weight = ((1.-smooth(10.,39.,dx.hypot(dy)))*256.).round() as u32;
                    let color = row[i];
                    row[i] = blend_pixel(0, color, weight);
                    run.push((color,weight));
                }
                runs.push((x+range.start as i64,y+j as i64,run));
            }
        }
        Self { runs }
    }

    fn apply(&self, [x,y,w,h]: [i64;4], out: &mut [u32], amount: f64) {
        let factor = (amount.clamp(0.,1.) * 256.).round() as u32;
        if factor == 0 { return; }
        for (left,top,run) in &self.runs {
            if *top < y || *top >= y+h || *left < x || *left + run.len() as i64 > x+w { continue; }
            let start = ((top-y)*w+left-x) as usize;
            for (p,&(color,weight)) in out[start..start+run.len()].iter_mut().zip(run) {
                if *p >> 24 != 255 && weight != 0 {
                    *p = blend_pixel(*p, color, (weight*factor+128)>>8);
                }
            }
        }
    }
}

impl Warp {
    /// `img` is the window's picture, shown at `win`'s position.
    pub fn new(img: &Image, win: Rect, icon: Rect, side: Side) -> Warp {
        let (win, icon) = (to_canon([win[0], win[1], img.w as f64, img.h as f64], side), to_canon(icon, side));
        let (w, h) = (win[2] as usize, win[3] as usize);
        let mut rotated;
        let turned = if side == Side::Bottom {
            img.px.as_slice()
        } else {
            rotated = vec![0u32; w * h];
            for y in 0..img.h {
                for x in 0..img.w {
                    let (tx, ty) = turn(side, img.w, img.h, x, y);
                    rotated[ty * w + tx] = img.px[y * img.w + x];
                }
            }
            rotated.as_slice()
        };
        let mut sums = Vec::with_capacity((w + 1) * h);
        for row in turned.chunks(w.max(1)) {
            let mut acc = [0f32; 4];
            sums.push(acc);
            for &p in row {
                let c = channels(p);
                acc = std::array::from_fn(|k| acc[k] + c[k]);
                sums.push(acc);
            }
        }
        let x0 = win[0].min(icon[0]).floor() as i64;
        let x1 = (win[0] + win[2]).max(icon[0] + icon[2]).ceil() as i64;
        let y0 = win[1].min(icon[1]).floor() as i64;
        let y1 = (win[1] + win[3]).max(icon[1] + icon[3]).ceil() as i64;
        Warp { side, win, icon, w, h, sums, canvas: [x0, y0, x1 - x0, y1 - y0], shadow: None, opening_edge: None, profile: None }
    }

    /// The screen area frames cover: x, y, width, height.
    pub fn area(&self) -> [i64; 4] {
        let c = from_canon(self.canvas.map(|v| v as f64), self.side);
        c.map(|v| v.round() as i64)
    }

    /// Pad the canvas for a soft shadow. No pixels outside the window are cached.
    pub fn with_shadow(mut self, scale: f64) -> Warp {
        let pad = (44.0 * scale).ceil() as i64;
        let [x,y,w,h] = self.canvas;
        self.canvas = [x-pad, y-pad, w+2*pad, h+2*pad];
        self.shadow = Some(scale);
        self
    }

    fn use_native_profile(&mut self, h: HWND) {
        let key = profile_key(h);
        let list = lock(&PROFILES);
        if let Some((_,_,_,p)) = list.iter().find(|e| (e.0,e.1,e.2)==key) {
            let order = match self.side {
                Side::Bottom => [0,1,2,3], Side::Top => [0,3,2,1],
                Side::Right => [1,0,3,2], Side::Left => [1,2,3,0],
            };
            self.profile = Some(order.map(|i| p[i].clone()));
        }
    }

    /// The shadow follows the same left/right bounds as the warped scanline.
    /// Composite black behind the existing premultiplied pixel by adding alpha only.
    fn shade_row(&self, out: &mut [u32], bounds: Rect, y: f64, amount: f64) {
        let Some(scale) = self.shadow else { return };
        let [left, top, right, bottom] = bounds;
        let (dx, dy) = match self.side {
            Side::Bottom => (0., 6.), Side::Top => (0., -6.),
            Side::Left | Side::Right => (6., 0.),
        };
        let radius = 8.0_f64.min((right-left) / (2.*scale)).min((bottom-top) / (2.*scale));
        let physical_y = y;
        let y = y - dy * scale;
        let qy = (top - y).max(y - bottom) / scale + radius;
        if qy > 36. + radius { return; }
        let x0 = self.canvas[0] as f64;
        let from = (left - x0 - 43.*scale).max(0.) as usize;
        let to = ((right - x0 + 43.*scale).ceil() as usize).min(out.len());
        for (i,pixel) in out.iter_mut().enumerate().take(to).skip(from) {
            let alpha = *pixel >> 24;
            if alpha == 255 { continue; }
            let physical_x = x0 + i as f64 + 0.5;
            if let Some(profile) = &self.profile {
                let hx = (left-physical_x).max(physical_x-right);
                let hy = (top-physical_y).max(physical_y-bottom);
                let side_x = if physical_x < (left+right)*0.5 {0} else {2};
                let side_y = if physical_y < (top+bottom)*0.5 {1} else {3};
                let rx = (hx + radius*scale).max(0.);
                let ry = (hy + radius*scale).max(0.);
                let distance = ((rx*rx + ry*ry).sqrt() - radius*scale - 0.5).max(0.);
                let sample = |side:usize| {
                    let curve = &profile[side];
                    let j = distance as usize;
                    mix(curve.get(j).copied().unwrap_or(0) as f64,
                        curve.get(j+1).copied().unwrap_or(0) as f64, distance.fract())
                };
                if (rx == 0. || !profile[side_x].is_empty()) && (ry == 0. || !profile[side_y].is_empty()) {
                    let a = mix(sample(side_x),sample(side_y),ry/(rx+ry).max(0.001));
                    *pixel += (((255-alpha) as f64 * amount * a / 255.).round() as u32) << 24;
                    continue;
                }
            }
            let x = physical_x - dx*scale;
            let qx = (left-x).max(x-right)/scale + radius;
            let dist = (qx.max(0.).powi(2) + qy.max(0.).powi(2)).sqrt() + qx.max(qy).min(0.) - radius;
            let soft = 1. - smooth(-33., 33., dist);
            let near = 1. - smooth(-6., 6., dist + dy.abs()*0.5);
            let a = ((255-alpha) as f64 * amount * (0.25*soft + 0.065*near)).round() as u32;
            *pixel += a << 24;
        }
    }

    pub fn frame(&self, p: f64, opacity: f64, shade: f64, out: &mut Vec<u32>) {
        let (cw, ch) = (self.canvas[2] as usize, self.canvas[3] as usize);
        let mut buf = if self.side == Side::Bottom { std::mem::take(out) } else { Vec::new() };
        buf.resize(cw * ch, 0);
        // Rows are independent: split them over the cores (a maximized window is about two million pixels).
        let threads = std::thread::available_parallelism().map_or(4, |n| n.get()).min(8);
        let per = ch.div_ceil(threads).max(1);
        std::thread::scope(|s| {
            for (k, chunk) in buf.chunks_mut(per * cw.max(1)).enumerate() {
                s.spawn(move || {
                    for (j, row) in chunk.chunks_mut(cw.max(1)).enumerate() {
                        row.fill(0);
                        self.row(p, opacity, shade * opacity, k * per + j, row);
                    }
                });
            }
        });
        if self.side == Side::Bottom {
            *out = buf;
            return;
        }
        let [_, _, w, h] = self.area().map(|v| v as usize);
        out.clear();
        out.resize(w * h, 0);
        for y in 0..h {
            for x in 0..w {
                let (tx, ty) = turn(self.side, w, h, x, y);
                out[y * w + x] = buf[ty * cw + tx];
            }
        }
    }

    /// Running sum of `row`'s channels up to `x` (0..=w, fractional).
    fn sum(&self, row: usize, x: f64) -> [f32; 4] {
        let i = (x.floor() as usize).min(self.w - 1);
        let (a, b) = (self.sums[row * (self.w + 1) + i], self.sums[row * (self.w + 1) + i + 1]);
        let f = (x - i as f64) as f32;
        std::array::from_fn(|k| a[k] + (b[k] - a[k]) * f)
    }

    /// One turned row of the canvas (`r` from its top).
    fn row(&self, p: f64, opacity: f64, shade: f64, r: usize, out: &mut [u32]) {
        if self.w == 0 || self.h == 0 {
            return;
        }
        let (w, i) = (self.win, self.icon);
        let end = i[1] + i[3];
        let pinch = smooth(0.0, 0.45, p);
        // MacShell moves each source row toward the corresponding icon row.
        // Our rasterizer runs in the opposite direction, from screen to texture.
        let fall = smooth(0.25, 1.0, p);
        let travel = |u: f64| smooth(0.0, 1.0, fall * 1.35 - (1.0 - u) * 0.35);
        let project = |u: f64| mix(w[1] + w[3] * u, i[1] + i[3] * u, travel(u));
        let (top, bottom) = (project(0.), project(1.));
        let y = (self.canvas[1] + r as i64) as f64;
        let cover_y = bottom.min(y + 1.0) - top.max(y);
        let shadow = self.shadow.filter(|_| shade > 0.);
        if cover_y <= 0.0 && !shadow.is_some_and(|s| cover_y > -43.*s) { return; }
        let yc = (y + 0.5).clamp(top, bottom);
        let u = if fall == 0.0 {
            (yc - top) / w[3]
        } else {
            // Invert the smooth vertical mapping once per scanline.
            let (mut low, mut high) = (0., 1.);
            for _ in 0..22 {
                let mid = (low + high) * 0.5;
                if project(mid) < yc { low = mid; } else { high = mid; }
            }
            (low + high) * 0.5
        };
        let s = (u * self.h as f64 - 0.5).clamp(0.0, (self.h - 1) as f64);
        let (r0, t) = (s.floor() as usize, (s - s.floor()) as f32);
        let r1 = (r0 + 1).min(self.h - 1);
        // How far down the funnel the row sits: 0 level with the window's far edge, 1 at the icon.
        let f = (smooth(w[1], end.max(w[1] + 1.), yc) * pinch + travel(u)).min(1.);
        let (left, right) = (mix(w[0], i[0], f), mix(w[0] + w[2], i[0] + i[2], f));
        let bounds = [left, top, right, bottom];
        if cover_y <= 0.0 {
            self.shade_row(out, bounds, y + 0.5, shade);
            return;
        }
        let per = self.w as f64 / (right - left);
        let x0 = self.canvas[0];
        let from = ((left.floor() as i64 - x0).max(0)) as usize;
        let to = ((right.ceil() as i64 - x0).max(0) as usize).min(out.len());
        // Adjacent pixel footprints share a boundary. Reuse its integrated
        // channels instead of re-sampling two source rows at the same x.
        let start = ((x0 + from as i64) as f64 - left).max(0.0) * per;
        let (mut a0, mut a1) = (self.sum(r0, start), self.sum(r1, start));
        let k = (cover_y * opacity / per) as f32;
        for (cx, px) in out.iter_mut().enumerate().take(to).skip(from) {
            let x = (x0 + cx as i64) as f64;
            let (a, b) = (x.max(left), (x + 1.0).min(right));
            if b <= a {
                continue;
            }
            // The average of the picture under this pixel's covered part.
            let v = ((b - left) * per).min(self.w as f64);
            let b0 = self.sum(r0, v);
            let b1 = if t == 0.0 { b0 } else { self.sum(r1, v) };
            *px = pack(std::array::from_fn(|c| ((b0[c] - a0[c]) * (1.0 - t) + (b1[c] - a1[c]) * t) * k));
            (a0, a1) = (b0, b1);
        }
        if shadow.is_some() { self.shade_row(out, bounds, y + 0.5, shade); }
    }
}

/// The edge of `monitor` nearest the icon's centre.
pub fn side_of(icon: Rect, monitor: Rect) -> Side {
    let (cx, cy) = (icon[0] + icon[2] / 2.0, icon[1] + icon[3] / 2.0);
    let gaps = [
        (monitor[1] + monitor[3] - cy, Side::Bottom),
        (cy - monitor[1], Side::Top),
        (cx - monitor[0], Side::Left),
        (monitor[0] + monitor[2] - cx, Side::Right),
    ];
    gaps.iter().copied().fold((f64::MAX, Side::Bottom), |best, g| if g.0 < best.0 { g } else { best }).1
}

/// Where a window was visible on screen, at the size of DWM's picture of it (the visible window): centred on
/// the work area it was maximized in, else inside its restored rect, whose invisible resize border is the
/// same on the left and right, none on top, and the rest at the bottom.
pub fn shown_rect(normal: Rect, size: (f64, f64), maximized: bool, work: Rect) -> Rect {
    if maximized {
        [work[0] + (work[2] - size.0) / 2.0, work[1] + (work[3] - size.1) / 2.0, size.0, size.1]
    } else {
        [normal[0] + ((normal[2] - size.0) / 2.0).max(0.0), normal[1], size.0, size.1]
    }
}

/// `win` shrunk to fit inside `icon`, centred, keeping its shape (the fallback effect's end).
fn fit(win: Rect, icon: Rect) -> Rect {
    let k = (icon[2] / win[2]).min(icon[3] / win[3]);
    let (w, h) = (win[2] * k, win[3] * k);
    [icon[0] + (icon[2] - w) / 2.0, icon[1] + (icon[3] - h) / 2.0, w, h]
}

// ---- Runtime ----

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

fn rectf(r: RECT) -> Rect {
    [r.left as f64, r.top as f64, (r.right - r.left) as f64, (r.bottom - r.top) as f64]
}

fn monitor_rect(m: windows::Win32::Graphics::Gdi::HMONITOR, work: bool) -> Option<RECT> {
    let mut info = MONITORINFO { cbSize: size_of::<MONITORINFO>() as u32, ..Default::default() };
    unsafe { GetMonitorInfoW(m, &mut info) }.as_bool().then_some(if work { info.rcWork } else { info.rcMonitor })
}

fn pid_of(h: HWND) -> u32 {
    let mut pid = 0;
    unsafe { GetWindowThreadProcessId(h, Some(&mut pid)) };
    pid
}

/// Each dock's window and its running-app icons at rest, in screen pixels: (window, its process, icon), by bar.
static ICONS: Mutex<BTreeMap<String, (isize, Vec<(isize, u32, Rect)>)>> = Mutex::new(BTreeMap::new());

/// A dock reports where its running apps' icons rest (`rect` in the page's CSS pixels).
#[tauri::command]
pub fn dock_icons(window: tauri::WebviewWindow, icons: Vec<(isize, Rect)>) {
    let (Ok(at), Ok(scale), Ok(bar)) = (window.inner_position(), window.scale_factor(), window.hwnd()) else { return };
    let list = icons.into_iter()
        .map(|(h, r)| (h, pid_of(HWND(h as _)), [at.x as f64 + r[0] * scale, at.y as f64 + r[1] * scale, r[2] * scale, r[3] * scale]))
        .collect();
    lock(&ICONS).insert(window.label().into(), (bar.0 as isize, list));
}

/// The dock icon a window goes into: its own, else its app's, preferring the dock on the window's screen.
fn target(h: HWND) -> Option<Rect> {
    let pid = pid_of(h);
    let icons = lock(&ICONS);
    // Only docks on screen: a hidden or minimized dock has nothing to pour into.
    let seen = |bar: isize| unsafe { IsWindowVisible(HWND(bar as _)).as_bool() && !IsIconic(HWND(bar as _)).as_bool() };
    let all: Vec<&(isize, u32, Rect)> = icons.values().filter(|d| seen(d.0)).flat_map(|d| &d.1).collect();
    let mut pool: Vec<Rect> = all.iter().filter(|i| i.0 == h.0 as isize).map(|i| i.2).collect();
    if pool.is_empty() && pid != 0 {
        pool = all.iter().filter(|i| i.1 == pid).map(|i| i.2).collect();
    }
    let screen = monitor_rect(unsafe { MonitorFromWindow(h, MONITOR_DEFAULTTONEAREST) }, false).map(rectf);
    let on = |r: &Rect, s: Rect| { let (x, y) = (r[0] + r[2] / 2.0, r[1] + r[3] / 2.0); x >= s[0] && x < s[0] + s[2] && y >= s[1] && y < s[1] + s[3] };
    screen.and_then(|s| pool.iter().copied().find(|r| on(r, s))).or(pool.first().copied())
}

/// Where the (minimized) window `h` was shown, at DWM's picture size, and whether it was maximized.
fn shown(h: HWND, size: (f64, f64)) -> Option<(Rect, bool)> {
    let mut wp = WINDOWPLACEMENT { length: size_of::<WINDOWPLACEMENT>() as u32, ..Default::default() };
    unsafe { GetWindowPlacement(h, &mut wp) }.ok()?;
    let primary = monitor_rect(unsafe { MonitorFromPoint(Default::default(), MONITOR_DEFAULTTOPRIMARY) }, true)?;
    // rcNormalPosition is in workspace coordinates: the primary screen's work area starts at 0,0.
    let n = wp.rcNormalPosition;
    let normal = RECT { left: n.left + primary.left, top: n.top + primary.top, right: n.right + primary.left, bottom: n.bottom + primary.top };
    let maximized = if unsafe { IsIconic(h) }.as_bool() { wp.flags.0 & WPF_RESTORETOMAXIMIZED.0 != 0 } else { unsafe { IsZoomed(h) }.as_bool() };
    let work = monitor_rect(unsafe { MonitorFromRect(&normal, MONITOR_DEFAULTTONEAREST) }, true)?;
    Some((shown_rect(rectf(normal), size, maximized, rectf(work)), maximized))
}

struct Job {
    hwnd: isize,
    icon: Rect,
    /// Restoring: the effect plays backwards and `then` shows the window under its last frames.
    back: bool,
    /// Studio is about to minimize the window: copy it off the screen first (`prepare`), then `then` minimizes.
    early: bool,
    then: Option<Box<dyn FnOnce() + Send>>,
}

/// Whether the effect runs: the user's Windows animations are on and the overlay exists.
static ENABLED: AtomicBool = AtomicBool::new(false);
static THREAD: AtomicU32 = AtomicU32::new(0);
static JOBS: Mutex<VecDeque<Job>> = Mutex::new(VecDeque::new());
const WM_CLEAR: u32 = WM_APP + 4;
const WM_JOB: u32 = WM_APP + 1;
/// The left mouse button went down / up (the point packed into lParam), from the mouse hook thread.
const WM_PRESS: u32 = WM_APP + 2;
const WM_RELEASE: u32 = WM_APP + 3;
/// After a release, how long a prepared copy waits for the minimize before it is dropped.
const WAIT_MS: u32 = 250;
/// The last few minimized windows' snapshots, for restoring them: (window, picture, where it was), newest last.
/// Each: the window, its picture, where it was shown, its shadow scale (none when maximized).
static SNAPS: Mutex<Vec<(isize, Image, Rect, Option<f64>)>> = Mutex::new(Vec::new());
const KEEP: usize = 4;

// Release the queue lock before rendering or calling a window action, so
// the foreground-event thread never waits for a complete animation.
fn next_job() -> Option<Job> {
    lock(&JOBS).pop_front()
}

fn send(job: Job) {
    let thread = THREAD.load(Ordering::SeqCst);
    lock(&JOBS).push_back(job);
    if thread == 0 || unsafe { PostThreadMessageW(thread, WM_JOB, WPARAM(0), LPARAM(0)) }.is_err() {
        // No effect thread: nothing animates, the window still goes.
        while let Some(job) = next_job() {
            if let Some(then) = job.then { then() }
        }
    }
}

/// A window started minimizing (window_events' EVENT_SYSTEM_MINIMIZESTART hook).
pub fn minimized(hwnd: HWND) {
    if !ENABLED.load(Ordering::SeqCst) || !crate::topbar::app_window(hwnd) {
        return;
    }
    if let Some(icon) = target(hwnd) {
        send(Job { hwnd: hwnd.0 as isize, icon, back: false, early: false, then: None });
    }
}

/// Minimizes a window for Studio (the dock, the menu bar): copied off the screen first, so the effect starts
/// from exactly what was shown, Mica title bar included.
pub fn minimize(hwnd: isize) {
    let go = move || {
        let _ = unsafe { windows::Win32::UI::WindowsAndMessaging::ShowWindowAsync(HWND(hwnd as _), SW_MINIMIZE) };
    };
    if ENABLED.load(Ordering::SeqCst) {
        send(Job { hwnd, icon: [0.0; 4], back: false, early: true, then: Some(Box::new(go)) });
    } else {
        go();
    }
}

/// Restores a minimized window from the dock: out of its icon, with `then` showing it under the final frame.
/// Without an icon or with the effect off, `then` runs at once.
pub fn restore(hwnd: isize, then: impl FnOnce() + Send + 'static) {
    if !ENABLED.load(Ordering::SeqCst) { return then(); }
    let h = HWND(hwnd as _);
    match target(h) {
        Some(icon) if ENABLED.load(Ordering::SeqCst) && unsafe { IsIconic(h) }.as_bool() =>
            send(Job { hwnd, icon, back: true, early: false, then: Some(Box::new(then)) }),
        _ => then(),
    }
}

/// The user's own choice for Windows' minimize/maximize animation (Settings > Accessibility > Visual effects,
/// saved in the profile); our change is never saved there.
fn saved_min_animate() -> bool {
    use windows::Win32::System::Registry::{HKEY_CURRENT_USER, RRF_RT_REG_SZ, RegGetValueW};
    let mut buf = [0u16; 8];
    let mut size = (buf.len() * 2) as u32;
    let r = unsafe {
        RegGetValueW(HKEY_CURRENT_USER, windows::core::w!(r"Control Panel\Desktop\WindowMetrics"), windows::core::w!("MinAnimate"),
            RRF_RT_REG_SZ, None, Some(buf.as_mut_ptr().cast()), Some(&mut size))
    };
    // Missing means Windows' default: on.
    r.is_err() || buf[0] != u16::from(b'0')
}

fn set_windows_min_animation(on: bool) -> bool {
    let mut ai = ANIMATIONINFO { cbSize: size_of::<ANIMATIONINFO>() as u32, iMinAnimate: on as i32 };
    unsafe { SystemParametersInfoW(SPI_SETANIMATION, ai.cbSize, Some((&mut ai as *mut ANIMATIONINFO).cast()), SPIF_SENDCHANGE) }.is_ok()
}

// The live SPI override survives process termination. Leave a receipt before
// changing it so recovery never guesses from a mismatch with the registry.
fn override_path() -> std::path::PathBuf {
    crate::settings::path().with_file_name("genie-animation.override")
}

fn restore_override(path: &std::path::Path, restore: impl FnOnce() -> bool) {
    if path.is_file() && restore() {
        let _ = std::fs::remove_file(path);
    }
}

pub fn recover_override() {
    restore_override(&override_path(), || set_windows_min_animation(saved_min_animate()));
}

#[test]
fn interrupted_genie_override_is_restored_once_and_retried_on_failure() {
    let path = std::env::temp_dir().join(format!("studio-genie-{}.test", std::process::id()));
    std::fs::write(&path, b"").unwrap();
    restore_override(&path, || false);
    assert!(path.exists());
    restore_override(&path, || true);
    assert!(!path.exists());
    restore_override(&path, || panic!("no Studio override to restore"));
}

/// Puts Windows' minimize/maximize animation back to the user's saved choice (on exit and `--restore`).
pub fn restore_windows_animation() {
    if set_windows_min_animation(saved_min_animate()) {
        let _ = std::fs::remove_file(override_path());
    }
}

fn animations_on() -> bool {
    let mut on = windows::core::BOOL(1);
    let _ = unsafe { SystemParametersInfoW(SPI_GETCLIENTAREAANIMATION, 0, Some((&mut on as *mut windows::core::BOOL).cast()), SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS(0)) };
    let mut ai = ANIMATIONINFO { cbSize: size_of::<ANIMATIONINFO>() as u32, ..Default::default() };
    let live = unsafe { SystemParametersInfoW(SPI_GETANIMATION, ai.cbSize, Some((&mut ai as *mut ANIMATIONINFO).cast()), SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS(0)) };
    on.as_bool() && live.is_ok() && ai.iMinAnimate != 0 && saved_min_animate()
}

unsafe extern "system" fn overlay_proc(h: HWND, m: u32, w: WPARAM, l: LPARAM) -> LRESULT {
    unsafe { DefWindowProcW(h, m, w, l) }
}

/// A topmost, click-through, never-activated window, hidden between effects. `thumbs`: the overlay the DWM
/// pictures are drawn on (no surface of its own, so fully clear); otherwise the layer the genie is drawn into.
fn surface(thumbs: bool) -> Option<HWND> {
    use windows::Win32::System::LibraryLoader::GetModuleHandleW;
    unsafe {
        let instance = GetModuleHandleW(None).ok()?;
        let class = windows::core::w!("TaskbarStudioWindowFx");
        let wc = WNDCLASSW { lpfnWndProc: Some(overlay_proc), hInstance: instance.into(), lpszClassName: class, ..Default::default() };
        RegisterClassW(&wc);
        let mut ex = WS_EX_TOPMOST | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE | WS_EX_TRANSPARENT | WS_EX_LAYERED;
        if thumbs {
            ex |= WS_EX_NOREDIRECTIONBITMAP;
        }
        let h = CreateWindowExW(ex, class, windows::core::w!(""), WS_POPUP, 0, 0, 1, 1, None, None, Some(instance.into()), None).ok()?;
        // Studio supplies every frame. A second DWM show/hide transition
        // on either overlay can expose the desktop during a handoff.
        let disable = 1i32;
        let _ = DwmSetWindowAttribute(h, DWMWA_TRANSITIONS_FORCEDISABLED, (&disable as *const i32).cast(), 4);
        if thumbs {
            let _ = SetLayeredWindowAttributes(h, Default::default(), 255, LWA_ALPHA);
        }
        Some(h)
    }
}

// No worker, hook or Windows preference change on a normal launch. After
// first use the renderer sleeps on GetMessage between opt-in sessions.
pub fn set_enabled(on: bool) {
    static MOUSE: Mutex<Option<u32>> = Mutex::new(None);
    let mut mouse = lock(&MOUSE);
    if on == ENABLED.load(Ordering::SeqCst) { return; }
    if !on {
        ENABLED.store(false, Ordering::SeqCst);
        if let Some(id) = mouse.take() {
            let _ = unsafe { PostThreadMessageW(id, WM_QUIT, WPARAM(0), LPARAM(0)) };
        }
        let _ = unsafe { PostThreadMessageW(THREAD.load(Ordering::SeqCst), WM_CLEAR, WPARAM(0), LPARAM(0)) };
        restore_windows_animation();
        return;
    }
    if !animations_on() { return; }
    if THREAD.load(Ordering::SeqCst) == 0 && !start_worker() { return; }
    let Some(id) = watch_mouse() else { return };
    let path = override_path();
    let recorded = path.parent().is_some_and(|dir|
        std::fs::create_dir_all(dir).and_then(|_| std::fs::write(&path, b"")).is_ok());
    if !recorded || !set_windows_min_animation(false) {
        if recorded { let _ = std::fs::remove_file(path); }
        let _ = unsafe { PostThreadMessageW(id, WM_QUIT, WPARAM(0), LPARAM(0)) };
        return;
    }
    *mouse = Some(id);
    ENABLED.store(true, Ordering::SeqCst);
}

fn start_worker() -> bool {
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || unsafe {
        let mut msg = MSG::default();
        // Gives this thread its message queue before anyone posts to it.
        let _ = PeekMessageW(&mut msg, None, 0, 0, PM_NOREMOVE);
        let (Some(overlay), Some(layer)) = (surface(true), surface(false)) else { return };
        THREAD.store(windows::Win32::System::Threading::GetCurrentThreadId(), Ordering::SeqCst);
        let _ = tx.send(());
        // A copy of the window whose minimize button is held (or that Studio is minimizing), shown over it
        // unchanged until the minimize comes.
        let mut ready: Option<Ready> = None;
        let mut expiry = 0usize;
        while GetMessageW(&mut msg, None, 0, 0).0 > 0 {
            match msg.message {
                WM_CLEAR => {
                    drop_ready(layer, ready.take());
                    lock(&SNAPS).clear();
                    lock(&PROFILES).clear();
                    FIRST_FRAME.store(0, Ordering::Release);
                }
                WM_JOB => {
                    while let Some(mut job) = next_job() {
                        if !ENABLED.load(Ordering::SeqCst) {
                            if let Some(f) = job.then.take() { f(); }
                            continue;
                        }
                        if job.early {
                            drop_ready(layer, ready.take());
                            ready = prepare(layer, HWND(job.hwnd as _));
                            if let Some(go) = job.then.take() { go() }
                            expiry = SetTimer(None, 0, WAIT_MS * 2, None);
                        } else {
                            let r = ready.take_if(|r| r.hwnd == job.hwnd);
                            play(overlay, layer, job, r);
                        }
                    }
                }
                WM_PRESS if ENABLED.load(Ordering::SeqCst) => {
                    expiry = 0;
                    let l = msg.lParam.0;
                    let at = POINT { x: (l & 0xFFFF) as u16 as i16 as i32, y: (l >> 16 & 0xFFFF) as u16 as i16 as i32 };
                    drop_ready(layer, ready.take());
                    let h = GetAncestor(WindowFromPoint(at), GA_ROOT);
                    let mut hit = 0usize;
                    let asked = SendMessageTimeoutW(h, WM_NCHITTEST, WPARAM(0), LPARAM(l), SMTO_ABORTIFHUNG, 50, Some(&mut hit));
                    if asked.0 != 0 && hit == HTMINBUTTON as usize {
                        let press = msg.wParam.0 as u32;
                        if press == PRESS_ID.load(Ordering::Acquire) {
                            FIRST_FRAME.store(press, Ordering::Release);
                            ready = prepare(layer, h);
                            // A failed capture must also release the matching click.
                            FIRST_FRAME.store(0, Ordering::Release);
                        }
                    }
                }
                WM_RELEASE if ready.is_some() => {
                    expiry = SetTimer(None, 0, WAIT_MS, None);
                }
                WM_TIMER if msg.hwnd.is_invalid() => {
                    let _ = KillTimer(None, msg.wParam.0);
                    if msg.wParam.0 != expiry { continue; }
                    expiry = 0;
                    // No minimize came (the press slid off the button): show the real window again.
                    drop_ready(layer, ready.take());
                }
                _ => {
                    let _ = TranslateMessage(&msg);
                    DispatchMessageW(&msg);
                }
            }
        }
    });
    rx.recv().is_ok()
}

// Track only the short interval between a confirmed HTMINBUTTON press
// and composition of the first frame. Never suppress or synthesize input.
static PRESS_ID: AtomicU32 = AtomicU32::new(0);
static FIRST_FRAME: AtomicU32 = AtomicU32::new(0);

fn awaiting_frame(press: u32, pending: u32) -> bool {
    press != 0 && pending == press
}

fn watch_mouse() -> Option<u32> {
    unsafe extern "system" fn hook(code: i32, w: WPARAM, l: LPARAM) -> LRESULT {
        if code >= 0 && ENABLED.load(Ordering::SeqCst) && (w.0 == WM_LBUTTONDOWN as usize || w.0 == WM_LBUTTONUP as usize) {
            let at = unsafe { (*(l.0 as *const MSLLHOOKSTRUCT)).pt };
            let packed = (at.x as u16 as u32 | (at.y as u16 as u32) << 16) as isize;
            let msg = if w.0 == WM_LBUTTONDOWN as usize { WM_PRESS } else { WM_RELEASE };
            let id = if msg == WM_PRESS {
                PRESS_ID.fetch_add(1, Ordering::AcqRel).wrapping_add(1)
            } else {
                let id = PRESS_ID.load(Ordering::Acquire);
                // Only a release that races its own in-flight minimize capture
                // waits. Give up after one 60 Hz frame even on a stalled desktop.
                if awaiting_frame(id, FIRST_FRAME.load(Ordering::Acquire)) {
                    let start = Instant::now();
                    while start.elapsed().as_millis() < 16 && awaiting_frame(id, FIRST_FRAME.load(Ordering::Acquire)) {
                        std::thread::sleep(std::time::Duration::from_millis(1));
                    }
                }
                id
            };
            let _ = unsafe { PostThreadMessageW(THREAD.load(Ordering::SeqCst), msg, WPARAM(id as usize), LPARAM(packed)) };
        }
        unsafe { CallNextHookEx(None, code, w, l) }
    }
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || unsafe {
        use windows::Win32::System::LibraryLoader::GetModuleHandleW;
        let Ok(instance) = GetModuleHandleW(None) else { return };
        let mut msg = MSG::default();
        let _ = PeekMessageW(&mut msg, None, 0, 0, PM_NOREMOVE);
        let Ok(handle) = SetWindowsHookExW(WH_MOUSE_LL, Some(hook), Some(instance.into()), 0) else { return };
        let _ = tx.send(windows::Win32::System::Threading::GetCurrentThreadId());
        while GetMessageW(&mut msg, None, 0, 0).0 > 0 {}
        let _ = UnhookWindowsHookEx(handle);
    });
    rx.recv().ok()
}

type Dib = (HDC, HBITMAP, HGDIOBJ, *mut u32);

// Only Studio's preview is excluded, never the source app. This lets us
// measure the desktop under the preview after the real window minimizes.
// Restore capture visibility on every path including cancelled clicks.
struct PreviewExclusion(HWND);
impl PreviewExclusion {
    fn begin(layer: HWND) -> Option<Self> {
        if crate::shell::CAPTURE_VISIBLE.load(Ordering::SeqCst) { return None; }
        unsafe { SetWindowDisplayAffinity(layer, WDA_EXCLUDEFROMCAPTURE) }.ok()?;
        Some(Self(layer))
    }
}
impl Drop for PreviewExclusion {
    fn drop(&mut self) {
        let _ = unsafe { SetWindowDisplayAffinity(self.0, WDA_NONE) };
    }
}

/// A window copied off the screen just before it minimizes, already drawn over it as the effect's first frame.
struct Ready {
    exclusion: Option<PreviewExclusion>,
    hwnd: isize,
    img: Image,
    win: Rect,
    warp: Warp,
    d: Dib,
}

/// Copies the visible window `h` off the screen and puts that copy over it, unchanged, as the first frame of
/// its minimize. DWM's picture cannot hold Mica, and by the time Windows reports a minimize the window is gone.
fn prepare(layer: HWND, h: HWND) -> Option<Ready> {
    unsafe {
        if !crate::topbar::app_window(h) || IsIconic(h).as_bool() || !IsWindowVisible(h).as_bool() {
            return None;
        }
        let icon = target(h)?;
        let mut r = RECT::default();
        DwmGetWindowAttribute(h, DWMWA_EXTENDED_FRAME_BOUNDS, (&mut r as *mut RECT).cast(), size_of::<RECT>() as u32).ok()?;
        let zoomed = IsZoomed(h).as_bool();
        let scale = GetDpiForWindowSafe(h) / 96.0;
        let win = rectf(r);
        let exclusion = if !zoomed { PreviewExclusion::begin(layer) } else { None };
        let mut edge = None;
        let mut img = if zoomed {
            capture(r, Some(layer))?
        } else {
            let room = edge_rect(win, scale);
            let captured = capture_preview(room, Some(layer), Some((win, scale, &mut edge)))?;
            let (w,h) = ((r.right-r.left) as usize, (r.bottom-r.top) as usize);
            let left = (r.left-room.left) as usize;
            let px = captured.px.chunks(captured.w).skip((r.top-room.top) as usize).take(h)
                .flat_map(|row| row[left..left+w].iter().copied()).collect();
            Image { w,h,px }
        };
        if !zoomed {
            // Windows 11 rounds window corners by 8 pixels at 100%; the copy holds what is behind them.
            round_corners(&mut img, 8.0 * scale);
        }
        let mut warp = Warp::new(&img, win, icon, side_for(icon));
        warp.opening_edge = edge;
        if !zoomed { warp = warp.with_shadow(scale); warp.use_native_profile(h); }
        let [_, _, w, hh] = warp.area();
        let Some(d) = dib(w as i32, hh as i32) else {
            let _ = ShowWindow(layer, SW_HIDE);
            return None;
        };
        Some(Ready { exclusion, hwnd: h.0 as isize, img, win, warp, d })
    }
}

fn drop_ready(layer: HWND, ready: Option<Ready>) {
    if let Some(r) = ready {
        unsafe {
            let _ = ShowWindow(layer, SW_HIDE);
        }
        drop_dib(r.d);
    }
}

/// The dock side for an icon: the edge of its screen it sits nearest.
fn side_for(icon: Rect) -> Side {
    let screen = monitor_rect(unsafe { MonitorFromRect(&to_rect(icon), MONITOR_DEFAULTTONEAREST) }, false).map(rectf);
    screen.map_or(Side::Bottom, |s| side_of(icon, s))
}

/// Draws one frame of `warp` into the layer and shows it.
fn draw(layer: HWND, warp: &Warp, d: &Dib, buf: &mut Vec<u32>, p: f64, opacity: f64, shade: f64) {
    #[cfg(test)]
    FRAME_TIMES.with(|v| { if let Some(times) = v.borrow_mut().as_mut() { times.push(Instant::now()); } });
    warp.frame(p, opacity, shade, buf);
    if let Some(edge) = &warp.opening_edge {
        edge.apply(warp.area(), buf, 1. - smooth(0., 0.56, p));
    }
    present(layer, d, warp.area(), buf);
}

fn present(layer: HWND, d: &Dib, [x, y, w, h]: [i64; 4], buf: &[u32]) {
    assert_eq!(buf.len(), (w * h) as usize);
    unsafe { std::ptr::copy_nonoverlapping(buf.as_ptr(), d.3, buf.len()); }
    present_dc(layer, d, [x, y, w, h]);
}

fn present_dc(layer: HWND, d: &Dib, [x, y, w, h]: [i64; 4]) {
    let blend = BLENDFUNCTION { BlendOp: 0, BlendFlags: 0, SourceConstantAlpha: 255, AlphaFormat: 1 };
    unsafe {
        let (at, size) = (POINT { x: x as i32, y: y as i32 }, SIZE { cx: w as i32, cy: h as i32 });
        let _ = UpdateLayeredWindow(layer, None, Some(&at), Some(&size), Some(d.0), Some(&POINT::default()), COLORREF(0), Some(&blend), ULW_ALPHA);
        if !IsWindowVisible(layer).as_bool() {
            let _ = ShowWindow(layer, SW_SHOWNOACTIVATE);
        }
    }
}

fn clear_rect(px: &mut [u32], [sx, sy, sw, sh]: [i64; 4], [x, y, w, h]: [i32; 4]) {
    let left = (x as i64 - sx).max(0);
    let right = (x as i64 + w as i64 - sx).min(sw);
    if left >= right { return; }
    for j in (y as i64 - sy).max(0)..(y as i64 + h as i64 - sy).min(sh) {
        px[(j * sw + left) as usize..(j * sw + right) as usize].fill(0);
    }
}

fn clear_exclusions(px: &mut [u32], area: [i64; 4]) {
    let bars = crate::bars::all();
    let own = unsafe { windows::Win32::System::Threading::GetCurrentProcessId() };
    for h in crate::icons::z_order() {
        unsafe {
            let (mut pid, mut hidden, mut r) = (0u32, 0u32, RECT::default());
            GetWindowThreadProcessId(h, Some(&mut pid));
            if pid != own || !IsWindowVisible(h).as_bool() || GetWindowDisplayAffinity(h, &mut hidden).is_err() || hidden == 0 || GetWindowRect(h, &mut r).is_err() {
                continue;
            }
            if let Some(bar) = bars.iter().find(|b| b.hwnd == h.0 as isize) {
                // The native dock window includes a large invisible hover area.
                if let Some(pills) = lock(&crate::PILLS).get(bar.win.label()) {
                    for &pill in pills { clear_rect(px, area, pill); }
                }
            } else {
                clear_rect(px, area, [r.left, r.top, r.right - r.left, r.bottom - r.top]);
            }
        }
    }
}

/// Handles messages while an effect runs, so broadcasts to our windows never wait on it. The thread's own
/// messages (jobs, button presses, timers) are posted again, for the loop to handle once the effect is done.
fn pump() {
    let mut msg = MSG::default();
    let mut later = Vec::new();
    unsafe {
        while PeekMessageW(&mut msg, None, 0, 0, PM_REMOVE).as_bool() {
            if msg.hwnd.is_invalid() {
                later.push(msg);
            } else {
                DispatchMessageW(&msg);
            }
        }
        let me = windows::Win32::System::Threading::GetCurrentThreadId();
        for m in later {
            let _ = PostThreadMessageW(me, m.message, m.wParam, m.lParam);
        }
    }
}

type Then = Option<Box<dyn FnOnce() + Send>>;

fn keep(hwnd: isize, img: Image, win: Rect, shadow: Option<f64>) {
    let mut s = lock(&SNAPS);
    s.retain(|x| x.0 != hwnd);
    s.push((hwnd, img, win, shadow));
    if s.len() > KEEP {
        s.remove(0);
    }
}

/// `ready`: this window's copy, taken before it minimized and already up as the first frame.
fn play(overlay: HWND, layer: HWND, job: Job, ready: Option<Ready>) {
    let src = HWND(job.hwnd as _);
    let mut then = job.then;
    if let Some(mut r) = ready {
        let measure = |warp: &Warp| {
            let room = edge_rect(r.win, warp.shadow?);
            let edge = warp.opening_edge.as_ref()?;
            let _ = unsafe { DwmFlush() };
            // The minimize notification can precede the iconic state. Check
            // after composition so we never measure the original against itself.
            if !unsafe { IsIconic(src) }.as_bool() { return None; }
            edge.measure(r.win, room, &copy(room)?)
        };
        let mut calibrated = false;
        if r.exclusion.is_some() {
            if let Some(profile) = measure(&r.warp) {
                remember_profile(src, profile);
                r.warp.use_native_profile(src);
                calibrated = true;
            }
        }
        drop(r.exclusion.take());
        run(layer, &r.warp, &r.d, None, &mut then, None);
        drop_dib(r.d);
        if !calibrated {
            if let Some(profile) = measure(&r.warp) {
                remember_profile(src, profile);
            }
        }
        keep(job.hwnd, r.img, r.win, r.warp.shadow);
    } else if unsafe { IsWindow(Some(src)) }.as_bool() {
        let side = side_for(job.icon);
        if job.back {
            let snap = { let mut s = lock(&SNAPS); s.iter().position(|x| x.0 == job.hwnd).map(|i| s.remove(i)) };
            match snap {
                Some((_, img, win, shadow)) => genie(layer, &img, win, shadow, job.icon, side, Some(src), &mut then, None),
                None => scale(overlay, src, job.icon, true, &mut then),
            }
        } else if let Some((img, win, thumb, shadow)) = grab(overlay, src) {
            genie(layer, &img, win, shadow, job.icon, side, None, &mut then, Some((overlay, thumb)));
            keep(job.hwnd, img, win, shadow);
        } else {
            scale(overlay, src, job.icon, false, &mut then);
        }
    }
    if let Some(then) = then { then() }
}

fn to_rect(r: Rect) -> RECT {
    RECT { left: r[0].round() as i32, top: r[1].round() as i32, right: (r[0] + r[2]).round() as i32, bottom: (r[1] + r[3]).round() as i32 }
}

/// Spreads the thumbnail overlay over every screen; returns the virtual screen's top-left.
fn cover(overlay: HWND) -> (i32, i32) {
    unsafe {
        let (vx, vy) = (GetSystemMetrics(SM_XVIRTUALSCREEN), GetSystemMetrics(SM_YVIRTUALSCREEN));
        let _ = SetWindowPos(overlay, Some(HWND_TOPMOST), vx, vy, GetSystemMetrics(SM_CXVIRTUALSCREEN), GetSystemMetrics(SM_CYVIRTUALSCREEN), SWP_NOACTIVATE);
        (vx, vy)
    }
}

fn hide_thumb(overlay: HWND, thumb: isize) {
    unsafe {
        let _ = ShowWindow(overlay, SW_HIDE);
        let _ = DwmUnregisterThumbnail(thumb);
    }
}

/// A 32-bit top-down DIB selected into its own memory DC: (dc, bitmap, the dc's old bitmap, pixels).
fn dib(w: i32, h: i32) -> Option<(HDC, HBITMAP, HGDIOBJ, *mut u32)> {
    unsafe {
        let bi = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER { biSize: size_of::<BITMAPINFOHEADER>() as u32, biWidth: w, biHeight: -h, biPlanes: 1, biBitCount: 32, biCompression: BI_RGB.0, ..Default::default() },
            ..Default::default()
        };
        let dc = CreateCompatibleDC(None);
        let mut bits = std::ptr::null_mut();
        let Ok(bmp) = CreateDIBSection(Some(dc), &bi, DIB_RGB_COLORS, &mut bits, None, 0) else {
            let _ = DeleteDC(dc);
            return None;
        };
        let old = SelectObject(dc, bmp.into());
        Some((dc, bmp, old, bits.cast()))
    }
}

fn drop_dib(d: (HDC, HBITMAP, HGDIOBJ, *mut u32)) {
    unsafe {
        SelectObject(d.0, d.2);
        let _ = DeleteObject(d.1.into());
        let _ = DeleteDC(d.0);
    }
}

/// Snapshots a window that just minimized: shows DWM's picture of it where it was and copies that off the
/// screen. Returns the picture, where it was, and the thumbnail (still shown, so nothing blinks until the
/// genie's first frame is up).
fn grab(overlay: HWND, src: HWND) -> Option<(Image, Rect, isize, Option<f64>)> {
    unsafe {
        let thumb = DwmRegisterThumbnail(overlay, src).ok()?;
        let placed = DwmQueryThumbnailSourceSize(thumb).ok()
            .filter(|s| s.cx > 0 && s.cy > 0)
            .and_then(|s| shown(src, (s.cx as f64, s.cy as f64)));
        let Some((win, maximized)) = placed else {
            let _ = DwmUnregisterThumbnail(thumb);
            return None;
        };
        let (vx, vy) = cover(overlay);
        let r = to_rect(win);
        let props = DWM_THUMBNAIL_PROPERTIES {
            dwFlags: DWM_TNP_RECTDESTINATION | DWM_TNP_VISIBLE | DWM_TNP_OPACITY,
            rcDestination: RECT { left: r.left - vx, top: r.top - vy, right: r.right - vx, bottom: r.bottom - vy },
            opacity: 255,
            fVisible: true.into(),
            ..Default::default()
        };
        let _ = DwmUpdateThumbnailProperties(thumb, &props);
        let _ = ShowWindow(overlay, SW_SHOWNOACTIVATE);
        let _ = DwmFlush();
        let Some(mut img) = copy(r) else {
            hide_thumb(overlay, thumb);
            return None;
        };
        // DWM's 1-pixel window border is partly see-through, so the copy holds what was behind it: take the
        // pixels just inside instead.
        let (iw, ih) = (img.w, img.h);
        if iw > 2 && ih > 2 {
            img.px.copy_within(iw..2 * iw, 0);
            img.px.copy_within((ih - 2) * iw..(ih - 1) * iw, (ih - 1) * iw);
            for row in img.px.chunks_mut(iw) {
                row[0] = row[1];
                row[iw - 1] = row[iw - 2];
            }
        }
        let shadow = (!maximized).then(|| GetDpiForWindowSafe(src) / 96.0);
        if let Some(scale) = shadow { round_corners(&mut img, 8.0 * scale); }
        Some((img, win, thumb, shadow))
    }
}

/// Copies screen area `r` (our bars are excluded from capture, so what is under them is copied).
pub(crate) fn copy(r: RECT) -> Option<Image> {
    capture(r, None)
}

fn capture(r: RECT, preview: Option<HWND>) -> Option<Image> {
    capture_preview(r, preview, None)
}

fn capture_preview(r: RECT, preview: Option<HWND>, edge: Option<(Rect, f64, &mut Option<EdgeBlend>)>) -> Option<Image> {
    let (w, h) = (r.right - r.left, r.bottom - r.top);
    if w <= 0 || h <= 0 {
        return None;
    }
    let d = dib(w, h)?;
    unsafe {
        let screen = GetDC(None);
        let copied = BitBlt(d.0, 0, 0, w, h, Some(screen), r.left, r.top, ROP_CODE(SRCCOPY.0 | CAPTUREBLT.0)).is_ok();
        ReleaseDC(None, screen);
        if !copied { drop_dib(d); return None; }
        let _ = windows::Win32::Graphics::Gdi::GdiFlush();
        let pixels = std::slice::from_raw_parts_mut(d.3, w as usize * h as usize);
        for p in pixels.iter_mut() { *p |= 0xff000000; }
        if let Some(layer) = preview {
            let area = [r.left as i64, r.top as i64, w as i64, h as i64];
            // Keep the unmasked source for the warp. A gap in a transparent
            // dock host must not turn into a moving hole in the snapshot.
            let px = pixels.to_vec();
            clear_exclusions(pixels, area);
            if let Some((win,scale,out)) = edge {
                *out = Some(EdgeBlend::new(area,win,scale,pixels));
            }
            present_dc(layer, &d, area);
            let _ = DwmFlush();
            FIRST_FRAME.store(0, Ordering::Release);
            drop_dib(d);
            return Some(Image { w: w as usize, h: h as usize, px });
        }
        let px = pixels.to_vec();
        drop_dib(d);
        Some(Image { w: w as usize, h: h as usize, px })
    }
}

#[allow(non_snake_case)]
fn GetDpiForWindowSafe(h: HWND) -> f64 {
    match unsafe { windows::Win32::UI::HiDpi::GetDpiForWindow(h) } {
        0 => 96.0,
        d => d as f64,
    }
}

/// Plays the genie into the layer. `handoff`: the overlay still showing the window's picture, hidden once the
/// first frame is up. Restoring, `then` runs (the window comes back under the effect) once it is full.
#[allow(clippy::too_many_arguments)]
fn genie(layer: HWND, img: &Image, win: Rect, shadow: Option<f64>, icon: Rect, side: Side, back: Option<HWND>, then: &mut Then, handoff: Option<(HWND, isize)>) {
    let mut warp = Warp::new(img, win, icon, side);
    if let Some(s) = shadow {
        warp = warp.with_shadow(s);
        if let Some(src) = back { warp.use_native_profile(src); }
    }
    let [_, _, w, h] = warp.area();
    let Some(d) = dib(w as i32, h as i32) else {
        if let Some((o, t)) = handoff { hide_thumb(o, t) }
        return;
    };
    run(layer, &warp, &d, back, then, handoff);
    drop_dib(d);
}

// Pace from frame start, so raster time is part of the budget. A compositor
// barrier is still necessary when changing which surface owns the picture.
fn frame_delay(period: std::time::Duration, work: std::time::Duration) -> std::time::Duration {
    period.saturating_sub(work)
}

struct FrameClock {
    interval: std::time::Duration,
    next: Option<Instant>,
    timer: Option<windows::Win32::Foundation::HANDLE>,
}

impl FrameClock {
    fn new(icon: Rect) -> Self {
        use windows::Win32::Graphics::Gdi::{MONITORINFOEXW, DEVMODEW, EnumDisplaySettingsW, ENUM_CURRENT_SETTINGS};
        use windows::Win32::System::Threading::{CreateWaitableTimerExW, CREATE_WAITABLE_TIMER_HIGH_RESOLUTION, TIMER_ALL_ACCESS};
        unsafe {
            let monitor = MonitorFromRect(&to_rect(icon), MONITOR_DEFAULTTONEAREST);
            let mut info = MONITORINFOEXW::default();
            info.monitorInfo.cbSize = size_of::<MONITORINFOEXW>() as u32;
            let mut mode = DEVMODEW { dmSize: size_of::<DEVMODEW>() as u16, ..Default::default() };
            let hz = if GetMonitorInfoW(monitor, &mut info.monitorInfo).as_bool()
                && EnumDisplaySettingsW(windows::core::PCWSTR(info.szDevice.as_ptr()), ENUM_CURRENT_SETTINGS, &mut mode).as_bool()
                && (24..=500).contains(&mode.dmDisplayFrequency) { mode.dmDisplayFrequency } else { 60 };
            let timer = CreateWaitableTimerExW(None, windows::core::PCWSTR::null(), CREATE_WAITABLE_TIMER_HIGH_RESOLUTION, TIMER_ALL_ACCESS.0).ok();
            Self { interval: std::time::Duration::from_secs_f64(1.0 / hz as f64), next: None, timer }
        }
    }

    fn wait(&mut self, started: Instant) {
        use windows::Win32::System::Threading::{SetWaitableTimer, WaitForSingleObject};
        // Keep the cadence phase across small timer overshoots. A real
        // overrun starts a new cadence rather than scheduling a burst.
        let base = self.next.unwrap_or(started);
        let delay = frame_delay(self.interval, base.elapsed());
        self.next = (!delay.is_zero()).then_some(base + self.interval);
        if delay.is_zero() { return; }
        if let Some(timer) = self.timer {
            let due = -((delay.as_nanos() / 100).max(1) as i64);
            unsafe {
                if SetWaitableTimer(timer, &due, 0, None, None, false).is_ok() {
                    let _ = WaitForSingleObject(timer, 55);
                    return;
                }
            }
        }
        std::thread::sleep(delay);
    }
}

impl Drop for FrameClock {
    fn drop(&mut self) {
        if let Some(timer) = self.timer.take() {
            unsafe { let _ = windows::Win32::Foundation::CloseHandle(timer); }
        }
    }
}

/// Plays `warp` into the layer through `d`, then hides the layer.
fn run(layer: HWND, warp: &Warp, d: &Dib, restoring: Option<HWND>, then: &mut Then, mut handoff: Option<(HWND, isize)>) {
    let blend = BLENDFUNCTION { BlendOp: 0, BlendFlags: 0, SourceConstantAlpha: 255, AlphaFormat: 1 };
    let zero = POINT::default();
    let mut buf = Vec::new();
    let back = restoring.is_some();
    let mut clock = FrameClock::new(from_canon(warp.icon, warp.side));
    let start = Instant::now();
    loop {
        let frame_start = Instant::now();
        let t = (start.elapsed().as_secs_f64() * 1000.0 / MS).min(1.0);
        let p = if back { 1.0 - ease(t) } else { ease(t) };
        // Keep full native strength until the bend is established. Otherwise
        // the shadow visibly pulses as the nearly full-size window settles.
        let shade = 1.0 - smooth(0.45, 0.94, p);
        draw(layer, warp, d, &mut buf, p, 1.0 - 0.85 * smooth(0.82, 1.0, p), shade);
        if let Some((o, th)) = handoff.take() {
            let _ = unsafe { DwmFlush() };
            hide_thumb(o, th);
            pump();
            continue;
        }

        pump();
        if t >= 1.0 {
            break;
        }
        clock.wait(frame_start);
    }
    if let Some(src) = restoring {
        // Preserve the visible shadow before SW_RESTORE adds the native one.
        // Fade both the perimeter and client together, avoiding a double shadow.
        if let Some(scale) = warp.shadow {
            let win = from_canon(warp.win, warp.side);
            let room = edge_rect(win, scale);
            let _ = unsafe { DwmFlush() };
            if let Some(mut shot) = copy(room) {
                let area = [room.left as i64,room.top as i64,shot.w as i64,shot.h as i64];
                clear_exclusions(&mut shot.px, area);
                let edge = EdgeBlend::new(area, win, scale, &mut shot.px);
                edge.apply(warp.area(), &mut buf, 1.);
                present(layer, d, warp.area(), &buf);
                let _ = unsafe { DwmFlush() };
            }
        }
        restore_under_copy(src, then);
        // The real window is under the full-size picture now. Fade the picture out instead of cutting to the
        // window: what the copy cannot hold (the active title bar's Mica tint, anything that changed while
        // minimized) blends in instead of jumping.
        fade_copy(|alpha| {
            let faded = BLENDFUNCTION { SourceConstantAlpha: alpha, ..blend };
            unsafe {
                let _ = UpdateLayeredWindow(layer, None, None, None, Some(d.0), Some(&zero), COLORREF(0), Some(&faded), ULW_ALPHA);
            }
        });
    }
    unsafe {
        let _ = ShowWindow(layer, SW_HIDE);
    }
}

// SW_RESTORE posts a request. Keep the final frame intact until DWM has
// composed the restored window, with a bounded wait for stalled applications.
fn restore_under_copy(src: HWND, then: &mut Then) {
    if let Some(f) = then.take() { f(); }
    let requested = Instant::now();
    while unsafe { IsIconic(src) }.as_bool() && requested.elapsed().as_millis() < 180 {
        pump();
        let _ = unsafe { DwmFlush() };
    }
    let _ = unsafe { DwmFlush() };
    // A non-iconic HWND can still be waiting for its client surface. Hold
    // the completed frame for a bounded redraw interval before fading.
    let settled = Instant::now();
    while settled.elapsed().as_millis() < 50 && unsafe { IsWindow(Some(src)) }.as_bool() {
        let mut msg = MSG::default();
        if unsafe { PeekMessageW(&mut msg, None, WM_PRESS, WM_PRESS, PM_NOREMOVE) }.as_bool() { break; }
        pump();
        std::thread::sleep(std::time::Duration::from_millis(3));
    }
}

fn fade_copy(mut paint: impl FnMut(u8)) {
    let fade = Instant::now();
    loop {
        let t = (fade.elapsed().as_secs_f64() * 1000.0 / FADE_MS).min(1.0);
        paint(handover_alpha(t));
        pump();
        // A new title-bar press needs a snapshot before its matching release.
        // Leave the message queued for the normal hit test.
        let mut msg = MSG::default();
        if t >= 1.0 || unsafe { PeekMessageW(&mut msg, None, WM_PRESS, WM_PRESS, PM_NOREMOVE) }.as_bool() {
            break;
        }
        let _ = unsafe { DwmFlush() };
    }
}

/// The fallback without a snapshot: DWM's picture of the window scales into (or out of) the icon.
fn scale(overlay: HWND, src: HWND, icon: Rect, back: bool, then: &mut Then) {
    unsafe {
        let Ok(thumb) = DwmRegisterThumbnail(overlay, src) else { return };
        let win = DwmQueryThumbnailSourceSize(thumb).ok()
            .filter(|s| s.cx > 0 && s.cy > 0)
            .and_then(|s| shown(src, (s.cx as f64, s.cy as f64)));
        let Some((win, _)) = win else {
            let _ = DwmUnregisterThumbnail(thumb);
            return;
        };
        let small = fit(win, icon);
        let (vx, vy) = cover(overlay);
        let mut clock = FrameClock::new(icon);
        let start = Instant::now();
        loop {
            let frame_start = Instant::now();
            let t = (start.elapsed().as_secs_f64() * 1000.0 / MS).min(1.0);
            let p = if back { 1.0 - ease(t) } else { ease(t) };
            let r = to_rect(std::array::from_fn(|i| mix(win[i], small[i], p)));
            let props = DWM_THUMBNAIL_PROPERTIES {
                dwFlags: DWM_TNP_RECTDESTINATION | DWM_TNP_VISIBLE | DWM_TNP_OPACITY,
                rcDestination: RECT { left: r.left - vx, top: r.top - vy, right: r.right - vx, bottom: r.bottom - vy },
                opacity: ((1.0 - smooth(0.85, 1.0, p)) * 255.0).round() as u8,
                fVisible: true.into(),
                ..Default::default()
            };
            let _ = DwmUpdateThumbnailProperties(thumb, &props);
            if !IsWindowVisible(overlay).as_bool() {
                let _ = ShowWindow(overlay, SW_SHOWNOACTIVATE);
            }
            pump();
            if t >= 1.0 {
                break;
            }
            clock.wait(frame_start);
        }
        if back {
            restore_under_copy(src, then);
            fade_copy(|opacity| {
                let props = DWM_THUMBNAIL_PROPERTIES { dwFlags: DWM_TNP_OPACITY, opacity, ..Default::default() };
                let _ = DwmUpdateThumbnailProperties(thumb, &props);
            });
        }
        hide_thumb(overlay, thumb);
    }
}

#[cfg(test)]
thread_local! {
    static FRAME_TIMES: std::cell::RefCell<Option<Vec<Instant>>> = const { std::cell::RefCell::new(None) };
}

#[cfg(test)]
mod tests {
    use super::*;

    const ICON: Rect = [140.0, 260.0, 20.0, 20.0];
    const WIN: Rect = [100.0, 50.0, 120.0, 80.0];

    /// A window picture whose every pixel is distinct and opaque.
    fn picture(w: usize, h: usize) -> Image {
        Image { w, h, px: (0..w * h).map(|i| 0xFF00_0000 | ((i as u32).wrapping_mul(2654435761) & 0x00FF_FFFF)).collect() }
    }

    fn alpha(p: u32) -> u32 {
        p >> 24
    }

    #[test]
    #[ignore = "renders a non-activating animation on the desktop"]
    fn measure_genie_frame_pacing() {
        let (width, height) = if std::env::var_os("STUDIO_TEST_LARGE").is_some() { (1760, 960) } else { (760, 480) };
        let img = Image { w: width, h: height, px: vec![0xff34425d; width * height] };
        let mut warp = Warp::new(&img, [40.,40.,width as f64,height as f64], [width as f64 * 0.6,height as f64 + 70.,40.,40.], Side::Bottom).with_shadow(1.);
        warp.profile = Some([8u8,2,8,26].map(|a| (0..40).map(|d| (a as f64*(1.-smooth(0.,39.,d as f64))) as u8).collect()));
        let [_,_,w,h] = warp.area();
        let dc = dib(w as i32, h as i32).unwrap();
        let layer = surface(false).unwrap();
        FRAME_TIMES.with(|v| *v.borrow_mut() = Some(Vec::new()));
        run(layer, &warp, &dc, None, &mut None, None);
        let samples = FRAME_TIMES.with(|v| v.borrow_mut().take().unwrap());
        drop_dib(dc);
        unsafe { let _ = DestroyWindow(layer); }
        let mut delta: Vec<_> = samples.windows(2).map(|w| w[1].duration_since(w[0]).as_secs_f64()*1000.).collect();
        delta.sort_by(f64::total_cmp);
        eprintln!("{} frame starts, median {:.2} ms, p95 {:.2} ms", samples.len(), delta[delta.len()/2], delta[delta.len()*95/100]);
    }

    #[test]
    fn only_a_matching_minimize_release_waits_for_the_preview() {
        assert!(!awaiting_frame(0, 0));
        assert!(!awaiting_frame(5, 0));
        assert!(!awaiting_frame(6, 5));
        assert!(awaiting_frame(5, 5));
    }

    #[test]
    fn pacing_counts_work_and_never_queues_catch_up_frames() {
        let period = std::time::Duration::from_millis(8);
        assert_eq!(frame_delay(period, std::time::Duration::from_millis(3)).as_millis(), 5);
        assert!(frame_delay(period, std::time::Duration::from_millis(11)).is_zero());
    }

    #[test]
    fn macshell_clock_and_handover() {
        assert_eq!((MS, FADE_MS), (420., 180.));
        // Evaluate the Bezier at parameter 0.5, not elapsed time 0.5.
        assert!((ease(0.3125) - 0.8).abs() < 1e-7);
        assert!(ease(0.0).abs() < 1e-9);
        assert_eq!(handover_alpha(0.5), 32);
        assert_eq!(handover_alpha(1.), 0);
    }

    #[test]
    fn ease_starts_fast_and_lands_softly() {
        assert!(ease(0.0).abs() < 1e-6 && (ease(1.0) - 1.0).abs() < 1e-6);
        assert!(ease(0.5) > 0.8, "ease-out: most of the way at half time");
        let mut last = 0.0;
        for i in 1..=100 {
            let v = ease(i as f64 / 100.0);
            assert!(v >= last, "never runs backwards");
            last = v;
        }
    }

    #[test]
    fn bottom_frames_reuse_storage_without_leaving_trails() {
        let warp = Warp::new(&picture(120, 80), WIN, ICON, Side::Bottom);
        let mut frame = Vec::new();
        warp.frame(0., 1., 0., &mut frame);
        let allocation = frame.as_ptr();
        for p in [0.35, 0.7, 1., 0.85, 0.] {
            warp.frame(p, 1., 0., &mut frame);
            assert_eq!(frame.as_ptr(), allocation);
            let mut reference = Vec::new();
            warp.frame(p, 1., 0., &mut reference);
            assert_eq!(frame, reference);
        }
    }

    #[test]
    fn at_rest_the_window_is_drawn_unchanged_for_any_dock_side() {
        let img = picture(120, 80);
        let screen = [0.0, 0.0, 400.0, 300.0];
        for (icon, side) in [(ICON, Side::Bottom), ([140.0, 2.0, 20.0, 20.0], Side::Top), ([2.0, 80.0, 20.0, 20.0], Side::Left), ([378.0, 80.0, 20.0, 20.0], Side::Right)] {
            assert_eq!(side_of(icon, screen), side);
            let warp = Warp::new(&img, WIN, icon, side);
            let [x, y, w, _] = warp.area();
            let mut out = Vec::new();
            warp.frame(0.0, 1.0, 0.0, &mut out);
            let (ox, oy) = ((WIN[0] as i64 - x) as usize, (WIN[1] as i64 - y) as usize);
            for py in 0..80 {
                for px in 0..120 {
                    assert_eq!(out[(oy + py) * w as usize + ox + px], img.px[py * 120 + px], "{side:?} at {px},{py}");
                }
            }
            let drawn = out.iter().filter(|&&p| p != 0).count();
            assert_eq!(drawn, 120 * 80, "{side:?}: nothing outside the window");
        }
    }

    #[test]
    fn final_geometry_matches_the_dock_icon() {
        let warp = Warp::new(&picture(120, 80), WIN, ICON, Side::Bottom);
        let mut out = Vec::new();
        warp.frame(1.0, 1.0, 0.0, &mut out);
        let [x, y, width, _] = warp.area();
        for (n, &pixel) in out.iter().enumerate() {
            let px = x + n as i64 % width;
            let py = y + n as i64 / width;
            let inside = (ICON[0] as i64..(ICON[0]+ICON[2]) as i64).contains(&px)
                && (ICON[1] as i64..(ICON[1]+ICON[3]) as i64).contains(&py);
            assert_eq!(alpha(pixel) > 0, inside);
        }
    }

    #[test]
    fn the_funnel_edges_are_smooth_curves_not_steps() {
        let warp = Warp::new(&picture(120, 80), WIN, ICON, Side::Bottom);
        let [x, _, w, h] = warp.area();
        let mut out = Vec::new();
        for p in [0.2, 0.4, 0.6] {
            warp.frame(p, 1.0, 0.0, &mut out);
            // The left edge per row, to a fraction of a pixel: the first drawn pixel less its uncovered part.
            let edges: Vec<f64> = (0..h as usize).filter_map(|r| {
                let row = &out[r * w as usize..(r + 1) * w as usize];
                let i = row.iter().position(|&q| alpha(q) > 0)?;
                Some(x as f64 + i as f64 + 1.0 - alpha(row[i]) as f64 / 255.0)
            }).collect();
            assert!(edges.len() > 20, "p {p}: rows drawn");
            assert!(edges.windows(2).all(|e| (e[1] - e[0]).abs() < 1.0), "p {p}: the edge never jumps a pixel between rows");
            assert!(out.iter().any(|&q| alpha(q) > 0 && alpha(q) < 255), "p {p}: edges are soft");
        }
    }

    #[test]
    fn the_window_narrows_toward_the_icon_and_never_passes_it() {
        let warp = Warp::new(&picture(120, 80), WIN, ICON, Side::Bottom);
        let [x, y, w, h] = warp.area();
        assert!(x <= 100 && y <= 50 && x + w >= 220 && y + h >= 280, "the area holds the window and the icon");
        let mut out = Vec::new();
        for i in 1..20 {
            let p = i as f64 / 20.0;
            warp.frame(p, 1.0, 0.0, &mut out);
            for r in 0..h as usize {
                let row = &out[r * w as usize..(r + 1) * w as usize];
                let width = row.iter().filter(|&&q| alpha(q) > 0).count();
                assert!(width <= 121, "p {p}: never wider than the window");
                if y + r as i64 >= 280 {
                    assert_eq!(width, 0, "p {p}: nothing below the icon");
                }
            }
            assert!(out.iter().all(|&q| q & 0xFF <= alpha(q)), "premultiplied");
        }
        warp.frame(0.7, 1.0, 0.0, &mut out);
        let bottom = (0..h as usize).rev().find(|&r| out[r * w as usize..(r + 1) * w as usize].iter().any(|&q| alpha(q) > 0)).unwrap();
        let width = out[bottom * w as usize..(bottom + 1) * w as usize].iter().filter(|&&q| alpha(q) > 0).count();
        assert!(width <= 23, "near the icon the funnel is icon wide, got {width}");
    }

    #[test]
    fn a_top_dock_mirrors_a_bottom_dock() {
        let img = picture(120, 80);
        let flipped = Image { w: 120, h: 80, px: (0..80).rev().flat_map(|r| img.px[r * 120..(r + 1) * 120].to_vec()).collect() };
        let mirror = |r: Rect| [r[0], 400.0 - r[1] - r[3], r[2], r[3]];
        let (down, up) = (Warp::new(&img, WIN, ICON, Side::Bottom), Warp::new(&flipped, mirror(WIN), mirror(ICON), Side::Top));
        let [_, dy, w, h] = down.area();
        let [_, uy, _, uh] = up.area();
        assert_eq!((uy, uh), (400 - dy - h, h));
        let (mut a, mut b) = (Vec::new(), Vec::new());
        down.frame(0.5, 1.0, 0.0, &mut a);
        up.frame(0.5, 1.0, 0.0, &mut b);
        for r in 0..h as usize {
            assert_eq!(a[r * w as usize..(r + 1) * w as usize], b[(h as usize - 1 - r) * w as usize..(h as usize - r) * w as usize]);
        }
    }

    #[test]
    #[ignore = "briefly displays a non-activating test surface on the Windows desktop"]
    fn compositor_matches_a_native_window_shadow() {
        unsafe {
            let base = surface(false).unwrap();
            let bg = dib(680,550).unwrap();
            present(base,&bg,[70,70,680,550],&vec![grey(220); 680*550]);
            let h = CreateWindowExW(WS_EX_TOPMOST|WS_EX_NOACTIVATE|WS_EX_TOOLWINDOW,
                windows::core::w!("TaskbarStudioWindowFx"), windows::core::w!("Shadow test"),
                WS_OVERLAPPEDWINDOW, 220, 220, 350, 240, None,None,
                Some(windows::Win32::System::LibraryLoader::GetModuleHandleW(None).unwrap().into()),None).unwrap();
            let _ = ShowWindow(h,SW_SHOWNOACTIVATE);
            for _ in 0..15 { pump(); let _ = DwmFlush(); }
            let mut r = RECT::default();
            DwmGetWindowAttribute(h,DWMWA_EXTENDED_FRAME_BOUNDS,(&mut r as *mut RECT).cast(),size_of::<RECT>() as u32).unwrap();
            let win = rectf(r);
            let scale = GetDpiForWindowSafe(h)/96.;
            let room = edge_rect(win,scale);
            let before = copy(room).unwrap();
            let preview = surface(false).unwrap();
            let dc = dib(before.w as i32,before.h as i32).unwrap();
            let guard = PreviewExclusion::begin(preview).unwrap();
            present(preview,&dc,[room.left as i64, room.top as i64,before.w as i64,before.h as i64],&before.px);
            let _ = DwmFlush();
            let _ = ShowWindow(h,SW_HIDE);
            for _ in 0..12 { pump(); let _ = DwmFlush(); }
            let after = copy(room).unwrap();
            drop(guard);
            let mut affinity = 1;
            GetWindowDisplayAffinity(preview,&mut affinity).unwrap();
            assert_eq!(affinity, WDA_NONE.0);
            let _ = DestroyWindow(preview);
            drop_dib(dc);
            let _ = DestroyWindow(h);
            let _ = DestroyWindow(base);
            drop_dib(bg);
            let area = [room.left as i64,room.top as i64, before.w as i64,before.h as i64];
            let edge = EdgeBlend::new(area,win,scale,&mut before.px.clone());
            let profile = edge.measure(win,room,&after).unwrap();
            eprintln!("Windows edge opacity /255: {:?}",profile.each_ref().map(|p| p.first().copied()));
            assert!(profile.iter().any(|c| c.first().copied().unwrap_or(0)>0));
            let mut warp = Warp::new(&picture(win[2] as usize,win[3] as usize),win,[300.,550.,30.,30.],Side::Bottom).with_shadow(scale);
            let mut frame = Vec::new();
            let [ax,ay,aw,_] = warp.area();
            let perimeter = |frame: &[u32]| {
                let mut err = Vec::new();
                for v in room.top..room.bottom {
                    for u in room.left..room.right {
                        if (r.left..r.right).contains(&u) && (r.top..r.bottom).contains(&v) {continue;}
                        let i = (v-room.top) as usize * before.w + (u-room.left) as usize;
                        let a = alpha(frame[((v as i64-ay)*aw+u as i64-ax) as usize]);
                        let rendered = ((after.px[i]&255)*(255-a)+127)/255;
                        err.push(rendered.abs_diff(before.px[i]&255));
                    }
                }
                (err.iter().copied().max().unwrap(),err.iter().sum::<u32>() as f64/err.len() as f64)
            };
            warp.frame(0.,1.,1.,&mut frame);
            eprintln!("Fallback perimeter (max, mean) {:?}",perimeter(&frame));
            warp.profile = Some(profile);
            warp.frame(0.,1.,1.,&mut frame);
            let [x,y,w,_] = warp.area();
            let measured = perimeter(&frame);
            eprintln!("Calibrated perimeter (max, mean) {:?}",measured);
            assert!(measured.1 < 2.0);
            let mut errors = Vec::new();
            for d in 0..(35.*scale) as i32 {
                for (u,v) in [(r.left-1-d,(r.top+r.bottom)/2), (r.right+d,(r.top+r.bottom)/2),
                    ((r.left+r.right)/2,r.top-1-d),((r.left+r.right)/2,r.bottom+d)] {
                    let i = (v-room.top) as usize * before.w + (u-room.left) as usize;
                    let a = alpha(frame[((v as i64-y)*w+u as i64-x) as usize]);
                    let rendered = ((after.px[i]&255)*(255-a)+127)/255;
                    errors.push(rendered.abs_diff(before.px[i]&255));
                }
            }
            eprintln!("Edge error: max {:?}, mean {:.2}",errors.iter().max(), errors.iter().sum::<u32>() as f64/errors.len() as f64);
            assert!(errors.iter().sum::<u32>() < errors.len() as u32 * 2);
        }
    }

    #[test]
    #[ignore = "briefly displays a non-activating test surface on the Windows desktop"]
    fn compositor_shadow_transmits_a_changing_background() {
        unsafe {
            let base = surface(false).unwrap();
            let layer = surface(false).unwrap();
            let warp = Warp::new(&picture(120,80), [160., 160., 120., 80.], [205., 260., 30., 30.], Side::Bottom).with_shadow(1.);
            let [x,y,w,h] = warp.area();
            let dc = dib(w as i32, h as i32).unwrap();
            let fg = dib(w as i32, h as i32).unwrap();
            let mut frame = Vec::new();
            warp.frame(0., 1., 1., &mut frame);
            let r = to_rect(warp.area().map(|n| n as f64));
            for shade in [210, 80] {
                present(base, &dc, warp.area(), &vec![grey(shade); frame.len()]);
                present(layer, &fg, warp.area(), &frame);
                let _ = DwmFlush();
                let shot = copy(r).unwrap();
                for (u,v) in [(118,200), (155,200), (218,245)] {
                    let i = ((v-y)*w+u-x) as usize;
                    let actual = (shot.px[i] & 255) as i32;
                    let expected = (shade * (255-alpha(frame[i])) / 255) as i32;
                    assert!((actual-expected).abs() <= 5, "at {u},{v}: {actual} vs {expected}");
                }
            }
            let _ = DestroyWindow(layer);
            let _ = DestroyWindow(base);
            drop_dib(fg);
            drop_dib(dc);
        }
    }

    #[test]
    #[ignore = "briefly displays a non-activating test surface on the Windows desktop"]
    fn compositor_shadow_blends_across_native_takeover() {
        unsafe {
            let base = surface(false).unwrap();
            let layer = surface(false).unwrap();
            let area = [80,100,200,180];
            let win = [120.,140.,120.,100.];
            let rect = to_rect(area.map(|n| n as f64));
            let (bg,fg) = (dib(200,180).unwrap(), dib(200,180).unwrap());
            let mut background = vec![grey(220); 36000];
            let mut frame = vec![0; 36000];
            let sample = 90*200+37;
            frame[sample] = 0x30000000;
            for row in frame.chunks_mut(200).skip(40).take(100) { row[40..160].fill(grey(110)); }
            let read = || {
                let _ = DwmFlush();
                let shot = copy(rect).unwrap();
                (shot.px[sample]&255) as i32
            };
            present(base,&bg,area,&background);
            present(layer,&fg,area,&frame);
            let initial = read();
            let mut shot = copy(rect).unwrap();
            let edge = EdgeBlend::new(area,win,1.,&mut shot.px);
            edge.apply(area,&mut frame,1.);
            present(layer,&fg,area,&frame);
            let _ = DwmFlush();
            background[sample] = grey(145);
            present(base,&bg,area,&background);
            let takeover = read();
            let mut previous = takeover;
            let mut largest = 0;
            for i in 1..=16 {
                let blend = BLENDFUNCTION { BlendOp: 0, BlendFlags: 0, SourceConstantAlpha: handover_alpha(i as f64/16.), AlphaFormat: 1 };
                UpdateLayeredWindow(layer,None,None,None,Some(fg.0),Some(&POINT::default()),COLORREF(0),Some(&blend),ULW_ALPHA).unwrap();
                let value = read();
                largest = largest.max((value-previous).abs());
                previous = value;
            }
            let _ = DestroyWindow(layer);
            let _ = DestroyWindow(base);
            drop_dib(fg);
            drop_dib(bg);
            eprintln!("shadow sample {initial} -> {takeover} at takeover, final {previous}, largest fade step {largest}");
            assert!(initial > 165 && initial < 190);
            assert!((initial-takeover).abs() <= 2);
            assert!((previous-145).abs() <= 3 && largest <= 10);
        }
    }

    #[test]
    #[ignore = "briefly displays a non-activating test surface on the Windows desktop"]
    fn compositor_handoff_keeps_window_and_shadow_visible() {
        unsafe {
            let src = surface(false).unwrap();
            let layer = surface(false).unwrap();
            let rect = RECT { left: 80, top: 100, right: 240, bottom: 200 };
            let area = [80, 100, 160, 100];
            let dc = dib(160, 100).unwrap();
            let mut px = vec![grey(50); 16000];
            for row in px.chunks_mut(160).skip(10).take(80) { row[10..150].fill(grey(210)); }
            let check = || {
                let _ = DwmFlush();
                let shot = copy(rect).unwrap();
                for (idx, expected) in [(50 * 160 + 80, 210i32), (50 * 160 + 4, 50)] {
                    let actual = (shot.px[idx] & 255) as i32;
                    assert!((actual - expected).abs() <= 5, "sample {idx} changed from {expected} to {actual}");
                }
            };
            present(src, &dc, area, &px);
            check();
            let first = capture(rect, Some(layer)).unwrap();
            let _ = ShowWindow(src, SW_HIDE);
            check();
            present(layer, &dc, area, &first.px);
            check();
            present(src, &dc, area, &px);
            check();
            fade_copy(|alpha| {
                let blend = BLENDFUNCTION { BlendOp: 0, BlendFlags: 0, SourceConstantAlpha: alpha, AlphaFormat: 1 };
                let _ = UpdateLayeredWindow(layer, None, None, None, Some(dc.0), Some(&POINT::default()), COLORREF(0), Some(&blend), ULW_ALPHA);
                check();
            });
            let _ = ShowWindow(layer, SW_HIDE);
            check();
            let _ = DestroyWindow(layer);
            let _ = DestroyWindow(src);
            drop_dib(dc);
        }
    }

    #[test]
    fn dock_cutout_preserves_the_shadow_in_transparent_headroom() {
        let mut pixels = [0x80000000; 24];
        clear_rect(&mut pixels, [-6, 12, 6, 4], [-4, 14, 3, 5]);
        assert_eq!(&pixels[..12], &[0x80000000; 12]);
        assert_eq!(&pixels[12..18], &[0x80000000, 0x80000000, 0, 0, 0, 0x80000000]);
        clear_rect(&mut pixels, [-6, 12, 6, 4], [100, 2, 20, 50]);
        assert_eq!(pixels.iter().filter(|&&p| p == 0).count(), 6);
    }

    fn grey(v: u32) -> u32 {
        0xFF00_0000 | v << 16 | v << 8 | v
    }

    #[test]
    fn edge_blend_has_no_rectangular_boundary_or_shadow_jump() {
        let area = [0, 0, 200, 180];
        let win = [40., 40., 120., 100.];
        let mut sample = vec![grey(180); 200 * 180];
        let edge = EdgeBlend::new(area, win, 1., &mut sample);
        assert_eq!(sample[0], 0);
        assert_eq!(sample[90*200], 0);
        assert_eq!(sample[90*200+38], grey(180));
        assert_eq!(sample[90*200+90], grey(180));
        let mut previous = 180;
        for i in 0..=10 {
            let mut frame = vec![0x20000000; 200*180];
            edge.apply(area, &mut frame, 1. - i as f64 / 10.);
            assert_eq!(frame[90*200+90], 0x20000000);
            assert_eq!(frame[0], 0x20000000);
            let px = frame[90*200+38];
            let brightness = (px & 255) + (255-alpha(px))*230/255;
            assert!(brightness.abs_diff(previous) <= 4);
            previous = brightness;
        }
    }

    #[test]
    fn measured_edges_follow_windows_even_against_a_patterned_desktop() {
        let win = [100., 90., 240., 140.];
        let room = edge_rect(win, 1.);
        let w = (room.right-room.left) as usize;
        let h = (room.bottom-room.top) as usize;
        let bg = Image { w,h,px:(0..w*h).map(|i| grey(100+(i%150) as u32)).collect() };
        let mut pixels = bg.px.clone();
        let levels = [36,14,34,58];
        for (i,p) in pixels.iter_mut().enumerate() {
            let x = room.left + (i%w) as i32;
            let y = room.top + (i/w) as i32;
            let (side,d) = if x < 100 { (0,99-x) } else if x>=340 { (2,x-340) }
                else if y<90 { (1,89-y) } else if y>=230 { (3,y-230) } else {continue};
            let a = (levels[side]-d*2).max(0) as u32;
            *p = if i%7 == 0 {grey(10)} else {grey(((*p&255)*(255-a)+127)/255)};
        }
        let edge = EdgeBlend::new([room.left as i64,room.top as i64,w as i64,h as i64],win,1.,&mut pixels);
        let profile = edge.measure(win,room,&bg).unwrap();
        for (side,level) in levels.into_iter().enumerate() {
            assert!(profile[side][0].abs_diff(level as u8)<=1);
            assert!(profile[side][4].abs_diff((level-8) as u8)<=1);
            assert_eq!(profile[side].last(),Some(&0));
        }
        let black = Image {w,h,px:vec![grey(0);w*h]};
        assert!(edge.measure(win,room,&black).is_none());
    }

    #[test]
    fn shadow_is_transparent_at_canvas_limits_and_contains_no_desktop_color() {
        for scale in [1., 1.5, 2.] {
            let img = picture(120, 80);
            let warp = Warp::new(&img, WIN, ICON, Side::Bottom).with_shadow(scale);
            let [x, y, w, h] = warp.area();
            let mut out = Vec::new();
            warp.frame(0., 1., 1., &mut out);
            let at = |i: i64, j: i64| out[((j-y)*w+i-x) as usize];
            assert_eq!(at(110, 75), img.px[25*120+10]);
            assert_eq!(at(x,y), 0);
            assert_eq!(at(x+w-1,y+h-1), 0);
            assert!(alpha(at(99,90)) > alpha(at(80,90)));
            assert!(alpha(at(150,131)) > alpha(at(150,48)));
            assert!(out.iter().all(|&p| alpha(p) == 255 || p & 0x00ffffff == 0));
        }
    }

    #[test]
    fn measured_shadow_tracks_the_bending_edge_and_leaves_no_rectangle() {
        let mut warp = Warp::new(&picture(120,80), WIN, [300.,260.,20.,20.], Side::Bottom).with_shadow(1.);
        warp.profile = Some([8u8,2,8,26].map(|a| (0..40).map(|d| (a as f64*(1.-smooth(0.,39.,d as f64))) as u8).collect()));
        let [x,y,w,_] = warp.area();
        let mut out = Vec::new();
        warp.frame(0.35, 1., 1., &mut out);
        let at = |i: i64,j: i64| out[((j-y)*w+i-x) as usize];
        assert_eq!(at(100, 160), 0);
        assert!(alpha(at(190, 160)) > 0);
        warp.frame(0., 1., 0., &mut out);
        assert_eq!(out.iter().filter(|&&p| p!=0).count(), 120*80);
    }

    #[test]
    fn rounded_corners_are_cleared_softly() {
        let mut img = Image { w: 40, h: 30, px: vec![0xFFFF_FFFF; 1200] };
        round_corners(&mut img, 8.0);
        for (x, y) in [(0, 0), (39, 0), (0, 29), (39, 29)] {
            assert_eq!(img.px[y * 40 + x], 0, "corner {x},{y}");
        }
        assert_eq!(img.px[15 * 40 + 20], 0xFFFF_FFFF, "middle untouched");
        assert_eq!(img.px[8], 0xFFFF_FFFF, "top edge past the curve untouched");
        assert!(img.px.iter().any(|&p| alpha(p) > 0 && alpha(p) < 255), "soft");
        assert!(img.px.iter().all(|&p| p & 0xFF <= alpha(p)), "premultiplied");
    }

    #[test]
    fn the_fallback_shrinks_into_the_icon_keeping_its_shape() {
        assert_eq!(fit([0.0, 0.0, 800.0, 400.0], [10.0, 20.0, 40.0, 40.0]), [10.0, 30.0, 40.0, 20.0]);
    }

    #[test]
    fn the_dock_side_is_the_nearest_screen_edge() {
        let screen = [0.0, 0.0, 1920.0, 1080.0];
        assert_eq!(side_of([900.0, 1010.0, 56.0, 56.0], screen), Side::Bottom);
        assert_eq!(side_of([10.0, 500.0, 56.0, 56.0], screen), Side::Left);
        assert_eq!(side_of([1850.0, 500.0, 56.0, 56.0], screen), Side::Right);
        assert_eq!(side_of([900.0, 8.0, 56.0, 56.0], screen), Side::Top);
    }

    #[test]
    fn a_minimized_window_is_drawn_where_it_was_shown() {
        let work = [0.0, 0.0, 1920.0, 1040.0];
        assert_eq!(shown_rect([100.0, 80.0, 900.0, 700.0], (900.0, 700.0), false, work), [100.0, 80.0, 900.0, 700.0]);
        // DWM's picture is the visible window: Windows 11's invisible resize border (here 5 px on the left, right
        // and bottom, none on top) is outside it. Measured live with Notepad: window rect 900x600, picture 890x595.
        assert_eq!(shown_rect([100.0, 80.0, 900.0, 600.0], (890.0, 595.0), false, work), [105.0, 80.0, 890.0, 595.0]);
        // Maximized: DWM's picture includes the frame that overhangs the work area on every side.
        assert_eq!(shown_rect([100.0, 80.0, 900.0, 700.0], (1936.0, 1056.0), true, work), [-8.0, -8.0, 1936.0, 1056.0]);
    }
}
