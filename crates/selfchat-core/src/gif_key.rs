//! Your own GIF keys and favourite GIFs.
//!
//! A KLIPY key, a GIPHY key or both, set up in the app and kept in this
//! device's key store (never synced, never in a backup). The built-in
//! mailbox searches GIFs with them, and so does searching directly; with
//! both, searches ask both services.
//!
//! Favourites are GIFs you starred in the picker, kept whole in this
//! device's encrypted database, so they can be sent again without
//! searching (search results are only remembered for a while).
//!
//! They follow you to your other devices: starring or unstarring one sends
//! a note ([`OwnNote::GifFavorite`]), too small for the GIF itself, so the
//! GIF goes as a file: sealed with a key only your devices have, kept next
//! to the files in messages, and fetched from whichever of your devices has
//! it, like a file in a message.

use serde::{Deserialize, Serialize};
use zeroize::Zeroizing;

use crate::own::OwnNote;
use crate::{crypto, Core, CoreEvent, Error, GifInfo, GifKeyService, Result, Session};

const LABEL_FAVORITES: &str = "selfchat/gif-favorites/v1";
const AAD: &[u8] = b"selfchat/gif-favorite/v1";

/// Longer than any real key.
const MAX_KEY: usize = 200;
/// Favourites kept, newest first; starring past this is refused.
pub const MAX_FAVORITES: usize = 100;

/// Whether a GIF can be kept as a favourite: an id the picker gives, and
/// the GIF itself, not empty and not too big.
pub(crate) fn favorite_fits(gif: &GifInfo, data: &[u8]) -> bool {
    !gif.id.is_empty() && gif.id.len() <= 80 && !data.is_empty() && data.len() <= MAX_FAVORITE_BYTES
}
/// The biggest GIF kept as a favourite.
const MAX_FAVORITE_BYTES: usize = 15 * 1024 * 1024;

fn entry(service: GifKeyService) -> &'static str {
    match service {
        GifKeyService::Klipy => "gif-key-klipy",
        GifKeyService::Giphy => "gif-key-giphy",
    }
}

const SERVICES: [GifKeyService; 2] = [GifKeyService::Klipy, GifKeyService::Giphy];

#[derive(Serialize, Deserialize)]
struct Saved {
    key: String,
}

impl Core {
    /// Your GIF keys, KLIPY first.
    pub fn gif_keys(&self) -> Result<Vec<(GifKeyService, Zeroizing<String>)>> {
        let mut out = Vec::new();
        for service in SERVICES {
            if let Some(raw) = self.secrets.entry(entry(service)).get()? {
                if let Ok(saved) = serde_json::from_str::<Saved>(&raw) {
                    out.push((service, Zeroizing::new(saved.key)));
                }
            }
        }
        Ok(out)
    }

    /// Which services you have a GIF key for, without the keys.
    pub fn gif_key_services(&self) -> Result<Vec<GifKeyService>> {
        Ok(self.gif_keys()?.into_iter().map(|(s, _)| s).collect())
    }

    /// Keeps a GIF key on this device, replacing that service's old one.
    /// The app checks it works first.
    pub fn set_gif_key(&self, service: GifKeyService, key: &str) -> Result<()> {
        let key = key.trim();
        if key.is_empty() || key.len() > MAX_KEY || !key.chars().all(|c| c.is_ascii_graphic()) {
            return Err(Error::Protocol("That doesn't look like a GIF key.".into()));
        }
        let raw = Zeroizing::new(serde_json::to_string(&Saved { key: key.to_owned() })?);
        self.secrets.entry(entry(service)).set(&raw)
    }

    /// Forgets one service's GIF key on this device.
    pub fn remove_gif_key(&self, service: GifKeyService) -> Result<()> {
        self.secrets.entry(entry(service)).delete()
    }

    /// Your favourite GIFs, newest first.
    pub fn gif_favorites(&self) -> Result<Vec<GifInfo>> {
        self.with(|s| s.store.gif_favorites())
    }

    /// Stars a GIF: `data` is the whole GIF, as the picker fetched it.
    pub fn add_gif_favorite(&self, gif: GifInfo, data: &[u8]) -> Result<()> {
        if data.is_empty() || data.len() > MAX_FAVORITE_BYTES {
            return Err(Error::Protocol("That GIF is too big to keep.".into()));
        }
        if !favorite_fits(&gif, data) {
            return Err(Error::Protocol("That GIF can't be kept.".into()));
        }
        let gif = GifInfo { title: gif.title.chars().take(100).collect(), ..gif };
        self.with(|s| {
            if s.store.has_gif_favorite(&gif.id)? {
                return Ok(());
            }
            if s.store.gif_favorite_count()? as usize >= MAX_FAVORITES {
                return Err(Error::Protocol(format!("You can keep {MAX_FAVORITES} favourite GIFs. Remove one first.")));
            }
            let at = crate::now_ms();
            s.store.add_gif_favorite(&gif, data, at)?;
            // The copy your other devices fetch.
            let sealed = crypto::seal(&s.words.derive(LABEL_FAVORITES), data, AAD)?;
            let blob = blake3::hash(&sealed).to_hex().to_string();
            std::fs::create_dir_all(self.files_dir())?;
            std::fs::write(self.blob_file(&blob), &sealed)?;
            s.store.set_gif_favorite_blob(&gif.id, &blob, sealed.len() as u64)?;
            self.tell_own(s, &OwnNote::GifFavorite { gif, blob, size: sealed.len() as u64, at })
        })
    }

    pub fn remove_gif_favorite(&self, id: &str) -> Result<()> {
        self.with(|s| {
            self.drop_gif_favorite(s, id)?;
            self.tell_own(s, &OwnNote::GifFavoriteRemoved { id: id.to_owned() })
        })
    }

    fn drop_gif_favorite(&self, s: &Session, id: &str) -> Result<()> {
        if let Some(blob) = s.store.gif_favorite_blob(id)? {
            self.remove_blobs(&[blob]);
        }
        s.store.remove_gif_favorite(id)
    }

    /// A favourite starred on another of your devices: kept here once its
    /// copy arrives.
    pub(crate) fn apply_gif_favorite(&self, s: &Session, gif: GifInfo, blob: &str, size: u64, at: i64) -> Result<()> {
        if gif.id.is_empty() || gif.id.len() > 80 || !crate::files::is_hex_id(blob) || size == 0 || size > (MAX_FAVORITE_BYTES + 64) as u64 {
            return Err(Error::Protocol("A favourite GIF couldn't be read.".into()));
        }
        if s.store.has_gif_favorite(&gif.id)? || s.store.gif_favorite_count()? as usize >= MAX_FAVORITES {
            return Ok(());
        }
        let gif = GifInfo { title: gif.title.chars().take(100).collect(), ..gif };
        s.store.add_waiting_gif_favorite(&gif, blob, size, at)?;
        // Already here (starred, unstarred and starred again): use it.
        if self.has_blob(blob) {
            self.open_gif_favorite(s, blob)?;
        }
        self.wake();
        Ok(())
    }

    /// A favourite unstarred on another of your devices.
    pub(crate) fn apply_gif_favorite_removed(&self, s: &Session, id: &str) -> Result<()> {
        self.drop_gif_favorite(s, id)
    }

    /// Whether a file is a copy of one of your favourite GIFs, which only
    /// your own devices may fetch.
    pub(crate) fn is_gif_favorite_blob(&self, s: &Session, blob: &str) -> Result<bool> {
        s.store.is_gif_favorite_blob(blob)
    }

    /// A favourite's copy arrived: open it and keep the GIF.
    pub(crate) fn gif_favorite_arrived(&self, blob: &str) -> Result<()> {
        self.with(|s| {
            if s.store.is_gif_favorite_blob(blob)? {
                self.open_gif_favorite(s, blob)?;
            }
            Ok(())
        })
    }

    fn open_gif_favorite(&self, s: &Session, blob: &str) -> Result<()> {
        let sealed = std::fs::read(self.blob_file(blob))?;
        let data = match crypto::open(&s.words.derive(LABEL_FAVORITES), &sealed, AAD) {
            Ok(d) => d,
            // Starred before you replaced your recovery words.
            Err(e) => match Self::retired_words(s) {
                Some(old) => crypto::open(&old.derive(LABEL_FAVORITES), &sealed, AAD)?,
                None => return Err(e),
            },
        };
        if data.is_empty() || data.len() > MAX_FAVORITE_BYTES {
            return Err(Error::Protocol("A favourite GIF couldn't be read.".into()));
        }
        if s.store.fill_gif_favorite(blob, &data)? {
            self.emit(CoreEvent::GifFavorites);
        }
        Ok(())
    }

    /// A favourite GIF's bytes.
    pub fn gif_favorite_data(&self, id: &str) -> Result<Option<Vec<u8>>> {
        self.with(|s| s.store.gif_favorite_data(id))
    }
}

#[cfg(test)]
mod tests {
    use crate::own::OwnNote;
    use crate::tests::core;
    use crate::{GifInfo, GifKeyService};

    #[test]
    fn gif_keys_are_kept_and_forgotten_per_service() {
        let dir = tempfile::tempdir().unwrap();
        let (c, _) = core(dir.path());
        assert!(c.gif_keys().unwrap().is_empty());
        assert!(c.set_gif_key(GifKeyService::Giphy, "  ").is_err());
        assert!(c.set_gif_key(GifKeyService::Giphy, "has space").is_err());
        c.set_gif_key(GifKeyService::Giphy, " abc123 ").unwrap();
        c.set_gif_key(GifKeyService::Klipy, "k1").unwrap();
        let keys: Vec<(GifKeyService, String)> = c.gif_keys().unwrap().into_iter().map(|(s, k)| (s, k.to_string())).collect();
        assert_eq!(keys, vec![(GifKeyService::Klipy, "k1".to_string()), (GifKeyService::Giphy, "abc123".to_string())]);
        c.remove_gif_key(GifKeyService::Klipy).unwrap();
        assert_eq!(c.gif_key_services().unwrap(), vec![GifKeyService::Giphy]);
    }

    #[test]
    fn favourite_gifs_are_kept_whole() {
        let dir = tempfile::tempdir().unwrap();
        let (c, _) = core(dir.path());
        c.create_account("Alice", "#c8f542").unwrap();
        let gif = |id: &str| GifInfo { id: id.into(), title: "Cat waves".into(), width: 320, height: 240 };
        c.add_gif_favorite(gif("klipy-1"), b"GIF89a one").unwrap();
        c.add_gif_favorite(gif("giphy-2"), b"GIF89a two").unwrap();
        // Starring one again keeps one copy.
        c.add_gif_favorite(gif("klipy-1"), b"GIF89a one").unwrap();
        let ids: Vec<String> = c.gif_favorites().unwrap().into_iter().map(|g| g.id).collect();
        assert_eq!(ids, ["giphy-2", "klipy-1"], "newest first");
        assert_eq!(c.gif_favorite_data("giphy-2").unwrap().as_deref(), Some(&b"GIF89a two"[..]));
        assert!(c.add_gif_favorite(gif("empty"), b"").is_err());
        c.remove_gif_favorite("klipy-1").unwrap();
        assert_eq!(c.gif_favorites().unwrap().len(), 1);
        assert!(c.gif_favorite_data("klipy-1").unwrap().is_none());
    }

    /// Alice's laptop and phone, each knowing the other.
    fn two_devices() -> ((crate::Core, tempfile::TempDir), (crate::Core, tempfile::TempDir)) {
        let (d1, d2) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let (laptop, _) = core(d1.path());
        laptop.create_account("Alice", "#c8f542").unwrap();
        let (phone, _) = core(d2.path());
        let words = laptop.recovery_words().unwrap().join(" ");
        phone.restore_account(&words, "Alice", "#c8f542", None).unwrap();
        let ids = [&laptop, &phone].map(|c| c.with(|s| Ok(s.my_device())).unwrap());
        laptop.with(|s| s.store.put_my_device(&ids[1], "Alice's phone", 0)).unwrap();
        phone.with(|s| s.store.put_my_device(&ids[0], "Alice's laptop", 0)).unwrap();
        ((laptop, d1), (phone, d2))
    }

    /// The favourite GIF notes a device queued, delivered to another.
    fn deliver_favorites(from: &crate::Core, to: &crate::Core) {
        let notes = from
            .with(|s| {
                let key = s.words.derive("selfchat/own-notes/v1");
                let mut out = Vec::new();
                for row in s.store.outbox_rows()? {
                    if let Ok(selfchat_proto::dm::Request::Own { sealed, .. }) = serde_json::from_str(&row) {
                        let plain = crate::crypto::open(&key, &selfchat_proto::dm::decode_bytes(&sealed)?, b"selfchat/own-note/v1")?;
                        let note: OwnNote = serde_json::from_slice(&plain)?;
                        if matches!(note, OwnNote::GifFavorite { .. } | OwnNote::GifFavoriteRemoved { .. }) {
                            out.push(sealed);
                        }
                    }
                }
                Ok(out)
            })
            .unwrap();
        let cert = from.with(|s| Ok(s.cert.clone())).unwrap();
        for sealed in notes {
            to.with(|s| to.handle_own(s, &cert, &sealed)).unwrap();
        }
    }

    #[test]
    fn favourite_gifs_reach_your_other_devices() {
        let ((laptop, _d1), (phone, _d2)) = two_devices();
        let bytes = b"GIF89a a cat waving".repeat(1000);
        laptop.add_gif_favorite(GifInfo { id: "klipy-7".into(), title: "Cat waves".into(), width: 320, height: 240 }, &bytes).unwrap();
        deliver_favorites(&laptop, &phone);
        // Heard of, but not shown until the GIF itself arrives.
        assert!(phone.gif_favorites().unwrap().is_empty());
        let want = phone.blob_wants().unwrap().into_iter().find(|w| w.chat_id.is_empty()).expect("the phone wants the GIF");
        let laptop_id = laptop.with(|s| Ok(s.my_device())).unwrap();
        assert_eq!(want.sources, vec![laptop_id]);
        // Fetched from the laptop like a file in a message: only by Alice.
        let me = laptop.with(|s| Ok(s.me())).unwrap();
        let mut offset = 0;
        loop {
            let part = laptop.with(|s| laptop.blob_chunk(s, &me, &want.id, offset)).unwrap();
            let selfchat_proto::dm::Response::Blob { data, total } = part else { panic!("the laptop serves it: {part:?}") };
            let bytes = selfchat_proto::dm::decode_bytes(&data).unwrap();
            phone.append_part(&want.id, offset, &bytes).unwrap();
            offset += bytes.len() as u64;
            if offset >= total {
                break;
            }
        }
        let stranger = laptop.with(|s| laptop.blob_chunk(s, "someone-else", &want.id, 0)).unwrap();
        assert!(matches!(stranger, selfchat_proto::dm::Response::Error { .. }));
        assert!(phone.finish_part(&want.id, "").unwrap());
        let ids: Vec<String> = phone.gif_favorites().unwrap().into_iter().map(|g| g.id).collect();
        assert_eq!(ids, vec!["klipy-7".to_string()]);
        assert_eq!(phone.gif_favorite_data("klipy-7").unwrap().as_deref(), Some(&bytes[..]));
        assert!(phone.blob_wants().unwrap().iter().all(|w| !w.chat_id.is_empty()));

        // Unstarring reaches the laptop too.
        phone.remove_gif_favorite("klipy-7").unwrap();
        deliver_favorites(&phone, &laptop);
        assert!(laptop.gif_favorites().unwrap().is_empty());
        assert!(!laptop.has_blob(&want.id));
    }

}
