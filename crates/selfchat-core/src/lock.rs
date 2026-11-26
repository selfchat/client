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
/// Wrong PINs in a row and when the last was, so a restart doesn't reset
/// the count.
const FAILS_KEY: &str = "app_lock_fails";

/// Wrong PINs in a row before a wait.
const TRIES: u32 = 5;
/// The wait after the first five wrong PINs. It doubles after each five
/// more, up to [`MAX_WAIT_MS`].
const WAIT_MS: i64 = 30_000;
/// The longest wait: an hour, so trying every 4-digit PIN takes months.
const MAX_WAIT_MS: i64 = 60 * 60 * 1000;

/// How long to wait after `n` wrong PINs in a row: nothing until five, then
/// 30 seconds after each five, doubling each time (30 s, 1 min, 2 min, ...).
fn wait_after(n: u32) -> i64 {
    if n < TRIES || !n.is_multiple_of(TRIES) {
        return 0;
    }
    let round = (n / TRIES - 1).min(20);
    (WAIT_MS << round).min(MAX_WAIT_MS)
}

static FAILS: Mutex<Option<(u32, i64)>> = Mutex::new(None);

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

/// The hash from before PINs were stored slowly; still checked, then
/// replaced by [`slow_hash`] the first time the PIN is typed.
fn old_hash(salt: &[u8], pin: &str) -> [u8; 32] {
    let mut h = blake3::Hasher::new_derive_key("selfchat 2026-11 app lock pin v1");
    h.update(salt);
    h.update(pin.as_bytes());
    *h.finalize().as_bytes()
}

/// Argon2id, so guessing a short PIN from a copy of the database takes a
/// while for each try.
fn slow_hash(salt: &[u8], pin: &str) -> Result<[u8; 32]> {
    let params = argon2::Params::new(19 * 1024, 2, 1, Some(32)).map_err(|_| Error::Crypto)?;
    let argon = argon2::Argon2::new(argon2::Algorithm::Argon2id, argon2::Version::V0x13, params);
    let mut out = [0u8; 32];
    argon.hash_password_into(pin.as_bytes(), salt, &mut out).map_err(|_| Error::Crypto)?;
    Ok(out)
}

fn same(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

/// A saved PIN: "v2:salt:hash" (slow), or "salt:hash" from before.
fn matches(saved: &str, pin: &str) -> Result<bool> {
    let (slow, rest) = match saved.strip_prefix("v2:") {
        Some(rest) => (true, rest),
        None => (false, saved),
    };
    let Some((salt, want)) = rest.split_once(':') else { return Ok(false) };
    let salt = hex::decode(salt).unwrap_or_default();
    let want = hex::decode(want).unwrap_or_default();
    let got = if slow { slow_hash(&salt, pin)? } else { old_hash(&salt, pin) };
    Ok(same(&got, &want))
}

fn saved_form(pin: &str) -> Result<String> {
    let salt: [u8; 16] = rand::random();
    Ok(format!("v2:{}:{}", hex::encode(salt), hex::encode(slow_hash(&salt, pin)?)))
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
    /// (`None`). While a PIN is set, changing or removing it needs the
    /// current one (`current`), which counts as a try like unlocking does.
    pub fn set_app_lock_pin(&self, pin: Option<&str>, current: Option<&str>) -> Result<AppLock> {
        if let Some(p) = pin {
            if !(4..=12).contains(&p.len()) || !p.chars().all(|c| c.is_ascii_digit()) {
                return Err(Error::Protocol("Use 4 to 12 digits.".into()));
            }
        }
        if self.app_lock()?.on && !self.check_app_lock_pin(current.unwrap_or(""))? {
            return Err(Error::Protocol("That isn't your current PIN.".into()));
        }
        let saved = pin.map(saved_form).transpose()?;
        self.with(|s| match &saved {
            Some(v) => s.store.set_meta(PIN, v),
            None => s.store.delete_meta(PIN),
        })?;
        self.app_lock()
    }

    /// Wrong PINs in a row and when the last was: in memory, and saved so a
    /// restart doesn't start the count again.
    fn fails(&self) -> (u32, i64) {
        let mut f = FAILS.lock().unwrap_or_else(|p| p.into_inner());
        if f.is_none() {
            let saved = self.with(|s| s.store.meta(FAILS_KEY)).ok().flatten();
            let parsed = saved.and_then(|v| {
                let (n, at) = v.split_once(':')?;
                Some((n.parse().ok()?, at.parse().ok()?))
            });
            *f = Some(parsed.unwrap_or((0, 0)));
        }
        f.unwrap_or((0, 0))
    }

    fn set_fails(&self, n: u32, at: i64) {
        *FAILS.lock().unwrap_or_else(|p| p.into_inner()) = Some((n, at));
        let _ = self.with(|s| if n == 0 { s.store.delete_meta(FAILS_KEY) } else { s.store.set_meta(FAILS_KEY, &format!("{n}:{at}")) });
    }

    /// Whether `pin` opens the lock. After each five wrong ones in a row,
    /// waits before trying again, longer each time ([`wait_after`]), even
    /// after a restart.
    pub fn check_app_lock_pin(&self, pin: &str) -> Result<bool> {
        let now = now_ms();
        let (n, at) = self.fails();
        let wait = wait_after(n);
        if now - at < wait {
            let secs = (wait - (now - at)) / 1000 + 1;
            let left = if secs >= 120 { format!("{} minutes", (secs + 59) / 60) } else { format!("{secs} seconds") };
            return Err(Error::Protocol(format!("Too many tries. Wait {left}.")));
        }
        let Some(saved) = self.with(|s| s.store.meta(PIN))? else { return Ok(true) };
        let ok = matches(&saved, pin)?;
        if ok {
            self.set_fails(0, 0);
            // A PIN saved before slow hashing is saved again the slow way.
            if !saved.starts_with("v2:") {
                let v = saved_form(pin)?;
                self.with(|s| s.store.set_meta(PIN, &v))?;
            }
        } else {
            self.set_fails(n.saturating_add(1), now);
        }
        Ok(ok)
    }
}

#[cfg(test)]
mod tests {

    #[test]
    fn the_wait_doubles_after_each_five_wrong_pins() {
        use super::wait_after;
        assert_eq!((1..5).map(wait_after).collect::<Vec<_>>(), vec![0; 4]);
        assert_eq!(wait_after(5), 30_000);
        assert_eq!(wait_after(6), 0, "four more tries before the next wait");
        assert_eq!(wait_after(10), 60_000);
        assert_eq!(wait_after(15), 120_000);
        assert_eq!(wait_after(100), 60 * 60 * 1000, "never more than an hour");
        assert_eq!(wait_after(u32::MAX), 60 * 60 * 1000);
    }
    use crate::tests::core;

    #[test]
    fn a_pin_locks_and_unlocks() {
        let dir = tempfile::tempdir().unwrap();
        let (a, _) = core(dir.path());
        a.create_account("Alice", "#c8f542").unwrap();
        assert!(!a.app_lock().unwrap().on);
        assert!(a.set_app_lock_pin(Some("12a4"), None).is_err(), "digits only");
        assert!(a.set_app_lock_pin(Some("123"), None).is_err(), "at least four");
        assert!(a.set_app_lock_pin(Some("4821"), None).unwrap().on);
        assert!(a.check_app_lock_pin("4821").unwrap());
        assert!(!a.check_app_lock_pin("0000").unwrap());
        let opts = a.set_app_lock_options(5, false, true).unwrap();
        assert!(opts.on && opts.after_min == 5 && !opts.hello && opts.on_network_change);
        // Turning it off or changing it needs the current PIN.
        assert!(a.set_app_lock_pin(None, None).is_err());
        assert!(a.set_app_lock_pin(None, Some("1111")).is_err());
        assert!(a.set_app_lock_pin(Some("9999"), Some("0000")).is_err());
        assert!(a.app_lock().unwrap().on);
        assert!(!a.set_app_lock_pin(None, Some("4821")).unwrap().on);
    }

    #[test]
    fn a_pin_from_before_is_still_accepted_and_saved_slowly() {
        let dir = tempfile::tempdir().unwrap();
        let (a, _) = core(dir.path());
        a.create_account("Alice", "#c8f542").unwrap();
        let salt = [7u8; 16];
        let old = format!("{}:{}", hex::encode(salt), hex::encode(super::old_hash(&salt, "2468")));
        a.with(|s| s.store.set_meta(super::PIN, &old)).unwrap();
        assert!(a.check_app_lock_pin("2468").unwrap());
        assert!(a.with(|s| s.store.meta(super::PIN)).unwrap().unwrap().starts_with("v2:"));
        assert!(a.check_app_lock_pin("2468").unwrap());
    }
}
