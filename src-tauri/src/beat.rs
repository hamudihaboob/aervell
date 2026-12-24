//! How loud the playing music is right now, for the island's bars. Windows hands us the sound of the player alone
//! (process loopback), whatever speakers it goes to. Only six numbers leave this file: no sound is kept or sent,
//! and it listens only while the page shows the bars.

use std::sync::Mutex;
use std::sync::mpsc::{Sender, channel};
use std::time::{Duration, Instant};
use tauri::{Emitter, Manager, WebviewWindow};
use windows::Win32::Media::Audio::Endpoints::IAudioMeterInformation;
use windows::Win32::Media::Audio::*;
use windows::Win32::System::Com::StructuredStorage::{PROPVARIANT, PROPVARIANT_0, PROPVARIANT_0_0, PROPVARIANT_0_0_0};
use windows::Win32::System::Com::{BLOB, CLSCTX_ALL, CoCreateInstance};
use windows::Win32::System::Variant::VT_BLOB;
use windows_core::{Interface, Ref, implement};

const RATE: f32 = 44_100.0;
/// Between two looks. Every repaint costs, and 60 a second cost more than 30 without looking much better.
const EVERY: Duration = Duration::from_millis(33);
/// Below this it is silence and not a quiet song: a player at a very low volume was measured at 0.001.
const SILENCE: f32 = 0.000_05;
/// The bars' middles in Hz, from the bass to the cymbals. Six, as on an iPhone.
const BARS: usize = 6;
const BANDS: [f32; BARS] = [70.0, 170.0, 420.0, 1_000.0, 2_500.0, 6_500.0];

/// One band-pass filter (Audio EQ Cookbook, constant peak gain).
struct Band { b0: f32, a1: f32, a2: f32, x: [f32; 2], y: [f32; 2] }

impl Band {
    fn new(hz: f32) -> Self {
        let w = std::f32::consts::TAU * hz / RATE;
        let alpha = w.sin() / 2.8;
        let a0 = 1.0 + alpha;
        Band { b0: alpha / a0, a1: -2.0 * w.cos() / a0, a2: (1.0 - alpha) / a0, x: [0.0; 2], y: [0.0; 2] }
    }
    fn next(&mut self, x: f32) -> f32 {
        let y = self.b0 * (x - self.x[1]) - self.a1 * self.y[0] - self.a2 * self.y[1];
        (self.x, self.y) = ([x, self.x[0]], [y, self.y[0]]);
        y
    }
}

/// Turns sound into the bars, 0 to 1. Each bar runs between its own quietest and loudest moment of the
/// last seconds, so a quiet song, a low volume or a dense mix moves them as much as any other.
struct Meter { bands: [Band; BARS], low: [f32; BARS], top: [f32; BARS], bars: [f32; BARS] }

impl Meter {
    fn new() -> Self {
        Meter { bands: BANDS.map(Band::new), low: [0.0; BARS], top: [0.0; BARS], bars: [0.0; BARS] }
    }
    /// `sound`: left and right by turns, everything since the last look.
    fn feed(&mut self, sound: &[f32]) -> [f32; BARS] {
        let mut sum = [0.0f32; BARS];
        for s in sound.as_chunks::<2>().0 {
            let x = (s[0] + s[1]) / 2.0;
            for (band, sum) in self.bands.iter_mut().zip(&mut sum) { *sum += band.next(x).powi(2); }
        }
        for i in 0..BARS {
            let loud = (sum[i] / (sound.len() / 2).max(1) as f32).sqrt();
            self.top[i] = loud.max(self.top[i] * 0.995).max(SILENCE);
            self.low[i] = loud.min(self.low[i] + (self.top[i] * 0.8 - self.low[i]).max(0.0) * 0.02);
            let level = (loud - self.low[i]) / (self.top[i] - self.low[i]);
            // Up quickly, down softly, and never in one jump.
            self.bars[i] += (level - self.bars[i]) * if level > self.bars[i] { 0.65 } else { 0.26 };
        }
        self.bars
    }
}

#[implement(IActivateAudioInterfaceCompletionHandler)]
struct Done(Sender<()>);

impl IActivateAudioInterfaceCompletionHandler_Impl for Done_Impl {
    fn ActivateCompleted(&self, _: Ref<IActivateAudioInterfaceAsyncOperation>) -> windows_core::Result<()> {
        let _ = self.0.send(());
        Ok(())
    }
}

struct Tap { client: IAudioClient, capture: IAudioCaptureClient }

impl Tap {
    /// The sound of this process and its children.
    fn open(pid: u32) -> windows_core::Result<Tap> {
        let mut params = AUDIOCLIENT_ACTIVATION_PARAMS {
            ActivationType: AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK,
            Anonymous: AUDIOCLIENT_ACTIVATION_PARAMS_0 {
                ProcessLoopbackParams: AUDIOCLIENT_PROCESS_LOOPBACK_PARAMS { TargetProcessId: pid, ProcessLoopbackMode: PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE },
            },
        };
        let blob = BLOB { cbSize: size_of_val(&params) as u32, pBlobData: (&raw mut params).cast() };
        // Never dropped: that would free `params`, which is ours.
        let how = std::mem::ManuallyDrop::new(PROPVARIANT { Anonymous: PROPVARIANT_0 { Anonymous: std::mem::ManuallyDrop::new(PROPVARIANT_0_0 {
            vt: VT_BLOB, wReserved1: 0, wReserved2: 0, wReserved3: 0, Anonymous: PROPVARIANT_0_0_0 { blob } }) } });
        // This virtual device cannot tell its format, so it gets ours.
        let format = WAVEFORMATEX { wFormatTag: 3 /* WAVE_FORMAT_IEEE_FLOAT */, nChannels: 2, nSamplesPerSec: RATE as u32, nAvgBytesPerSec: RATE as u32 * 8,
            nBlockAlign: 8, wBitsPerSample: 32, cbSize: 0 };
        let (tx, rx) = channel();
        let done: IActivateAudioInterfaceCompletionHandler = Done(tx).into();
        unsafe {
            let op = ActivateAudioInterfaceAsync(VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK, &IAudioClient::IID, Some(&*how), &done)?;
            // `params` must outlive the call, so this waits for its end.
            let _ = rx.recv();
            let (mut hr, mut got) = (windows_core::HRESULT(0), None);
            op.GetActivateResult(&mut hr, &mut got)?;
            hr.ok()?;
            let client: IAudioClient = got.ok_or_else(windows_core::Error::empty)?.cast()?;
            client.Initialize(AUDCLNT_SHAREMODE_SHARED, AUDCLNT_STREAMFLAGS_LOOPBACK | AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM, 2_000_000, 0, &format, None)?;
            let capture = client.GetService()?;
            client.Start()?;
            Ok(Tap { client, capture })
        }
    }

    /// Everything that played since the last call.
    fn read(&self, into: &mut Vec<f32>) -> windows_core::Result<()> {
        into.clear();
        unsafe {
            while self.capture.GetNextPacketSize()? > 0 {
                let (mut data, mut frames, mut flags) = (std::ptr::null_mut(), 0, 0);
                self.capture.GetBuffer(&mut data, &mut frames, &mut flags, None, None)?;
                let n = frames as usize * 2;
                if data.is_null() || flags & AUDCLNT_BUFFERFLAGS_SILENT.0 as u32 != 0 { into.resize(into.len() + n, 0.0); }
                else { into.extend_from_slice(std::slice::from_raw_parts(data.cast::<f32>(), n)); }
                self.capture.ReleaseBuffer(frames)?;
            }
        }
        Ok(())
    }
}

impl Drop for Tap {
    fn drop(&mut self) {
        unsafe { let _ = self.client.Stop(); }
    }
}

/// Which of the apps with open sound (process, exe path, how loud) the player is: the one its id names, else the
/// loudest, because some players have an id that says nothing.
fn pick(player: &str, open: &[(u32, String, f32)]) -> Option<u32> {
    let player = player.to_lowercase();
    let named = |exe: &str| std::path::Path::new(exe).file_stem().is_some_and(|s| player.contains(&*s.to_string_lossy()));
    let loudest = |of: &mut dyn Iterator<Item = &(u32, String, f32)>| of.max_by(|a, b| a.2.total_cmp(&b.2)).map(|a| a.0);
    loudest(&mut open.iter().filter(|a| named(&a.1))).or_else(|| loudest(&mut open.iter().filter(|a| a.2 > 0.0)))
}

/// The player's process, on whichever speakers it plays.
fn player() -> Option<u32> {
    let id = crate::media::player()?;
    let mut open = Vec::new();
    unsafe {
        let devices: IMMDeviceEnumerator = CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL).ok()?;
        let all = devices.EnumAudioEndpoints(eRender, DEVICE_STATE_ACTIVE).ok()?;
        for d in 0..all.GetCount().ok()? {
            let Ok(manager) = all.Item(d).and_then(|d| d.Activate::<IAudioSessionManager2>(CLSCTX_ALL, None)) else { continue };
            let Ok(sessions) = manager.GetSessionEnumerator() else { continue };
            for i in 0..sessions.GetCount().unwrap_or(0) {
                let Ok(session) = sessions.GetSession(i) else { continue };
                if session.GetState() != Ok(AudioSessionStateActive) { continue; }
                let Ok(pid) = session.cast::<IAudioSessionControl2>().and_then(|s| s.GetProcessId()) else { continue };
                // Our own listening counts as a session too, as loud as what it hears.
                if pid == std::process::id() { continue; }
                let Some(exe) = crate::volume::exe_of(pid) else { continue };
                let peak = session.cast::<IAudioMeterInformation>().and_then(|m| m.GetPeakValue()).unwrap_or(0.0);
                open.push((pid, exe, peak));
            }
        }
    }
    pick(&id, &open)
}

/// The islands that show the bars now, and whether the one listener for all of them runs.
static LISTENING: Mutex<(Vec<String>, bool)> = Mutex::new((Vec::new(), false));
fn listening() -> std::sync::MutexGuard<'static, (Vec<String>, bool)> {
    LISTENING.lock().unwrap_or_else(|e| e.into_inner())
}

/// The page shows the bars, or no longer does.
#[tauri::command]
pub fn island_listen(window: WebviewWindow, on: bool) {
    {
        let mut l = listening();
        l.0.retain(|w| w != window.label());
        if on { l.0.push(window.label().to_owned()); }
        if !on || std::mem::replace(&mut l.1, true) { return; }
    }
    let app = window.app_handle().clone();
    std::thread::spawn(move || {
        let _com = crate::icons::ComApartment::enter();
        let (mut tap, mut from, mut looked): (Option<Tap>, _, Option<Instant>) = (None, None, None);
        let (mut meter, mut sound, mut sent) = (Meter::new(), Vec::new(), [0.0f32; BARS]);
        loop {
            let to = {
                let mut l = listening();
                if l.0.is_empty() { l.1 = false; return; }
                l.0.clone()
            };
            if looked.is_none_or(|t| t.elapsed() > Duration::from_secs(2)) {
                looked = Some(Instant::now());
                // A closed window no longer says so itself.
                let open = app.webview_windows();
                listening().0.retain(|w| open.contains_key(w));
                // A paused moment closes the player's sound: keep what we have.
                let now = player().or(from);
                if now != from || tap.is_none() {
                    tap = now.and_then(|pid| Tap::open(pid).inspect_err(|e| eprintln!("beat: {e}")).ok());
                    from = now;
                }
            }
            if tap.as_ref().is_some_and(|t| t.read(&mut sound).is_err()) {
                (tap, looked) = (None, Some(Instant::now()));
                sound.clear();
            }
            let bars = meter.feed(&sound);
            // Silence costs no repaint.
            if bars.iter().zip(&sent).any(|(a, b)| (a - b).abs() > 0.02) {
                sent = bars;
                for label in &to { let _ = app.emit_to(label.as_str(), "island:levels", bars); }
            }
            std::thread::sleep(EVERY);
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tone(hz: f32, loud: f32) -> Vec<f32> {
        (0..2940).map(|i| ((i / 2) as f32 * std::f32::consts::TAU * hz / RATE).sin() * loud).collect()
    }

    #[test]
    fn each_bar_follows_its_own_part_of_the_sound() {
        for (i, hz) in BANDS.into_iter().enumerate() {
            let mut m = Meter::new();
            // A song with everything in it first, so each bar knows its loudest.
            let all: Vec<f32> = (0..2940).map(|n| BANDS.map(|hz| tone(hz, 0.2)[n]).iter().sum()).collect();
            for _ in 0..10 { m.feed(&all); }
            for _ in 0..30 { m.feed(&tone(hz, 0.2)); }
            let bars = m.bars;
            assert!(bars[i] > 0.7, "{hz}: {bars:?}");
            assert!((0..BARS).all(|n| n == i || bars[n] < 0.4), "{hz}: {bars:?}");
        }
    }

    #[test]
    fn a_quiet_song_moves_them_as_a_loud_one_and_silence_rests_them() {
        let (mut quiet, mut loud) = (Meter::new(), Meter::new());
        for _ in 0..10 { quiet.feed(&tone(420.0, 0.002)); loud.feed(&tone(420.0, 0.9)); }
        assert!((quiet.bars[2] - loud.bars[2]).abs() < 0.05);
        for _ in 0..40 { loud.feed(&[]); }
        assert!(loud.bars.iter().all(|b| *b < 0.01));
        assert!(Meter::new().feed(&[0.0; 2940]).iter().all(|b| *b == 0.0));
    }

    #[test]
    fn listens_to_the_player_and_not_to_the_loudest_app() {
        let open = [(1, r"c:\game\game.exe".to_string(), 0.9), (2, r"c:\x\spotify.exe".to_string(), 0.1)];
        assert_eq!(pick("SpotifyAB.SpotifyMusic_zpdnekdrzrea0!Spotify", &open), Some(2));
        assert_eq!(pick("308046B0AF4A39CB", &open), Some(1));
        assert_eq!(pick("Spotify.exe", &[]), None);
    }

    /// `cargo test beat::tests::hears_the_player -- --ignored --nocapture` while music plays.
    #[test]
    #[ignore = "needs music playing"]
    fn hears_the_player() {
        let _com = crate::icons::ComApartment::enter();
        // No media watcher runs here: the loudest app.
        let pid = std::env::var("LEVELS_PID").unwrap().parse().unwrap();
        let tap = Tap::open(pid).unwrap();
        let (mut m, mut sound) = (Meter::new(), Vec::new());
        for i in 0..60 {
            std::thread::sleep(EVERY);
            tap.read(&mut sound).unwrap();
            let b = m.feed(&sound);
            if i % 5 == 0 { println!("{} {b:.2?}", sound.len()); }
        }
    }
}
