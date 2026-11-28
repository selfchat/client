//! Your mailboxes on all your devices.
//!
//! Adding a mailbox server (or turning on the built-in mailbox) on one
//! device adds it on every device of yours; removing one removes it
//! everywhere. Each change goes to your other devices as an own-device note
//! with when it happened, and the latest change for a mailbox wins: a
//! removal is remembered, so an older "added" note arriving late doesn't
//! bring it back. A device that missed notes (it was off, or linked
//! earlier) catches up from your identity record.
//!
//! The mailbox server needs nothing for this: once one of your devices has
//! paired with it, it accepts any other device of yours.
//!
//! "Hold messages for my friends" follows you too, except each device's own
//! "This device" tick, which stays that device's choice. Only one device
//! makes offers to friends for each mailbox (see [`Core::manages`]), so
//! friends don't get one from each of your devices.

use crate::own::OwnNote;
use crate::{now_ms, Core, CoreEvent, HoldSettings, Result, Session};

/// Meta keys: when "Hold messages for my friends" last changed (ms), and
/// whether this device has told its others about the mailboxes it had
/// before mailboxes followed you.
const HOLD_AT: &str = "hold_changed_at";
const MAILBOXES_ANNOUNCED: &str = "mailboxes_announced";

impl Core {
    /// A mailbox this device just added (paired, or set up with a setup
    /// command): kept, and sent to your other devices.
    pub(crate) fn add_mailbox(&self, id: &str, relay: Option<&str>) -> Result<()> {
        self.with(|s| {
            let at = now_ms();
            let me = s.my_device();
            s.store.put_node(id, relay, at, Some(&me), None)?;
            s.store.node_seen(id, at)?;
            self.tell_own(s, &OwnNote::MailboxAdded { id: id.to_owned(), relay: relay.map(str::to_owned), at, by: me, builtin: false })
        })?;
        self.republish_soon();
        self.emit(CoreEvent::Network);
        Ok(())
    }

    /// Removes a mailbox from this device and all your other devices. The
    /// mailbox itself isn't touched, so pairing again later still works.
    pub fn remove_mailbox(&self, id: &str) -> Result<()> {
        self.with(|s| {
            let at = now_ms();
            s.store.remove_node(id)?;
            s.store.mark_node_removed(id, at)?;
            self.tell_own(s, &OwnNote::MailboxRemoved { id: id.to_owned(), at })
        })?;
        // The servers left stop copying the one that's gone.
        self.sync_siblings();
        self.republish_soon();
        self.resync_offers_soon();
        self.emit(CoreEvent::Network);
        self.wake();
        Ok(())
    }

    /// Marks a mailbox as this device's built-in one ("This device" here,
    /// "Built-in mailbox on …" on your other devices).
    pub fn set_builtin_mailbox(&self, id: &str) -> Result<()> {
        self.with(|s| {
            let me = s.my_device();
            let known = s.store.nodes()?.into_iter().find(|n| n.id == id);
            if known.as_ref().and_then(|n| n.builtin_device.as_deref()) == Some(me.as_str()) {
                return Ok(());
            }
            s.store.set_node_builtin(id, &me)?;
            let relay = known.and_then(|n| n.relay);
            self.tell_own(s, &OwnNote::MailboxAdded { id: id.to_owned(), relay, at: now_ms(), by: me, builtin: true })
        })?;
        // A built-in mailbox doesn't copy your servers, nor they it.
        self.sync_siblings();
        self.emit(CoreEvent::Network);
        Ok(())
    }

    /// A note from another of your devices: a mailbox was added. Returns
    /// whether it's new here (so the network layer checks it).
    pub(crate) fn apply_mailbox_added(&self, s: &Session, id: &str, relay: Option<&str>, at: i64, by: &str, builtin: bool) -> Result<bool> {
        if id.len() > 128 || s.store.node_removed_at(id)?.is_some_and(|r| r >= at) {
            return Ok(false);
        }
        let new = !s.store.nodes()?.iter().any(|n| n.id == id);
        s.store.put_node(id, relay, at, Some(by), builtin.then_some(by))?;
        if new {
            self.queue_mailbox_check(id);
            self.republish_soon();
        }
        Ok(new)
    }

    /// A note from another of your devices: a mailbox was removed.
    pub(crate) fn apply_mailbox_removed(&self, s: &Session, id: &str, at: i64) -> Result<()> {
        let me = s.my_device();
        let node = s.store.nodes()?.into_iter().find(|n| n.id == id);
        if let Some(n) = &node {
            if n.builtin_device.as_deref() == Some(me.as_str()) {
                // This device's own built-in mailbox: only this device turns
                // it off. Say again that it's here.
                return self.tell_own(s, &OwnNote::MailboxAdded { id: id.to_owned(), relay: n.relay.clone(), at: now_ms(), by: me.clone(), builtin: true });
            }
            if n.added_at > at {
                // Added again after that removal.
                return Ok(());
            }
            s.store.remove_node(id)?;
            self.republish_soon();
            self.resync_offers_soon();
        }
        s.store.mark_node_removed(id, at)
    }

    /// Mailboxes in your identity record that this device doesn't have and
    /// hasn't removed: added here (a device that missed the notes catching
    /// up). Returns the ones added.
    pub fn adopt_record_mailboxes(&self, ids: &[String]) -> Result<Vec<String>> {
        let added = self.with(|s| {
            let known: Vec<String> = s.store.nodes()?.into_iter().map(|n| n.id).collect();
            let mut added = Vec::new();
            for id in ids.iter().take(16) {
                if known.contains(id) || id.len() > 128 || s.store.node_removed_at(id)?.is_some() {
                    continue;
                }
                s.store.put_node(id, None, now_ms(), None, None)?;
                added.push(id.clone());
            }
            Ok(added)
        })?;
        if !added.is_empty() {
            for id in &added {
                self.queue_mailbox_check(id);
            }
            self.republish_soon();
            self.resync_offers_soon();
            self.emit(CoreEvent::Network);
        }
        Ok(added)
    }

    /// Once per device: tells your other devices about the mailboxes this one
    /// had before mailboxes followed you, so they get them too.
    pub fn announce_mailboxes_once(&self) -> Result<()> {
        self.with(|s| {
            if s.store.meta(MAILBOXES_ANNOUNCED)?.is_some() {
                return Ok(());
            }
            let me = s.my_device();
            for n in s.store.nodes()? {
                // Only this device knew about it, so this device added it.
                s.store.set_node_added_by(&n.id, &me)?;
                let builtin = n.builtin_device.as_deref() == Some(me.as_str());
                let by = n.added_by.unwrap_or_else(|| me.clone());
                self.tell_own(s, &OwnNote::MailboxAdded { id: n.id, relay: n.relay, at: n.added_at, by, builtin })?;
            }
            s.store.set_meta(MAILBOXES_ANNOUNCED, "1")
        })
    }

    /// Whether this device makes offers to friends for a mailbox: the device
    /// a built-in mailbox runs on; otherwise the device that added it, while
    /// it's still one of yours; otherwise the one of your devices whose id
    /// sorts first. Every device works this out the same way.
    pub(crate) fn manages(s: &Session, node: &crate::store::NodeRow) -> Result<bool> {
        let me = s.my_device();
        let mut mine: Vec<String> = s.store.my_devices()?.into_iter().map(|d| d.device).collect();
        mine.push(me.clone());
        let owner = node
            .builtin_device
            .clone()
            .or_else(|| node.added_by.clone().filter(|d| mine.contains(d)))
            .or_else(|| mine.iter().min().cloned());
        Ok(owner.as_deref() == Some(me.as_str()))
    }

    /// "Hold messages for my friends" changed on this device: tell the others.
    pub(crate) fn hold_changed(&self, s: &Session, hold: &HoldSettings) -> Result<()> {
        // Always later than the last change this device knows of.
        let at = now_ms().max(Self::hold_at(s)? + 1);
        s.store.set_meta(HOLD_AT, &at.to_string())?;
        self.tell_own(s, &OwnNote::Hold { hold: hold.clone(), at })
    }

    fn hold_at(s: &Session) -> Result<i64> {
        Ok(s.store.meta(HOLD_AT)?.and_then(|v| v.parse::<i64>().ok()).unwrap_or(0))
    }

    /// "Hold messages for my friends" from another of your devices, if it's
    /// newer than this device's. This device's own "This device" tick stays.
    pub(crate) fn apply_hold(&self, s: &Session, hold: HoldSettings, at: i64) -> Result<()> {
        if at <= Self::hold_at(s)? {
            return Ok(());
        }
        let mut settings = s.store.settings()?;
        let me = s.my_device();
        let all: Vec<String> = s.store.nodes()?.into_iter().map(|n| n.id).collect();
        let builtin = s.store.nodes()?.into_iter().find(|n| n.builtin_device.as_deref() == Some(me.as_str())).map(|n| n.id);
        let mut next = hold;
        if let Some(b) = builtin {
            let ticked_here = settings.hold.holding_on(&all).into_iter().position(|id| *id == b);
            let mut list: Vec<String> = next.holding_on(&all).into_iter().filter(|id| **id != b).cloned().collect();
            if let Some(i) = ticked_here {
                list.insert(i.min(list.len()), b.clone());
            }
            next.mailboxes = if list == all { None } else { Some(list) };
        }
        settings.hold = next;
        s.store.put_settings(&settings)?;
        s.store.set_meta(HOLD_AT, &at.to_string())?;
        self.resync_offers_soon();
        Ok(())
    }

    /// Asks the network layer to check a mailbox accepts this device.
    pub(crate) fn queue_mailbox_check(&self, id: &str) {
        let mut q = self.mailbox_checks.lock().unwrap_or_else(|p| p.into_inner());
        if !q.iter().any(|x| x == id) {
            q.push(id.to_owned());
        }
        drop(q);
        self.wake();
    }

    /// Mailboxes to check, for the network layer.
    pub fn take_mailbox_checks(&self) -> Vec<String> {
        std::mem::take(&mut *self.mailbox_checks.lock().unwrap_or_else(|p| p.into_inner()))
    }

    /// Asks the network layer to bring offers to friends up to date.
    pub(crate) fn resync_offers_soon(&self) {
        self.resync_offers.store(true, std::sync::atomic::Ordering::SeqCst);
        self.wake();
    }

    pub fn take_resync_offers(&self) -> bool {
        self.resync_offers.swap(false, std::sync::atomic::Ordering::SeqCst)
    }
}

#[cfg(test)]
mod tests {
    use crate::own::OwnNote;
    use crate::tests::core;
    use crate::{Core, HoldSettings};

    const HOME: &str = "aW5ib3gtbm9kZS1mb3ItdGVzdHMtb25seS0xMjM0NTY";
    const CLOUD: &str = "Y2xvdWQtbm9kZS1mb3ItdGVzdHMtb25seS0xMjM0NTY";

    /// Alice's laptop and phone, on the same account, each knowing the other.
    fn two_devices() -> (Core, Core, Vec<tempfile::TempDir>) {
        let dirs: Vec<_> = (0..2).map(|_| tempfile::tempdir().unwrap()).collect();
        let (laptop, _) = core(dirs[0].path());
        let (phone, _) = core(dirs[1].path());
        let acct = laptop.create_account("Alice", "#c8f542").unwrap();
        phone.restore_account(&acct.words.join(" "), "Alice", "#c8f542", None).unwrap();
        let (l, p) = (laptop.with(|s| Ok(s.my_device())).unwrap(), phone.with(|s| Ok(s.my_device())).unwrap());
        laptop.with(|s| s.store.put_my_device(&p, "Alice's phone", 0)).unwrap();
        phone.with(|s| s.store.put_my_device(&l, "Alice's laptop", 0)).unwrap();
        (laptop, phone, dirs)
    }

    /// Delivers a note from one device to another, as `Request::Own` would.
    fn deliver(from: &Core, to: &Core, note: &OwnNote) {
        let (cert, sealed) = from.with(|s| Ok((s.cert.clone(), Core::seal_own(s, note)?))).unwrap();
        to.with(|s| to.handle_own(s, &cert, &sealed)).unwrap();
    }

    /// The notes a device queued for its other devices, opened.
    fn sent_notes(from: &Core) -> Vec<OwnNote> {
        from.with(|s| {
            let key = s.words.derive("selfchat/own-notes/v1");
            let mut out = Vec::new();
            for row in s.store.outbox_rows()? {
                if let Ok(selfchat_proto::dm::Request::Own { sealed, .. }) = serde_json::from_str(&row) {
                    let plain = crate::crypto::open(&key, &selfchat_proto::dm::decode_bytes(&sealed)?, b"selfchat/own-note/v1")?;
                    out.push(serde_json::from_slice(&plain)?);
                }
            }
            Ok(out)
        })
        .unwrap()
    }

    fn ids(c: &Core) -> Vec<String> {
        c.mailboxes().unwrap().into_iter().map(|n| n.id).collect()
    }

    #[test]
    fn a_mailbox_added_on_one_device_reaches_the_other_and_both_records_list_it() {
        let (laptop, phone, _d) = two_devices();
        laptop.add_mailbox(HOME, Some("https://relay.example/")).unwrap();
        let notes = sent_notes(&laptop);
        assert!(matches!(&notes[..], [OwnNote::MailboxAdded { id, .. }] if id == HOME), "{notes:?}");
        // The phone's record, published before the note, would drop it.
        assert!(phone.identity_record().unwrap().nodes.is_empty());
        deliver(&laptop, &phone, &notes[0]);
        assert_eq!(ids(&phone), vec![HOME.to_owned()]);
        assert_eq!(phone.take_mailbox_checks(), vec![HOME.to_owned()], "the phone checks the mailbox accepts it");
        // Now neither device publishes a record without it.
        assert_eq!(laptop.identity_record().unwrap().nodes, phone.identity_record().unwrap().nodes);
        assert_eq!(phone.identity_record().unwrap().mailboxes, laptop.identity_record().unwrap().mailboxes);
    }

    #[test]
    fn removing_on_one_device_removes_everywhere_and_a_late_add_note_does_not_bring_it_back() {
        let (laptop, phone, _d) = two_devices();
        laptop.add_mailbox(HOME, None).unwrap();
        let added = sent_notes(&laptop).remove(0);
        deliver(&laptop, &phone, &added);
        phone.remove_mailbox(HOME).unwrap();
        let removed = sent_notes(&phone).into_iter().find(|n| matches!(n, OwnNote::MailboxRemoved { .. })).unwrap();
        deliver(&phone, &laptop, &removed);
        assert!(ids(&laptop).is_empty() && ids(&phone).is_empty());
        // The old "added" note arrives again, late: still removed.
        deliver(&laptop, &phone, &added);
        assert!(ids(&phone).is_empty());
        // And the record doesn't bring it back either.
        assert!(phone.adopt_record_mailboxes(&[HOME.to_owned()]).unwrap().is_empty());
        // Adding it again later works.
        laptop.add_mailbox(HOME, None).unwrap();
        let again = sent_notes(&laptop).into_iter().rev().find(|n| matches!(n, OwnNote::MailboxAdded { .. })).unwrap();
        deliver(&laptop, &phone, &again);
        assert_eq!(ids(&phone), vec![HOME.to_owned()]);
    }

    #[test]
    fn a_device_that_was_off_catches_up_from_the_identity_record() {
        let (laptop, phone, _d) = two_devices();
        laptop.add_mailbox(HOME, None).unwrap();
        laptop.add_mailbox(CLOUD, None).unwrap();
        // The phone never got the notes; it reads the laptop's record.
        let record = laptop.identity_record().unwrap();
        let added = phone.adopt_record_mailboxes(&record.nodes).unwrap();
        assert_eq!(added.len(), 2);
        assert_eq!(phone.identity_record().unwrap().nodes.len(), 2);
        assert!(phone.adopt_record_mailboxes(&record.nodes).unwrap().is_empty(), "once");
    }

    #[test]
    fn another_devices_built_in_mailbox_stays_its_own() {
        let (laptop, phone, _d) = two_devices();
        laptop.add_mailbox(HOME, None).unwrap();
        laptop.set_builtin_mailbox(HOME).unwrap();
        for n in sent_notes(&laptop) {
            deliver(&laptop, &phone, &n);
        }
        let on_phone = phone.mailboxes().unwrap().remove(0);
        assert!(!on_phone.builtin && on_phone.builtin_on.as_deref() == Some("Alice's laptop"));
        // The phone removing it doesn't turn off the laptop's built-in mailbox.
        let removed = OwnNote::MailboxRemoved { id: HOME.into(), at: crate::now_ms() + 1 };
        deliver(&phone, &laptop, &removed);
        assert_eq!(ids(&laptop), vec![HOME.to_owned()]);
        // Only the laptop makes offers to friends for it.
        let manages = |c: &Core| c.with(|s| Core::manages(s, &s.store.nodes()?.remove(0))).unwrap();
        assert!(manages(&laptop) && !manages(&phone));
    }

    #[test]
    fn hold_settings_follow_you_but_this_device_tick_stays() {
        let (laptop, phone, _d) = two_devices();
        laptop.add_mailbox(HOME, None).unwrap();
        phone.add_mailbox(CLOUD, None).unwrap();
        phone.set_builtin_mailbox(CLOUD).unwrap();
        for n in sent_notes(&laptop) {
            deliver(&laptop, &phone, &n);
        }
        for n in sent_notes(&phone) {
            deliver(&phone, &laptop, &n);
        }
        // The phone holds friends' mail on its built-in mailbox only.
        let mut s = phone.state().unwrap().settings;
        s.hold = HoldSettings { on: true, mailboxes: Some(vec![CLOUD.into()]), ..Default::default() };
        phone.update_settings(s).unwrap();
        // On the laptop: turn it on with space for each person, ticking only the home server.
        let mut s = laptop.state().unwrap().settings;
        s.hold = HoldSettings { on: true, per_person_mb: Some(100), mailboxes: Some(vec![HOME.into()]), ..Default::default() };
        laptop.update_settings(s).unwrap();
        let hold = sent_notes(&laptop).into_iter().rev().find(|n| matches!(n, OwnNote::Hold { .. })).unwrap();
        deliver(&laptop, &phone, &hold);
        let got = phone.state().unwrap().settings.hold;
        assert_eq!(got.per_person_mb, Some(100), "space follows");
        assert_eq!(got.mailboxes, Some(vec![CLOUD.to_owned(), HOME.to_owned()]), "the phone's own tick stays, the home server's is added");
    }

    #[test]
    fn a_new_device_starts_with_your_mailboxes() {
        let (laptop, _phone, _d) = two_devices();
        laptop.add_mailbox(HOME, Some("https://relay.example/")).unwrap();
        laptop.add_mailbox(CLOUD, None).unwrap();
        laptop.remove_mailbox(CLOUD).unwrap();
        let backup = laptop.with(|s| crate::backup::BackupData::collect(&s.store)).unwrap();
        let dir = tempfile::tempdir().unwrap();
        let (tablet, _) = core(dir.path());
        let acct_words = laptop.with(|s| Ok(s.words.phrase().to_string())).unwrap();
        tablet.restore_account(&acct_words, "Alice", "#c8f542", None).unwrap();
        tablet.with(|s| backup.apply(&s.store)).unwrap();
        assert_eq!(ids(&tablet), vec![HOME.to_owned()]);
        assert!(tablet.adopt_record_mailboxes(&[CLOUD.to_owned()]).unwrap().is_empty(), "removed stays removed");
    }

    #[test]
    fn the_built_in_mailbox_setting_reads_from_before_its_rename() {
        let old: crate::Settings = serde_json::from_str(r#"{"personalNode":true}"#).unwrap();
        assert!(old.builtin_mailbox);
        assert!(serde_json::to_string(&old).unwrap().contains(r#""builtinMailbox":true"#));
    }
}
