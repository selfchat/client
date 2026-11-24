//! App lock: a PIN (and the computer's own unlock: Windows Hello, Touch ID or the system password) to open selfchat on this
//! device. It keeps people who use your computer out of your chats; it
//! isn't encryption (the database is already encrypted with a key in the
//! OS key store). Kept on this device only, never in backups or synced.

use std::sync::Mutex;

use serde::{Deserialize, Serialize};

use crate::{now_ms, Core, Error, Result};

/// Meta keys.
const PIN: &str = "app_lock_pin";
const OPTIONS: &str = "app_lock_options";

/// Wrong PINs in a row before a wait.
const TRIES: u32 = 5;
/// The wait after too many wrong PINs.
const WAIT_MS: i64 = 30_000;

static FAILS: Mutex<(u32, i64)> = Mutex::new((0, 0));

/// How the app lock is set on this device.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase", default)]
pub struct AppLock {
    /// A PIN is set: selfchat asks for it when it opens.
    pub on: bool,
    /// Also lock after this many minutes away; 0 only when selfchat opens.
    pub after_min: u32,
    /// Offer the computer's own unlock (where it has one) instead of typing the PIN.
    pub hello: bool,
    /// Also lock when this device's network changes (another Wi-Fi, a VPN,
    /// another place).
    pub on_network_change: bool,
}

impl Default for AppLock {
    fn default() -> Self {
        Self { on: false, after_min: 15, hello: true, on_network_change: true }
    }
}

fn hash(salt: &[u8], pin: &str) -> [u8; 32] {
    let mut h = blake3::Hasher::new_derive_key("selfchat 2026-11 app lock pin v1");
    h.update(salt);
    h.update(pin.as_bytes());
    *h.finalize().as_bytes()
}

impl Core {
    /// The app lock on this device.
    pub fn app_lock(&self) -> Result<AppLock> {
        self.with(|s| {
            let mut lock: AppLock = s.store.meta(OPTIONS)?.and_then(|j| serde_json::from_str(&j).ok()).unwrap_or_default();
            lock.on = s.store.meta(PIN)?.is_some();
            Ok(lock)
        })
    }

    /// Changes when the lock comes on and whether to offer the computer's own unlock.
    pub fn set_app_lock_options(&self, after_min: u32, hello: bool, on_network_change: bool) -> Result<AppLock> {
        self.with(|s| {
            let opts = AppLock { on: false, after_min: after_min.min(24 * 60), hello, on_network_change };
            s.store.set_meta(OPTIONS, &serde_json::to_string(&opts)?)
        })?;
        self.app_lock()
    }

    /// Sets a PIN (4 to 12 digits) and turns the lock on, or turns it off
    /// (`None`).
    pub fn set_app_lock_pin(&self, pin: Option<&str>) -> Result<AppLock> {
        self.with(|s| match pin {
            Some(p) => {
                if !(4..=12).contains(&p.len()) || !p.chars().all(|c| c.is_ascii_digit()) {
                    return Err(Error::Protocol("Use 4 to 12 digits.".into()));
                }
                let salt: [u8; 16] = rand::random();
                s.store.set_meta(PIN, &format!("{}:{}", hex::encode(salt), hex::encode(hash(&salt, p))))
            }
            None => s.store.delete_meta(PIN),
        })?;
        self.app_lock()
    }

    /// Whether `pin` opens the lock. After five wrong ones in a row, waits
    /// 30 seconds before trying again.
    pub fn check_app_lock_pin(&self, pin: &str) -> Result<bool> {
        let now = now_ms();
        {
            let f = FAILS.lock().unwrap_or_else(|p| p.into_inner());
            if f.0 >= TRIES && now - f.1 < WAIT_MS {
                let secs = (WAIT_MS - (now - f.1)) / 1000 + 1;
                return Err(Error::Protocol(format!("Too many tries. Wait {secs} seconds.")));
            }
        }
        let ok = self.with(|s| {
            let Some(saved) = s.store.meta(PIN)? else { return Ok(true) };
            let Some((salt, want)) = saved.split_once(':') else { return Ok(false) };
            let salt = hex::decode(salt).unwrap_or_default();
            // Same time whatever matches.
            let got = hex::encode(hash(&salt, pin));
            Ok(got.len() == want.len() && got.bytes().zip(want.bytes()).fold(0u8, |a, (x, y)| a | (x ^ y)) == 0)
        })?;
        let mut f = FAILS.lock().unwrap_or_else(|p| p.into_inner());
        if ok {
            *f = (0, 0);
        } else {
            f.0 = if f.0 >= TRIES { 1 } else { f.0 + 1 };
            f.1 = now;
        }
        Ok(ok)
    }
}

#[cfg(test)]
mod tests {
    use crate::tests::core;

    #[test]
    fn a_pin_locks_and_unlocks() {
        let dir = tempfile::tempdir().unwrap();
        let (a, _) = core(dir.path());
        a.create_account("Alice", "#c8f542").unwrap();
        assert!(!a.app_lock().unwrap().on);
        assert!(a.set_app_lock_pin(Some("12a4")).is_err(), "digits only");
        assert!(a.set_app_lock_pin(Some("123")).is_err(), "at least four");
        assert!(a.set_app_lock_pin(Some("4821")).unwrap().on);
        assert!(a.check_app_lock_pin("4821").unwrap());
        assert!(!a.check_app_lock_pin("0000").unwrap());
        let opts = a.set_app_lock_options(5, false, true).unwrap();
        assert!(opts.on && opts.after_min == 5 && !opts.hello && opts.on_network_change);
        assert!(!a.set_app_lock_pin(None).unwrap().on);
    }
}
