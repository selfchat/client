//! Your own GIF key: a KLIPY or GIPHY API key you set up in the app, kept
//! in this device's key store (never synced, never in a backup). The
//! built-in mailbox searches GIFs with it, and so does searching directly.

use serde::{Deserialize, Serialize};
use zeroize::Zeroizing;

use crate::{Core, Error, GifKeyService, Result};

/// The key store entry beside the device's own secrets.
const ENTRY: &str = "gif-key";
/// Longer than any real key.
const MAX_KEY: usize = 200;

#[derive(Serialize, Deserialize)]
struct Saved {
    service: GifKeyService,
    key: String,
}

impl Core {
    /// Your GIF key and which service it's for, if you set one up.
    pub fn gif_key(&self) -> Result<Option<(GifKeyService, Zeroizing<String>)>> {
        let Some(raw) = self.secrets.entry(ENTRY).get()? else { return Ok(None) };
        let Ok(saved) = serde_json::from_str::<Saved>(&raw) else { return Ok(None) };
        Ok(Some((saved.service, Zeroizing::new(saved.key))))
    }

    /// Which service your GIF key is for, without the key.
    pub fn gif_key_service(&self) -> Result<Option<GifKeyService>> {
        Ok(self.gif_key()?.map(|(s, _)| s))
    }

    /// Keeps a GIF key on this device. The app checks it works first.
    pub fn set_gif_key(&self, service: GifKeyService, key: &str) -> Result<()> {
        let key = key.trim();
        if key.is_empty() || key.len() > MAX_KEY || !key.chars().all(|c| c.is_ascii_graphic()) {
            return Err(Error::Protocol("That doesn't look like a GIF key.".into()));
        }
        let raw = Zeroizing::new(serde_json::to_string(&Saved { service, key: key.to_owned() })?);
        self.secrets.entry(ENTRY).set(&raw)
    }

    /// Forgets the GIF key on this device.
    pub fn remove_gif_key(&self) -> Result<()> {
        self.secrets.entry(ENTRY).delete()
    }
}

#[cfg(test)]
mod tests {
    use crate::tests::core;
    use crate::GifKeyService;

    #[test]
    fn a_gif_key_is_kept_and_forgotten() {
        let dir = tempfile::tempdir().unwrap();
        let (c, _) = core(dir.path());
        assert!(c.gif_key().unwrap().is_none());
        assert!(c.set_gif_key(GifKeyService::Giphy, "  ").is_err());
        assert!(c.set_gif_key(GifKeyService::Giphy, "has space").is_err());
        c.set_gif_key(GifKeyService::Giphy, " abc123 ").unwrap();
        let (service, key) = c.gif_key().unwrap().unwrap();
        assert_eq!((service, key.as_str()), (GifKeyService::Giphy, "abc123"));
        assert_eq!(c.gif_key_service().unwrap(), Some(GifKeyService::Giphy));
        c.remove_gif_key().unwrap();
        assert!(c.gif_key().unwrap().is_none());
    }
}
