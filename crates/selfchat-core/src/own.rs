//! Notes between your own devices: closing a chat, clearing its history,
//! deleting messages for yourself, muting, your mailboxes, backup storage,
//! favourite GIFs, wallpapers, when your messages were delivered and read, and "Hold messages for my friends" reach all your devices, and nobody else. Each note is sealed with a key only your devices have
//! (derived from your recovery words) and sent as `Request::Own`, through
//! the outbox like everything else, so a device that's off gets it later.

use selfchat_proto::dm::{self, Request};
use selfchat_proto::identity::DeviceCert;
use serde::{Deserialize, Serialize};

use crate::store::ReceiptCopy;
use crate::{crypto, now_ms, Core, CoreEvent, Error, HoldSettings, Result, Session};

const LABEL_OWN: &str = "selfchat/own-notes/v1";
const AAD: &[u8] = b"selfchat/own-note/v1";
/// How long a read note is remembered, so a copy can't be replayed.
/// Mail on a mailbox is deleted well before this.
const SEEN_FOR_MS: i64 = 90 * 24 * 60 * 60 * 1000;

/// The most receipts in one note, so it stays small enough for a mailbox
/// server; the rest go in the next.
const RECEIPTS_PER_NOTE: u32 = 200;

/// What one of your devices tells the others.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub(crate) enum OwnNote {
    /// Closed (`closed`) or opened again.
    #[serde(rename_all = "camelCase")]
    Close { chat: String, closed: bool },
    /// Messages sent up to `up_to` (ms) were cleared.
    #[serde(rename_all = "camelCase")]
    Clear { chat: String, up_to: i64 },
    /// These messages were deleted for you.
    DeleteForMe { ids: Vec<String> },
    /// Muted until then (ms), or unmuted.
    Mute { chat: String, until: Option<i64> },
    /// A mailbox was added at `at` (ms) by device `by`; `builtin` when it's
    /// that device's built-in mailbox.
    #[serde(rename_all = "camelCase")]
    MailboxAdded {
        id: String,
        relay: Option<String>,
        at: i64,
        by: String,
        #[serde(default)]
        builtin: bool,
    },
    /// A mailbox was removed at `at` (ms).
    MailboxRemoved { id: String, at: i64 },
    /// "Hold messages for my friends" changed at `at` (ms).
    Hold { hold: HoldSettings, at: i64 },
    /// A group invite was accepted or declined.
    Invite { chat: String, accepted: bool },
    /// "Reset my link": the invite counter is now `counter`.
    LinkReset { counter: u32 },
    /// Privacy settings changed at `at` (ms).
    Privacy { privacy: crate::PrivacySettings, at: i64 },
    /// You chose a status at `at` (ms), until `until` (ms) if it ends.
    Status { status: crate::UserStatus, until: Option<i64>, at: i64 },
    /// The sending device is leaving: its account data there is being
    /// deleted. The others take it off the account and out of the chats.
    Left,
    /// You removed `device` from your account at `at` (ms), on the sending
    /// device, which also took it out of the chats. The others take it off
    /// the account and never add it back unless it's linked again.
    DeviceRemoved { device: String, at: i64 },
    /// You replaced your recovery words on the sending device: these are
    /// the new ones, and the change both keys signed ([`crate::keys`]).
    /// Sealed with the old words' key, like every note before it.
    KeyChanged { words: String, change: selfchat_proto::key_change::KeyChange },
    /// Backup storage added or changed (a record of `backup_storage`).
    /// Never its keys.
    BackupStorage { storage: serde_json::Value },
    /// Backup storage removed at `at` (ms).
    BackupStorageRemoved { id: String, at: i64 },
    /// A GIF starred at `at` (ms). The GIF itself is the file `blob`, sealed
    /// for your devices, `size` bytes, fetched like a file in a message.
    GifFavorite { gif: crate::GifInfo, blob: String, size: u64, at: i64 },
    /// A GIF unstarred.
    GifFavoriteRemoved { id: String },
    /// You renamed one of your devices (possibly the one receiving this).
    DeviceName { device: String, name: String },
    /// The sending device's name and how it signed in, sent to a device of
    /// yours it just met.
    SignedIn {
        name: String,
        way: Option<crate::SignInWay>,
        /// What it runs on ("android", "windows", ...). Missing from older versions.
        #[serde(default)]
        platform: Option<String>,
        /// Its version of selfchat. Missing from older versions.
        #[serde(default)]
        version: Option<String>,
    },
    /// You added `device` to your account from the sending one at `at` (ms).
    DeviceLinked { device: String, name: String, at: i64 },
    /// You said on the sending device that signing in on `device` was you.
    DeviceConfirmed { device: String },
    /// The column of communities (order and folders) changed at `at` (ms).
    CommunityRail { rail: Vec<crate::RailEntry>, at: i64 },
    /// The wallpaper of a chat, or of the home screen, changed at `at` (ms).
    Wallpaper { place: String, wallpaper: Option<crate::Wallpaper>, at: i64 },
    /// When your messages reached people and were read, as the sending
    /// device saw it.
    Receipts { receipts: Vec<ReceiptCopy> },
    /// You joined or made a community on the sending device.
    CommunityJoined { community: crate::backup::CommunityCopy },
    /// Ask another device for communities missing here.
    CommunitiesWanted { known: Vec<String> },
    /// You left a community on the sending device, or it was deleted.
    CommunityLeft { id: String },
    /// The sending device can't reach this community server: where did you?
    ServerWanted { server: String },
    /// Where the sending device last reached a community server.
    ServerAt {
        server: String,
        #[serde(default)]
        relay: Option<String>,
        #[serde(default)]
        ips: Vec<String>,
    },
    /// A kind from a newer app.
    #[serde(other)]
    Unknown,
}

impl Core {
    pub fn request_communities(&self) -> Result<()> {
        self.with(|s| self.ask_for_communities(s))
    }

    pub(crate) fn ask_for_communities(&self, s: &Session) -> Result<()> {
        let known = s.store.communities()?.into_iter().map(|c| c.id).collect();
        let note = OwnNote::CommunitiesWanted { known };
        for d in s.store.my_devices()?.into_iter().filter(|d| !d.is_new && d.device != s.my_device()) {
            self.tell_one(s, &d.device, &note)?;
        }
        Ok(())
    }

    /// Asks your other devices where they last reached a community server
    /// this one can't.
    pub(crate) fn ask_where_server_is(&self, server: &str) -> Result<()> {
        self.with(|s| {
            let note = OwnNote::ServerWanted { server: server.to_owned() };
            for d in s.store.my_devices()?.into_iter().filter(|d| !d.is_new && d.device != s.my_device()) {
                self.tell_one(s, &d.device, &note)?;
            }
            Ok(())
        })
    }

    /// This device just connected to a community server: tells your devices
    /// that asked where it is.
    pub(crate) fn server_reached(&self, server: &str) -> Result<()> {
        let mut asked = Vec::new();
        self.servers_wanted.lock().unwrap_or_else(|p| p.into_inner()).retain(|(s, device)| {
            let this = s == server;
            if this {
                asked.push(device.clone());
            }
            !this
        });
        if asked.is_empty() {
            return Ok(());
        }
        self.with(|s| {
            let Some((relay, ips)) = s.store.device_addr(server)? else { return Ok(()) };
            let mine = s.store.my_devices()?;
            for device in asked.iter().filter(|a| mine.iter().any(|d| d.device == **a && !d.is_new)) {
                let note = OwnNote::ServerAt { server: server.to_owned(), relay: relay.clone(), ips: ips.clone() };
                self.tell_one(s, device, &note)?;
            }
            Ok(())
        })
    }

    /// Where a community server was last reached, by this device or another
    /// of yours.
    pub(crate) fn server_addr(&self, server: &str) -> Result<Option<(Option<String>, Vec<String>)>> {
        self.with(|s| s.store.device_addr(server))
    }

    pub(crate) fn send_communities(&self, s: &Session, device: &str, known: &[String]) -> Result<()> {
        if !s.store.my_devices()?.iter().any(|d| d.device == device && !d.is_new) {
            return Ok(());
        }
        for c in s.store.communities()? {
            if !known.contains(&c.id) {
                let community = crate::backup::CommunityCopy::of(&s.store, c)?;
                self.tell_one(s, device, &OwnNote::CommunityJoined { community })?;
            }
        }
        Ok(())
    }

    /// Sends a note to your other devices. Does nothing when you have none.
    pub(crate) fn tell_own(&self, s: &Session, note: &OwnNote) -> Result<()> {
        let mine = s.my_device();
        let devices: Vec<String> = s.store.my_devices()?.into_iter().map(|d| d.device).filter(|d| *d != mine).collect();
        if devices.is_empty() {
            return Ok(());
        }
        let req = Request::Own { from: s.cert.clone(), sealed: Self::seal_own(s, note)? };
        let json = serde_json::to_string(&req)?;
        let now = now_ms();
        for d in devices {
            s.store.enqueue(&d, &json, None, now)?;
        }
        self.wake();
        Ok(())
    }

    /// Sends a note to one of your other devices.
    pub(crate) fn tell_one(&self, s: &Session, device: &str, note: &OwnNote) -> Result<()> {
        let req = Request::Own { from: s.cert.clone(), sealed: Self::seal_own(s, note)? };
        s.store.enqueue(device, &serde_json::to_string(&req)?, None, now_ms())?;
        self.wake();
        Ok(())
    }

    /// Tells your other devices when your messages were delivered and read,
    /// as noted here since last time. Called now and then rather than for
    /// each receipt, so a busy group makes one note instead of many.
    pub(crate) fn share_receipts(&self) -> Result<()> {
        self.with(|s| {
            s.store.transaction(|store| {
                let receipts = store.take_receipts_to_share(RECEIPTS_PER_NOTE)?;
                if receipts.is_empty() {
                    return Ok(());
                }
                self.tell_own(s, &OwnNote::Receipts { receipts })
            })
        })
    }

    pub(crate) fn seal_own(s: &Session, note: &OwnNote) -> Result<String> {
        let key = s.words.derive(LABEL_OWN);
        Ok(dm::encode_bytes(&crypto::seal(&key, &serde_json::to_vec(note)?, AAD)?))
    }

    /// A note from another of your devices. Anyone else's is refused.
    pub(crate) fn handle_own(&self, s: &Session, from: &DeviceCert, sealed: &str) -> Result<Vec<CoreEvent>> {
        if from.identity != s.me() {
            return Err(Error::Protocol("Only your own devices can send this.".into()));
        }
        // Sealed with your words, or (from a device still catching up) with
        // the ones you replaced.
        let bytes = dm::decode_bytes(sealed)?;
        // Each note is sealed with a fresh nonce, so the same bytes twice
        // is a copy sent again: ignored.
        let hash = blake3::hash(&bytes).to_hex().to_string();
        let now = now_ms();
        if !s.store.note_seen(&hash, now, now - SEEN_FOR_MS)? {
            return Ok(vec![]);
        }
        let plain = match crypto::open(&s.words.derive(LABEL_OWN), &bytes, AAD) {
            Ok(p) => p,
            Err(e) => match Self::retired_words(s) {
                Some(old) => crypto::open(&old.derive(LABEL_OWN), &bytes, AAD)?,
                // Sealed to this device alone: new recovery words.
                None => crypto::open_sealed(&s.device.to_bytes(), &bytes).map_err(|_| e)?,
            },
        };
        let note: OwnNote = serde_json::from_slice(&plain).map_err(|_| Error::Protocol("A note couldn't be read.".into()))?;
        let mut events = vec![CoreEvent::Chats];
        match note {
            OwnNote::Close { chat, closed } => {
                if s.store.chat_exists(&chat)? {
                    s.store.set_chat_closed(&chat, closed.then(now_ms))?;
                }
            }
            OwnNote::Clear { chat, up_to } => {
                if s.store.chat_exists(&chat)? {
                    let files = s.store.clear_chat(&chat, up_to)?;
                    self.remove_blobs(&files);
                    events.push(CoreEvent::Messages { chat_id: chat });
                }
            }
            OwnNote::DeleteForMe { ids } => {
                let mut chats = Vec::new();
                let mut files = Vec::new();
                for id in ids.iter().take(500) {
                    if let Some(chat) = s.store.message_chat(id)? {
                        if !chats.contains(&chat) {
                            chats.push(chat);
                        }
                    }
                    files.extend(s.store.delete_for_me(id)?);
                }
                self.remove_blobs(&s.store.unused_files(files)?);
                events.extend(chats.into_iter().map(|chat_id| CoreEvent::Messages { chat_id }));
            }
            OwnNote::Mute { chat, until } => {
                if s.store.chat_exists(&chat)? {
                    s.store.set_chat_muted(&chat, until)?;
                }
            }
            OwnNote::MailboxAdded { id, relay, at, by, builtin } => {
                self.apply_mailbox_added(s, &id, relay.as_deref(), at, &by, builtin)?;
                self.queue_sibling_commands(s)?;
                events.push(CoreEvent::Network);
            }
            OwnNote::MailboxRemoved { id, at } => {
                self.apply_mailbox_removed(s, &id, at)?;
                // Here we're inside the session already: queue straight away.
                self.queue_sibling_commands(s)?;
                events.push(CoreEvent::Network);
            }
            OwnNote::Hold { hold, at } => {
                self.apply_hold(s, hold, at)?;
                // Settings are part of the app state the Profile event refreshes.
                events.push(CoreEvent::Profile);
            }
            OwnNote::Invite { chat, accepted } => {
                self.apply_invite_note(s, &chat, accepted)?;
                events.push(CoreEvent::Messages { chat_id: chat });
            }
            OwnNote::LinkReset { counter } => {
                self.apply_link_reset(s, counter)?;
                events.push(CoreEvent::Profile);
            }
            OwnNote::Privacy { privacy, at } => {
                self.apply_privacy(s, privacy, at)?;
                events.push(CoreEvent::Profile);
            }
            OwnNote::Status { status, until, at } => {
                self.apply_status(s, status, until, at)?;
                events.push(CoreEvent::Profile);
            }
            OwnNote::CommunityRail { rail, at } => {
                self.apply_rail(s, rail, at)?;
                events.push(CoreEvent::Profile);
            }
            OwnNote::CommunitiesWanted { known } => {
                self.send_communities(s, &from.device, &known)?;
            }
            OwnNote::CommunityJoined { community } => {
                community.keep(&s.store, now_ms())?;
                // Connect to its server now, not at the next round.
                self.wake();
                events.push(CoreEvent::Community { community_id: community.id, channel: None });
            }
            OwnNote::ServerWanted { server } => {
                let known = s.store.my_devices()?.iter().any(|d| d.device == from.device && !d.is_new);
                if known && s.store.communities()?.iter().any(|c| c.server == server) {
                    if let Some((relay, ips)) = s.store.device_addr(&server)? {
                        self.tell_one(s, &from.device, &OwnNote::ServerAt { server: server.clone(), relay, ips })?;
                    }
                    // That may be out of date here too: told again once
                    // this device next connects to it.
                    let mut wanted = self.servers_wanted.lock().unwrap_or_else(|p| p.into_inner());
                    let ask = (server, from.device.clone());
                    if !wanted.contains(&ask) {
                        wanted.push(ask);
                    }
                }
            }
            OwnNote::ServerAt { server, relay, ips } => {
                if s.store.communities()?.iter().any(|c| c.server == server) {
                    crate::backup::keep_server_addr(&s.store, &server, relay.as_deref(), &ips, now)?;
                    // Try there now, not at the next round.
                    self.wake();
                }
            }
            OwnNote::CommunityLeft { id } => {
                s.store.remove_community(&id)?;
                events.push(CoreEvent::Community { community_id: id, channel: None });
            }
            OwnNote::Wallpaper { place, wallpaper, at } => {
                self.apply_wallpaper(s, &place, wallpaper, at)?;
                events.push(CoreEvent::Profile);
            }
            OwnNote::Left => {
                // Every device takes it off the list; only one (the first by
                // id) takes it out of the chats, so groups get one commit.
                let leaving = from.device.clone();
                if leaving != s.my_device() {
                    let mut stay: Vec<String> = s.store.my_devices()?.into_iter().map(|d| d.device).filter(|d| *d != leaving).collect();
                    stay.sort();
                    let first = stay.first().is_none_or(|d| *d == s.my_device());
                    self.remove_device_in(s, &leaving, first)?;
                    events.push(CoreEvent::Devices);
                }
            }
            OwnNote::KeyChanged { words, change } => {
                // Switched to once this request is handled.
                self.note_key_changed(s, &words, change)?;
            }
            OwnNote::DeviceRemoved { device, at } => {
                if device == s.my_device() {
                    // A device still awaiting approval cannot sign us out.
                    if from.device != device && s.store.my_devices()?.iter().any(|d| d.device == from.device && !d.is_new) {
                        return Ok(vec![CoreEvent::SignedOut]);
                    }
                } else {
                    self.remove_device_in(s, &device, false)?;
                    s.store.mark_device_removed(&device, at)?;
                    s.store.put_device_removal(&s.me(), &device, at)?;
                    events.push(CoreEvent::Devices);
                }
            }
            OwnNote::BackupStorage { storage } => {
                self.apply_backup_storage(s, &storage)?;
                events.push(CoreEvent::Backups);
            }
            OwnNote::BackupStorageRemoved { id, at } => {
                self.apply_backup_storage_removed(s, &id, at)?;
                events.push(CoreEvent::Backups);
            }
            OwnNote::GifFavorite { gif, blob, size, at } => self.apply_gif_favorite(s, gif, &blob, size, at)?,
            OwnNote::GifFavoriteRemoved { id } => {
                self.apply_gif_favorite_removed(s, &id)?;
                events.push(CoreEvent::GifFavorites);
            }
            OwnNote::DeviceName { device, name } => {
                self.apply_device_name(s, &device, &name)?;
                events.push(CoreEvent::Devices);
            }
            OwnNote::SignedIn { name, way, platform, version } => {
                // Devices added before community sync need a first copy too.
                // Reply once so either device can be the last one to update.
                let catch_up = platform.is_some() && s.store.my_devices()?.iter().any(|d| {
                    d.device == from.device && d.platform.is_none() && !d.is_new
                });
                self.apply_signed_in(s, &from.device, &name, way)?;
                self.apply_device_about(s, &from.device, platform.as_deref(), version.as_deref())?;
                if catch_up {
                    self.introduce_to(s, &from.device)?;
                    self.send_communities(s, &from.device, &[])?;
                }
                events.push(CoreEvent::Devices);
            }
            OwnNote::DeviceLinked { device, name, at } => {
                self.apply_device_linked(s, &from.device, &device, &name, at)?;
                events.push(CoreEvent::Devices);
            }
            OwnNote::DeviceConfirmed { device } => {
                self.apply_device_confirmed(s, &from.device, &device)?;
                events.push(CoreEvent::Devices);
            }
            OwnNote::Receipts { receipts } => {
                let me = s.me();
                let mut chats = Vec::new();
                for r in receipts.iter().take(RECEIPTS_PER_NOTE as usize) {
                    if s.store.merge_receipt(&me, r)? {
                        if let Some(chat) = s.store.message_chat(&r.message)? {
                            if !chats.contains(&chat) {
                                chats.push(chat);
                            }
                        }
                    }
                }
                events.extend(chats.into_iter().map(|chat_id| CoreEvent::Messages { chat_id }));
            }
            OwnNote::Unknown => {}
        }
        Ok(events)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::core;

    #[test]
    fn a_note_from_your_other_device_applies_and_nobody_elses_does() {
        let dirs: Vec<_> = (0..3).map(|_| tempfile::tempdir().unwrap()).collect();
        let (phone, _) = core(dirs[0].path());
        let (laptop, _) = core(dirs[1].path());
        let (bob, _) = core(dirs[2].path());
        let acct = phone.create_account("Alice", "#c8f542").unwrap();
        bob.create_account("Bob", "#42d6f5").unwrap();
        laptop.restore_account(&acct.words.join(" "), "Alice", "#c8f542", None).unwrap();
        let chat = laptop.add_friend(&bob.friend_link().unwrap().full).unwrap();
        laptop.send_message(&chat.id, "hello").unwrap();

        let note = OwnNote::Clear { chat: chat.id.clone(), up_to: crate::now_ms() };
        let (cert, sealed) = phone.with(|s| Ok((s.cert.clone(), Core::seal_own(s, &note)?))).unwrap();
        laptop.with(|s| laptop.handle_own(s, &cert, &sealed)).unwrap();
        assert!(laptop.messages(&chat.id, None, 10).unwrap().is_empty());

        // Bob can't send one, and can't read Alice's.
        let (bob_cert, bob_sealed) = bob.with(|s| Ok((s.cert.clone(), Core::seal_own(s, &note)?))).unwrap();
        assert!(laptop.with(|s| laptop.handle_own(s, &bob_cert, &bob_sealed)).is_err());
        assert!(bob.with(|s| bob.handle_own(s, &cert, &sealed)).is_err());
    }

    #[test]
    fn folders_follow_you_to_your_other_devices_unless_older() {
        let dirs: Vec<_> = (0..2).map(|_| tempfile::tempdir().unwrap()).collect();
        let (phone, _) = core(dirs[0].path());
        let (laptop, _) = core(dirs[1].path());
        let acct = phone.create_account("Alice", "#c8f542").unwrap();
        laptop.restore_account(&acct.words.join(" "), "Alice", "#c8f542", None).unwrap();
        let rail = vec![
            crate::RailEntry::Folder { id: "f".into(), name: "Games".into(), color: "sky".into(), communities: vec!["a".into(), "b".into()] },
            crate::RailEntry::Community { id: "c".into() },
        ];
        let send = |rail: Vec<crate::RailEntry>, at: i64| {
            let note = OwnNote::CommunityRail { rail, at };
            let (cert, sealed) = phone.with(|s| Ok((s.cert.clone(), Core::seal_own(s, &note)?))).unwrap();
            laptop.with(|s| laptop.handle_own(s, &cert, &sealed)).unwrap();
        };
        send(rail.clone(), 10);
        assert_eq!(laptop.with(|s| s.store.settings()).unwrap().community_rail, rail);
        // An older change arriving late doesn't undo a newer one.
        send(vec![], 5);
        assert_eq!(laptop.with(|s| s.store.settings()).unwrap().community_rail, rail);
    }

    #[test]
    fn a_device_that_leaves_comes_off_the_account_and_its_data_goes() {
        let dirs: Vec<_> = (0..2).map(|_| tempfile::tempdir().unwrap()).collect();
        let (phone, _) = core(dirs[0].path());
        let (laptop, _) = core(dirs[1].path());
        let acct = phone.create_account("Alice", "#c8f542").unwrap();
        laptop.restore_account(&acct.words.join(" "), "Alice", "#c8f542", None).unwrap();
        let phone_device = phone.with(|s| Ok(s.my_device())).unwrap();
        laptop.with(|s| s.store.put_my_device(&phone_device, "Phone", crate::now_ms())).unwrap();
        assert!(laptop.with(|s| s.store.my_devices()).unwrap().iter().any(|d| d.device == phone_device));

        // The phone says it's leaving; the laptop takes it off the account.
        let (cert, sealed) = phone.with(|s| Ok((s.cert.clone(), Core::seal_own(s, &OwnNote::Left)?))).unwrap();
        laptop.with(|s| laptop.handle_own(s, &cert, &sealed)).unwrap();
        assert!(!laptop.with(|s| s.store.my_devices()).unwrap().iter().any(|d| d.device == phone_device));

        // Then the phone forgets the account.
        phone.erase_this_device().unwrap();
        assert!(!phone.has_account());
        assert_eq!(std::fs::read_dir(dirs[0].path()).unwrap().count(), 0, "nothing left in the data folder");
    }

    #[test]
    fn notes_are_tagged_and_unknown_kinds_are_ignored() {
        let note = OwnNote::Clear { chat: "c".into(), up_to: 5 };
        let json = serde_json::to_string(&note).unwrap();
        assert_eq!(json, r#"{"type":"clear","chat":"c","upTo":5}"#);
        assert_eq!(serde_json::from_str::<OwnNote>(&json).unwrap(), note);
        assert_eq!(serde_json::from_str::<OwnNote>(r#"{"type":"fromTheFuture"}"#).unwrap(), OwnNote::Unknown);
    }
}
