//! Signing in, backing up and restoring with Google Drive and OneDrive,
//! through the app engine, against stand-ins.

use std::sync::Arc;

use super::fake_accounts::{client, FakeAccounts, GOOGLE_ID, GOOGLE_SECRET, MICROSOFT_ID};
use super::signin::Account;
use super::tests::{alice, deliver, device, notes, row, rows, two_devices, Device};
use super::*;

const DAILY: BackupSchedule = BackupSchedule::Day { minute: 180 };
const DRIVE: BackupStorageKind = BackupStorageKind::GoogleDrive;
const ONEDRIVE: BackupStorageKind = BackupStorageKind::OneDrive;

fn point_at(d: &Device, fake: &FakeAccounts) {
    d.core.use_endpoints(fake.endpoints(Account::Google), fake.endpoints(Account::Microsoft));
}

/// Signs in the way a person does: start, allow in the browser, finish.
async fn sign_in(
    d: &Device,
    fake: &FakeAccounts,
    kind: BackupStorageKind,
    typed: Option<SignInClient>,
    storage: Option<&str>,
) -> Result<String> {
    let started = d.core.start_backup_sign_in(kind, typed, storage.map(str::to_owned)).await?;
    let (finished, tab) = tokio::join!(d.core.finish_backup_sign_in(&started.id), fake.allow(&started.url));
    assert_eq!(tab.0, 200);
    assert!(tab.1.contains("close this tab"), "{}", tab.1);
    assert_eq!(tab.1.contains("You're signed in"), finished.is_ok(), "{}", tab.1);
    finished.map(|()| started.id)
}

async fn add(d: &Device, fake: &FakeAccounts, kind: BackupStorageKind) -> String {
    let account = if kind == DRIVE { Account::Google } else { Account::Microsoft };
    let done = sign_in(d, fake, kind, Some(client(account)), None).await.unwrap();
    d.core.add_signed_in_storage(&done, DAILY, 3).unwrap()
}

fn signed_in(r: &BackupStorage) -> (bool, bool, Option<&str>) {
    let s = r.sign_in.as_ref().expect("storage you sign in to");
    (s.signed_in, s.ended, s.client_id.as_deref())
}

#[tokio::test]
async fn adding_google_drive_keeps_the_client_and_sign_in_in_the_key_store_only() {
    let fake = FakeAccounts::start().await;
    // A second device, so there's a note to send it.
    let (a, _phone) = two_devices();
    point_at(&a, &fake);
    let id = add(&a, &fake, DRIVE).await;
    assert_eq!(id, "google-drive");
    let r = row(&a, &id);
    assert_eq!((r.kind, r.needs_keys, r.keep, r.schedule), (DRIVE, false, Some(3), DAILY));
    assert_eq!(signed_in(&r), (true, false, Some(GOOGLE_ID)));
    assert!(!serde_json::to_string(&r).unwrap().contains(GOOGLE_SECRET));
    assert_eq!(a.secrets.names().len(), 3, "the account, the sign-in and its token: {:?}", a.secrets.names());

    let backup = a.core.with(|s| Ok(serde_json::to_string(&backup::BackupData::collect(&s.store)?)?)).unwrap();
    let meta = serde_json::to_string(&a.core.with(|s| raw_records(&s.store)).unwrap()).unwrap();
    for text in [backup, meta, serde_json::to_string(&notes(&a)).unwrap()] {
        assert!(text.contains("googleDrive"), "{text}");
        for secret in [GOOGLE_ID, GOOGLE_SECRET, "refresh-"] {
            assert!(!text.contains(secret), "{secret} in {text}");
        }
    }

    // Only one of each: signing in again goes through its row.
    let again = sign_in(&a, &fake, DRIVE, Some(client(Account::Google)), None).await.unwrap();
    assert!(a.core.add_signed_in_storage(&again, DAILY, 3).unwrap_err().to_string().contains("already"));
    assert!(a.core.add_signed_in_storage("nonsense", DAILY, 3).is_err());

    // Removing it takes the keys along.
    a.core.remove_backup_storage(&id).unwrap();
    assert!(rows(&a).is_empty());
    assert_eq!(a.secrets.names(), vec!["".to_owned()]);
}

#[tokio::test]
async fn backs_up_to_each_and_restores_a_new_device() {
    for (kind, account) in [(DRIVE, Account::Google), (ONEDRIVE, Account::Microsoft)] {
        let fake = FakeAccounts::start().await;
        let a = alice();
        point_at(&a, &fake);
        let bob = device();
        bob.core.create_account("Bob", "#42d6f5").unwrap();
        let chat = a.core.add_friend(&bob.core.friend_link().unwrap().full).unwrap();
        a.core.send_message(&chat.id, "kept in your account").unwrap();
        let id = add(&a, &fake, kind).await;
        assert_eq!(due(&a), vec![id.clone()], "new storage is due right away");

        a.core.back_up_to_storage(&id, false).await;
        let r = row(&a, &id);
        assert_eq!((r.error.as_deref(), r.backups), (None, Some(1)), "{kind:?}");
        let words = a.core.recovery_words().unwrap().join(" ");
        let folder = account_folder(&RecoveryWords::parse(&words).unwrap());
        let stored: Vec<(String, Vec<u8>)> = {
            let state = fake.state.lock().unwrap();
            match account {
                Account::Google => state.drive.iter().map(|f| (f.name.clone(), f.bytes.clone())).collect(),
                Account::Microsoft => state.onedrive.clone().into_iter().collect(),
            }
        };
        assert_eq!(stored.len(), 1, "the lock is gone: {:?}", stored.iter().map(|s| &s.0).collect::<Vec<_>>());
        assert!(stored[0].0.starts_with(&format!("{folder}/selfchat-backup-")), "{}", stored[0].0);
        assert!(stored[0].1.starts_with(b"SELFCHAT-BACKUP\x01"), "locked before it leaves");

        // "Back up now" makes more, and only three are kept.
        for _ in 0..3 {
            a.core.back_up_to_storage(&id, true).await;
        }
        assert_eq!(row(&a, &id).backups, Some(3));

        // A new device: the client ID again, a sign-in, and the words.
        let new = device();
        point_at(&new, &fake);
        let done = sign_in(&new, &fake, kind, Some(client(account)), None).await.unwrap();
        let found = new.core.find_signed_in_backups(&words, &done).await.unwrap();
        assert_eq!(found.len(), 3);
        assert!(found[0].at >= found[1].at, "newest first");
        let other = RecoveryWords::generate().phrase();
        assert!(new.core.find_signed_in_backups(&other, &done).await.unwrap().is_empty());
        assert!(new.core.restore_from_signed_in(&words, &done, "selfchat-lock.json").await.is_err());
        let profile = new.core.restore_from_signed_in(&words, &done, &found[0].name).await.unwrap();
        assert_eq!(profile.name, "Alice");
        assert!(new.core.messages(&chat.id, None, 10).unwrap().iter().any(|m| m.body == "kept in your account"));
        let r = row(&new, &id);
        assert_eq!((r.needs_keys, r.keep, r.backups), (false, Some(3), Some(3)), "set up here too");
        assert_eq!(rows(&new).len(), 1);
        assert_eq!(r.last_backup_at, Some(found[0].at));
        assert!(new.core.find_signed_in_backups(&words, &done).await.is_err(), "the sign-in was used up");
        // And it backs up from there with the sign-in it kept.
        new.core.back_up_to_storage(&id, true).await;
        assert_eq!(row(&new, &id).error, None);
    }
}

fn due(d: &Device) -> Vec<String> {
    d.core.due_backups(now_ms()).unwrap().into_iter().map(|d| d.id).collect()
}

#[tokio::test]
async fn storage_the_backup_did_not_know_is_added_after_a_restore() {
    let fake = FakeAccounts::start().await;
    let a = alice();
    let words = a.core.recovery_words().unwrap().join(" ");
    let bytes = a.core.sealed_backup().unwrap();
    let folder = account_folder(&RecoveryWords::parse(&words).unwrap());
    let name = backend::file_name(now_ms() - 60_000, "ab12cd34");
    fake.state.lock().unwrap().add_drive(&format!("{folder}/{name}"), &bytes);
    let new = device();
    point_at(&new, &fake);
    let done = sign_in(&new, &fake, DRIVE, Some(client(Account::Google)), None).await.unwrap();
    new.core.restore_from_signed_in(&words, &done, &name).await.unwrap();
    let r = rows(&new).remove(0);
    assert_eq!((r.kind, r.needs_keys, r.schedule, r.keep), (DRIVE, false, BackupSchedule::default(), Some(DEFAULT_KEEP)));
}

#[tokio::test]
async fn another_device_signs_in_itself_and_disconnect_leaves_the_others() {
    let fake = FakeAccounts::start().await;
    let (laptop, phone) = two_devices();
    point_at(&laptop, &fake);
    point_at(&phone, &fake);
    let id = add(&laptop, &fake, ONEDRIVE).await;
    deliver(&laptop, &phone, &notes(&laptop)[0]);
    let r = row(&phone, &id);
    assert_eq!((r.kind, r.needs_keys), (ONEDRIVE, true));
    assert_eq!(signed_in(&r), (false, false, None), "nothing came over but where it is");
    assert!(!due(&phone).contains(&id));
    assert!(phone.core.back_up_to(&id).unwrap_err().to_string().contains("Sign in"));
    // It needs the client ID typed here.
    let none = phone.core.start_backup_sign_in(ONEDRIVE, None, Some(id.clone())).await;
    assert!(none.unwrap_err().to_string().contains("client ID"));
    assert!(phone.core.start_backup_sign_in(DRIVE, Some(client(Account::Google)), Some(id.clone())).await.is_err());
    sign_in(&phone, &fake, ONEDRIVE, Some(client(Account::Microsoft)), Some(&id)).await.unwrap();
    assert_eq!(signed_in(&row(&phone, &id)), (true, false, Some(MICROSOFT_ID)));
    assert_eq!(due(&phone), vec![id.clone()]);

    phone.core.disconnect_backup_storage(&id).unwrap();
    let r = row(&phone, &id);
    assert_eq!((r.needs_keys, r.error.clone()), (true, None));
    assert_eq!(signed_in(&r), (false, false, Some(MICROSOFT_ID)), "the client ID stays for next time");
    assert!(signed_in(&row(&laptop, &id)).0);
    assert!(due(&phone).is_empty());
    // Signing in again needs nothing typed.
    sign_in(&phone, &fake, ONEDRIVE, None, Some(&id)).await.unwrap();
    assert!(signed_in(&row(&phone, &id)).0);
    assert!(laptop.core.disconnect_backup_storage("nonsense").is_err());
}

#[tokio::test]
async fn a_sign_in_the_account_ends_shows_on_the_row_until_you_sign_in_again() {
    let fake = FakeAccounts::start().await;
    let a = alice();
    point_at(&a, &fake);
    let id = add(&a, &fake, DRIVE).await;
    fake.state.lock().unwrap().revoke();
    a.core.back_up_to_storage(&id, true).await;
    let r = row(&a, &id);
    assert_eq!(r.error.as_deref(), Some("Google signed selfchat out. Sign in again."));
    assert_eq!(signed_in(&r), (false, true, Some(GOOGLE_ID)));
    assert!(r.needs_keys && due(&a).is_empty(), "not tried again by itself");

    // The same client ID without a secret uses the one kept here.
    let typed = SignInClient { client_id: GOOGLE_ID.into(), client_secret: String::new() };
    sign_in(&a, &fake, DRIVE, Some(typed), Some(&id)).await.unwrap();
    let r = row(&a, &id);
    assert_eq!((r.error.clone(), signed_in(&r)), (None, (true, false, Some(GOOGLE_ID))));
    a.core.back_up_to_storage(&id, true).await;
    assert_eq!(row(&a, &id).error, None);
}

#[tokio::test]
async fn a_renewed_microsoft_sign_in_is_kept_and_a_late_one_cannot_undo_disconnect() {
    let fake = FakeAccounts::start().await;
    let a = alice();
    point_at(&a, &fake);
    let id = add(&a, &fake, ONEDRIVE).await;
    let before = a.core.sign_in_keys(&id).unwrap().unwrap().refresh_token.clone();
    a.core.back_up_to_storage(&id, true).await;
    // Read from the key store again, as after a restart.
    a.core.live().sign_ins.clear();
    let after = a.core.sign_in_keys(&id).unwrap().unwrap().refresh_token.clone();
    assert_ne!(before, after);

    // A backup that started before Disconnect renews its sign-in after.
    let running = a.core.signed_in_account(&id, Account::Microsoft).unwrap();
    a.core.disconnect_backup_storage(&id).unwrap();
    running.token(None).await.unwrap();
    a.core.live().sign_ins.clear();
    assert!(!a.core.sign_in_keys(&id).unwrap().unwrap().signed_in());
}

#[tokio::test]
async fn a_sign_in_that_fails_or_is_cancelled_adds_nothing() {
    let fake = FakeAccounts::start().await;
    let a = alice();
    point_at(&a, &fake);
    // Turned down on the sign-in page.
    let started = a.core.start_backup_sign_in(DRIVE, Some(client(Account::Google)), None).await.unwrap();
    let (finished, tab) =
        tokio::join!(a.core.finish_backup_sign_in(&started.id), fake.deny(&started.url, "access_denied", ""));
    assert!(finished.unwrap_err().to_string().contains("allow it"));
    assert!(tab.1.contains("didn't finish"), "{}", tab.1);
    assert!(a.core.add_signed_in_storage(&started.id, DAILY, 3).is_err());

    // A wrong secret, a permission left unticked and a Drive API that's off.
    let wrong = SignInClient { client_id: GOOGLE_ID.into(), client_secret: "nope".into() };
    let error = sign_in(&a, &fake, DRIVE, Some(wrong), None).await.unwrap_err();
    assert!(error.to_string().contains("client ID and secret"), "{error}");
    fake.state.lock().unwrap().scope = Some("openid".into());
    let error = sign_in(&a, &fake, DRIVE, Some(client(Account::Google)), None).await.unwrap_err();
    assert!(error.to_string().contains("allow it"), "{error}");
    fake.state.lock().unwrap().scope = None;
    fake.state.lock().unwrap().off = true;
    let error = sign_in(&a, &fake, DRIVE, Some(client(Account::Google)), None).await.unwrap_err();
    assert!(error.to_string().contains("Google Drive API is off"), "{error}");
    fake.state.lock().unwrap().off = false;

    // Cancelled while waiting, and replaced by another.
    let core = a.core.clone();
    let first = core.start_backup_sign_in(DRIVE, Some(client(Account::Google)), None).await.unwrap();
    let waiting = {
        let (core, id) = (Arc::clone(&core), first.id.clone());
        tokio::spawn(async move { core.finish_backup_sign_in(&id).await })
    };
    tokio::task::yield_now().await;
    core.cancel_backup_sign_in(&first.id);
    assert!(waiting.await.unwrap().is_err());
    let second = core.start_backup_sign_in(DRIVE, Some(client(Account::Google)), None).await.unwrap();
    core.start_backup_sign_in(ONEDRIVE, Some(client(Account::Microsoft)), None).await.unwrap();
    assert!(core.finish_backup_sign_in(&second.id).await.is_err(), "one at a time");

    assert!(rows(&a).is_empty());
    assert_eq!(a.secrets.names(), vec!["".to_owned()], "nothing kept");
}

#[tokio::test]
async fn a_testing_project_sign_in_explains_publish_app() {
    let fake = FakeAccounts::start().await;
    // Google says it ends now, as at the end of the seven days.
    fake.state.lock().unwrap().lasts = Some(1);
    let a = alice();
    point_at(&a, &fake);
    let id = add(&a, &fake, DRIVE).await;
    fake.state.lock().unwrap().revoke();
    a.core.back_up_to_storage(&id, true).await;
    let error = row(&a, &id).error.unwrap();
    assert!(error.contains("Publish app"), "{error}");
}

#[test]
fn erasing_the_device_deletes_the_sign_ins_and_odd_records_are_ignored() {
    let a = alice();
    let mut keys = SignInKeys::default();
    (keys.client_id, keys.refresh_token, keys.session) = ("id".into(), "r".repeat(2500), "s".into());
    // A record from another device with the one id Google Drive goes by.
    let record = |id: &str, kind: &str| {
        serde_json::json!({ "id": id, "target": { "kind": kind }, "addedAt": 1, "changedAt": 1 })
    };
    a.core
        .with(|s| {
            assert!(!merge_record(&s.store, &record("another-id", "googleDrive"))?);
            assert!(!merge_record(&s.store, &record("onedrive", "googleDrive"))?);
            assert!(merge_record(&s.store, &record("google-drive", "googleDrive"))?);
            Ok(())
        })
        .unwrap();
    super::signin::save_keys(&a.secrets, &keys_entry("google-drive"), &keys).unwrap();
    assert!(a.secrets.names().len() > 3);
    a.core.erase_this_device().unwrap();
    assert!(a.secrets.names().is_empty(), "{:?}", a.secrets.names());
}
