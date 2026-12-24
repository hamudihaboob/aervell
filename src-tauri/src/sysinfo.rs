//! The core system widgets' backend: network speed and master volume.

/// Bytes per second (down, up) between two samples of the total interface octets.
/// A counter that went backwards (an adapter came or went) reads as zero, not a spike.
pub fn rates(prev: (u64, u64), cur: (u64, u64), secs: f64) -> (f64, f64) {
    if secs <= 0.0 {
        return (0.0, 0.0);
    }
    let per = |a: u64, b: u64| b.saturating_sub(a) as f64 / secs;
    (per(prev.0, cur.0), per(prev.1, cur.1))
}

use std::collections::{HashMap, HashSet};
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};
use tauri::{Emitter, Manager};

type Counters = HashMap<u64, (u64, u64)>;

#[derive(Clone, Copy, Debug, Default, PartialEq, serde::Serialize)]
pub enum Reading {
    #[default]
    Waiting,
    Offline,
    Unavailable,
    Rate(f64, f64),
}

#[derive(Default)]
struct Sampler(Option<(Instant, Counters)>);

impl Sampler {
    fn update(&mut self, now: Instant, counters: Option<Counters>) -> Reading {
        let prev = self.0.take();
        let Some(current) = counters else { return Reading::Unavailable };
        if current.is_empty() { return Reading::Offline; }
        let (_, current) = self.0.insert((now, current));
        let Some((then, old)) = prev else { return Reading::Waiting };
        let secs = now.duration_since(then).as_secs_f64();
        if secs == 0.0 {
            self.0 = Some((then, old));
            return Reading::Waiting;
        }
        let mut result = None;
        for (id, &pair) in current.iter() {
            if let Some(&before) = old.get(id) {
                let (down, up) = rates(before, pair, secs);
                let sum = result.get_or_insert((0., 0.));
                sum.0 += down;
                sum.1 += up;
            }
        }
        result.map_or(Reading::Waiting, |(d, u)| Reading::Rate(d, u))
    }
}

fn counters() -> Option<Counters> {
    use windows::Win32::NetworkManagement::IpHelper::{FreeMibTable, GetIfTable2, MIB_IF_TABLE2};
    use windows::Win32::NetworkManagement::Ndis::IfOperStatusUp;
    unsafe {
        let mut table: *mut MIB_IF_TABLE2 = std::ptr::null_mut();
        if GetIfTable2(&mut table).is_err() || table.is_null() { return None; }
        let rows = std::slice::from_raw_parts((*table).Table.as_ptr(), (*table).NumEntries as usize);
        // Connected physical interfaces only, excluding loopback and virtual duplicates.
        let out = rows.iter()
            .filter(|r| r.Type != 24 && r.OperStatus == IfOperStatusUp && r.InterfaceAndOperStatusFlags._bitfield & 1 == 1)
            .map(|r| (r.InterfaceLuid.Value, (r.InOctets, r.OutOctets))).collect();
        FreeMibTable(table as *const _);
        Some(out)
    }
}

#[derive(Default)]
struct Feed {
    docks: HashSet<String>,
    generation: u64,
    latest: Reading,
}

impl Feed {
    fn active(&self) -> bool { !self.docks.is_empty() }

    // Only the first subscriber starts a worker. Invalidate sleeping workers
    // immediately when the last dock removes the widget.
    fn subscribe(&mut self, label: &str, active: bool) -> bool {
        if active {
            let start = !self.active();
            self.docks.insert(label.into());
            return start;
        }
        if self.docks.remove(label) && !self.active() {
            self.generation += 1;
            self.latest = Reading::Waiting;
        }
        false
    }
}

static FEED: LazyLock<Mutex<Feed>> = LazyLock::new(Default::default);

#[tauri::command]
pub fn net_rates(window: tauri::WebviewWindow, active: bool) {
    let mut feed = FEED.lock().unwrap_or_else(|e| e.into_inner());
    if !feed.subscribe(window.label(), active) {
        let latest = feed.latest;
        drop(feed);
        if active { let _ = window.emit_to(window.label(), "network:rates", latest); }
        return;
    }
    let generation = feed.generation;
    let app = window.app_handle().clone();
    std::thread::spawn(move || {
        let mut sampler = Sampler::default();
        loop {
            let mut feed = FEED.lock().unwrap_or_else(|e| e.into_inner());
            if feed.generation != generation { return; }
            let reading = sampler.update(Instant::now(), counters());
            feed.latest = reading;
            let docks = feed.docks.clone();
            drop(feed);
            for label in docks {
                let _ = app.emit_to(label.as_str(), "network:rates", reading);
            }
            std::thread::sleep(Duration::from_secs(2));
        }
    });
}

fn endpoint(capture: bool) -> windows::core::Result<windows::Win32::Media::Audio::Endpoints::IAudioEndpointVolume> {
    use windows::Win32::Media::Audio::{IMMDeviceEnumerator, MMDeviceEnumerator, eCapture, eConsole, eRender};
    use windows::Win32::System::Com::{CLSCTX_ALL, CoCreateInstance};
    unsafe {
        let devices: IMMDeviceEnumerator = CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)?;
        devices.GetDefaultAudioEndpoint(if capture { eCapture } else { eRender }, eConsole)?.Activate(CLSCTX_ALL, None)
    }
}

/// Volume: (level 0-100, muted), None without speakers.
#[tauri::command]
pub async fn master_volume() -> Option<(u32, bool)> {
    let _com = crate::icons::ComApartment::enter();
    volume()
}

/// Call inside a COM apartment. Asks for the default output each time, so it follows a change of speakers.
pub fn volume() -> Option<(u32, bool)> {
    unsafe {
        let v = endpoint(false).ok()?;
        Some(((v.GetMasterVolumeLevelScalar().ok()? * 100.0).round() as u32, v.GetMute().ok()?.as_bool()))
    }
}

/// Sets the level (0-100) and/or mute.
#[tauri::command]
pub async fn set_master(level: Option<u32>, muted: Option<bool>) -> Result<(), String> {
    let _com = crate::icons::ComApartment::enter();
    unsafe {
        let v = endpoint(false).map_err(|e| e.message())?;
        if let Some(l) = level {
            v.SetMasterVolumeLevelScalar(l.min(100) as f32 / 100.0, std::ptr::null()).map_err(|e| e.message())?;
        }
        if let Some(m) = muted {
            v.SetMute(m, std::ptr::null()).map_err(|e| e.message())?;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn network_tracks_adapters_independently() {
        let mut sampler = Sampler::default();
        let now = Instant::now();
        let a = [(1, (100, 400)), (2, (9000, 9000))].into();
        assert_eq!(sampler.update(now, Some(a)), Reading::Waiting);
        let b: Counters = [(1, (500, 300)), (3, (99000, 80000))].into();
        assert_eq!(sampler.update(now + Duration::from_secs(2), Some(b.clone())), Reading::Rate(200., 0.));
        assert_eq!(sampler.update(now + Duration::from_secs(4), Some(b)), Reading::Rate(0., 0.));
        assert_eq!(sampler.update(now, None), Reading::Unavailable);
        assert_eq!(sampler.update(now, Some(Counters::new())), Reading::Offline);
        assert_eq!(sampler.update(now, Some([(1, (800, 900))].into())), Reading::Waiting);
    }

    #[test]
    fn network_shares_one_worker_until_last_dock_leaves() {
        let mut feed = Feed::default();
        assert!(feed.subscribe("bar", true));
        assert!(!feed.subscribe("bar-1", true));
        feed.subscribe("bar", false);
        assert!(feed.active());
        feed.subscribe("bar-1", false);
        assert!(!feed.active());
        assert!(feed.subscribe("bar", true));
    }

    #[test]
    fn rates_from_two_samples() {
        assert_eq!(rates((1_000, 500), (3_000, 1_500), 2.0), (1_000.0, 500.0));
        assert_eq!(rates((5_000, 5_000), (1_000, 6_000), 1.0), (0.0, 1_000.0));
        assert_eq!(rates((0, 0), (10, 10), 0.0), (0.0, 0.0));
    }
}
