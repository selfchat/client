//! Where device secrets live: the OS key store (Keychain, Credential Manager,
//! Secret Service), and on Android for now the app's private storage. Tests
//! and the dev shell use [`MemorySecrets`].

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use zeroize::Zeroizing;

use crate::error::{Error, Result};

pub trait SecretStore: Send + Sync {
    fn get(&self) -> Result<Option<Zeroizing<String>>>;
    fn set(&self, value: &str) -> Result<()>;
    fn delete(&self) -> Result<()>;
    /// Another entry beside this one, called `name`: for the keys to a backup
    /// storage.
    fn entry(&self, name: &str) -> Box<dyn SecretStore>;
}

/// One entry in the OS key store.
pub struct KeyringSecrets {
    service: String,
    user: String,
}

impl KeyringSecrets {
    pub fn new(service: impl Into<String>, user: impl Into<String>) -> Self {
        Self {
            service: service.into(),
            user: user.into(),
        }
    }

    #[cfg(not(target_os = "android"))]
    fn keyring_entry(&self) -> Result<keyring::Entry> {
        keyring::Entry::new(&self.service, &self.user).map_err(|e| Error::KeyStorage(e.to_string()))
    }
}

/// Android has no key store the `keyring` crate can reach yet. Until a
/// plugin wraps them with the Android Keystore, secrets are files in the
/// app's own private storage: no other app can read it, and the system
/// encrypts it. Set the folder once at start, before opening anything.
#[cfg(target_os = "android")]
static ANDROID_DIR: std::sync::OnceLock<std::path::PathBuf> = std::sync::OnceLock::new();

/// Where secrets are kept on Android (see [`KeyringSecrets`]).
#[cfg(target_os = "android")]
pub fn set_android_dir(dir: std::path::PathBuf) {
    let _ = ANDROID_DIR.set(dir);
}

#[cfg(target_os = "android")]
impl KeyringSecrets {
    fn path(&self) -> Result<std::path::PathBuf> {
        let dir = ANDROID_DIR.get().ok_or_else(|| Error::KeyStorage("The secrets folder isn't set.".into()))?;
        // Plain characters only, so a name can't climb out of the folder.
        let clean = |s: &str| s.chars().map(|c| if c.is_ascii_alphanumeric() || c == '-' { c } else { '_' }).collect::<String>();
        Ok(dir.join(format!("{}.{}.secret", clean(&self.service), clean(&self.user))))
    }
}

#[cfg(target_os = "android")]
impl SecretStore for KeyringSecrets {
    fn get(&self) -> Result<Option<Zeroizing<String>>> {
        match std::fs::read_to_string(self.path()?) {
            Ok(s) => Ok(Some(Zeroizing::new(s))),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(e) => Err(Error::KeyStorage(e.to_string())),
        }
    }

    fn set(&self, value: &str) -> Result<()> {
        use std::io::Write;
        use std::os::unix::fs::OpenOptionsExt;
        let path = self.path()?;
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir).map_err(|e| Error::KeyStorage(e.to_string()))?;
        }
        // Written beside it, then moved over it, so a crash never leaves half a key.
        let tmp = path.with_extension("tmp");
        let mut f = std::fs::OpenOptions::new()
            .create(true)
            .write(true)
            .truncate(true)
            .mode(0o600)
            .open(&tmp)
            .map_err(|e| Error::KeyStorage(e.to_string()))?;
        f.write_all(value.as_bytes()).and_then(|_| f.sync_all()).map_err(|e| Error::KeyStorage(e.to_string()))?;
        std::fs::rename(&tmp, &path).map_err(|e| Error::KeyStorage(e.to_string()))
    }

    fn delete(&self) -> Result<()> {
        match std::fs::remove_file(self.path()?) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(e) => Err(Error::KeyStorage(e.to_string())),
        }
    }

    fn entry(&self, name: &str) -> Box<dyn SecretStore> {
        Box::new(Self::new(self.service.clone(), format!("{}-{name}", self.user)))
    }
}

#[cfg(not(target_os = "android"))]
impl SecretStore for KeyringSecrets {
    fn get(&self) -> Result<Option<Zeroizing<String>>> {
        match self.keyring_entry()?.get_password() {
            Ok(s) => Ok(Some(Zeroizing::new(s))),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(e) => Err(Error::KeyStorage(e.to_string())),
        }
    }

    fn set(&self, value: &str) -> Result<()> {
        self.keyring_entry()?
            .set_password(value)
            .map_err(|e| Error::KeyStorage(e.to_string()))
    }

    fn delete(&self) -> Result<()> {
        match self.keyring_entry()?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(e) => Err(Error::KeyStorage(e.to_string())),
        }
    }

    fn entry(&self, name: &str) -> Box<dyn SecretStore> {
        Box::new(Self::new(self.service.clone(), format!("{}-{name}", self.user)))
    }
}

/// Keeps secrets in memory only. For tests.
#[derive(Default)]
pub struct MemorySecrets {
    all: Arc<Mutex<HashMap<String, Zeroizing<String>>>>,
    /// Which entry this is; the main one is "".
    name: String,
}

impl MemorySecrets {
    /// The names of the entries that hold something, for tests.
    pub fn names(&self) -> Vec<String> {
        let mut names: Vec<String> = self.all.lock().unwrap().keys().cloned().collect();
        names.sort();
        names
    }
}

impl SecretStore for MemorySecrets {
    fn get(&self) -> Result<Option<Zeroizing<String>>> {
        Ok(self.all.lock().unwrap().get(&self.name).cloned())
    }

    fn set(&self, value: &str) -> Result<()> {
        self.all.lock().unwrap().insert(self.name.clone(), Zeroizing::new(value.to_owned()));
        Ok(())
    }

    fn delete(&self) -> Result<()> {
        self.all.lock().unwrap().remove(&self.name);
        Ok(())
    }

    fn entry(&self, name: &str) -> Box<dyn SecretStore> {
        Box::new(Self { all: self.all.clone(), name: format!("{}/{name}", self.name) })
    }
}
