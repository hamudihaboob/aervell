//! Files a browser is downloading, seen from the Downloads folder alone: browsers write to a partial file and rename
//! it at the end. No browser data is read, so the full size is not known.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

/// Chrome, Edge and other Chromium browsers; Firefox; Opera.
const PARTIAL: [&str; 3] = ["crdownload", "part", "opdownload"];
/// No growth for this long: paused, or left behind.
const STILL: Duration = Duration::from_secs(20);

#[derive(Clone, Debug, PartialEq, serde::Serialize)]
pub struct Download {
    /// The file's own number on its disk: a rename keeps it. As text, because a JS number is too short for it.
    id: String,
    /// None while the browser has not given the file its name.
    name: Option<String>,
    bytes: u64,
    /// Bytes a second.
    rate: u64,
    path: String,
    done: bool,
}

struct Seen {
    name: Option<String>,
    bytes: u64,
    grew: Option<Instant>,
    rate: f64,
}

/// One look at a file: number, path, size.
type File = (u64, PathBuf, u64);

fn is_partial(p: &Path) -> bool {
    p.extension().and_then(|e| e.to_str()).is_some_and(|e| PARTIAL.contains(&e.to_ascii_lowercase().as_str()))
}

/// "Project.zip.crdownload" is Project.zip. Chrome writes "Unconfirmed 123456.crdownload" while it checks a file, and
/// Firefox "Project.x1Yz_-9A.zip.part".
fn name_of(p: &Path) -> Option<String> {
    let stem = p.file_stem()?.to_str()?;
    if p.extension().is_some_and(|e| e.eq_ignore_ascii_case("part")) {
        let mut parts: Vec<&str> = stem.split('.').collect();
        if let Some(i) = parts.iter().skip(1).rposition(|s| s.len() == 8 && s.bytes().all(|b| b.is_ascii_alphanumeric() || b"_-".contains(&b))) {
            // Only the last or the one before the extension can be Firefox's.
            if i + 1 >= parts.len().saturating_sub(2) { parts.remove(i + 1); }
        }
        return Some(parts.join("."));
    }
    let random = stem.strip_prefix("Unconfirmed ").is_some_and(|n| n.bytes().all(|b| b.is_ascii_digit()));
    (!random).then(|| stem.to_owned())
}

/// Through a handle: the folder's own listing shows an old size while a file is being written.
fn look(p: &Path) -> Option<File> {
    use std::os::windows::{fs::OpenOptionsExt, io::AsRawHandle};
    use windows::Win32::Foundation::HANDLE;
    use windows::Win32::Storage::FileSystem::{BY_HANDLE_FILE_INFORMATION, GetFileInformationByHandle};
    // No access asked for and everything shared, so a browser never notices.
    let f = std::fs::OpenOptions::new().access_mode(0).share_mode(7).open(p).ok()?;
    let mut i = BY_HANDLE_FILE_INFORMATION::default();
    unsafe { GetFileInformationByHandle(HANDLE(f.as_raw_handle()), &mut i).ok()?; }
    let wide = |high: u32, low: u32| u64::from(high) << 32 | u64::from(low);
    Some((wide(i.nFileIndexHigh, i.nFileIndexLow), p.to_owned(), wide(i.nFileSizeHigh, i.nFileSizeLow)))
}

/// Windows' mark for a file from the internet, on one that is new here: a renamed or moved file keeps its age.
fn just_downloaded(p: &Path) -> bool {
    let new = std::fs::metadata(p).and_then(|m| m.created()).is_ok_and(|t| t.elapsed().is_ok_and(|e| e < Duration::from_secs(10)));
    let mut mark = p.as_os_str().to_owned();
    mark.push(":Zone.Identifier");
    new && std::fs::metadata(mark).is_ok()
}

fn paths(dir: &Path) -> Option<Vec<PathBuf>> {
    Some(std::fs::read_dir(dir).ok()?.flatten().map(|e| e.path()).collect())
}

#[derive(Default)]
pub struct Watch {
    seen: HashMap<u64, Seen>,
    /// Partial files from before the first look are old until they grow.
    begun: bool,
    /// Every name at the last look, to find a file that came and was whole in between.
    names: HashSet<PathBuf>,
}

impl Watch {
    /// Every download that is moving, and once each one that just ended with its file in place.
    pub fn step(&mut self, dir: &Path, now: Instant) -> Vec<Download> {
        // Unreadable is not empty: nothing ended then.
        let Some(all) = paths(dir) else { return Vec::new() };
        let partial: Vec<File> = all.iter().filter(|p| is_partial(p)).filter_map(|p| look(p)).collect();
        let gone = self.seen.keys().any(|id| !partial.iter().any(|f| f.0 == *id));
        let whole = if gone { all.iter().filter(|p| !is_partial(p)).filter_map(|p| look(p)).collect() } else { Vec::new() };
        let quick: Vec<PathBuf> = if self.begun { all.iter().filter(|p| !is_partial(p) && !self.names.contains(*p) && just_downloaded(p)).cloned().collect() } else { Vec::new() };
        self.names = all.into_iter().collect();
        let mut out = self.update(partial, whole, now);
        for (id, path, bytes) in quick.iter().filter_map(|p| look(p)) {
            let path = path.to_string_lossy().into_owned();
            if bytes == 0 || out.iter().any(|d| d.path == path) { continue; }
            let name = Path::new(&path).file_name().map(|n| n.to_string_lossy().into_owned());
            out.push(Download { id: id.to_string(), name, bytes, rate: 0, path, done: true });
        }
        out
    }

    fn update(&mut self, partial: Vec<File>, whole: Vec<File>, now: Instant) -> Vec<Download> {
        let begun = std::mem::replace(&mut self.begun, true);
        let mut out = Vec::new();
        self.seen.retain(|id, s| {
            if partial.iter().any(|f| f.0 == *id) { return true; }
            if let Some((_, path, bytes)) = whole.iter().find(|f| f.0 == *id) {
                let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).or(s.name.take());
                out.push(Download { id: id.to_string(), name, bytes: *bytes, rate: 0, path: path.to_string_lossy().into_owned(), done: true });
            }
            false
        });
        for (id, path, bytes) in partial {
            let s = self.seen.entry(id).or_insert_with(|| Seen { name: None, bytes, grew: begun.then_some(now), rate: 0.0 });
            s.name = name_of(&path);
            if bytes > s.bytes {
                if let Some(t) = s.grew {
                    let fresh = (bytes - s.bytes) as f64 / now.duration_since(t).as_secs_f64().max(0.1);
                    s.rate = if s.rate == 0.0 { fresh } else { s.rate * 0.6 + fresh * 0.4 };
                }
                (s.bytes, s.grew) = (bytes, Some(now));
            }
            if s.grew.is_some_and(|t| now.duration_since(t) < STILL) {
                out.push(Download { id: id.to_string(), name: s.name.clone(), bytes, rate: s.rate as u64, path: path.to_string_lossy().into_owned(), done: false });
            }
        }
        out
    }
}

pub fn folder() -> Option<PathBuf> {
    crate::tray::known_folder("{374DE290-123F-4565-9164-39C4925E467B}").map(PathBuf::from)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_partial_file_has_the_name_it_will_get() {
        let name = |s: &str| name_of(Path::new(s));
        assert_eq!(name(r"C:\d\Project.zip.crdownload").as_deref(), Some("Project.zip"));
        assert_eq!(name(r"C:\d\Unconfirmed 482913.crdownload"), None);
        assert_eq!(name(r"C:\d\Project.x1Yz_-9A.zip.part").as_deref(), Some("Project.zip"));
        assert_eq!(name(r"C:\d\Project.zip.part").as_deref(), Some("Project.zip"));
        assert_eq!(name(r"C:\d\my.document.about.cats.pdf.part").as_deref(), Some("my.document.about.cats.pdf"));
    }

    #[test]
    fn a_download_runs_ends_and_is_told_once() {
        let dir = std::env::temp_dir().join(format!("studio-downloads-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let (old, part, file) = (dir.join("old.iso.crdownload"), dir.join("Unconfirmed 12.crdownload"), dir.join("Project.zip"));
        std::fs::write(&old, [0; 10]).unwrap();
        let (mut w, t) = (Watch::default(), Instant::now());
        assert_eq!(w.step(&dir, t), []);
        std::fs::write(&part, [0; 1000]).unwrap();
        let s = w.step(&dir, t + Duration::from_secs(1));
        assert_eq!((s.len(), s[0].name.clone(), s[0].bytes, s[0].done), (1, None, 1000, false));
        std::fs::write(&part, [0; 3000]).unwrap();
        assert_eq!(w.step(&dir, t + Duration::from_secs(2))[0].rate, 2000);
        // Paused.
        assert_eq!(w.step(&dir, t + Duration::from_secs(60)), []);
        std::fs::rename(&part, &file).unwrap();
        let s = w.step(&dir, t + Duration::from_secs(61));
        assert_eq!((s.len(), s[0].name.as_deref(), s[0].done), (1, Some("Project.zip"), true));
        assert_eq!(w.step(&dir, t + Duration::from_secs(62)), []);
        // Cancelled: the partial file is deleted, and nothing is told.
        std::fs::write(&part, [0; 5]).unwrap();
        assert_eq!(w.step(&dir, t + Duration::from_secs(63)).len(), 1);
        std::fs::remove_file(&part).unwrap();
        assert_eq!(w.step(&dir, t + Duration::from_secs(64)), []);
        // One that was whole before we looked, and one that no browser brought.
        std::fs::write(dir.join("notes.txt"), "a").unwrap();
        std::fs::write(dir.join("small.pdf"), "abc").unwrap();
        std::fs::write(dir.join("small.pdf:Zone.Identifier"), "[ZoneTransfer]").unwrap();
        let s = w.step(&dir, t + Duration::from_secs(65));
        assert_eq!((s.len(), s[0].name.as_deref(), s[0].done), (1, Some("small.pdf"), true));
        assert_eq!(w.step(&dir, t + Duration::from_secs(66)), []);
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
