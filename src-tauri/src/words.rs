//! The lyrics that come with the person's own music files: an .lrc file beside the song, or the text saved inside it.
use std::path::Path;

/// Lyrics of the file with this title, or nothing. Windows Search finds the file, so only indexed folders of the
/// profile count.
#[tauri::command(async)]
pub fn own_lyrics(title: String, artist: String) -> Option<String> {
    find(title.trim(), artist.trim())
}

fn find(title: &str, artist: &str) -> Option<String> {
    use windows::Win32::Storage::EnhancedStorage::{PKEY_Music_Artist, PKEY_Title};
    use windows::Win32::System::Com::{CLSCTX_INPROC_SERVER, CoCreateInstance};
    use windows::Win32::System::Search::Common::COP_EQUAL;
    use windows::Win32::System::Search::{CONDITION_CREATION_DEFAULT, ConditionFactory, ICondition, IConditionFactory2};
    use windows::Win32::UI::Shell::*;
    use windows::core::{HSTRING, Interface};
    if title.is_empty() { return None; }
    let _com = crate::icons::ComApartment::enter();
    let start = std::time::Instant::now();
    unsafe {
        let conditions: IConditionFactory2 = CoCreateInstance(&ConditionFactory, None, CLSCTX_INPROC_SERVER).ok()?;
        let named: ICondition = conditions.CreateStringLeaf(&PKEY_Title, COP_EQUAL, &HSTRING::from(title), None, CONDITION_CREATION_DEFAULT).ok()?;
        let search: ISearchFolderItemFactory = CoCreateInstance(&SearchFolderItemFactory, None, CLSCTX_INPROC_SERVER).ok()?;
        let profile: IShellItem = SHGetKnownFolderItem(&FOLDERID_Profile, KF_FLAG_DEFAULT, None).ok()?;
        search.SetScope(&SHCreateShellItemArrayFromShellItem::<_, IShellItemArray>(&profile).ok()?).ok()?;
        search.SetCondition(&named).ok()?;
        let folder: IShellItem = search.GetShellItem().ok()?;
        let items: IEnumShellItems = folder.BindToHandler(None, &BHID_EnumItems).ok()?;
        while start.elapsed().as_secs() < 2 {
            let (mut one, mut n) = ([None], 0);
            if items.Next(&mut one, Some(&mut n)).is_err() || n == 0 { break; }
            let Some(item) = one[0].take().and_then(|i| i.cast::<IShellItem2>().ok()) else { break };
            let by = item.GetString(&PKEY_Music_Artist).ok().map(|s| owned(s)).unwrap_or_default();
            if !same_artist(&by, artist) { continue; }
            let Ok(path) = item.GetDisplayName(SIGDN_FILESYSPATH) else { continue };
            if let Some(words) = of_file(Path::new(&owned(path))) { return Some(words); }
        }
    }
    None
}

unsafe fn owned(s: windows::core::PWSTR) -> String {
    let text = unsafe { s.to_string() }.unwrap_or_default();
    unsafe { windows::Win32::System::Com::CoTaskMemFree(Some(s.0 as _)) };
    text
}

/// A player may name one of several artists, or none.
fn same_artist(file: &str, player: &str) -> bool {
    let (a, b) = (file.to_lowercase(), player.to_lowercase());
    a.is_empty() || b.is_empty() || a.contains(&b) || a.split(';').any(|one| b.contains(one.trim()))
}

fn of_file(path: &Path) -> Option<String> {
    let beside = path.with_extension("lrc");
    // Far more than any song has; whatever is larger is something else.
    if std::fs::metadata(&beside).is_ok_and(|m| m.len() < 1 << 20)
        && let Ok(bytes) = std::fs::read(&beside) { return some(&String::from_utf8_lossy(&bytes)); }
    use windows::Win32::Storage::EnhancedStorage::PKEY_Music_Lyrics;
    use windows::Win32::UI::Shell::{IShellItem2, SHCreateItemFromParsingName};
    use windows::core::HSTRING;
    let _com = crate::icons::ComApartment::enter();
    let item: IShellItem2 = unsafe { SHCreateItemFromParsingName(&HSTRING::from(path), None) }.ok()?;
    some(&unsafe { item.GetString(&PKEY_Music_Lyrics).map(|s| owned(s)) }.ok()?)
}

fn some(text: &str) -> Option<String> {
    let text = text.trim_start_matches('\u{feff}').trim();
    (!text.is_empty()).then(|| text.to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_file_beside_the_song_comes_before_the_text_inside() {
        let dir = std::env::temp_dir().join(format!("aervell-words-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        // An MP3 with one USLT tag and silent frames (MPEG 1 layer 3, 128 kbit/s, 44.1 kHz).
        let mut text = vec![0u8];
        text.extend(b"eng\0from the tag");
        let size = |n: usize| [(n >> 21) as u8 & 127, (n >> 14) as u8 & 127, (n >> 7) as u8 & 127, n as u8 & 127];
        let mut frame = b"USLT".to_vec();
        frame.extend((text.len() as u32).to_be_bytes());
        frame.extend([0, 0]);
        frame.extend(&text);
        let mut mp3 = b"ID3\x03\0\0".to_vec();
        mp3.extend(size(frame.len()));
        mp3.extend(&frame);
        for _ in 0..40 { mp3.extend([0xFF, 0xFB, 0x90, 0x64]); mp3.extend([0; 413]); }
        let song = dir.join("song.mp3");
        std::fs::write(&song, mp3).unwrap();
        assert_eq!(of_file(&song).as_deref(), Some("from the tag"));
        std::fs::write(dir.join("song.lrc"), "\u{feff}[00:01.00]beside\r\n").unwrap();
        assert_eq!(of_file(&song).as_deref(), Some("[00:01.00]beside"));
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn artists_match_by_any_name() {
        assert!(same_artist("A; Bee", "bee") && same_artist("Bee", "A, Bee") && same_artist("", "x") && same_artist("x", ""));
        assert!(!same_artist("Bee", "Cee"));
    }
}
