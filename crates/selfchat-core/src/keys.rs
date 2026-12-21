//! Replacing your recovery words (selfchat-proto's `key_change`).
//!
//! If someone else may have seen your words, you make new ones. The new
//! words give a new identity key; a `KeyChange` signed by both keys tells
//! everyone the account moved. Your friends and chats stay.
//!
//! On the device where you replace them:
//!
//! 1. Every chat gets `AppMessage::KeyChange`, still under the old key.
//! 2. This device switches: the new words go into the key store, the old
//!    ones are kept for [`RETIRED_FOR_MS`] (mail sent to the old key still
//!    opens, and the old key's record says where you moved), everything
//!    that named the old key names the new one, and this device's place in
//!    every chat's group gets a certificate from the new key.
//! 3. Your other devices get the new words in a note sealed with the old
//!    words' key, sent after the group updates so theirs come next.
//! 4. Your mailboxes are told (`NodeRequest::KeyChange`), friend recovery
//!    hands out new pieces, and a fresh backup is made.
//!
//! Friends' apps accept the change only when both keys signed it. They
//! then treat the new key as the same person, show that the key changed,
//! and refuse the old key from then on, except from devices they already
//! knew as yours, which may still be catching up.

use selfchat_proto::dm::{AppMessage, Request};
use selfchat_proto::identity::{DeviceCert, RecoveryWords};
use selfchat_proto::key_change::KeyChange;
use serde::{Deserialize, Serialize};

use crate::own::OwnNote;
use crate::{mls, now_ms, Core, CoreEvent, DeviceSecrets, Error, Result, Session};

/// Where the change and the mailboxes already told about it are kept.
const META: &str = "key_change";
/// How long the old words are kept after replacing them.
pub(crate) const RETIRED_FOR_MS: i64 = 30 * 24 * 60 * 60 * 1000;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ChangeState {
    change: KeyChange,
    /// Your mailboxes that took the change.
    told: Vec<String>,
}

impl Core {
    /// Makes new recovery words and moves your account to them. Returns the
    /// new words, to save. The old words stop working once your friends'
    /// apps and your mailboxes hear about it.
    ///
    /// `keep` is the devices you still trust, of your others. The rest are
    /// removed first, out of every chat and off your mailboxes (friends'
    /// apps never add them back, #205), and only the ones you keep get the
    /// new words: sealed to each device's own key, so whoever has the old
    /// words can't read them from your inbox.
    pub fn replace_recovery_words(&self, keep: &[String]) -> Result<Vec<String>> {
        let new_words = RecoveryWords::generate();
        let recovery = {
            let mut guard = self.lock();
            let s = guard.as_mut().ok_or(Error::NoAccount)?;
            s.profile()?;
            // 0. The devices you don't trust any more go first.
            let mine = s.my_device();
            let others: Vec<String> = s.store.my_devices()?.into_iter().map(|d| d.device).filter(|d| *d != mine).collect();
            let at = now_ms();
            for d in others.iter().filter(|d| !keep.contains(d)) {
                self.remove_device_in(s, d, true)?;
                self.tell_own(s, &OwnNote::DeviceRemoved { device: d.clone(), at })?;
                for node in s.store.nodes()? {
                    s.store.queue_command(&node.id, &selfchat_proto::mailbox::OwnerCommand::Unpair { device: d.clone() })?;
                }
            }
            let change = KeyChange::sign(&s.identity, &new_words.identity(), now_ms());
            // 1. Every chat, under the old key.
            for g in s.store.active_groups()? {
                self.send_app(s, &g.chat_id, &AppMessage::KeyChange { change: change.clone() }, None)?;
            }
            // Your other devices' note is sealed now, to each device you kept
            // (never with the old words, which someone else may have), and
            // queued after this device's group updates.
            let note = serde_json::to_vec(&OwnNote::KeyChanged { words: new_words.phrase().to_string(), change: change.clone() })?;
            let mut requests = Vec::new();
            for d in s.store.my_devices()?.into_iter().map(|d| d.device).filter(|d| *d != mine) {
                let Some(key) = selfchat_proto::identity::IdentityId::decode(&d).and_then(|id| id.verifying_key()) else { continue };
                let sealed = selfchat_proto::dm::encode_bytes(&crate::crypto::seal_to(&key, &note)?);
                requests.push((d, serde_json::to_string(&Request::Own { from: s.cert.clone(), sealed })?));
            }
            let recovery = Self::recovery_state(s)?;
            // 2. This device.
            self.switch_session(s, new_words.clone(), &change)?;
            // 3. Your other devices.
            for (d, json) in requests {
                s.store.enqueue(&d, &json, None, now_ms())?;
            }
            let mut p = s.profile()?;
            p.recovery_saved = false;
            s.store.put_profile(&p)?;
            recovery
        };
        // 4. Friend recovery: the old pieces open only the old words.
        if let Some(st) = recovery {
            if let Err(e) = self.set_friend_recovery(&st.friends, st.threshold) {
                tracing::warn!(error = %e, "couldn't hand out new recovery pieces");
            }
        }
        self.after_switch();
        Ok(new_words.words())
    }

    /// Moves this device to `new` words: key store, certificate, every
    /// place the old key is named, and this device's place in each group.
    fn switch_session(&self, s: &mut Session, new: RecoveryWords, change: &KeyChange) -> Result<()> {
        let old_id = s.me();
        // Backups the old words open are deleted once new ones are made.
        self.remember_old_backup_folder(s)?;
        let raw = self.secrets.get()?.ok_or(Error::NoAccount)?;
        let mut secrets: DeviceSecrets = serde_json::from_str(&raw)?;
        secrets.retired_words = Some(secrets.words.clone());
        secrets.words = new.phrase().to_string();
        self.secrets.set(&serde_json::to_string(&secrets)?)?;

        s.retired = Some(std::mem::replace(&mut s.words, new));
        s.identity = s.words.identity();
        s.cert = s.identity.certify(&s.device, secrets.device_created);
        s.mls = mls::Mls::new(&s.device, &s.cert, Some(&s.mls.snapshot()))?;
        let new_id = s.me();
        s.store.rename_identity(&old_id, &new_id)?;
        // A password manager has the old words, not these.
        let mut settings = s.store.settings()?;
        if std::mem::take(&mut settings.words_in_password_manager) {
            s.store.put_settings(&settings)?;
        }
        // You aren't your own friend: drop a copy of you another device's
        // group update may have made before this device switched.
        s.store.forget_contact(&new_id)?;
        s.store.retire_key(&old_id, &new_id, change.at)?;
        s.store.set_meta(META, &serde_json::to_string(&ChangeState { change: change.clone(), told: Vec::new() })?)?;
        for g in s.store.active_groups()? {
            let gid = crate::messaging::gid_bytes(&g.group_id)?;
            if !s.mls.is_active(&gid) {
                continue;
            }
            match s.mls.update_credential(&gid) {
                Ok(commit) => {
                    s.save_mls()?;
                    let others = self.other_devices(s, &g.group_id)?;
                    self.enqueue_mls(s, &g.group_id, &commit, &others, None)?;
                }
                Err(e) => tracing::warn!(error = %e, "couldn't update a chat to the new key"),
            }
        }
        s.save_mls()?;
        // Friends' mailboxes that hold your mail: your inbox there changed.
        for o in s.store.offers()? {
            if !o.outgoing && o.state == "accepted" {
                if let Some(chat) = self.direct_chat_with(s, &o.identity)? {
                    let inbox = Some(Self::inbox_key(s, &o.mailbox).id());
                    let reply = selfchat_proto::dm::MailboxReply { id: o.id.clone(), accept: true, inbox };
                    self.send_app(s, &chat, &AppMessage::MailboxReply(reply), None)?;
                }
            }
        }
        Ok(())
    }

    fn after_switch(&self) {
        // Your own inbox on your own mailboxes changed too.
        self.resync_offers_soon();
        self.republish_soon();
        self.back_up_now();
        self.wake();
        for e in [CoreEvent::Profile, CoreEvent::Chats, CoreEvent::Recovery, CoreEvent::Devices] {
            self.emit(e);
        }
    }

    /// New words from another of your devices (an `OwnNote::KeyChanged`),
    /// checked: switch to them once the request is handled.
    pub(crate) fn note_key_changed(&self, s: &Session, words: &str, change: KeyChange) -> Result<()> {
        let words = RecoveryWords::parse(words)?;
        if !change.verify() || change.old != s.me() || words.identity().id().encode() != change.new {
            return Err(Error::Protocol("That key change isn't valid.".into()));
        }
        *self.pending_switch.lock().unwrap_or_else(|p| p.into_inner()) = Some((words, change));
        Ok(())
    }

    /// Switches to words another of your devices sent, if any arrived.
    pub(crate) fn finish_pending_switch(&self) {
        let Some((words, change)) = self.pending_switch.lock().unwrap_or_else(|p| p.into_inner()).take() else {
            return;
        };
        let switched = {
            let mut guard = self.lock();
            match guard.as_mut() {
                Some(s) if s.me() == change.old => self.switch_session(s, words, &change),
                _ => return,
            }
        };
        match switched {
            Ok(()) => self.after_switch(),
            Err(e) => tracing::warn!(error = %e, "couldn't switch to the new recovery words"),
        }
    }

    /// A friend moved to a new key. True if it was news.
    pub(crate) fn apply_key_change(&self, s: &Session, change: &KeyChange) -> Result<bool> {
        if !change.verify() || change.old == s.me() || change.new == s.me() {
            return Ok(false);
        }
        if let Some(moved_to) = s.store.retired_key(&change.old)? {
            // The first change seen wins. A different one, properly signed
            // with the old words, means someone else has them too: warn.
            if moved_to != change.new && moved_to != s.me() {
                tracing::warn!(old = %change.old, "a second, different change of recovery words");
                return s.store.note_other_key_change(&change.old, now_ms());
            }
            return Ok(false);
        }
        if s.store.contact(&change.old)?.is_none() {
            return Ok(false);
        }
        s.store.retire_key(&change.old, &change.new, now_ms())?;
        s.store.rename_identity(&change.old, &change.new)?;
        self.move_presence(&change.old, &change.new);
        Ok(true)
    }

    /// A friend's record says they moved (`x=`). Applies it once checked.
    pub fn note_moved_record(&self, identity: &str, entry: &str) -> Result<bool> {
        let Some(old) = selfchat_proto::identity::IdentityId::decode(identity) else { return Ok(false) };
        let Ok(change) = KeyChange::from_record(&old, entry) else { return Ok(false) };
        let news = self.with(|s| self.apply_key_change(s, &change))?;
        if news {
            self.emit(CoreEvent::Chats);
            self.emit(CoreEvent::Recovery);
            self.wake();
        }
        Ok(news)
    }

    /// The key `id` goes by now, following replaced words.
    pub(crate) fn current_id(s: &Session, id: &str) -> String {
        let mut id = id.to_owned();
        for _ in 0..8 {
            match s.store.retired_key(&id) {
                Ok(Some(next)) => id = next,
                _ => break,
            }
        }
        id
    }

    /// Who a request is from now. A retired key is only taken from a
    /// device already known as that person's (still catching up); anything
    /// else from it is refused (None).
    pub(crate) fn admit(s: &Session, from: &DeviceCert) -> Result<Option<DeviceCert>> {
        let now = Self::current_id(s, &from.identity);
        if now == from.identity {
            return Ok(Some(from.clone()));
        }
        let known = if now == s.me() {
            from.device == s.my_device() || s.store.is_my_device(&from.device)?
        } else {
            s.store.contact(&now)?.is_some_and(|c| c.devices.contains(&from.device))
        };
        Ok(known.then(|| DeviceCert { identity: now, ..from.clone() }))
    }

    /// The old words, while they're kept after replacing them.
    pub(crate) fn retired_words(s: &Session) -> Option<&RecoveryWords> {
        let json = s.store.meta(META).ok().flatten()?;
        let at = serde_json::from_str::<ChangeState>(&json).ok()?.change.at;
        s.retired.as_ref().filter(|_| now_ms() - at < RETIRED_FOR_MS)
    }

    /// For the network: the old key's secret and the record saying where
    /// you moved, while the old words are kept.
    pub fn moved_record(&self) -> Option<([u8; 32], Vec<String>)> {
        self.with(|s| {
            let (Some(old), Some(state)) = (Self::retired_words(s), s.store.meta(META)?) else { return Ok(None) };
            let state: ChangeState = serde_json::from_str(&state)?;
            let record = selfchat_proto::record::IdentityRecord { moved: Some(state.change.to_record()), ..Default::default() };
            let secret = *old.derive(selfchat_proto::identity::LABEL_IDENTITY);
            Ok(Some((secret, record.to_txt()?)))
        })
        .ok()
        .flatten()
    }

    /// For the network: the change, and your mailboxes not told yet.
    pub fn key_change_to_send(&self) -> Option<(KeyChange, Vec<String>)> {
        self.with(|s| {
            let Some(json) = s.store.meta(META)? else { return Ok(None) };
            let state: ChangeState = serde_json::from_str(&json)?;
            let left: Vec<String> = s.store.nodes()?.into_iter().map(|n| n.id).filter(|n| !state.told.contains(n)).collect();
            Ok((!left.is_empty()).then_some((state.change, left)))
        })
        .ok()
        .flatten()
    }

    /// A mailbox took the change.
    pub fn key_change_sent(&self, mailbox: &str) {
        let _ = self.with(|s| {
            let Some(json) = s.store.meta(META)? else { return Ok(()) };
            let mut state: ChangeState = serde_json::from_str(&json)?;
            if !state.told.iter().any(|m| m == mailbox) {
                state.told.push(mailbox.to_owned());
            }
            s.store.set_meta(META, &serde_json::to_string(&state)?)
        });
        // The mailbox dropped backups the old words open: make a new one.
        self.back_up_now();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::core;
    use selfchat_proto::identity::DeviceKey;
    use selfchat_proto::record::IdentityRecord;

    #[test]
    fn a_friend_who_was_away_learns_from_the_old_record() {
        let dirs: Vec<_> = (0..2).map(|_| tempfile::tempdir().unwrap()).collect();
        let (alice, _) = core(dirs[0].path());
        let (bob, _) = core(dirs[1].path());
        alice.create_account("Alice", "#c8f542").unwrap();
        bob.create_account("Bob", "#42d6f5").unwrap();
        let old = alice.with(|s| Ok(s.me())).unwrap();
        let alice_device = alice.with(|s| Ok(s.my_device())).unwrap();
        bob.add_friend(&alice.friend_link().unwrap().full).unwrap();
        bob.add_contact_devices(&old, std::slice::from_ref(&alice_device)).unwrap();

        alice.replace_recovery_words(&[]).unwrap();
        let new = alice.with(|s| Ok(s.me())).unwrap();
        let (_, txt) = alice.moved_record().expect("the old key's record says where she moved");
        let record = IdentityRecord::from_txt(&txt).unwrap();
        assert!(record.devices.is_empty());

        // A record that names someone else, or a forged entry, changes nothing.
        assert!(!bob.note_moved_record(&new, record.moved.as_deref().unwrap()).unwrap());
        assert!(!bob.note_moved_record(&old, "nonsense").unwrap());
        assert!(bob.note_moved_record(&old, record.moved.as_deref().unwrap()).unwrap());
        let contacts = bob.contacts().unwrap();
        assert!(contacts.iter().any(|c| c.identity_id == new && c.key_changed_at.is_some()));
        assert!(!contacts.iter().any(|c| c.identity_id == old));

        // Someone else with Alice's old words moves her to a key of theirs:
        // Bob keeps the first change, and is warned.
        let thief_change = alice
            .with(|s| {
                let old_words = Core::retired_words(s).expect("kept a while").identity();
                Ok(KeyChange::sign(&old_words, &RecoveryWords::generate().identity(), now_ms()))
            })
            .unwrap();
        assert!(bob.with(|s| bob.apply_key_change(s, &thief_change)).unwrap());
        assert!(!bob.with(|s| bob.apply_key_change(s, &thief_change)).unwrap(), "warned once");
        let contacts = bob.contacts().unwrap();
        let alice_now = contacts.iter().find(|c| c.identity_id == new).expect("still the first new key");
        assert!(alice_now.other_key_change_at.is_some());

        // The old key: only from a device Bob already knew as Alice's.
        bob.with(|s| {
            let known = DeviceCert { identity: old.clone(), device: alice_device.clone(), created_at: 1, signature: String::new() };
            assert_eq!(Core::admit(s, &known)?.unwrap().identity, new);
            let thief = DeviceCert { identity: old.clone(), device: DeviceKey::generate().public().encode(), created_at: 1, signature: String::new() };
            assert!(Core::admit(s, &thief)?.is_none());
            Ok(())
        })
        .unwrap();
    }

    #[test]
    fn the_new_words_go_in_the_key_store_and_the_old_ones_are_kept_a_while() {
        let dir = tempfile::tempdir().unwrap();
        let (alice, secrets) = core(dir.path());
        let first = alice.create_account("Alice", "#c8f542").unwrap();
        let new = alice.replace_recovery_words(&[]).unwrap();
        drop(alice);
        let again = Core::open(dir.path(), Box::new(secrets)).unwrap();
        assert_eq!(again.recovery_words().unwrap(), new);
        again
            .with(|s| {
                assert_eq!(Core::retired_words(s).unwrap().words(), first.words);
                Ok(())
            })
            .unwrap();
        assert_ne!(again.state().unwrap().profile.unwrap().identity_id, first.profile.identity_id);
    }
}
