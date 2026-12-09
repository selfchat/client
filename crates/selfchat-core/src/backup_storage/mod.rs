//! Backup storage: the places your backups go. Your mailbox servers, and
//! storage you add: S3-compatible, Google Drive and OneDrive (each kind
//! implements [`backend::Backend`]).
//!
//! The same backup goes everywhere, locked with your recovery words before it
//! leaves this device ([`crate::backup`]).
//!
//! - What you set for a storage (where it is, when to back up, how many to
//!   keep) follows you to your other devices as own-device notes, and goes in
//!   backups. The latest change wins, and a removal is remembered.
//! - **Keys never do.** They're kept in this device's OS key store and
//!   nowhere else, so they're not in the database, a backup, a note or on a
//!   mailbox. A device that hears of a storage asks for its keys; until then
//!   another device backs up there.
//! - Google Drive and OneDrive are signed in to with your own app (see
//!   [`accounts`]): the client ID, secret and sign-in are keys too. There's
//!   one of each, with the same id on every device.
//! - How each storage is doing (last backup, size, what went wrong) is this
//!   device's own.

use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use zeroize::Zeroizing;

use crate::own::OwnNote;
use crate::store::Store;
use crate::{backup, identity::RecoveryWords, now_ms, Core, CoreEvent, Error, Profile, Result, Session};

mod accounts;
mod backend;
mod drive;
#[cfg(test)]
mod fake_accounts;
#[cfg(test)]
mod fake_http;
#[cfg(test)]
mod fake_s3;
mod http;
mod loopback;
mod onedrive;
mod s3;
mod schedule;
mod signin;
#[cfg(test)]
mod signin_tests;
#[cfg(test)]
mod tests;

pub use accounts::{BackupSignIn, StorageSignIn};
pub use backend::FoundBackup;
pub(crate) use backend::{Holding, Outcome};
pub use s3::{S3Keys, S3Location, S3Provider};
pub use schedule::{BackupSchedule, DEFAULT_KEEP};
pub use signin::SignInClient;

use backend::{Backend, Run, StoredFile};
use drive::DriveBackend;
use onedrive::OneDriveBackend;
use s3::S3Backend;
use signin::{Account, SignInKeys, SignedIn};

/// Meta keys: the storage you set up (JSON list of [`StorageRecord`]), what
/// you removed and when, how each is doing on this device, and when the data
/// last changed (for "Keep in sync").
const RECORDS: &str = "backup_storage";
const REMOVED: &str = "backup_storage_removed";
const STATE: &str = "backup_storage_state";
const CHANGES: &str = "backup_changes";
/// The most storage you can add.
const MAX_STORAGES: usize = 16;
/// Labels for what's derived from the recovery words and the device.
const FOLDER_LABEL: &str = "selfchat/backup-storage-folder/v1";
const DEVICE_LABEL: &str = "selfchat 2026-11 backup storage device";
/// How often "Keep in sync" looks for a change.
const WATCH_EVERY_MS: i64 = 60 * 1000;
/// After a failure, wait this long, doubled each time up to the longest.
const RETRY_MS: i64 = 60 * 1000;
/// Busy this long, and the storage likely has a stray lock file.
const BUSY_TOO_LONG_MS: i64 = 24 * 60 * 60 * 1000;
const RETRY_MAX_MS: i64 = 60 * 60 * 1000;
/// Your devices take turns on a mailbox: each later one waits this much
/// longer before backing up on its own, so they don't send at once.
const MAILBOX_TURN_MS: i64 = 2 * 60 * 1000;
/// How long to wait before checking a turn on added storage is ours.
const SETTLE: Duration = Duration::from_secs(2);

/// The kinds of backup storage.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub enum BackupStorageKind {
    /// One of your mailbox servers (or a built-in mailbox).
    Mailbox,
    S3,
    GoogleDrive,
    OneDrive,
}

/// The ids of storage you sign in to: one of each, the same everywhere.
const GOOGLE_DRIVE_ID: &str = "google-drive";
const ONEDRIVE_ID: &str = "onedrive";

fn is_sign_in_id(id: &str) -> bool {
    id == GOOGLE_DRIVE_ID || id == ONEDRIVE_ID
}

impl BackupStorageKind {
    /// Whose account you sign in with, for storage you sign in to.
    fn account(self) -> Option<Account> {
        match self {
            Self::GoogleDrive => Some(Account::Google),
            Self::OneDrive => Some(Account::Microsoft),
            Self::Mailbox | Self::S3 => None,
        }
    }

    /// The id and target of storage you sign in to.
    fn signed_in_storage(self) -> Option<(&'static str, StorageTarget)> {
        match self {
            Self::GoogleDrive => Some((GOOGLE_DRIVE_ID, StorageTarget::GoogleDrive)),
            Self::OneDrive => Some((ONEDRIVE_ID, StorageTarget::OneDrive)),
            Self::Mailbox | Self::S3 => None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub(crate) enum StorageTarget {
    /// The record's id is the mailbox's.
    Mailbox,
    S3 { location: S3Location },
    GoogleDrive,
    OneDrive,
}

impl StorageTarget {
    fn kind(&self) -> BackupStorageKind {
        match self {
            Self::Mailbox => BackupStorageKind::Mailbox,
            Self::S3 { .. } => BackupStorageKind::S3,
            Self::GoogleDrive => BackupStorageKind::GoogleDrive,
            Self::OneDrive => BackupStorageKind::OneDrive,
        }
    }
}

/// One storage as your devices share it and backups keep it. A mailbox only
/// has one once you change when it's backed up to.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct StorageRecord {
    pub id: String,
    pub target: StorageTarget,
    #[serde(default)]
    pub schedule: BackupSchedule,
    #[serde(default = "default_keep")]
    pub keep: u32,
    /// For a mailbox: how many backups it keeps, once you chose. Unset, it
    /// keeps [`MAILBOX_KEEP`]. Sent to it with the other limits
    /// ([`Core::mailbox_limits`]).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mailbox_keep: Option<u32>,
    pub added_at: i64,
    pub changed_at: i64,
}

/// How many backups a mailbox keeps until you choose.
pub(crate) const MAILBOX_KEEP: u32 = 3;
/// What a mailbox says when it lets you choose how many it keeps.
pub(crate) const FEATURE_BACKUPS_KEPT: &str = "backups-kept";

fn default_keep() -> u32 {
    DEFAULT_KEEP
}

/// How one storage is doing on this device.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub(crate) struct DeviceState {
    /// The newest backup known there, from any of your devices.
    pub last_at: Option<i64>,
    pub bytes: Option<u64>,
    pub backups: Option<u32>,
    /// What went wrong last time, in words.
    pub error: Option<String>,
    pub failures: u32,
    /// Don't try on our own before this.
    pub retry_at: Option<i64>,
    /// Folders for recovery words you replaced: their backups are deleted
    /// after the next one under the new words.
    pub old_folders: Vec<String>,
    /// Since when the storage has said another device is backing up, every
    /// time this device tried.
    pub busy_since: Option<i64>,
}

/// When the data a backup holds last changed.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct Changes {
    fingerprint: String,
    at: i64,
}

/// A storage as Settings › Backups shows it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct BackupStorage {
    /// For a mailbox, the mailbox's id.
    pub id: String,
    pub kind: BackupStorageKind,
    /// Where S3-compatible storage is.
    pub s3: Option<S3Location>,
    pub schedule: BackupSchedule,
    /// How many backups are kept. None for a mailbox too old to be told.
    pub keep: Option<u32>,
    pub last_backup_at: Option<i64>,
    /// How much its backups take, and how many there are, once known.
    pub bytes: Option<u64>,
    pub backups: Option<u32>,
    /// Why the last try didn't work.
    pub error: Option<String>,
    pub running: bool,
    /// This device can't back up there yet: it needs the keys, or for
    /// Google Drive and OneDrive, to be signed in.
    pub needs_keys: bool,
    /// How this device is signed in, for Google Drive and OneDrive.
    pub sign_in: Option<StorageSignIn>,
}

/// What this run of the app knows about backing up.
#[derive(Default)]
pub(crate) struct Live {
    /// Backups going on now.
    running: HashSet<String>,
    /// "Back up now" was clicked.
    asked: HashSet<String>,
    /// Keys read from the key store, so it isn't asked every few seconds.
    keys: HashMap<String, Option<S3Keys>>,
    /// Sign-ins read from the key store.
    sign_ins: HashMap<String, Option<SignInKeys>>,
    /// The sign-in you're in the middle of, if any.
    signing_in: Option<accounts::Pending>,
    /// Held while sign-ins are written, so one renewed during a backup can't
    /// undo a Disconnect.
    key_writes: Arc<Mutex<()>>,
    /// Stand-ins for Google and Microsoft.
    #[cfg(test)]
    endpoints: Option<Box<(signin::Endpoints, signin::Endpoints)>>,
    /// When changes were last looked for, and the database's change count then.
    watched: Option<(i64, i64)>,
}

/// A storage whose backup should start.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct Due {
    pub id: String,
    pub kind: BackupStorageKind,
    /// "Back up now", rather than the schedule.
    pub asked: bool,
}

/// A backup going on. Dropping it says it's over.
pub(crate) struct Running {
    core: Arc<Core>,
    id: String,
}

impl Drop for Running {
    fn drop(&mut self) {
        let waiting = {
            let mut live = self.core.live();
            live.running.remove(&self.id);
            live.asked.contains(&self.id)
        };
        self.core.emit(CoreEvent::Backups);
        // "Back up now" pressed while this one ran: start it straight away.
        if waiting {
            self.core.wake();
        }
    }
}

fn keys_entry(id: &str) -> String {
    format!("backup-storage-{id}")
}

/// The folder one set of recovery words keeps its backups in: the same on
/// every device, and telling the storage nothing about you.
fn account_folder(words: &RecoveryWords) -> String {
    format!("selfchat-{}", hex::encode(&words.derive(FOLDER_LABEL)[..8]))
}

fn device_tag(device: &str) -> String {
    hex::encode(&blake3::derive_key(DEVICE_LABEL, device.as_bytes())[..4])
}

fn json_meta<T: Default + for<'a> Deserialize<'a>>(store: &Store, key: &str) -> Result<T> {
    Ok(store.meta(key)?.and_then(|j| serde_json::from_str(&j).ok()).unwrap_or_default())
}

fn set_json_meta<T: Serialize>(store: &Store, key: &str, value: &T) -> Result<()> {
    store.set_meta(key, &serde_json::to_string(value)?)
}

/// Every record as stored, including kinds a newer app added, which are kept
/// as they are.
pub(crate) fn raw_records(store: &Store) -> Result<Vec<Value>> {
    json_meta(store, RECORDS)
}

fn records(store: &Store) -> Result<Vec<StorageRecord>> {
    Ok(raw_records(store)?.into_iter().filter_map(|v| serde_json::from_value(v).ok()).collect())
}

pub(crate) fn removed_records(store: &Store) -> Result<Vec<(String, i64)>> {
    json_meta(store, REMOVED)
}

fn write_record(store: &Store, record: &StorageRecord) -> Result<()> {
    let mut all = raw_records(store)?;
    let value = serde_json::to_value(record)?;
    match all.iter_mut().find(|v| v["id"] == record.id.as_str()) {
        Some(old) => *old = value,
        None => all.push(value),
    }
    set_json_meta(store, RECORDS, &all)
}

/// A record from another device or a backup: kept if it's newer than what's
/// here and wasn't removed since. True if it changed anything.
pub(crate) fn merge_record(store: &Store, value: &Value) -> Result<bool> {
    // A kind from a newer app is left alone.
    let Ok(mut record) = serde_json::from_value::<StorageRecord>(value.clone()) else { return Ok(false) };
    if record.id.is_empty() || record.id.len() > 128 {
        return Ok(false);
    }
    if removed_records(store)?.iter().any(|(id, at)| *id == record.id && *at >= record.changed_at) {
        return Ok(false);
    }
    // Storage you sign in to goes by one id, which nothing else takes.
    let kind = record.target.kind();
    let right_id = match kind.signed_in_storage() {
        Some((id, _)) => record.id == id,
        None => !is_sign_in_id(&record.id),
    };
    if !right_id {
        return Ok(false);
    }
    let all = records(store)?;
    let old = all.iter().find(|r| r.id == record.id);
    if old.is_some_and(|o| o.changed_at >= record.changed_at) {
        return Ok(false);
    }
    if old.is_none() && kind != BackupStorageKind::Mailbox && room_for_more(&all).is_err() {
        return Ok(false);
    }
    if let StorageTarget::S3 { location } = &record.target {
        let Ok(location) = location.clone().checked() else { return Ok(false) };
        record.target = StorageTarget::S3 { location };
    }
    record.schedule = record.schedule.normalized();
    record.keep = schedule::clamp_keep(record.keep);
    write_record(store, &record)?;
    Ok(true)
}

/// Whether another storage can be added.
fn room_for_more(all: &[StorageRecord]) -> Result<()> {
    if all.iter().filter(|r| r.target != StorageTarget::Mailbox).count() >= MAX_STORAGES {
        return Err(Error::Protocol("That's as much backup storage as you can add. Remove one first.".into()));
    }
    Ok(())
}

/// A removal from another device or a backup. True if the storage went.
pub(crate) fn merge_removed(store: &Store, id: &str, at: i64) -> Result<bool> {
    if records(store)?.iter().any(|r| r.id == id && r.changed_at > at) {
        return Ok(false);
    }
    let mut removed = removed_records(store)?;
    match removed.iter_mut().find(|(r, _)| r == id) {
        Some(old) => old.1 = old.1.max(at),
        None => removed.push((id.to_owned(), at)),
    }
    set_json_meta(store, REMOVED, &removed)?;
    let mut all = raw_records(store)?;
    let before = all.len();
    all.retain(|v| v["id"] != id);
    set_json_meta(store, RECORDS, &all)?;
    let mut state: HashMap<String, DeviceState> = json_meta(store, STATE)?;
    if state.remove(id).is_some() {
        set_json_meta(store, STATE, &state)?;
    }
    Ok(all.len() != before)
}

/// The record for a storage, or the one a mailbox has until you change it.
fn record_of(s: &Session, id: &str) -> Result<Option<StorageRecord>> {
    let saved = records(&s.store)?.into_iter().find(|r| r.id == id);
    if !s.store.nodes()?.iter().any(|n| n.id == id) {
        return Ok(saved.filter(|r| r.target != StorageTarget::Mailbox));
    }
    Ok(Some(match saved {
        Some(r) => r,
        None => mailbox_default(s, id)?,
    }))
}

/// Until you choose, a mailbox is backed up to every day, unless daily
/// backups were turned off before there was a choice per storage.
fn mailbox_default(s: &Session, id: &str) -> Result<StorageRecord> {
    let schedule = if s.store.settings()?.auto_backup { BackupSchedule::default() } else { BackupSchedule::Manual };
    Ok(StorageRecord { id: id.to_owned(), target: StorageTarget::Mailbox, schedule, keep: DEFAULT_KEEP, mailbox_keep: None, added_at: 0, changed_at: 0 })
}

/// Every storage: mailboxes first, then what you added, oldest first.
fn all_storages(s: &Session) -> Result<Vec<StorageRecord>> {
    let saved = records(&s.store)?;
    let mut out = Vec::new();
    for node in s.store.nodes()? {
        out.push(match saved.iter().find(|r| r.id == node.id && r.target == StorageTarget::Mailbox) {
            Some(r) => r.clone(),
            None => mailbox_default(s, &node.id)?,
        });
    }
    let mut added: Vec<StorageRecord> = saved.into_iter().filter(|r| r.target != StorageTarget::Mailbox).collect();
    added.sort_by(|a, b| a.added_at.cmp(&b.added_at).then_with(|| a.id.cmp(&b.id)));
    out.extend(added);
    Ok(out)
}

fn states(s: &Session) -> Result<HashMap<String, DeviceState>> {
    json_meta(&s.store, STATE)
}

fn update_state(s: &Session, id: &str, change: impl FnOnce(&mut DeviceState)) -> Result<()> {
    let mut all = states(s)?;
    let mut state = all.get(id).cloned().unwrap_or_default();
    change(&mut state);
    if all.get(id) != Some(&state) {
        all.insert(id.to_owned(), state);
        set_json_meta(&s.store, STATE, &all)?;
    }
    Ok(())
}

impl Core {
    pub(crate) fn live(&self) -> MutexGuard<'_, Live> {
        self.backups.lock().unwrap_or_else(|p| p.into_inner())
    }

    /// The keys to a storage on this device, from the key store.
    fn storage_keys(&self, id: &str) -> Result<Option<S3Keys>> {
        if let Some(keys) = self.live().keys.get(id) {
            return Ok(keys.clone());
        }
        let keys: Option<S3Keys> =
            self.secrets.entry(&keys_entry(id)).get()?.and_then(|raw| serde_json::from_str(&raw).ok());
        self.live().keys.insert(id.to_owned(), keys.clone());
        Ok(keys)
    }

    fn save_storage_keys(&self, id: &str, keys: &S3Keys) -> Result<()> {
        let raw = Zeroizing::new(serde_json::to_string(keys)?);
        self.secrets.entry(&keys_entry(id)).set(&raw)?;
        self.live().keys.insert(id.to_owned(), Some(keys.clone()));
        Ok(())
    }

    pub(crate) fn delete_storage_keys(&self, id: &str) {
        let writes = self.live().key_writes.clone();
        let _held = writes.lock().unwrap_or_else(|p| p.into_inner());
        let deleted = if is_sign_in_id(id) {
            signin::delete_keys(self.secrets.as_ref(), &keys_entry(id))
        } else {
            self.secrets.entry(&keys_entry(id)).delete()
        };
        if let Err(e) = deleted {
            tracing::warn!(error = %e, "couldn't delete a backup storage's keys");
        }
        let mut live = self.live();
        live.keys.remove(id);
        live.sign_ins.remove(id);
    }

    /// Forgets every storage's keys, before this device's data is erased.
    pub(crate) fn delete_all_storage_keys(&self) {
        if let Some(pending) = self.live().signing_in.take() {
            pending.cancel();
        }
        let ids: Vec<String> = self.with(|s| Ok(records(&s.store)?.into_iter().map(|r| r.id).collect())).unwrap_or_default();
        for id in ids {
            self.delete_storage_keys(&id);
        }
        *self.live() = Live::default();
    }

    /// Whether this device can't back up to a storage yet: it has no keys
    /// for it, or isn't signed in.
    fn needs_keys(&self, kind: BackupStorageKind, id: &str) -> Result<bool> {
        Ok(match kind {
            BackupStorageKind::Mailbox => false,
            BackupStorageKind::S3 => self.storage_keys(id)?.is_none(),
            BackupStorageKind::GoogleDrive | BackupStorageKind::OneDrive => {
                !self.sign_in_keys(id)?.is_some_and(|k| k.signed_in())
            }
        })
    }

    /// What kind of storage `id` is.
    fn storage_kind(&self, id: &str) -> Result<BackupStorageKind> {
        self.with(|s| record_of(s, id)?.map(|r| r.target.kind()).ok_or_else(gone))
    }

    /// Your backup storage: mailboxes, then storage you added.
    pub fn backup_storages(&self) -> Result<Vec<BackupStorage>> {
        let rows = self.with(|s| {
            let states = states(s)?;
            // Before there was a state per storage, one time for all mailboxes.
            let old: Option<i64> = s.store.meta("last_mailbox_backup")?.and_then(|v| v.parse().ok());
            let choosable: HashSet<String> =
                s.store.nodes()?.into_iter().filter(|n| n.features.iter().any(|f| f == FEATURE_BACKUPS_KEPT)).map(|n| n.id).collect();
            Ok(all_storages(s)?
                .into_iter()
                .map(|r| {
                    let mailbox = r.target == StorageTarget::Mailbox;
                    let state = states.get(&r.id).cloned().unwrap_or_default();
                    BackupStorage {
                        kind: r.target.kind(),
                        s3: match r.target {
                            StorageTarget::S3 { location } => Some(location),
                            _ => None,
                        },
                        schedule: r.schedule,
                        keep: if mailbox {
                            choosable.contains(&r.id).then(|| r.mailbox_keep.unwrap_or(MAILBOX_KEEP))
                        } else {
                            Some(r.keep)
                        },
                        last_backup_at: state.last_at.or(old.filter(|_| mailbox && !states.contains_key(&r.id))),
                        bytes: state.bytes,
                        backups: state.backups,
                        error: state.error,
                        running: false,
                        needs_keys: false,
                        sign_in: None,
                        id: r.id,
                    }
                })
                .collect::<Vec<_>>())
        })?;
        rows.into_iter()
            .map(|mut row| {
                row.needs_keys = self.needs_keys(row.kind, &row.id)?;
                if row.kind.account().is_some() {
                    let keys = self.sign_in_keys(&row.id)?;
                    row.sign_in = Some(StorageSignIn {
                        signed_in: !row.needs_keys,
                        ended: keys.as_ref().is_some_and(|k| k.ended),
                        client_id: keys.as_ref().map(|k| k.client_id.clone()).filter(|c| !c.is_empty()),
                    });
                }
                let live = self.live();
                row.running = live.running.contains(&row.id) || live.asked.contains(&row.id);
                Ok(row)
            })
            .collect()
    }

    /// Changes a record and tells your other devices. Later than any change
    /// to it this device knows of, whatever the clocks say.
    fn change_record(&self, s: &Session, mut record: StorageRecord) -> Result<()> {
        let removed = removed_records(&s.store)?.into_iter().filter(|(id, _)| *id == record.id).map(|(_, at)| at).max();
        record.changed_at = now_ms().max(record.changed_at + 1).max(removed.unwrap_or(0) + 1);
        write_record(&s.store, &record)?;
        self.tell_own(s, &OwnNote::BackupStorage { storage: serde_json::to_value(&record)? })
    }

    /// Adds S3-compatible storage, keeping its keys in this device's key
    /// store. Test the connection first ([`Core::test_backup_storage`]).
    pub fn add_backup_storage(&self, location: S3Location, keys: S3Keys, schedule: BackupSchedule, keep: u32) -> Result<String> {
        let location = location.checked()?;
        let keys = keys.checked()?;
        let id = uuid::Uuid::new_v4().simple().to_string();
        self.with(|s| {
            let added: Vec<StorageRecord> = records(&s.store)?.into_iter().filter(|r| r.target != StorageTarget::Mailbox).collect();
            if added.iter().any(|r| matches!(&r.target, StorageTarget::S3 { location: l } if l.same_place(&location))) {
                return Err(Error::Protocol("You already added that bucket and folder.".into()));
            }
            room_for_more(&added)
        })?;
        // The keys first: a storage never shows without them here.
        self.save_storage_keys(&id, &keys)?;
        let saved = self.with(|s| {
            let record = StorageRecord {
                id: id.clone(),
                target: StorageTarget::S3 { location },
                schedule: schedule.normalized(),
                keep: schedule::clamp_keep(keep),
                mailbox_keep: None,
                added_at: now_ms(),
                changed_at: 0,
            };
            self.change_record(s, record)
        });
        if let Err(e) = saved {
            self.delete_storage_keys(&id);
            return Err(e);
        }
        self.emit(CoreEvent::Backups);
        self.wake();
        Ok(id)
    }

    /// Changes when a storage is backed up to, and for storage you added, how
    /// many backups it keeps.
    pub fn set_backup_schedule(&self, id: &str, schedule: BackupSchedule, keep: Option<u32>) -> Result<()> {
        self.with(|s| {
            let mut record = record_of(s, id)?.ok_or_else(gone)?;
            if record.added_at == 0 {
                record.added_at = now_ms();
            }
            record.schedule = schedule.normalized();
            let mailbox = record.target == StorageTarget::Mailbox;
            let keep_changed = match keep {
                Some(keep) if mailbox => {
                    let keep = keep.clamp(1, selfchat_proto::mailbox::MAX_BACKUPS_KEPT);
                    let changed = record.mailbox_keep.unwrap_or(MAILBOX_KEEP) != keep;
                    record.mailbox_keep = Some(keep);
                    changed
                }
                Some(keep) => {
                    record.keep = schedule::clamp_keep(keep);
                    false
                }
                None => false,
            };
            self.change_record(s, record)?;
            // The mailbox keeps that many from now on.
            if keep_changed {
                let limits = Self::mailbox_limits(s, id)?;
                s.store.queue_command(id, &selfchat_proto::mailbox::OwnerCommand::SetLimits { limits })?;
            }
            // A new schedule is a new start: no more waiting after failures.
            update_state(s, id, |st| st.retry_at = None)
        })?;
        self.emit(CoreEvent::Backups);
        self.wake();
        Ok(())
    }

    /// How many backups a mailbox should keep: None until you chose, so it
    /// keeps its own setting.
    pub(crate) fn mailbox_backups_kept(s: &Session, id: &str) -> Result<Option<u32>> {
        Ok(records(&s.store)?.into_iter().find(|r| r.id == id && r.target == StorageTarget::Mailbox).and_then(|r| r.mailbox_keep))
    }

    /// Where a storage you added is.
    pub fn backup_location(&self, id: &str) -> Result<S3Location> {
        self.with(|s| match record_of(s, id)?.map(|r| r.target) {
            Some(StorageTarget::S3 { location }) => Ok(location),
            _ => Err(gone()),
        })
    }

    /// Puts a storage's keys in this device's key store: for one added on
    /// another device, or when the keys changed.
    pub fn set_backup_keys(&self, id: &str, keys: S3Keys) -> Result<()> {
        self.backup_location(id)?;
        self.save_storage_keys(id, &keys.checked()?)?;
        self.with(|s| {
            update_state(s, id, |st| {
                st.error = None;
                st.failures = 0;
                st.retry_at = None;
            })
        })?;
        self.emit(CoreEvent::Backups);
        self.wake();
        Ok(())
    }

    /// Takes storage you added off all your devices, and its keys off this
    /// one. The backups there stay until you delete them.
    pub fn remove_backup_storage(&self, id: &str) -> Result<()> {
        self.with(|s| {
            let record = record_of(s, id)?.filter(|r| r.target != StorageTarget::Mailbox).ok_or_else(gone)?;
            let at = now_ms().max(record.changed_at + 1);
            merge_removed(&s.store, id, at)?;
            self.tell_own(s, &OwnNote::BackupStorageRemoved { id: id.to_owned(), at })
        })?;
        self.delete_storage_keys(id);
        self.emit(CoreEvent::Backups);
        Ok(())
    }

    /// Storage added or changed on another of your devices.
    pub(crate) fn apply_backup_storage(&self, s: &Session, storage: &Value) -> Result<()> {
        let before = records(&s.store)?;
        if !merge_record(&s.store, storage)? {
            return Ok(());
        }
        // Keys are for one place: if it now points somewhere else, they're
        // asked for again rather than sent there.
        for new in records(&s.store)? {
            if before.iter().any(|old| old.id == new.id && moved(&old.target, &new.target)) {
                self.delete_storage_keys(&new.id);
            }
        }
        Ok(())
    }

    /// Storage removed on another of your devices: its keys here go too.
    pub(crate) fn apply_backup_storage_removed(&self, s: &Session, id: &str, at: i64) -> Result<()> {
        if merge_removed(&s.store, id, at)? {
            self.delete_storage_keys(id);
        }
        Ok(())
    }

    /// Before switching to new recovery words: the folders of the old ones
    /// are emptied after the next backup under the new ones.
    pub(crate) fn remember_old_backup_folder(&self, s: &Session) -> Result<()> {
        let folder = account_folder(&s.words);
        for record in records(&s.store)?.into_iter().filter(|r| r.target != StorageTarget::Mailbox) {
            update_state(s, &record.id, |st| {
                if !st.old_folders.contains(&folder) {
                    st.old_folders.push(folder.clone());
                }
            })?;
        }
        Ok(())
    }

    /// "Back up now", for every storage.
    pub fn back_up_now(&self) {
        let ids: Vec<String> = self.backup_storages().unwrap_or_default().into_iter().filter(|s| !s.needs_keys).map(|s| s.id).collect();
        self.live().asked.extend(ids);
        self.emit(CoreEvent::Backups);
        self.wake();
    }

    /// "Back up now", for one storage.
    pub fn back_up_to(&self, id: &str) -> Result<()> {
        let row = self.backup_storages()?.into_iter().find(|s| s.id == id).ok_or_else(gone)?;
        if row.needs_keys {
            return Err(Error::Protocol(match row.sign_in {
                Some(_) => "Sign in on this device first.".into(),
                None => "Enter this storage's keys on this device first.".into(),
            }));
        }
        self.live().asked.insert(row.id);
        self.emit(CoreEvent::Backups);
        self.wake();
        Ok(())
    }

    /// A backup to upload. What it holds counts as seen by "Keep in sync", so
    /// it isn't taken for a later change and sent again.
    pub(crate) fn backup_to_send(&self) -> Result<Vec<u8>> {
        if let Err(e) = self.watch_changes(now_ms(), true) {
            tracing::debug!(error = %e, "couldn't look for changes before a backup");
        }
        self.sealed_backup()
    }

    /// The backup to put in `folder`, sealed with the words that folder
    /// belongs to. Checked and sealed in one step: if your recovery words
    /// changed since the backup started, it stops rather than leave a
    /// backup the new words open in the old words' folder. Replacing the
    /// words starts a new backup anyway.
    pub(crate) fn backup_for_folder(&self, folder: &str) -> Result<Vec<u8>> {
        if let Err(e) = self.watch_changes(now_ms(), true) {
            tracing::debug!(error = %e, "couldn't look for changes before a backup");
        }
        self.with(|s| {
            if account_folder(&s.words) != folder {
                return Err(Error::Protocol("Your recovery words changed during the backup. It starts again with the new ones.".into()));
            }
            backup::seal(&s.words, &backup::BackupData::collect(&s.store)?)
        })
    }

    /// Looks for a change to what a backup holds: at most once a minute
    /// (unless `now_too`), and only when the database changed at all. Gives
    /// when it last did.
    fn watch_changes(&self, now: i64, now_too: bool) -> Result<i64> {
        let looked = self.live().watched;
        let total = self.with(|s| s.store.total_changes())?;
        let saved: Changes = self.with(|s| json_meta(&s.store, CHANGES))?;
        if looked.is_some_and(|(at, count)| count == total || (!now_too && now - at < WATCH_EVERY_MS)) {
            return Ok(saved.at);
        }
        let mut data = self.with(|s| backup::BackupData::collect(&s.store))?;
        // When it was made changes every time; only what's in it counts.
        data.made_at = 0;
        let fingerprint = blake3::hash(&Zeroizing::new(serde_json::to_vec(&data)?)).to_hex().to_string();
        let changes = if fingerprint == saved.fingerprint { saved } else { Changes { fingerprint, at: now } };
        let total = self.with(|s| {
            if json_meta::<Changes>(&s.store, CHANGES)?.fingerprint != changes.fingerprint {
                set_json_meta(&s.store, CHANGES, &changes)?;
            }
            s.store.total_changes()
        })?;
        self.live().watched = Some((now, total));
        Ok(changes.at)
    }

    /// The backups to start at `now`: those asked for, and those whose
    /// schedule says so.
    pub(crate) fn due_backups(&self, now: i64) -> Result<Vec<Due>> {
        let (storages, states, turn) = self.with(|s| {
            let mine = s.my_device();
            let before = s.store.my_devices()?.into_iter().filter(|d| d.device < mine).count() as i64;
            Ok((all_storages(s)?, states(s)?, before.min(5) * MAILBOX_TURN_MS))
        })?;
        let changed = if storages.iter().any(|r| matches!(r.schedule, BackupSchedule::Sync { .. })) {
            Some(self.watch_changes(now, false)?)
        } else {
            None
        };
        let mut due = Vec::new();
        for r in storages {
            let kind = r.target.kind();
            let (running, asked) = {
                let live = self.live();
                (live.running.contains(&r.id), live.asked.contains(&r.id))
            };
            if running {
                continue;
            }
            if !asked {
                let state = states.get(&r.id).cloned().unwrap_or_default();
                if state.retry_at.is_some_and(|t| now < t && t - now <= RETRY_MAX_MS) {
                    continue;
                }
                let wait = if kind == BackupStorageKind::Mailbox && state.last_at.is_some() { turn } else { 0 };
                if !schedule::due(&r.schedule, now - wait, state.last_at, changed, &chrono::Local) {
                    continue;
                }
            }
            if self.needs_keys(kind, &r.id)? {
                self.live().asked.remove(&r.id);
                continue;
            }
            due.push(Due { id: r.id, kind, asked });
        }
        Ok(due)
    }

    /// Marks a backup as going on: None if it already is.
    pub(crate) fn begin_backup(self: &Arc<Self>, id: &str) -> Option<Running> {
        {
            let mut live = self.live();
            if !live.running.insert(id.to_owned()) {
                return None;
            }
            live.asked.remove(id);
        }
        self.emit(CoreEvent::Backups);
        Some(Running { core: self.clone(), id: id.to_owned() })
    }

    /// Whether the newest backup a mailbox holds, perhaps another device's,
    /// is recent enough for its schedule.
    pub(crate) fn mailbox_backup_covers(&self, id: &str, newest: Option<i64>) -> bool {
        self.with(|s| {
            let Some(record) = record_of(s, id)? else { return Ok(false) };
            let changed = json_meta::<Changes>(&s.store, CHANGES)?.at;
            Ok(!schedule::due(&record.schedule, now_ms(), newest, Some(changed), &chrono::Local))
        })
        .unwrap_or(false)
    }

    /// Notes how a backup to one storage ended.
    pub(crate) fn backup_ended(&self, id: &str, asked: bool, outcome: &Result<Outcome>) {
        let now = now_ms();
        let noted = self.with(|s| {
            let mailbox = s.store.nodes()?.iter().any(|n| n.id == id);
            if !mailbox && !records(&s.store)?.iter().any(|r| r.id == id) {
                // Removed while it ran.
                return Ok(());
            }
            if let Ok(Outcome::Done { at, .. }) = outcome {
                if mailbox {
                    s.store.set_meta("last_mailbox_backup", &at.to_string())?;
                }
            }
            update_state(s, id, |st| {
                let held = |h: &Holding, st: &mut DeviceState| {
                    st.bytes = Some(h.bytes);
                    st.backups = Some(h.count);
                    st.failures = 0;
                    st.retry_at = None;
                    st.busy_since = None;
                };
                match outcome {
                    Ok(Outcome::Done { at, holding, warning }) => {
                        held(holding, st);
                        st.last_at = Some(*at);
                        st.error = warning.clone();
                    }
                    Ok(Outcome::Covered(holding)) => {
                        held(holding, st);
                        st.last_at = holding.newest;
                        st.error = None;
                    }
                    Ok(Outcome::Busy) => {
                        st.retry_at = Some(now + RETRY_MS);
                        let since = *st.busy_since.get_or_insert(now);
                        // A turn lasts minutes. Busy for a day means a stray
                        // lock file, maybe one someone else put there.
                        if now - since > BUSY_TOO_LONG_MS {
                            st.error = Some(format!(
                                "Backups here have been busy for over a day. If none of your devices is backing up, delete the file {} in the storage.",
                                backend::LOCK
                            ));
                        } else if asked {
                            st.error = Some("Another of your devices is backing up there now. Try again in a few minutes.".into());
                        }
                    }
                    Err(e) => {
                        st.error = Some(e.to_string());
                        st.failures = st.failures.saturating_add(1);
                        let wait = RETRY_MS.saturating_mul(1 << st.failures.saturating_sub(1).min(10));
                        st.retry_at = Some(now + wait.min(RETRY_MAX_MS));
                    }
                }
            })
        });
        if let Err(e) = noted {
            tracing::warn!(error = %e, "couldn't note how a backup went");
        }
        // The Mailbox page shows the last backup too.
        self.emit(CoreEvent::Network);
        self.emit(CoreEvent::Backups);
    }

    /// Backs up to one storage you added.
    pub(crate) async fn back_up_to_storage(self: &Arc<Self>, id: &str, asked: bool) {
        let outcome = self.run_added(id, asked).await;
        if let Err(e) = &outcome {
            tracing::info!(error = %e, "couldn't back up to backup storage");
        }
        self.backup_ended(id, asked, &outcome);
    }

    /// How to reach a storage you added from this device.
    fn access(self: &Arc<Self>, record: &StorageRecord) -> Result<Access> {
        match &record.target {
            StorageTarget::Mailbox => Err(gone()),
            StorageTarget::S3 { location } => {
                let keys = self
                    .storage_keys(&record.id)?
                    .ok_or_else(|| Error::Protocol("Enter this storage's keys on this device first.".into()))?;
                Ok(Access::S3(location.clone(), keys))
            }
            StorageTarget::GoogleDrive => Ok(Access::SignedIn(self.signed_in_account(&record.id, Account::Google)?)),
            StorageTarget::OneDrive => Ok(Access::SignedIn(self.signed_in_account(&record.id, Account::Microsoft)?)),
        }
    }

    async fn run_added(self: &Arc<Self>, id: &str, asked: bool) -> Result<Outcome> {
        let changed = self.with(|s| json_meta::<Changes>(&s.store, CHANGES))?.at;
        let (record, folder, device, old) = self.with(|s| {
            let record = record_of(s, id)?.ok_or_else(gone)?;
            let old = states(s)?.get(id).map(|st| st.old_folders.clone()).unwrap_or_default();
            Ok((record, account_folder(&s.words), device_tag(&s.my_device()), old))
        })?;
        let access = self.access(&record)?;
        let storage = access.open(&folder)?;
        let plan = Run { device, schedule: record.schedule, keep: record.keep, asked, changed_at: Some(changed), settle: SETTLE };
        let core = self.clone();
        let for_folder = folder.clone();
        let make = async move {
            tokio::task::spawn_blocking(move || core.backup_for_folder(&for_folder))
                .await
                .map_err(|_| Error::Protocol("Couldn't make the backup.".into()))?
        };
        let outcome = backend::run(&storage, &plan, make).await?;
        if matches!(outcome, Outcome::Done { .. }) {
            for old in old.into_iter().filter(|o| *o != folder) {
                if let Err(e) = empty_folder(&access.open(&old)?).await {
                    tracing::info!(error = %e, "couldn't delete backups the old recovery words open; trying again later");
                    continue;
                }
                self.with(|s| update_state(s, id, |st| st.old_folders.retain(|o| *o != old)))?;
            }
        }
        Ok(outcome)
    }

    /// "Test connection": lists, writes, reads and deletes a small file in
    /// this account's folder.
    pub async fn test_backup_storage(&self, location: S3Location, keys: S3Keys) -> Result<()> {
        let (folder, device) = self.with(|s| Ok((account_folder(&s.words), device_tag(&s.my_device()))))?;
        S3Backend::new(&location, &keys.checked()?, &folder)?.test(&device).await
    }

    /// Restores an account on a new device from a backup in storage you give
    /// the details of, and sets that storage up here.
    pub async fn restore_from_storage(&self, words: &str, location: S3Location, keys: S3Keys, name: &str) -> Result<Profile> {
        self.ensure_no_account()?;
        let parsed = RecoveryWords::parse(words)?;
        let (location, keys) = (location.checked()?, keys.checked()?);
        let storage = S3Backend::new(&location, &keys, &account_folder(&parsed))?;
        let (profile, holding) = self.restore_from(words, &storage, name).await?;
        // The account is back whether or not this part works.
        if let Err(e) = self.keep_restored_storage(location, &keys, holding) {
            tracing::warn!(error = %e, "restored, but couldn't set the backup storage up");
        }
        self.emit(CoreEvent::Profile);
        self.emit(CoreEvent::Chats);
        Ok(profile)
    }

    /// Restores from the backup called `name` in a storage's folder, and says
    /// what the storage holds.
    async fn restore_from<B: Backend>(&self, words: &str, storage: &B, name: &str) -> Result<(Profile, Holding)> {
        let found = backend::backups(storage).await?;
        let bytes = match backend::parse_name(name) {
            Some(_) => storage.read(name, backend::MAX_BACKUP_BYTES).await?,
            None => None,
        };
        let bytes = bytes.ok_or_else(|| Error::Network("That backup isn't there any more. Look for backups again.".into()))?;
        // Unlocked here, with the words, and nowhere else.
        let profile = self.restore_from_backup_bytes(words, &bytes)?;
        Ok((profile, Holding::of(&found.iter().map(|f| (f.at, f.size)).collect::<Vec<_>>())))
    }

    fn note_holding(&self, id: &str, holding: Holding) -> Result<()> {
        self.with(|s| {
            update_state(s, id, |st| {
                st.last_at = holding.newest;
                st.bytes = Some(holding.bytes);
                st.backups = Some(holding.count);
            })
        })?;
        self.emit(CoreEvent::Backups);
        Ok(())
    }

    /// After a restore: the storage it came from, with its keys. The backup
    /// may already know it.
    fn keep_restored_storage(&self, location: S3Location, keys: &S3Keys, holding: Holding) -> Result<()> {
        let known = self.with(|s| {
            Ok(records(&s.store)?
                .into_iter()
                .find(|r| matches!(&r.target, StorageTarget::S3 { location: l } if l.same_place(&location)))
                .map(|r| r.id))
        })?;
        let id = match known {
            Some(id) => {
                self.save_storage_keys(&id, keys)?;
                id
            }
            None => self.add_backup_storage(location, keys.clone(), BackupSchedule::default(), DEFAULT_KEEP)?,
        };
        self.note_holding(&id, holding)
    }
}

fn moved(old: &StorageTarget, new: &StorageTarget) -> bool {
    match (old, new) {
        (StorageTarget::S3 { location: old }, StorageTarget::S3 { location: new }) => !old.same_place(new),
        _ => old != new,
    }
}

/// How one device reaches a storage you added.
enum Access {
    S3(S3Location, S3Keys),
    SignedIn(Arc<SignedIn>),
}

impl Access {
    /// The folder of one set of recovery words there.
    fn open(&self, folder: &str) -> Result<AddedStorage> {
        Ok(match self {
            Self::S3(location, keys) => AddedStorage::S3(S3Backend::new(location, keys, folder)?),
            Self::SignedIn(signed) => match signed.account {
                Account::Google => AddedStorage::Drive(DriveBackend::new(signed.clone(), folder)?),
                Account::Microsoft => AddedStorage::OneDrive(OneDriveBackend::new(signed.clone(), folder)?),
            },
        })
    }
}

/// One folder of any storage you added.
enum AddedStorage {
    S3(S3Backend),
    Drive(DriveBackend),
    OneDrive(OneDriveBackend),
}

impl Backend for AddedStorage {
    async fn list(&self) -> Result<Vec<StoredFile>> {
        match self {
            Self::S3(s) => s.list().await,
            Self::Drive(s) => s.list().await,
            Self::OneDrive(s) => s.list().await,
        }
    }

    async fn read(&self, name: &str, max: u64) -> Result<Option<Vec<u8>>> {
        match self {
            Self::S3(s) => s.read(name, max).await,
            Self::Drive(s) => s.read(name, max).await,
            Self::OneDrive(s) => s.read(name, max).await,
        }
    }

    async fn write(&self, name: &str, bytes: &[u8]) -> Result<()> {
        match self {
            Self::S3(s) => s.write(name, bytes).await,
            Self::Drive(s) => s.write(name, bytes).await,
            Self::OneDrive(s) => s.write(name, bytes).await,
        }
    }

    async fn delete(&self, name: &str) -> Result<()> {
        match self {
            Self::S3(s) => s.delete(name).await,
            Self::Drive(s) => s.delete(name).await,
            Self::OneDrive(s) => s.delete(name).await,
        }
    }
}

fn gone() -> Error {
    Error::Protocol("That backup storage isn't there any more.".into())
}

/// Deletes every backup in a folder.
async fn empty_folder<B: Backend>(storage: &B) -> Result<()> {
    for old in backend::backups(storage).await? {
        storage.delete(&old.name).await?;
    }
    Ok(())
}

/// The backups for these recovery words in storage you give the details of,
/// newest first. For restoring on a new device.
pub async fn find_storage_backups(words: &str, location: S3Location, keys: S3Keys) -> Result<Vec<FoundBackup>> {
    let words = RecoveryWords::parse(words)?;
    let storage = S3Backend::new(&location.checked()?, &keys.checked()?, &account_folder(&words))?;
    backend::backups(&storage).await
}
