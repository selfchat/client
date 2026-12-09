use std::sync::Arc;

use super::fake_s3::{FakeS3, ACCESS_KEY};
use super::*;
use crate::tests::{core, Shared};

const HOUR_MS: i64 = 60 * 60 * 1000;
const DAILY: BackupSchedule = BackupSchedule::Day { minute: 180 };
/// A secret that mustn't turn up anywhere but the key store.
const SECRET: &str = "very-secret-key-do-not-copy";

fn somewhere(bucket: &str) -> S3Location {
    S3Location {
        provider: S3Provider::Wasabi,
        endpoint: "https://s3.eu-central-1.wasabisys.com".into(),
        region: "eu-central-1".into(),
        bucket: bucket.into(),
        folder: String::new(),
    }
}

fn keys() -> S3Keys {
    S3Keys { access_key: ACCESS_KEY.into(), secret_key: SECRET.into() }
}

pub(super) struct Device {
    pub core: Arc<Core>,
    pub secrets: Shared,
    _dir: tempfile::TempDir,
}

pub(super) fn device() -> Device {
    let dir = tempfile::tempdir().unwrap();
    let (core, secrets) = core(dir.path());
    Device { core: Arc::new(core), secrets, _dir: dir }
}

/// Alice with one device.
pub(super) fn alice() -> Device {
    let a = device();
    a.core.create_account("Alice", "#c8f542").unwrap();
    a
}

/// Alice's laptop and phone, each knowing the other.
pub(super) fn two_devices() -> (Device, Device) {
    let (laptop, phone) = (alice(), device());
    let words = laptop.core.recovery_words().unwrap().join(" ");
    phone.core.restore_account(&words, "Alice", "#c8f542", None).unwrap();
    let ids = [&laptop, &phone].map(|d| d.core.with(|s| Ok(s.my_device())).unwrap());
    laptop.core.with(|s| s.store.put_my_device(&ids[1], "Alice's phone", 0)).unwrap();
    phone.core.with(|s| s.store.put_my_device(&ids[0], "Alice's laptop", 0)).unwrap();
    (laptop, phone)
}

/// The notes about backup storage a device queued for its other devices.
pub(super) fn notes(from: &Device) -> Vec<OwnNote> {
    from.core
        .with(|s| {
            let key = s.words.derive("selfchat/own-notes/v1");
            let mut out = Vec::new();
            for row in s.store.outbox_rows()? {
                if let Ok(selfchat_proto::dm::Request::Own { sealed, .. }) = serde_json::from_str(&row) {
                    let plain = crate::crypto::open(&key, &selfchat_proto::dm::decode_bytes(&sealed)?, b"selfchat/own-note/v1")?;
                    let note: OwnNote = serde_json::from_slice(&plain)?;
                    if matches!(note, OwnNote::BackupStorage { .. } | OwnNote::BackupStorageRemoved { .. }) {
                        out.push(note);
                    }
                }
            }
            Ok(out)
        })
        .unwrap()
}

pub(super) fn deliver(from: &Device, to: &Device, note: &OwnNote) {
    let (cert, sealed) = from.core.with(|s| Ok((s.cert.clone(), Core::seal_own(s, note)?))).unwrap();
    to.core.with(|s| to.core.handle_own(s, &cert, &sealed)).unwrap();
}

pub(super) fn rows(d: &Device) -> Vec<BackupStorage> {
    d.core.backup_storages().unwrap()
}

pub(super) fn row(d: &Device, id: &str) -> BackupStorage {
    rows(d).into_iter().find(|r| r.id == id).expect("the storage is listed")
}

fn due_ids(d: &Device, now: i64) -> Vec<String> {
    d.core.due_backups(now).unwrap().into_iter().map(|d| d.id).collect()
}

fn done(d: &Device, id: &str, at: i64) {
    let holding = Holding { newest: Some(at), bytes: 100, count: 1 };
    d.core.backup_ended(id, false, &Ok(Outcome::Done { at, holding, warning: None }));
}

#[test]
fn keys_stay_in_the_key_store_and_the_rest_reaches_your_other_devices() {
    let (laptop, phone) = two_devices();
    let id = laptop.core.add_backup_storage(somewhere("chats"), keys(), DAILY, 14).unwrap();
    assert_eq!(laptop.secrets.names(), vec!["".to_owned(), format!("/backup-storage-{id}")]);

    // Not in the database, a backup, or the note to the other device.
    let sent = notes(&laptop);
    let backup = laptop.core.with(|s| Ok(serde_json::to_string(&backup::BackupData::collect(&s.store)?)?)).unwrap();
    let meta = laptop.core.with(|s| raw_records(&s.store)).unwrap();
    for text in [backup, serde_json::to_string(&meta).unwrap(), serde_json::to_string(&sent).unwrap()] {
        assert!(text.contains("chats"), "{text}");
        assert!(!text.contains(SECRET) && !text.contains(ACCESS_KEY), "{text}");
    }

    deliver(&laptop, &phone, &sent[0]);
    let on_phone = row(&phone, &id);
    assert_eq!((on_phone.kind, on_phone.schedule, on_phone.keep), (BackupStorageKind::S3, DAILY, Some(14)));
    assert_eq!(on_phone.s3, Some(somewhere("chats")));
    assert!(on_phone.needs_keys);
    // Without keys the phone leaves it to the laptop.
    assert!(due_ids(&phone, now_ms()).is_empty());
    assert!(phone.core.back_up_to(&id).is_err());
    phone.core.set_backup_keys(&id, keys()).unwrap();
    assert!(!row(&phone, &id).needs_keys);
    assert_eq!(due_ids(&phone, now_ms()), vec![id.clone()]);

    // A change follows, and the latest one wins.
    phone.core.set_backup_schedule(&id, BackupSchedule::Sync { minutes: 60 }, Some(30)).unwrap();
    deliver(&phone, &laptop, notes(&phone).last().unwrap());
    deliver(&laptop, &phone, &sent[0]);
    for d in [&laptop, &phone] {
        assert_eq!((row(d, &id).schedule, row(d, &id).keep), (BackupSchedule::Sync { minutes: 60 }, Some(30)));
    }

    // A note pointing it somewhere else doesn't take the keys along.
    let mut moved = phone.core.with(|s| Ok(records(&s.store)?.remove(0))).unwrap();
    moved.target = StorageTarget::S3 { location: somewhere("elsewhere") };
    moved.changed_at += 1;
    deliver(&phone, &laptop, &OwnNote::BackupStorage { storage: serde_json::to_value(&moved).unwrap() });
    assert!(row(&laptop, &id).needs_keys);

    // Removed on one, removed on both, keys too, and an old note can't bring it back.
    laptop.core.remove_backup_storage(&id).unwrap();
    deliver(&laptop, &phone, notes(&laptop).last().unwrap());
    assert!(rows(&laptop).is_empty() && rows(&phone).is_empty());
    assert_eq!(laptop.secrets.names(), vec!["".to_owned()]);
    assert_eq!(phone.secrets.names(), vec!["".to_owned()]);
    deliver(&laptop, &phone, &sent[0]);
    assert!(rows(&phone).is_empty());
}

#[test]
fn the_same_place_is_added_once_and_erasing_the_device_deletes_the_keys() {
    let a = alice();
    a.core.add_backup_storage(somewhere("chats"), keys(), DAILY, 7).unwrap();
    assert!(a.core.add_backup_storage(somewhere("chats"), keys(), DAILY, 7).is_err());
    a.core.add_backup_storage(somewhere("other"), keys(), BackupSchedule::Manual, 7).unwrap();
    assert_eq!(a.secrets.names().len(), 3);
    a.core.erase_this_device().unwrap();
    assert!(a.secrets.names().is_empty());
}

#[test]
fn a_backup_file_brings_the_storage_back_without_keys() {
    let a = alice();
    let id = a.core.add_backup_storage(somewhere("chats"), keys(), BackupSchedule::Hours { hours: 6 }, 3).unwrap();
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("a.selfchat");
    a.core.export_backup(&file).unwrap();
    let new = device();
    new.core.restore_account(&a.core.recovery_words().unwrap().join(" "), "x", "#fff", Some(&file)).unwrap();
    let r = row(&new, &id);
    assert_eq!((r.schedule, r.keep, r.needs_keys), (BackupSchedule::Hours { hours: 6 }, Some(3), true));
}

#[test]
fn a_mailbox_is_daily_until_you_choose() {
    const HOME: &str = "aW5ib3gtbm9kZS1mb3ItdGVzdHMtb25seS0xMjM0NTY";
    let (laptop, phone) = two_devices();
    laptop.core.add_mailbox(HOME, None).unwrap();
    phone.core.add_mailbox(HOME, None).unwrap();
    let r = row(&laptop, HOME);
    assert_eq!((r.kind, r.schedule, r.keep, r.needs_keys), (BackupStorageKind::Mailbox, BackupSchedule::default(), None, false));
    // Daily backups turned off before there was a choice stay off.
    let mut settings = laptop.core.state().unwrap().settings;
    settings.auto_backup = false;
    laptop.core.update_settings(settings).unwrap();
    assert_eq!(row(&laptop, HOME).schedule, BackupSchedule::Manual);
    assert!(due_ids(&laptop, now_ms()).is_empty());
    laptop.core.back_up_now();
    assert!(row(&laptop, HOME).running);
    assert_eq!(due_ids(&laptop, now_ms()), vec![HOME.to_owned()]);
    // Choosing a schedule reaches the other device.
    laptop.core.set_backup_schedule(HOME, BackupSchedule::Hours { hours: 1 }, None).unwrap();
    deliver(&laptop, &phone, notes(&laptop).last().unwrap());
    assert_eq!(row(&phone, HOME).schedule, BackupSchedule::Hours { hours: 1 });
    // A mailbox is removed on the Mailbox page, not here.
    assert!(laptop.core.remove_backup_storage(HOME).is_err());
    laptop.core.remove_mailbox(HOME).unwrap();
    assert!(rows(&laptop).is_empty());
}

#[test]
fn you_choose_how_many_backups_a_mailbox_keeps() {
    use selfchat_proto::mailbox::OwnerCommand;
    const HOME: &str = "aW5ib3gtbm9kZS1mb3ItdGVzdHMtb25seS0xMjM0NTY";
    let (laptop, phone) = two_devices();
    laptop.core.add_mailbox(HOME, None).unwrap();
    phone.core.add_mailbox(HOME, None).unwrap();
    // Only a mailbox that can be told offers the choice.
    assert_eq!(row(&laptop, HOME).keep, None);
    for d in [&laptop, &phone] {
        d.core.with(|s| s.store.set_node_features(HOME, &[FEATURE_BACKUPS_KEPT.to_owned()])).unwrap();
    }
    assert_eq!(row(&laptop, HOME).keep, Some(MAILBOX_KEEP));
    let kept = |d: &Device| {
        d.core
            .with(|s| s.store.queued_commands())
            .unwrap()
            .into_iter()
            .filter(|(_, node, _)| node == HOME)
            .filter_map(|(_, _, c)| match c {
                OwnerCommand::SetLimits { limits } => Some(limits.backups_kept),
                _ => None,
            })
            .next_back()
    };
    laptop.core.set_backup_schedule(HOME, DAILY, Some(90)).unwrap();
    assert_eq!(row(&laptop, HOME).keep, Some(30), "a mailbox keeps at most 30");
    assert_eq!(kept(&laptop), Some(Some(30)));
    // It reaches the other device, whose limits then say the same.
    deliver(&laptop, &phone, notes(&laptop).last().unwrap());
    assert_eq!(row(&phone, HOME).keep, Some(30));
    phone.core.sync_mailbox_offers().unwrap();
    assert_eq!(kept(&phone), Some(Some(30)));
}

#[test]
fn devices_take_turns_on_a_mailbox() {
    const HOME: &str = "aW5ib3gtbm9kZS1mb3ItdGVzdHMtb25seS0xMjM0NTY";
    let (laptop, phone) = two_devices();
    let t = now_ms();
    for d in [&laptop, &phone] {
        d.core.add_mailbox(HOME, None).unwrap();
        d.core.set_backup_schedule(HOME, BackupSchedule::Hours { hours: 1 }, None).unwrap();
        done(d, HOME, t);
    }
    // Just due: only the device whose id sorts first starts.
    let at = t + HOUR_MS + 1000;
    assert_eq!(due_ids(&laptop, at).len() + due_ids(&phone, at).len(), 1);
    let later = at + MAILBOX_TURN_MS;
    assert_eq!(due_ids(&laptop, later).len() + due_ids(&phone, later).len(), 2);
}

#[tokio::test]
async fn failures_wait_longer_each_time_and_back_up_now_does_not_wait() {
    let a = alice();
    let id = a.core.add_backup_storage(somewhere("chats"), keys(), BackupSchedule::Hours { hours: 1 }, 7).unwrap();
    // Every 24 hours rather than at 03:00, so the time of day the test runs at
    // can't make it due.
    let other = a.core.add_backup_storage(somewhere("second"), keys(), BackupSchedule::Hours { hours: 24 }, 7).unwrap();
    let now = now_ms();
    let first = due_ids(&a, now);
    assert!(first.len() == 2 && first.contains(&id) && first.contains(&other), "new storage is due right away: {first:?}");
    let running = a.core.begin_backup(&id).unwrap();
    assert!(a.core.begin_backup(&id).is_none(), "once at a time");
    assert!(row(&a, &id).running);
    assert_eq!(due_ids(&a, now), vec![other.clone()], "one going on doesn't stop the others");
    a.core.backup_ended(&id, false, &Err(Error::Network("Couldn't reach the storage.".into())));
    drop(running);
    assert_eq!(row(&a, &id).error.as_deref(), Some("Couldn't reach the storage."));
    assert!(!row(&a, &id).running);
    assert_eq!(row(&a, &other).error, None);
    done(&a, &other, now);
    assert!(due_ids(&a, now + 30_000).is_empty(), "waits a minute");
    assert_eq!(due_ids(&a, now + 90_000), vec![id.clone()]);
    a.core.backup_ended(&id, false, &Err(Error::Network("Still.".into())));
    assert!(due_ids(&a, now_ms() + 90_000).is_empty(), "then two");
    a.core.back_up_to(&id).unwrap();
    assert_eq!(a.core.due_backups(now_ms()).unwrap(), vec![Due { id: id.clone(), kind: BackupStorageKind::S3, asked: true }]);
    done(&a, &id, now_ms());
    drop(a.core.begin_backup(&id));
    let r = row(&a, &id);
    assert_eq!((r.error, r.bytes, r.backups), (None, Some(100), Some(1)));
    assert!(due_ids(&a, now_ms() + 1000).is_empty());
    assert_eq!(due_ids(&a, now_ms() + HOUR_MS), vec![id.clone()]);
}

#[test]
fn keep_in_sync_backs_up_after_a_change_and_not_too_often() {
    let a = alice();
    let id = a.core.add_backup_storage(somewhere("chats"), keys(), BackupSchedule::Sync { minutes: 15 }, 7).unwrap();
    let start = now_ms();
    assert_eq!(due_ids(&a, start), vec![id.clone()]);
    let backed_up = start + 1000;
    done(&a, &id, backed_up);
    // Nothing changed: not due, however long it's been.
    assert!(due_ids(&a, start + 2 * HOUR_MS).is_empty());
    // A setting changes, and is noticed at the next look.
    let mut settings = a.core.state().unwrap().settings;
    settings.photo_max_px += 1;
    a.core.update_settings(settings).unwrap();
    assert!(due_ids(&a, start + 3 * HOUR_MS).contains(&id));
    // After a backup that holds it, nothing more to do.
    done(&a, &id, start + 3 * HOUR_MS + 1000);
    assert!(due_ids(&a, start + 5 * HOUR_MS).is_empty());
}

#[tokio::test]
async fn backs_up_to_s3_and_restores_a_new_device() {
    let server = FakeS3::start().await;
    let a = alice();
    let bob = device();
    bob.core.create_account("Bob", "#42d6f5").unwrap();
    let chat = a.core.add_friend(&bob.core.friend_link().unwrap().full).unwrap();
    a.core.send_message(&chat.id, "kept in storage").unwrap();
    let location = server.location("selfchat");
    a.core.test_backup_storage(location.clone(), server.keys()).await.unwrap();
    assert!(server.names().is_empty(), "the test leaves nothing behind");
    let id = a.core.add_backup_storage(location.clone(), server.keys(), BackupSchedule::Hours { hours: 6 }, 2).unwrap();

    a.core.back_up_to_storage(&id, false).await;
    let r = row(&a, &id);
    assert_eq!((r.error, r.backups), (None, Some(1)));
    assert!(r.last_backup_at.is_some() && r.bytes.unwrap() > 100);
    let names = server.names();
    assert_eq!(names.len(), 1);
    assert!(names[0].starts_with("selfchat/selfchat-"), "{names:?}");
    let stored = server.state.lock().unwrap().objects[&names[0]].clone();
    assert!(stored.starts_with(b"SELFCHAT-BACKUP\x01"));
    assert!(!stored.windows(15).any(|w| w == b"kept in storage"), "locked before it leaves");
    // On schedule again, the backup there is recent enough.
    a.core.back_up_to_storage(&id, false).await;
    assert_eq!(server.names().len(), 1);
    // "Back up now" makes more, and only two are kept.
    a.core.back_up_to_storage(&id, true).await;
    a.core.back_up_to_storage(&id, true).await;
    assert_eq!((server.names().len(), row(&a, &id).backups), (2, Some(2)));

    // A new device, with the words and the storage's details.
    let words = a.core.recovery_words().unwrap().join(" ");
    let found = find_storage_backups(&words, location.clone(), server.keys()).await.unwrap();
    assert_eq!(found.len(), 2);
    assert!(found[0].at >= found[1].at, "newest first");
    let other_words = RecoveryWords::generate().phrase();
    assert!(find_storage_backups(&other_words, location.clone(), server.keys()).await.unwrap().is_empty());
    let new = device();
    assert!(new.core.restore_from_storage(&words, location.clone(), server.keys(), "selfchat-lock.json").await.is_err());
    let profile = new.core.restore_from_storage(&words, location.clone(), server.keys(), &found[0].name).await.unwrap();
    assert_eq!(profile.name, "Alice");
    assert!(new.core.messages(&chat.id, None, 10).unwrap().iter().any(|m| m.body == "kept in storage"));
    let r = row(&new, &id);
    assert_eq!((r.needs_keys, r.keep, r.backups), (false, Some(2), Some(2)), "the storage is set up here too");
    assert_eq!(rows(&new).len(), 1);
    assert_eq!(r.last_backup_at, Some(found[0].at));
}

#[tokio::test]
async fn storage_the_backup_did_not_know_is_added_after_a_restore() {
    let server = FakeS3::start().await;
    let a = alice();
    let words = a.core.recovery_words().unwrap().join(" ");
    // A backup made before the storage was added, put there by hand.
    let bytes = a.core.sealed_backup().unwrap();
    let folder = account_folder(&RecoveryWords::parse(&words).unwrap());
    let name = backend::file_name(now_ms() - HOUR_MS, "ab12cd34");
    server.state.lock().unwrap().objects.insert(format!("{folder}/{name}"), bytes);
    let new = device();
    new.core.restore_from_storage(&words, server.location(""), server.keys(), &name).await.unwrap();
    let r = rows(&new).remove(0);
    assert_eq!((r.needs_keys, r.schedule, r.keep), (false, BackupSchedule::default(), Some(DEFAULT_KEEP)));
}

#[tokio::test]
async fn one_storage_failing_shows_on_its_row_only() {
    let (good, bad) = (FakeS3::start().await, FakeS3::start().await);
    bad.state.lock().unwrap().read_only = true;
    let a = alice();
    let works = a.core.add_backup_storage(good.location(""), good.keys(), DAILY, 7).unwrap();
    let fails = a.core.add_backup_storage(bad.location(""), bad.keys(), DAILY, 7).unwrap();
    tokio::join!(a.core.back_up_to_storage(&works, false), a.core.back_up_to_storage(&fails, false));
    assert_eq!(row(&a, &works).error, None);
    assert!(row(&a, &works).last_backup_at.is_some());
    let r = row(&a, &fails);
    assert!(r.error.unwrap().contains("read-only"));
    assert_eq!(r.last_backup_at, None);
}

#[tokio::test]
async fn new_recovery_words_replace_the_backups_the_old_ones_open() {
    let server = FakeS3::start().await;
    let a = alice();
    let id = a.core.add_backup_storage(server.location(""), server.keys(), DAILY, 7).unwrap();
    a.core.back_up_to_storage(&id, true).await;
    let before = server.names();
    a.core.replace_recovery_words(&[]).unwrap();
    assert!(due_ids(&a, now_ms()).contains(&id), "a fresh backup is asked for");
    a.core.back_up_to_storage(&id, true).await;
    let after = server.names();
    assert_eq!(after.len(), 1, "{after:?}");
    assert_ne!(after[0].split('/').next(), before[0].split('/').next(), "in the new words' folder");
}

/// A backup that started before the recovery words were replaced doesn't
/// put a backup the new words open in the old words' folder.
#[test]
fn a_backup_started_before_new_words_stops() {
    let a = alice();
    let old = a.core.with(|s| Ok(account_folder(&s.words))).unwrap();
    assert!(a.core.backup_for_folder(&old).is_ok());
    // The words change while that backup is on its way.
    a.core.replace_recovery_words(&[]).unwrap();
    assert!(a.core.backup_for_folder(&old).is_err(), "the old folder gets nothing sealed with the new words");
    let new = a.core.with(|s| Ok(account_folder(&s.words))).unwrap();
    assert_ne!(new, old);
    let sealed = a.core.backup_for_folder(&new).unwrap();
    let words = RecoveryWords::parse(&a.core.recovery_words().unwrap().join(" ")).unwrap();
    assert!(backup::open(&sealed, &words).is_ok(), "the new folder's backup opens with the new words");
}
