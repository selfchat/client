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

use serde::{Deserialize, Serialize};
use zeroize::Zeroizing;

use crate::{Core, Error, GifInfo, GifKeyService, Result};

/// Longer than any real key.
const MAX_KEY: usize = 200;
/// Favourites kept, newest first; starring past this is refused.
pub const MAX_FAVORITES: usize = 100;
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
        if gif.id.is_empty() || gif.id.len() > 80 {
            return Err(Error::Protocol("That GIF can't be kept.".into()));
        }
        let gif = GifInfo { title: gif.title.chars().take(100).collect(), ..gif };
        self.with(|s| {
            let have = s.store.gif_favorites()?;
            if !have.iter().any(|g| g.id == gif.id) && have.len() >= MAX_FAVORITES {
                return Err(Error::Protocol(format!("You can keep {MAX_FAVORITES} favourite GIFs. Remove one first.")));
            }
            s.store.add_gif_favorite(&gif, data, crate::now_ms())
        })
    }

    pub fn remove_gif_favorite(&self, id: &str) -> Result<()> {
        self.with(|s| s.store.remove_gif_favorite(id))
    }

    /// A favourite GIF's bytes.
    pub fn gif_favorite_data(&self, id: &str) -> Result<Option<Vec<u8>>> {
        self.with(|s| s.store.gif_favorite_data(id))
    }
}

#[cfg(test)]
mod tests {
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
}
