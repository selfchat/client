//! One backup to storage you added, whatever kind it is: take your turn (one
//! device at a time), upload, check it arrived, delete old ones. A new kind
//! of storage only needs to implement [`Backend`].

use std::future::Future;
use std::time::Duration;

use chrono::{DateTime, NaiveDateTime, TimeZone};
use serde::{Deserialize, Serialize};

use super::schedule::{self, BackupSchedule};
use crate::{now_ms, Error, Result};

const PREFIX: &str = "selfchat-backup-";
const SUFFIX: &str = ".selfchat";
const TIME_FORMAT: &str = "%Y%m%dT%H%M%S%3fZ";
/// The file that says which device is backing up there.
pub(crate) const LOCK: &str = "selfchat-lock.json";
/// A backup dated further ahead than this doesn't count when pruning.
const FUTURE_MS: i64 = 60 * 60 * 1000;
/// How long a turn lasts without being renewed, so a device that stopped
/// halfway doesn't hold it for good.
pub(crate) const LOCK_MS: i64 = 10 * 60 * 1000;
/// The biggest backup a restore downloads.
pub(crate) const MAX_BACKUP_BYTES: u64 = 1024 * 1024 * 1024;

/// A file in a backup storage's folder.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct StoredFile {
    pub name: String,
    pub size: u64,
}

/// One folder of a backup storage: this account's.
pub(crate) trait Backend: Send + Sync {
    fn list(&self) -> impl Future<Output = Result<Vec<StoredFile>>> + Send;
    /// A file's bytes (at most `max`), or None when there's no such file.
    fn read(&self, name: &str, max: u64) -> impl Future<Output = Result<Option<Vec<u8>>>> + Send;
    fn write(&self, name: &str, bytes: &[u8]) -> impl Future<Output = Result<()>> + Send;
    fn delete(&self, name: &str) -> impl Future<Output = Result<()>> + Send;
}

/// A backup there.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct FoundBackup {
    /// What to ask for when restoring it.
    pub name: String,
    /// When it was made (ms since the epoch).
    pub at: i64,
    pub size: u64,
}

pub(crate) fn file_name(at: i64, device: &str) -> String {
    let time = DateTime::from_timestamp_millis(at).unwrap_or_default().format(TIME_FORMAT);
    format!("{PREFIX}{time}-{device}{SUFFIX}")
}

/// When the backup called `name` was made, if it is one of ours.
pub(crate) fn parse_name(name: &str) -> Option<i64> {
    let (time, device) = name.strip_prefix(PREFIX)?.strip_suffix(SUFFIX)?.split_once('-')?;
    if device.is_empty() || !device.bytes().all(|b| b.is_ascii_alphanumeric()) {
        return None;
    }
    Some(NaiveDateTime::parse_from_str(time, TIME_FORMAT).ok()?.and_utc().timestamp_millis())
}

/// The backups there, newest first. Other files are left alone.
pub(crate) async fn backups<B: Backend>(backend: &B) -> Result<Vec<FoundBackup>> {
    let mut found: Vec<FoundBackup> = backend
        .list()
        .await?
        .into_iter()
        .filter_map(|f| Some(FoundBackup { at: parse_name(&f.name)?, name: f.name, size: f.size }))
        .collect();
    found.sort_by(|a, b| b.at.cmp(&a.at).then_with(|| b.name.cmp(&a.name)));
    Ok(found)
}

/// How much a storage holds.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub(crate) struct Holding {
    /// When the newest backup there was made.
    pub newest: Option<i64>,
    pub bytes: u64,
    pub count: u32,
}

impl Holding {
    pub(crate) fn of(found: &[(i64, u64)]) -> Self {
        Self {
            newest: found.iter().map(|f| f.0).max(),
            bytes: found.iter().map(|f| f.1).sum(),
            count: found.len() as u32,
        }
    }

    fn of_backups(found: &[FoundBackup]) -> Self {
        Self::of(&found.iter().map(|f| (f.at, f.size)).collect::<Vec<_>>())
    }
}

/// How a run ended, when nothing went wrong.
#[derive(Debug, PartialEq)]
pub(crate) enum Outcome {
    /// A new backup is there. `warning`: old ones couldn't be deleted.
    Done { at: i64, holding: Holding, warning: Option<String> },
    /// Another of your devices made one recently enough.
    Covered(Holding),
    /// Another of your devices is backing up there now.
    Busy,
}

/// What one run needs to know.
#[derive(Debug, Clone)]
pub(crate) struct Run {
    /// A short tag for this device, in file names and the lock.
    pub device: String,
    pub schedule: BackupSchedule,
    pub keep: u32,
    /// "Back up now": make one even if there's a recent one.
    pub asked: bool,
    /// "Keep in sync": when something last changed here.
    pub changed_at: Option<i64>,
    /// How long to wait before checking the turn is really ours.
    pub settle: Duration,
}

#[derive(Debug, Serialize, Deserialize)]
struct Lock {
    device: String,
    /// New for every turn, so two turns can't be mistaken for each other.
    token: String,
    until: i64,
}

async fn read_lock<B: Backend>(backend: &B) -> Result<Option<Lock>> {
    Ok(backend.read(LOCK, 4096).await?.and_then(|b| serde_json::from_slice(&b).ok()))
}

async fn write_lock<B: Backend>(backend: &B, device: &str, token: &str) -> Result<()> {
    let lock = Lock { device: device.to_owned(), token: token.to_owned(), until: now_ms() + LOCK_MS };
    backend.write(LOCK, &serde_json::to_vec(&lock)?).await
}

/// Takes this device's turn: None while another device has it. Not every
/// storage can create a file only if it's missing, so the turn is written,
/// then read back after a moment: the device whose write stayed has it.
async fn take_turn<B: Backend>(backend: &B, run: &Run) -> Result<Option<String>> {
    let now = now_ms();
    // A turn ending further off than any turn lasts came from a wrong clock.
    let held = |l: &Lock| l.device != run.device && l.until > now && l.until < now + 6 * LOCK_MS;
    if read_lock(backend).await?.as_ref().is_some_and(held) {
        return Ok(None);
    }
    let token = uuid::Uuid::new_v4().simple().to_string();
    write_lock(backend, &run.device, &token).await?;
    tokio::time::sleep(run.settle).await;
    Ok(read_lock(backend).await?.is_some_and(|l| l.token == token).then_some(token))
}

/// Keeps the turn while a long upload runs. Never returns.
async fn keep_turn<B: Backend>(backend: &B, device: &str, token: &str) {
    loop {
        tokio::time::sleep(Duration::from_millis(LOCK_MS as u64 / 3)).await;
        let ours = matches!(read_lock(backend).await, Ok(Some(l)) if l.token == token);
        if ours {
            if let Err(e) = write_lock(backend, device, token).await {
                tracing::debug!(error = %e, "couldn't renew the turn to back up");
            }
        }
    }
}

async fn end_turn<B: Backend>(backend: &B, token: &str) {
    if matches!(read_lock(backend).await, Ok(Some(l)) if l.token == token) {
        if let Err(e) = backend.delete(LOCK).await {
            tracing::debug!(error = %e, "couldn't end the turn to back up");
        }
    }
}

/// Backs up to `backend` now, unless another device already has (or is).
/// `make` gives the locked backup; it's only awaited once it's needed, so the
/// backup is as things are then.
pub(crate) async fn run<B: Backend>(backend: &B, run: &Run, make: impl Future<Output = Result<Vec<u8>>> + Send) -> Result<Outcome> {
    let covered = |found: &[FoundBackup]| {
        let newest = found.first().map(|f| f.at);
        !run.asked && !schedule::due(&run.schedule, now_ms(), newest, run.changed_at, &chrono::Local)
    };
    let found = backups(backend).await?;
    if covered(&found) {
        return Ok(Outcome::Covered(Holding::of_backups(&found)));
    }
    let Some(token) = take_turn(backend, run).await? else { return Ok(Outcome::Busy) };
    let result = with_turn(backend, run, &token, covered, make).await;
    end_turn(backend, &token).await;
    result
}

async fn with_turn<B: Backend>(
    backend: &B,
    run: &Run,
    token: &str,
    covered: impl Fn(&[FoundBackup]) -> bool + Send,
    make: impl Future<Output = Result<Vec<u8>>> + Send,
) -> Result<Outcome> {
    // Another device may have finished while this one waited for its turn.
    let found = backups(backend).await?;
    if covered(&found) {
        return Ok(Outcome::Covered(Holding::of_backups(&found)));
    }
    let bytes = make.await?;
    // Dated once it's made, so what it holds is never newer than it says.
    let at = now_ms();
    let name = file_name(at, &run.device);
    tokio::select! {
        sent = backend.write(&name, &bytes) => sent?,
        _ = keep_turn(backend, &run.device, token) => {}
    }
    let mut found = backups(backend).await?;
    if !found.iter().any(|f| f.name == name && f.size == bytes.len() as u64) {
        return Err(Error::Network("The backup didn't arrive complete. selfchat will try again.".into()));
    }
    let (warning, gone) = prune(backend, run, &found, &name).await;
    found.retain(|f| !gone.contains(&f.name));
    Ok(Outcome::Done { at, holding: Holding::of_backups(&found), warning })
}

/// Deletes the backups the schedule no longer keeps, never `new`. Gives what
/// went wrong, if anything, and what was deleted.
async fn prune<B: Backend>(backend: &B, run: &Run, found: &[FoundBackup], new: &str) -> (Option<String>, Vec<String>) {
    // A file dated in the future isn't counted (it would make real backups
    // look old enough to delete), and is left alone.
    let now = now_ms();
    let counted: Vec<&FoundBackup> = found.iter().filter(|f| f.at <= now + FUTURE_MS).collect();
    let times: Vec<i64> = counted.iter().map(|f| f.at).collect();
    let mut gone = Vec::new();
    for i in expired(&times, run, &chrono::Local) {
        let name = &counted[i].name;
        if name == new {
            continue;
        }
        match backend.delete(name).await {
            Ok(()) => gone.push(name.clone()),
            Err(e) => return (Some(format!("Backed up, but old backups couldn't be deleted. {e}")), gone),
        }
    }
    (None, gone)
}

fn expired<Tz: TimeZone>(times: &[i64], run: &Run, tz: &Tz) -> Vec<usize> {
    schedule::expired(times, &run.schedule, run.keep, tz)
}

/// A storage kept in memory, standing in for a real one.
#[cfg(test)]
pub(crate) mod memory {
    use std::collections::BTreeMap;
    use std::sync::{Arc, Mutex};

    use super::*;

    #[derive(Clone, Default)]
    pub(crate) struct MemoryBackend {
        pub files: Arc<Mutex<BTreeMap<String, Vec<u8>>>>,
        /// Every write, delete or list fails with this, when set.
        pub write_error: Arc<Mutex<Option<String>>>,
        pub delete_error: Arc<Mutex<Option<String>>>,
        pub list_error: Arc<Mutex<Option<String>>>,
    }

    fn check(error: &Mutex<Option<String>>) -> Result<()> {
        match error.lock().unwrap().clone() {
            Some(e) => Err(Error::Network(e)),
            None => Ok(()),
        }
    }

    impl MemoryBackend {
        pub fn names(&self) -> Vec<String> {
            self.files.lock().unwrap().keys().cloned().collect()
        }

        pub fn put(&self, name: &str, bytes: &[u8]) {
            self.files.lock().unwrap().insert(name.to_owned(), bytes.to_vec());
        }
    }

    impl Backend for MemoryBackend {
        async fn list(&self) -> Result<Vec<StoredFile>> {
            check(&self.list_error)?;
            Ok(self.files.lock().unwrap().iter().map(|(n, b)| StoredFile { name: n.clone(), size: b.len() as u64 }).collect())
        }

        async fn read(&self, name: &str, max: u64) -> Result<Option<Vec<u8>>> {
            check(&self.list_error)?;
            let found = self.files.lock().unwrap().get(name).cloned();
            if found.as_ref().is_some_and(|b| b.len() as u64 > max) {
                return Err(Error::Network("too big".into()));
            }
            Ok(found)
        }

        async fn write(&self, name: &str, bytes: &[u8]) -> Result<()> {
            check(&self.write_error)?;
            tokio::task::yield_now().await;
            self.put(name, bytes);
            Ok(())
        }

        async fn delete(&self, name: &str) -> Result<()> {
            check(&self.delete_error)?;
            self.files.lock().unwrap().remove(name);
            Ok(())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::memory::MemoryBackend;
    use super::*;

    const DAY_MS: i64 = 24 * 60 * 60 * 1000;

    fn plan(device: &str) -> Run {
        Run {
            device: device.into(),
            schedule: BackupSchedule::Hours { hours: 6 },
            keep: 3,
            asked: false,
            changed_at: None,
            settle: Duration::from_millis(20),
        }
    }

    #[test]
    fn names_carry_when_they_were_made() {
        let at = 1_795_600_000_123;
        let name = file_name(at, "ab12cd34");
        assert!(name.starts_with("selfchat-backup-2026"), "{name}");
        assert_eq!(parse_name(&name), Some(at));
        assert_eq!(parse_name("selfchat-lock.json"), None);
        assert_eq!(parse_name("holiday.jpg"), None);
        assert_eq!(parse_name("selfchat-backup-yesterday-x.selfchat"), None);
        assert_eq!(parse_name("selfchat-backup-20261125T100000000Z-a/b.selfchat"), None);
    }

    #[tokio::test]
    async fn backs_up_checks_it_arrived_and_deletes_old_ones() {
        let storage = MemoryBackend::default();
        for days in 1..=4 {
            storage.put(&file_name(now_ms() - days * DAY_MS, "old"), b"older");
        }
        storage.put("holiday.jpg", b"not ours");
        let out = run(&storage, &plan("laptop"), async { Ok(b"locked".to_vec()) }).await.unwrap();
        let Outcome::Done { holding, warning, .. } = out else { panic!("{out:?}") };
        assert_eq!(warning, None);
        assert_eq!((holding.count, holding.bytes), (3, 5 + 5 + 6));
        let names = storage.names();
        assert_eq!(names.len(), 4, "three backups and the other file: {names:?}");
        assert!(names.contains(&"holiday.jpg".into()), "other files are left alone");
        assert!(!names.contains(&LOCK.into()), "the turn is over");
    }

    #[tokio::test]
    async fn files_dated_in_the_future_dont_push_real_backups_out() {
        let storage = MemoryBackend::default();
        for days in 1..=2 {
            storage.put(&file_name(now_ms() - days * DAY_MS, "old"), b"older");
        }
        // Someone with access to the storage plants "newer" backups.
        for years in 1..=5 {
            storage.put(&file_name(now_ms() + years * 365 * DAY_MS, "planted"), b"fake");
        }
        let out = run(&storage, &plan("laptop"), async { Ok(b"locked".to_vec()) }).await.unwrap();
        assert!(matches!(out, Outcome::Done { .. }), "{out:?}");
        let ours = storage.names().into_iter().filter(|n| n.ends_with(".selfchat") && !n.contains("planted")).count();
        assert_eq!(ours, 3, "the real backups stay: {:?}", storage.names());
    }

    #[tokio::test]
    async fn another_devices_recent_backup_is_enough() {
        let storage = MemoryBackend::default();
        storage.put(&file_name(now_ms() - 60_000, "phone"), b"theirs");
        let out = run(&storage, &plan("laptop"), async { panic!("nothing to make") }).await.unwrap();
        assert!(matches!(out, Outcome::Covered(h) if h.count == 1), "{out:?}");
        // "Back up now" makes one all the same.
        let asked = Run { asked: true, ..plan("laptop") };
        assert!(matches!(run(&storage, &asked, async { Ok(vec![1]) }).await.unwrap(), Outcome::Done { .. }));
    }

    #[tokio::test]
    async fn only_one_device_backs_up_at_a_time() {
        let storage = MemoryBackend::default();
        let (laptop, phone) = (plan("laptop"), plan("phone"));
        let (a, b) = tokio::join!(
            run(&storage, &laptop, async { Ok(b"from laptop".to_vec()) }),
            run(&storage, &phone, async { Ok(b"from phone".to_vec()) })
        );
        let done = [a.unwrap(), b.unwrap()].into_iter().filter(|o| matches!(o, Outcome::Done { .. })).count();
        assert_eq!(done, 1);
        assert_eq!(storage.names().len(), 1);
    }

    #[tokio::test]
    async fn a_turn_left_behind_runs_out() {
        let storage = MemoryBackend::default();
        let held = Lock { device: "phone".into(), token: "t".into(), until: now_ms() + LOCK_MS / 2 };
        storage.put(LOCK, &serde_json::to_vec(&held).unwrap());
        assert_eq!(run(&storage, &plan("laptop"), async { Ok(vec![1]) }).await.unwrap(), Outcome::Busy);
        let stale = Lock { until: now_ms() - 1, ..held };
        storage.put(LOCK, &serde_json::to_vec(&stale).unwrap());
        assert!(matches!(run(&storage, &plan("laptop"), async { Ok(vec![1]) }).await.unwrap(), Outcome::Done { .. }));
    }

    #[tokio::test]
    async fn failures_are_told_and_the_turn_is_given_back() {
        let storage = MemoryBackend::default();
        *storage.write_error.lock().unwrap() = Some("The storage is full.".into());
        let err = run(&storage, &plan("laptop"), async { Ok(vec![1]) }).await.unwrap_err();
        assert_eq!(err.to_string(), "The storage is full.");

        // Old backups that can't be deleted: the new one still counts.
        *storage.write_error.lock().unwrap() = None;
        *storage.delete_error.lock().unwrap() = Some("This key can't delete.".into());
        for days in 1..=4 {
            storage.put(&file_name(now_ms() - days * DAY_MS, "old"), b"older");
        }
        let out = run(&storage, &plan("laptop"), async { Ok(vec![1]) }).await.unwrap();
        let Outcome::Done { warning: Some(w), holding, .. } = out else { panic!("{out:?}") };
        assert!(w.contains("This key can't delete."), "{w}");
        assert_eq!(holding.count, 5);
    }
}
