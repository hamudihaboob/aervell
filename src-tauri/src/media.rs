//! Now playing: the current Windows media session (GSMTC), cached by one watcher thread.

use serde::Serialize;
use std::sync::Mutex;
use std::sync::mpsc::{RecvTimeoutError, channel};
use std::time::Duration;
use tauri::{AppHandle, Emitter};
use windows::Foundation::TypedEventHandler;
use windows::Media::Control::{
    GlobalSystemMediaTransportControlsSession as Session, GlobalSystemMediaTransportControlsSessionManager as Manager,
    GlobalSystemMediaTransportControlsSessionMediaProperties as Props,
    GlobalSystemMediaTransportControlsSessionPlaybackStatus as Status,
};
use windows::Media::MediaPlaybackAutoRepeatMode as Repeat;
use windows::Storage::Streams::DataReader;

#[derive(Serialize, Clone, PartialEq, Debug)]
pub struct Media {
    pub title: String,
    pub artist: String,
    pub album: String,
    pub playing: bool,
    /// MacShell's Now Playing controls: shuffle on, repeat 0 off / 1 one track / 2 the list, and which of them,
    /// and seeking, the player allows.
    pub shuffle: bool,
    pub repeat: u8,
    pub can_shuffle: bool,
    pub can_repeat: bool,
    pub can_seek: bool,
    /// Playback position and track length in seconds, when the player publishes a timeline (0 otherwise), and
    /// when that position was true (Unix ms), so the page can run the clock on between updates.
    pub position: f64,
    pub length: f64,
    pub at: f64,
    pub rate: f64,
    /// The artwork thumbnail's encoded bytes (usually PNG or JPEG).
    pub art: Option<Vec<u8>>,
}

/// None when there is no title: no session, or one that has nothing loaded.
fn to_media(title: &str, artist: &str, playing: bool) -> Option<Media> {
    let title = title.trim();
    (!title.is_empty()).then(|| Media { title: title.into(), artist: artist.trim().into(), playing, art: None, position: 0., length: 0., at: 0., rate: 1.,
        album: String::new(), shuffle: false, repeat: 0, can_shuffle: false, can_repeat: false, can_seek: false })
}

static NOW: Mutex<Option<Media>> = Mutex::new(None);
static SESSION: Mutex<Option<Session>> = Mutex::new(None);

#[tauri::command]
pub fn media() -> Option<Media> {
    NOW.lock().unwrap().clone()
}

pub fn playing() -> bool {
    NOW.lock().unwrap().as_ref().is_some_and(|m| m.playing)
}

/// The playing app's own id, such as "Spotify.exe" or "MSEdge".
pub fn player() -> Option<String> {
    let s = SESSION.lock().unwrap().clone()?;
    s.SourceAppUserModelId().ok().map(|id| id.to_string())
}

/// "toggle" | "next" | "prev" | "pause" | "play" | "shuffle" (flip) | "repeat" (off, list, one track, off) on the current
/// session; fire and forget.
#[tauri::command]
pub fn media_do(what: String) {
    let Some(s) = SESSION.lock().unwrap().clone() else { return };
    let info = || s.GetPlaybackInfo();
    let _ = match what.as_str() {
        "toggle" => s.TryTogglePlayPauseAsync(),
        "next" => s.TrySkipNextAsync(),
        "prev" => s.TrySkipPreviousAsync(),
        "pause" => s.TryPauseAsync(),
        "play" => s.TryPlayAsync(),
        "shuffle" => s.TryChangeShuffleActiveAsync(!info().and_then(|p| p.IsShuffleActive()?.Value()).unwrap_or(false)),
        "repeat" => s.TryChangeAutoRepeatModeAsync(match info().and_then(|p| p.AutoRepeatMode()?.Value()) {
            Ok(Repeat::None) | Err(_) => Repeat::List,
            Ok(Repeat::List) => Repeat::Track,
            _ => Repeat::None,
        }),
        _ => return,
    };
}

/// Moves the current track to `secs`.
#[tauri::command]
pub fn media_seek(secs: f64) {
    let Some(s) = SESSION.lock().unwrap().clone() else { return };
    let _ = s.TryChangePlaybackPositionAsync((secs.max(0.) * 1e7) as i64);
}

fn art(props: &Props) -> Option<Vec<u8>> {
    let stream = props.Thumbnail().ok()?.OpenReadAsync().ok()?.join().ok()?;
    let size = u32::try_from(stream.Size().ok()?).ok().filter(|&n| n > 0 && n <= 4 << 20)?;
    let reader = DataReader::CreateDataReader(&stream).ok()?;
    reader.LoadAsync(size).ok()?.join().ok()?;
    let mut buf = vec![0u8; size as usize];
    reader.ReadBytes(&mut buf).ok()?;
    Some(buf)
}

fn snapshot(s: &Session, prev: &Option<Media>) -> Option<Media> {
    let props = s.TryGetMediaPropertiesAsync().ok()?.join().ok()?;
    let info = s.GetPlaybackInfo().ok();
    let playing = info.as_ref().and_then(|p| p.PlaybackStatus().ok()).is_some_and(|st| st == Status::Playing);
    let artist = props.Artist().map(|a| a.to_string()).unwrap_or_default();
    let mut m = to_media(&props.Title().ok()?.to_string(), &artist, playing)?;
    m.album = props.AlbumTitle().map(|a| a.to_string().trim().to_string()).unwrap_or_default();
    if let Some(p) = &info {
        m.rate = p.PlaybackRate().and_then(|v| v.Value()).ok().filter(|v| v.is_finite() && *v > 0.).unwrap_or(1.);
        m.shuffle = p.IsShuffleActive().and_then(|v| v.Value()).unwrap_or(false);
        m.repeat = match p.AutoRepeatMode().and_then(|v| v.Value()) { Ok(Repeat::Track) => 1, Ok(Repeat::List) => 2, _ => 0 };
        if let Ok(c) = p.Controls() {
            m.can_shuffle = c.IsShuffleEnabled().unwrap_or(false);
            m.can_repeat = c.IsRepeatEnabled().unwrap_or(false);
            m.can_seek = c.IsPlaybackPositionEnabled().unwrap_or(false);
        }
    }
    if let Ok(t) = s.GetTimelineProperties() {
        // TimeSpan ticks are 100 ns; DateTime ticks count 100 ns from 1601.
        let secs = |d: windows::Foundation::TimeSpan| d.Duration as f64 / 1e7;
        let length = t.EndTime().map(secs).unwrap_or(0.) - t.StartTime().map(secs).unwrap_or(0.);
        if length > 0. {
            m.length = length;
            m.position = t.Position().map(secs).unwrap_or(0.);
            m.at = t.LastUpdatedTime().map_or(0., |d| (d.UniversalTime as f64 / 1e4) - 11_644_473_600_000.);
        }
    }
    // Read the thumbnail every time: players often publish a new title with the old cover and send the new cover a
    // moment later under the same title, so caching by title kept the old picture. A failed read keeps the cover
    // of the same track; equal bytes compare equal, so nothing is re-sent.
    m.art = art(&props).or_else(|| prev.as_ref().filter(|p| p.title == m.title && p.artist == m.artist).and_then(|p| p.art.clone()));
    Some(m)
}

/// Keeps the clock right when a player changes between playing and paused without saying where it is: its last report
/// is then older than the pause. `reported` are the player's own position and time of the last look.
fn carry(prev: &Media, reported: (f64, f64), next: &mut Media, now: f64) {
    let same = prev.title == next.title && prev.artist == next.artist && prev.length == next.length;
    if !same || next.length <= 0. || next.at <= 0. || (next.position, next.at) != reported { return; }
    (next.position, next.at) = if prev.playing == next.playing && prev.rate == next.rate {
        (prev.position, prev.at)
    } else {
        let ran = if prev.playing { (now - prev.at).max(0.) * prev.rate / 1000. } else { 0. };
        ((prev.position + ran).min(next.length), now)
    };
}

/// Follows the current session and emits `media:changed` with `Option<Media>` whenever it changes.
pub fn watch(app: AppHandle) {
    std::thread::spawn(move || {
        let Ok(mgr) = Manager::RequestAsync().and_then(|op| op.join()) else { return };
        let (tx, rx) = channel::<()>();
        let poke = tx.clone();
        let _ = mgr.CurrentSessionChanged(&TypedEventHandler::new(move |_, _| { let _ = poke.send(()); Ok(()) }));
        // The session we listen to, with its three event tokens.
        let mut subscribed: Option<(Session, i64, i64, i64)> = None;
        let mut prev: Option<Media> = None;
        let mut reported = (0., 0.);
        let _ = tx.send(());
        loop {
            // Events drive updates; the slow poll catches players that publish without them.
            if let Err(RecvTimeoutError::Disconnected) = rx.recv_timeout(Duration::from_secs(5)) {
                return;
            }
            std::thread::sleep(Duration::from_millis(60));
            while rx.try_recv().is_ok() {}
            let session = mgr.GetCurrentSession().ok();
            let changed_session = subscribed.as_ref().map(|s| &s.0) != session.as_ref();
            if changed_session {
                if let Some((old, a, b, c)) = subscribed.take() {
                    let _ = old.RemoveMediaPropertiesChanged(a);
                    let _ = old.RemovePlaybackInfoChanged(b);
                    let _ = old.RemoveTimelinePropertiesChanged(c);
                }
                if let Some(s) = &session {
                    let (p1, p2, p3) = (tx.clone(), tx.clone(), tx.clone());
                    let a = s.MediaPropertiesChanged(&TypedEventHandler::new(move |_, _| { let _ = p1.send(()); Ok(()) }));
                    let b = s.PlaybackInfoChanged(&TypedEventHandler::new(move |_, _| { let _ = p2.send(()); Ok(()) }));
                    // A seek or a new track moves the timeline; the widget runs the clock between updates.
                    let c = s.TimelinePropertiesChanged(&TypedEventHandler::new(move |_, _| { let _ = p3.send(()); Ok(()) }));
                    if let (Ok(a), Ok(b), Ok(c)) = (a, b, c) {
                        subscribed = Some((s.clone(), a, b, c));
                    }
                }
            }
            let mut next = session.as_ref().and_then(|s| snapshot(s, &prev));
            if let Some(n) = &mut next {
                let raw = (n.position, n.at);
                let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0., |d| d.as_secs_f64() * 1000.);
                if !changed_session && let Some(p) = &prev { carry(p, reported, n, now); }
                reported = raw;
            }
            *SESSION.lock().unwrap() = session;
            if next != prev {
                *NOW.lock().unwrap() = next.clone();
                let _ = app.emit("media:changed", &next);
                prev = next;
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_pause_the_player_does_not_place_keeps_the_clock() {
        let at = |playing, position, at| super::Media { playing, position, at, length: 200., ..super::to_media("Song", "A", playing).unwrap() };
        let raw = (50., 1_000.);
        // Played 10 s past the last report, then paused without a new one.
        let mut paused = at(false, 50., 1_000.);
        super::carry(&at(true, 50., 1_000.), raw, &mut paused, 11_000.);
        assert_eq!((paused.position, paused.at), (60., 11_000.));
        // A minute later it plays on from there, not from a minute further.
        let mut on = at(true, 50., 1_000.);
        super::carry(&paused, raw, &mut on, 71_000.);
        assert_eq!((on.position, on.at), (60., 71_000.));
        // Looking again changes nothing, and a new report wins.
        let mut again = at(true, 50., 1_000.);
        super::carry(&on, raw, &mut again, 75_000.);
        assert_eq!((again.position, again.at), (60., 71_000.));
        let mut told = at(true, 90., 80_000.);
        super::carry(&on, raw, &mut told, 80_050.);
        assert_eq!((told.position, told.at), (90., 80_000.));
    }

    #[test]
    fn media_from_none_session_is_none() {
        assert!(to_media("", "Artist", true).is_none());
        assert!(to_media("   ", "", false).is_none());
        let m = to_media("Song", "Artist", true).unwrap();
        assert_eq!((m.title.as_str(), m.artist.as_str(), m.playing, m.art.is_none()), ("Song", "Artist", true, true));
    }
}
