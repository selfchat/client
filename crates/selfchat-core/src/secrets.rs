//! Where device secrets live: the OS key store (Keychain, Credential Manager,
//! Keystore, Secret Service). Tests and the dev shell use [`MemorySecrets`].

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

    fn keyring_entry(&self) -> Result<keyring::Entry> {
        keyring::Entry::new(&self.service, &self.user).map_err(|e| Error::KeyStorage(e.to_string()))
    }
}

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
