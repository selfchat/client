//! Where device secrets live: the OS key store (Keychain, Credential Manager,
//! Keystore, Secret Service). Tests and the dev shell use [`MemorySecrets`].

use std::sync::Mutex;

use zeroize::Zeroizing;

use crate::error::{Error, Result};

pub trait SecretStore: Send + Sync {
    fn get(&self) -> Result<Option<Zeroizing<String>>>;
    fn set(&self, value: &str) -> Result<()>;
    fn delete(&self) -> Result<()>;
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

    fn entry(&self) -> Result<keyring::Entry> {
        keyring::Entry::new(&self.service, &self.user).map_err(|e| Error::KeyStorage(e.to_string()))
    }
}

impl SecretStore for KeyringSecrets {
    fn get(&self) -> Result<Option<Zeroizing<String>>> {
        match self.entry()?.get_password() {
            Ok(s) => Ok(Some(Zeroizing::new(s))),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(e) => Err(Error::KeyStorage(e.to_string())),
        }
    }

    fn set(&self, value: &str) -> Result<()> {
        self.entry()?
            .set_password(value)
            .map_err(|e| Error::KeyStorage(e.to_string()))
    }

    fn delete(&self) -> Result<()> {
        match self.entry()?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(e) => Err(Error::KeyStorage(e.to_string())),
        }
    }
}

/// Keeps secrets in memory only. For tests.
#[derive(Default)]
pub struct MemorySecrets(Mutex<Option<Zeroizing<String>>>);

impl SecretStore for MemorySecrets {
    fn get(&self) -> Result<Option<Zeroizing<String>>> {
        Ok(self.0.lock().unwrap().clone())
    }

    fn set(&self, value: &str) -> Result<()> {
        *self.0.lock().unwrap() = Some(Zeroizing::new(value.to_owned()));
        Ok(())
    }

    fn delete(&self) -> Result<()> {
        *self.0.lock().unwrap() = None;
        Ok(())
    }
}
