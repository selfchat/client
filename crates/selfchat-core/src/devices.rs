//! Your devices: linking a new one, listing them, removing one.
//!
//! An account isn't tied to a device. Every device that holds the account
//! is equal: each is a member of every chat, so messages, read status and
//! profile changes reach all of them. Linking copies the account, friends,
//! chats and history from an existing device; the existing device then
//! adds the new one to every chat.

use std::collections::HashMap;

use selfchat_proto::dm;
use selfchat_proto::device_removal::{DeviceRemoval, MAX_DEVICE_REMOVALS};
use selfchat_proto::identity::{DeviceCert, DeviceKey, IdentityId, RecoveryWords};
use selfchat_proto::link::LinkAccount;
use serde::{Deserialize, Serialize};

use crate::own::OwnNote;
use crate::messaging::gid_bytes;
use crate::{backup, now_ms, Core, CoreEvent, DeviceInfo, Error, Result, Session, SignInWay};

/// Devices of yours seen within this long count as online.
const ONLINE_MS: i64 = 3 * 60 * 1000;
/// How long a freshly linked device waits for chats' Welcomes before
/// setting up those chats itself.
pub(crate) const AWAIT_WELCOME_MS: i64 = 10 * 60 * 1000;

/// What `LinkAccount::data` holds for this app.
#[derive(Serialize, Deserialize)]
struct LinkData {
    backup: backup::BackupData,
    /// Device id → name, so the new device can show your other devices.
    names: HashMap<String, String>,
    /// Chat id → who started its group, so the new device agrees.
    #[serde(default)]
    creators: HashMap<String, String>,
    /// Devices you removed, so the new device doesn't add them back.
    #[serde(default)]
    removed: Vec<String>,
    /// When you removed them, for the ones signed to friends and community
    /// servers.
    #[serde(default)]
    removals: Vec<(String, i64)>,
    /// Device id → when and how it signed in.
    #[serde(default)]
    sign_ins: HashMap<String, (i64, Option<SignInWay>)>,
    /// Device id → what it runs on and its version of selfchat, where known.
    #[serde(default)]
    about: HashMap<String, (Option<String>, Option<String>)>,
}

/// The new device after setting itself up from a link.
pub struct AddDeviceSetup {
    pub cert: DeviceCert,
    pub key_packages: Vec<String>,
}

/// Where this device's own name is kept, when you've given it one.
const NAME_KEY: &str = "device_name";
/// Longest name a device can have.
pub const MAX_DEVICE_NAME: usize = 64;
/// What a device of yours is called until it says its name.
const UNNAMED: &str = "Another device";
/// Where this device keeps how it signed in ([`SignInWay`]).
const SIGNED_IN_KEY: &str = "signed_in";
/// For this long after signing in, the devices this one meets that signed
/// in before it are the ones you already had.
const SETTLING_MS: i64 = 7 * 24 * 60 * 60 * 1000;
/// Most devices read from one identity record.
const MAX_RECORD_DEVICES: usize = 50;

/// A name for this device from the system, shown on your other devices
/// until you give it one: the phone's name from its settings ("Alice's
/// phone"), else its model, or the computer's name.
pub fn this_device_name() -> String {
    #[cfg(target_os = "android")]
    if let Some(name) = android::device_name() {
        return name;
    }
    let host = std::env::var("COMPUTERNAME")
        .or_else(|_| std::env::var("HOSTNAME"))
        .ok()
        .or_else(|| std::fs::read_to_string("/etc/hostname").ok())
        .map(|h| h.trim().to_owned())
        .filter(|h| !h.is_empty());
    let kind = match std::env::consts::OS {
        "windows" => "Windows PC",
        "macos" => "Mac",
        "linux" => "Linux PC",
        "ios" => "iPhone",
        "android" => "Android phone",
        _ => "Computer",
    };
    match host {
        Some(h) => format!("{kind} ({h})"),
        None => kind.to_owned(),
    }
}

/// What this device runs on, as [`DeviceInfo::platform`] says it.
pub fn this_platform() -> &'static str {
    std::env::consts::OS
}

/// This device's version of selfchat.
pub fn this_version() -> &'static str {
    env!("CARGO_PKG_VERSION")
}

/// What a device says about itself (platform, version) at most this long.
const MAX_ABOUT: usize = 32;

/// This device's name: the one you gave it, or the system's.
pub(crate) fn my_device_name(s: &Session) -> String {
    s.store.meta(NAME_KEY).ok().flatten().filter(|n| !n.trim().is_empty()).unwrap_or_else(this_device_name)
}

/// A name someone typed for a device: trimmed and not too long. None when empty.
fn clean_name(name: &str) -> Option<String> {
    let name: String = name.trim().chars().filter(|c| !c.is_control()).take(MAX_DEVICE_NAME).collect();
    (!name.is_empty()).then_some(name)
}

/// When the device `cert` names signed in, for showing. Certificates from
/// before that was noted say 0.
fn signed_in_at(cert: &DeviceCert) -> i64 {
    let now = now_ms();
    if cert.created_at > 0 {
        cert.created_at.min(now)
    } else {
        now
    }
}

impl Core {
    /// Renames one of your devices (this one or another), on every device
    /// of yours. An empty name gives this device back the system's name.
    pub fn rename_device(&self, device: &str, name: &str) -> Result<Vec<DeviceInfo>> {
        self.keep_words_safe(name)?;
        self.with(|s| {
            let name = clean_name(name);
            let mine = s.my_device();
            if device == mine {
                s.store.set_meta(NAME_KEY, name.as_deref().unwrap_or(""))?;
            } else {
                if !s.store.is_my_device(device)? {
                    return Err(Error::Protocol("That device isn't on your account.".into()));
                }
                let Some(name) = &name else {
                    return Err(Error::Protocol("Give it a name.".into()));
                };
                s.store.put_my_device(device, name, now_ms())?;
            }
            let shown = if device == mine { my_device_name(s) } else { name.unwrap_or_default() };
            self.tell_own(s, &OwnNote::DeviceName { device: device.to_owned(), name: shown })?;
            Ok(())
        })?;
        self.emit(CoreEvent::Devices);
        self.devices()
    }

    /// Another of your devices renamed `device`.
    pub(crate) fn apply_device_name(&self, s: &Session, device: &str, name: &str) -> Result<()> {
        let Some(name) = clean_name(name) else { return Ok(()) };
        if device == s.my_device() {
            s.store.set_meta(NAME_KEY, &name)
        } else if s.store.is_my_device(device)? {
            s.store.put_my_device(device, &name, now_ms())
        } else {
            Ok(())
        }
    }

    /// Every device on this account, this one first.
    pub fn devices(&self) -> Result<Vec<DeviceInfo>> {
        let now = now_ms();
        self.with(|s| {
            let mut out = vec![DeviceInfo {
                id: s.my_device(),
                name: my_device_name(s),
                this_device: true,
                added_at: s.cert.created_at,
                last_seen: Some(now),
                online: true,
                signed_in: Self::signed_in_way(s)?,
                is_new: false,
                platform: Some(this_platform().to_owned()),
                version: Some(this_version().to_owned()),
            }];
            for d in s.store.my_devices()? {
                out.push(DeviceInfo {
                    online: d.last_seen.is_some_and(|t| now - t < ONLINE_MS),
                    id: d.device,
                    name: d.name,
                    this_device: false,
                    added_at: d.added_at,
                    last_seen: d.last_seen,
                    signed_in: d.signed_in,
                    is_new: d.is_new,
                    platform: d.platform,
                    version: d.version,
                });
            }
            Ok(out)
        })
    }

    /// On an existing device: the account to send to a new one, and how
    /// many key packages it should send back (one per chat, plus spares).
    pub fn link_payload(&self) -> Result<(LinkAccount, u32)> {
        self.with(|s| {
            let backup = backup::BackupData::collect(&s.store)?;
            let mut names: HashMap<String, String> =
                s.store.my_devices()?.into_iter().map(|d| (d.device, d.name)).collect();
            names.insert(s.my_device(), my_device_name(s));
            let mut devices: Vec<String> = names.keys().cloned().collect();
            devices.sort();
            let mut creators = HashMap::new();
            for c in s.store.chats()? {
                if let Some(g) = s.store.active_group(&c.id)? {
                    creators.insert(c.id, g.creator);
                }
            }
            let chats = creators.len();
            let removed = s.store.removed_devices()?;
            let removals = s.store.device_removals(&s.me())?;
            let mut sign_ins: HashMap<String, (i64, Option<SignInWay>)> =
                s.store.my_devices()?.into_iter().map(|d| (d.device, (d.added_at, d.signed_in))).collect();
            sign_ins.insert(s.my_device(), (signed_in_at(&s.cert), Self::signed_in_way(s)?));
            let mut about: HashMap<String, (Option<String>, Option<String>)> =
                s.store.my_devices()?.into_iter().map(|d| (d.device, (d.platform, d.version))).collect();
            about.insert(s.my_device(), (Some(this_platform().to_owned()), Some(this_version().to_owned())));
            let data = serde_json::to_string(&LinkData { backup, names, creators, removed, removals, sign_ins, about })?;
            Ok((LinkAccount { words: s.words.phrase().to_string(), devices, data }, chats as u32 + 2))
        })
    }

    /// On the new device: sets up the account from a link, with `device`
    /// as this device's key (the one the link connection used).
    pub fn complete_link(&self, device: &DeviceKey, account: LinkAccount, key_packages: u32) -> Result<AddDeviceSetup> {
        let _setup = self.begin_setup()?;
        let words = RecoveryWords::parse(&account.words)?;
        let data: LinkData = serde_json::from_str(&account.data)?;
        if data.backup.profile.identity_id != words.identity().id().encode() {
            return Err(Error::BackupLocked);
        }
        let session = self.start_session_with(words, DeviceKey::from_bytes(&device.to_bytes()))?;
        data.backup.apply(&session.store)?;
        let now = now_ms();
        for chat in session.store.chats()? {
            session.store.set_awaiting_welcome(&chat.id, Some(now))?;
            if let Some(c) = data.creators.get(&chat.id) {
                session.store.set_chat_creator(&chat.id, c)?;
            }
        }
        let me = session.my_device();
        for d in data.removed.iter().filter(|d| **d != me) {
            session.store.mark_device_removed(d, now)?;
        }
        for (d, at) in data.removals.iter().filter(|(d, _)| *d != me) {
            session.store.put_device_removal(&session.me(), d, *at)?;
        }
        Self::note_signed_in(&session, SignInWay::Linked)?;
        for d in account.devices.iter().filter(|d| **d != me && !data.removed.contains(d)) {
            let name = data.names.get(d).cloned().unwrap_or_else(|| UNNAMED.into());
            session.store.put_my_device(d, &name, now)?;
            if let Some((at, way)) = data.sign_ins.get(d) {
                session.store.set_my_device_sign_in(d, *at, *way)?;
            }
            if let Some((platform, version)) = data.about.get(d) {
                self.apply_device_about(&session, d, platform.as_deref(), version.as_deref())?;
            }
        }
        // Your other devices learn this one's name, kind and version from
        // the link's answer, but that answer can be lost on the way (the
        // connection drops as it arrives): say it again through the mail,
        // which gets there whenever they're next online.
        self.tell_own(&session, &Self::signed_in_note(&session)?)?;
        let key_packages = (0..key_packages.min(200))
            .map(|_| Self::issue_key_package(&session).map(|k| dm::encode_bytes(&k)))
            .collect::<Result<Vec<_>>>()?;
        session.save_mls()?;
        let cert = session.cert.clone();
        *self.lock() = Some(session);
        self.emit(CoreEvent::Chats);
        Ok(AddDeviceSetup { cert, key_packages })
    }

    /// On the existing device: records the new device and adds it to every
    /// chat, one key package per chat.
    pub fn finish_link(&self, name: &str, cert: &DeviceCert, key_packages: &[String]) -> Result<()> {
        let chats = self.with(|s| {
            if !cert.verify() || cert.identity != s.me() || cert.device == s.my_device() {
                return Err(Error::UntrustedMember);
            }
            // Linking a device again is the one way back after removing it.
            if s.store.is_device_removed(&cert.device)? {
                // An offline device may still have its old sign-out notice queued.
                s.store.remove_my_device(&cert.device)?;
            }
            s.store.unmark_device_removed(&cert.device)?;
            s.store.forget_device_removal(&s.me(), &cert.device)?;
            s.store.put_my_device(&cert.device, name, now_ms())?;
            s.store.set_my_device_sign_in(&cert.device, signed_in_at(cert), Some(SignInWay::Linked))?;
            s.store.set_my_device_new(&cert.device, false)?;
            self.tell_own(s, &OwnNote::DeviceLinked { device: cert.device.clone(), name: name.to_owned(), at: signed_in_at(cert) })?;
            s.store.my_device_seen(&cert.device, now_ms())?;
            self.share_status_with(s, &cert.device)?;
            Ok(s.store
                .chats()?
                .into_iter()
                .filter(|c| s.store.chat_left_at(&c.id).ok().flatten().is_none())
                .filter(|c| s.store.active_group(&c.id).ok().flatten().is_some())
                .map(|c| c.id)
                .collect::<Vec<_>>())
        })?;
        let mut kps = key_packages.iter().filter_map(|k| dm::decode_bytes(k).ok());
        for chat in chats {
            let Some(kp) = kps.next() else { break };
            if let Err(e) = self.apply_key_packages(&chat, &[kp]) {
                tracing::warn!(error = %e, "couldn't add the new device to a chat");
            }
        }
        self.emit(CoreEvent::Devices);
        self.wake();
        Ok(())
    }

    /// Removes one of your devices from the account and from every chat.
    /// Your other devices and your mailboxes hear too, and none of them
    /// adds it back unless you link it again. (Anyone with your recovery
    /// words can still link a new device: replacing them stops that.)
    pub fn remove_device(&self, device: &str) -> Result<()> {
        self.with(|s| {
            if device == s.my_device() {
                return Err(Error::Protocol("To remove this device, remove it from another one.".into()));
            }
            let at = now_ms();
            self.remove_device_in(s, device, true)?;
            let notice = OwnNote::DeviceRemoved { device: device.to_owned(), at };
            // Removing the device also clears its queued mail. Queue this last
            // note explicitly because it is no longer in tell_own's list.
            self.tell_one(s, device, &notice)?;
            self.tell_own(s, &notice)?;
            for node in s.store.nodes()? {
                s.store.queue_command(&node.id, &selfchat_proto::mailbox::OwnerCommand::Unpair { device: device.to_owned() })?;
            }
            Ok(())
        })?;
        self.emit(CoreEvent::Devices);
        self.wake();
        Ok(())
    }

    /// Takes `device` off your account, and with `from_chats` out of every
    /// chat too (one commit per group, so only one device should do that).
    pub(crate) fn remove_device_in(&self, s: &Session, device: &str, from_chats: bool) -> Result<()> {
        s.store.remove_my_device(device)?;
        s.store.mark_device_removed(device, now_ms())?;
        s.store.put_device_removal(&s.me(), device, now_ms())?;
        if !from_chats {
            return Ok(());
        }
        for chat in s.store.chats()? {
            let Some(group) = s.store.active_group(&chat.id)? else { continue };
            let everyone = self.other_devices(s, &group.group_id)?;
            if let Some(commit) = s.mls.remove_device(&gid_bytes(&group.group_id)?, device)? {
                s.save_mls()?;
                self.enqueue_mls(s, &group.group_id, &commit, &everyone, None)?;
            }
            self.tell_removals(s, &chat.id)?;
        }
        Ok(())
    }

    // Devices taken off an account -------------------------------------------

    /// The devices you took off your account, newest first, signed with your
    /// identity key as it is now.
    pub fn my_device_removals(&self) -> Result<Vec<DeviceRemoval>> {
        self.with(Self::signed_removals)
    }

    fn signed_removals(s: &Session) -> Result<Vec<DeviceRemoval>> {
        let removals = s.store.device_removals(&s.me())?;
        Ok(removals.into_iter().take(MAX_DEVICE_REMOVALS).map(|(device, at)| DeviceRemoval::sign(&s.identity, &device, at)).collect())
    }

    /// Tells a chat which devices aren't yours any more, if there are any.
    pub(crate) fn tell_removals(&self, s: &Session, chat_id: &str) -> Result<()> {
        let removals = Self::signed_removals(s)?;
        if !removals.is_empty() {
            self.send_app(s, chat_id, &dm::AppMessage::DeviceRemovals { removals }, None)?;
        }
        Ok(())
    }

    /// `sender` says which devices aren't theirs any more. From now on this
    /// device refuses the certificates those had.
    pub(crate) fn apply_removals(&self, s: &Session, sender: &str, removals: &[DeviceRemoval]) -> Result<()> {
        if sender == s.me() {
            return Ok(());
        }
        let now = now_ms();
        for r in removals.iter().take(MAX_DEVICE_REMOVALS) {
            if Self::current_id(s, &r.identity) != sender || !r.verify(now) || !s.store.put_device_removal(sender, &r.device, r.at)? {
                continue;
            }
            if let Some(mut row) = s.store.contact(sender)?.filter(|c| c.devices.contains(&r.device)) {
                row.devices.retain(|d| *d != r.device);
                s.store.put_contact(&row)?;
            }
        }
        s.store.trim_device_removals(sender, MAX_DEVICE_REMOVALS)
    }

    /// Whether whoever `cert` names took that device off their account after
    /// it was made.
    pub(crate) fn is_refused(s: &Session, cert: &DeviceCert) -> Result<bool> {
        let removed = s.store.device_removal(&Self::current_id(s, &cert.identity), &cert.device)?;
        Ok(removed.is_some_and(|at| cert.created_at <= at))
    }

    /// [`Self::is_refused`], for the network layer.
    pub(crate) fn cert_refused(&self, cert: &DeviceCert) -> bool {
        self.with(|s| Self::is_refused(s, cert)).unwrap_or(true)
    }

    // New devices --------------------------------------------------------------

    /// How this device signed in, if it was noted.
    fn signed_in_way(s: &Session) -> Result<Option<SignInWay>> {
        Ok(s.store.meta(SIGNED_IN_KEY)?.and_then(|w| SignInWay::parse(&w)))
    }

    pub(crate) fn note_signed_in(s: &Session, way: SignInWay) -> Result<()> {
        s.store.set_meta(SIGNED_IN_KEY, way.as_str())
    }

    /// Whether this device came to an account that had others just now, so
    /// the older ones it meets aren't news.
    fn is_settling(s: &Session) -> Result<bool> {
        Ok(Self::signed_in_way(s)? != Some(SignInWay::Created) && now_ms() - s.cert.created_at < SETTLING_MS)
    }

    /// Another device of yours got in touch for the first time. Tells it
    /// about this one, and asks you whether it was you, unless you already
    /// had it when this device signed in.
    pub(crate) fn meet_my_device(&self, s: &Session, cert: &DeviceCert) -> Result<()> {
        let older = cert.created_at <= s.cert.created_at;
        s.store.put_my_device(&cert.device, UNNAMED, now_ms())?;
        s.store.set_my_device_sign_in(&cert.device, signed_in_at(cert), None)?;
        self.introduce_to(s, &cert.device)?;
        self.share_status_with(s, &cert.device)?;
        if !(older && Self::is_settling(s)?) {
            self.ask_about(s, &cert.device)?;
        }
        self.emit(CoreEvent::Devices);
        Ok(())
    }

    fn ask_about(&self, s: &Session, device: &str) -> Result<()> {
        s.store.set_my_device_new(device, true)?;
        self.emit(CoreEvent::NewDevice { device: device.to_owned() });
        Ok(())
    }

    pub(crate) fn announce_update(&self, s: &Session) -> Result<()> {
        // Earlier builds could exchange device details before either side
        // knew how to copy communities. Ask once even on the same app version.
        const ASKED: &str = "requested_communities";
        if s.store.meta(ASKED)?.is_none() && !s.store.my_devices()?.is_empty() {
            self.ask_for_communities(s)?;
            s.store.set_meta(ASKED, "1")?;
        }
        const KEY: &str = "announced_app_version";
        if s.store.meta(KEY)?.as_deref() != Some(this_version()) {
            self.tell_own(s, &Self::signed_in_note(s)?)?;
            s.store.set_meta(KEY, this_version())?;
        }
        Ok(())
    }

    /// Tells one of your devices this one's name and how it signed in.
    pub(crate) fn introduce_to(&self, s: &Session, device: &str) -> Result<()> {
        self.tell_one(s, device, &Self::signed_in_note(s)?)
    }

    /// This device's name, how it signed in, what it runs on and its version.
    fn signed_in_note(s: &Session) -> Result<OwnNote> {
        Ok(OwnNote::SignedIn {
            name: my_device_name(s),
            way: Self::signed_in_way(s)?,
            platform: Some(this_platform().to_owned()),
            version: Some(this_version().to_owned()),
        })
    }

    /// Another of your devices said what it runs on and its version.
    pub(crate) fn apply_device_about(&self, s: &Session, device: &str, platform: Option<&str>, version: Option<&str>) -> Result<()> {
        let clean = |v: Option<&str>| {
            v.map(|v| v.trim().chars().filter(|c| !c.is_control()).take(MAX_ABOUT).collect::<String>()).filter(|v| !v.is_empty())
        };
        s.store.set_my_device_about(device, clean(platform).as_deref(), clean(version).as_deref())
    }

    /// Your own identity record names these devices. One this device hasn't
    /// heard of gets a hello, so each learns about the other at once.
    pub fn adopt_record_devices(&self, devices: &[String]) -> Result<()> {
        let found = self.with(|s| {
            let me = s.my_device();
            let settling = Self::is_settling(s)?;
            let mut found = false;
            for d in devices.iter().take(MAX_RECORD_DEVICES).filter(|d| **d != me) {
                if IdentityId::decode(d).is_none() || s.store.is_device_removed(d)? || !s.store.note_my_device(d, now_ms())? {
                    continue;
                }
                found = true;
                self.introduce_to(s, d)?;
                // This device had settled in before the record named it: new.
                if !settling {
                    s.store.put_my_device(d, UNNAMED, now_ms())?;
                    self.ask_about(s, d)?;
                }
            }
            Ok(found)
        })?;
        if found {
            self.emit(CoreEvent::Devices);
            self.wake();
        }
        Ok(())
    }

    /// Another of your devices said its name and how it signed in.
    pub(crate) fn apply_signed_in(&self, s: &Session, device: &str, name: &str, way: Option<SignInWay>) -> Result<()> {
        let Some(row) = s.store.my_devices()?.into_iter().find(|d| d.device == device) else { return Ok(()) };
        if let Some(name) = clean_name(name).filter(|_| row.name == UNNAMED) {
            s.store.put_my_device(device, &name, now_ms())?;
        }
        if row.signed_in.is_none() {
            s.store.set_my_device_sign_in(device, row.added_at, way)?;
        }
        Ok(())
    }

    /// `by`, another of your devices, added `device`.
    pub(crate) fn apply_device_linked(&self, s: &Session, by: &str, device: &str, name: &str, at: i64) -> Result<()> {
        let devices = s.store.my_devices()?;
        // One you haven't said was you can't vouch for another.
        if device == s.my_device() || devices.iter().any(|d| d.device == by && d.is_new) {
            return Ok(());
        }
        s.store.unmark_device_removed(device)?;
        s.store.forget_device_removal(&s.me(), device)?;
        let known = devices.iter().any(|d| d.device == device);
        s.store.put_my_device(device, &clean_name(name).unwrap_or_else(|| UNNAMED.into()), now_ms())?;
        s.store.set_my_device_sign_in(device, at.min(now_ms()), Some(SignInWay::Linked))?;
        if !known {
            self.ask_about(s, device)?;
        }
        Ok(())
    }

    /// "It was me": stops asking about a new device, on all your devices.
    pub fn confirm_device(&self, device: &str) -> Result<Vec<DeviceInfo>> {
        self.with(|s| {
            s.store.set_my_device_new(device, false)?;
            self.send_communities(s, device, &[])?;
            self.tell_own(s, &OwnNote::DeviceConfirmed { device: device.to_owned() })
        })?;
        self.emit(CoreEvent::Devices);
        self.devices()
    }

    /// `by`, another of your devices, says `device` was you. A new device
    /// can't say so for itself, and neither can one still waiting.
    pub(crate) fn apply_device_confirmed(&self, s: &Session, by: &str, device: &str) -> Result<()> {
        if by == device || s.store.my_devices()?.iter().any(|d| d.device == by && d.is_new) {
            return Ok(());
        }
        s.store.set_my_device_new(device, false)
    }

    // Leaving this device ----------------------------------------------------

    /// Tells your other devices this one is leaving, so they take it off
    /// your account and out of your chats. Send it, wait for
    /// [`Core::leaving_sent`], then [`Core::erase_this_device`].
    pub fn announce_leaving(&self) -> Result<()> {
        self.with(|s| self.tell_own(s, &OwnNote::Left))
    }

    /// Whether everything waiting for your other devices has gone (true
    /// when there's no account or no other device).
    pub fn leaving_sent(&self) -> bool {
        self.with(|s| {
            let mine: Vec<String> = s.store.my_devices()?.into_iter().map(|d| d.device).collect();
            Ok(s.store.outbox_devices()?.iter().all(|d| !mine.contains(d)))
        })
        .unwrap_or(true)
    }

    /// Deletes everything selfchat keeps on this device: the database, files
    /// and the key-store entries. Afterwards there's no account here; your
    /// other devices and your recovery words still have it.
    pub fn erase_this_device(&self) -> Result<()> {
        // While the database can still say which there are.
        self.delete_all_storage_keys();
        // Closing the session closes the database before it's deleted.
        drop(self.lock().take());
        self.secrets.delete()?;
        if self.data_dir.exists() {
            std::fs::remove_dir_all(&self.data_dir)?;
        }
        std::fs::create_dir_all(&self.data_dir)?;
        self.emit(CoreEvent::Profile);
        Ok(())
    }
}

/// The phone's name, from Android's settings (Settings › About phone ›
/// Device name), else "Android phone (model)".
#[cfg(target_os = "android")]
mod android {
    use std::sync::OnceLock;

    use jni::objects::{JObject, JString, JValue};
    use jni::JNIEnv;

    pub(super) fn device_name() -> Option<String> {
        static NAME: OnceLock<Option<String>> = OnceLock::new();
        NAME.get_or_init(|| {
            // No Android context yet (tests, or very early): use the fallback.
            std::panic::catch_unwind(read).ok().flatten()
        })
        .clone()
    }

    fn read() -> Option<String> {
        let ctx = ndk_context::android_context();
        // SAFETY: the pointers come from the Android runtime, which keeps
        // them alive for the life of the app.
        // nosemgrep: rust.lang.security.unsafe-usage.unsafe-usage -- JNI needs it; see SAFETY above.
        let vm = unsafe { jni::JavaVM::from_raw(ctx.vm().cast()) }.ok()?;
        let mut env = vm.attach_current_thread().ok()?;
        // nosemgrep: rust.lang.security.unsafe-usage.unsafe-usage -- the app's Context, alive as long as the app.
        let context = unsafe { JObject::from_raw(ctx.context().cast()) };
        let resolver = env
            .call_method(&context, "getContentResolver", "()Landroid/content/ContentResolver;", &[])
            .ok()?
            .l()
            .ok()?;
        let setting = |env: &mut JNIEnv, class: &str, key: &str| -> Option<String> {
            let key = env.new_string(key).ok()?;
            let v = env
                .call_static_method(
                    class,
                    "getString",
                    "(Landroid/content/ContentResolver;Ljava/lang/String;)Ljava/lang/String;",
                    &[JValue::Object(&resolver), JValue::Object(&key)],
                )
                .ok()?
                .l()
                .ok()?;
            text(env, v)
        };
        let named = setting(&mut env, "android/provider/Settings$Global", "device_name")
            .or_else(|| setting(&mut env, "android/provider/Settings$Secure", "bluetooth_name"));
        let _ = env.exception_clear();
        if let Some(n) = named {
            return Some(n);
        }
        let model = env.get_static_field("android/os/Build", "MODEL", "Ljava/lang/String;").ok()?.l().ok()?;
        let _ = env.exception_clear();
        text(&mut env, model).map(|m| format!("Android phone ({m})"))
    }

    fn text(env: &mut JNIEnv, v: JObject) -> Option<String> {
        if v.is_null() {
            return None;
        }
        let s: String = env.get_string(&JString::from(v)).ok()?.into();
        let s = s.trim().to_owned();
        (!s.is_empty()).then_some(s)
    }
}

#[cfg(test)]
mod name_tests {
    use super::*;

    /// You can name this device; an empty name gives back the system's.
    #[test]
    fn name_this_device_and_take_it_back() {
        let dir = tempfile::tempdir().unwrap();
        let (alice, _) = crate::tests::core(dir.path());
        alice.create_account("Alice", "#c8f542").unwrap();
        let me = alice.devices().unwrap()[0].id.clone();
        let named = alice.rename_device(&me, "  Alice's\nphone  ").unwrap();
        assert_eq!(named[0].name, "Alice'sphone");
        let long = "x".repeat(200);
        assert_eq!(alice.rename_device(&me, &long).unwrap()[0].name.chars().count(), MAX_DEVICE_NAME);
        assert_eq!(alice.rename_device(&me, "   ").unwrap()[0].name, this_device_name());
        // A device that isn't yours can't be named.
        assert!(alice.rename_device("someone-else", "Bob's laptop").is_err());
    }
}

#[cfg(test)]
mod removal_and_sign_in_tests {
    use std::sync::{Arc, Mutex};

    use super::*;
    use crate::messaging::tests::{befriend, pump, Dev};
    use selfchat_proto::dm::{Request, Response};

    /// The new devices a core asked about, as they come.
    fn asked(d: &Dev) -> Arc<Mutex<Vec<String>>> {
        let seen = Arc::new(Mutex::new(Vec::new()));
        let sink = seen.clone();
        d.core.set_event_sink(move |e| {
            if let CoreEvent::NewDevice { device } = e {
                sink.lock().unwrap().push(device);
            }
        });
        seen
    }

    fn ping(to: &Dev, from: &Dev, cert: DeviceCert) -> Response {
        to.core.handle_request(&from.device(), Request::Ping { from: cert })
    }

    fn info(on: &Dev, of: &Dev) -> Option<DeviceInfo> {
        on.core.devices().unwrap().into_iter().find(|d| d.id == of.device())
    }

    /// `d`'s certificate, as if it had signed in at `at`.
    fn cert_at(d: &Dev, at: i64) -> DeviceCert {
        d.core.with(|s| Ok(s.identity.certify(&s.device, at))).unwrap()
    }

    #[test]
    fn friends_refuse_a_removed_device_until_its_added_again() {
        let (laptop, bob, carol) = (Dev::new("Alice"), Dev::new("Bob"), Dev::new("Carol"));
        befriend(&laptop, &bob);
        let phone = Dev::sibling(&laptop, "Alice");
        bob.core.add_contact_devices(&laptop.id(), &[phone.device()]).unwrap();
        assert!(matches!(ping(&bob, &phone, phone.cert()), Response::Ok));

        // The phone was never in a chat with Bob: only the removal says so.
        laptop.core.finish_link("Phone", &phone.cert(), &[]).unwrap();
        laptop.core.remove_device(&phone.device()).unwrap();
        pump(&[&laptop, &bob]);
        assert!(matches!(ping(&bob, &phone, phone.cert()), Response::Error { .. }));
        assert!(!bob.core.contact_devices().unwrap().contains(&phone.device()));
        // The account's record can't bring it back, and neither can a call.
        bob.core.add_contact_devices(&laptop.id(), &[phone.device()]).unwrap();
        assert!(!bob.core.contact_devices().unwrap().contains(&phone.device()));
        assert!(bob.core.cert_refused(&phone.cert()));
        assert!(!bob.core.cert_refused(&laptop.cert()), "the other device is as before");

        // Someone who becomes a friend later learns it with the chat.
        befriend(&laptop, &carol);
        assert!(matches!(ping(&carol, &phone, phone.cert()), Response::Error { .. }));

        // Added again: a newer certificate counts, and the old one's removal is over.
        let newer = cert_at(&phone, now_ms() + 10);
        assert!(matches!(ping(&bob, &phone, newer), Response::Ok));
        bob.core.add_contact_devices(&laptop.id(), &[phone.device()]).unwrap();
        assert!(bob.core.contact_devices().unwrap().contains(&phone.device()));
    }

    #[test]
    fn nobody_removes_someone_elses_device() {
        let (alice, bob, mallory) = (Dev::new("Alice"), Dev::new("Bob"), Dev::new("Mallory"));
        befriend(&alice, &bob);
        befriend(&mallory, &bob);
        let at = now_ms();
        // Mallory signs that Alice's device is gone, as themselves and as Alice.
        let mine = mallory.core.with(|s| Ok(DeviceRemoval::sign(&s.identity, &alice.device(), at))).unwrap();
        let mut forged = mine.clone();
        forged.identity = alice.id();
        bob.core.with(|s| bob.core.apply_removals(s, &mallory.id(), &[mine, forged.clone()])).unwrap();
        bob.core.with(|s| bob.core.apply_removals(s, &alice.id(), &[forged])).unwrap();
        assert!(matches!(ping(&bob, &alice, alice.cert()), Response::Ok));
        assert!(bob.core.contact_devices().unwrap().contains(&alice.device()));
    }

    #[test]
    fn removals_hold_after_new_recovery_words() {
        let (laptop, bob) = (Dev::new("Alice"), Dev::new("Bob"));
        befriend(&laptop, &bob);
        let phone = Dev::sibling(&laptop, "Alice");
        laptop.core.finish_link("Phone", &phone.cert(), &[]).unwrap();
        laptop.core.replace_recovery_words(&[]).unwrap();
        pump(&[&laptop, &bob]);
        assert!(matches!(ping(&bob, &phone, phone.cert()), Response::Error { .. }));
        let removals = laptop.core.my_device_removals().unwrap();
        assert_eq!(removals.len(), 1);
        assert!(removals[0].verify(now_ms()) && removals[0].identity == laptop.id(), "signed with the new key");
    }

    #[test]
    fn a_device_awaiting_approval_cannot_sign_out_this_one() {
        let laptop = Dev::new("Alice");
        let stranger = Dev::sibling(&laptop, "Alice");
        let target = laptop.device();
        stranger.core.adopt_record_devices(std::slice::from_ref(&target)).unwrap();
        pump(&[&stranger, &laptop]);
        assert!(info(&laptop, &stranger).unwrap().is_new);
        stranger.core.remove_device(&target).unwrap();
        pump(&[&stranger, &laptop]);
        assert!(laptop.core.has_account());
    }

    #[test]
    fn a_sign_in_you_didnt_do_here_asks_every_device() {
        let laptop = Dev::new("Alice");
        let phone = Dev::sibling(&laptop, "Alice");
        laptop.core.finish_link("Phone", &phone.cert(), &[]).unwrap();
        phone.core.finish_link("Laptop", &laptop.cert(), &[]).unwrap();
        pump(&[&laptop, &phone]);
        let (on_laptop, on_phone) = (asked(&laptop), asked(&phone));

        // Someone signs in with the words. The account's record names the
        // devices it has, so theirs says hello.
        std::thread::sleep(std::time::Duration::from_millis(5));
        let stranger = Dev::sibling(&laptop, "Alice");
        let on_stranger = asked(&stranger);
        stranger.core.adopt_record_devices(&[laptop.device(), phone.device()]).unwrap();
        pump(&[&stranger, &laptop, &phone]);
        for (d, asked) in [(&laptop, &on_laptop), (&phone, &on_phone)] {
            assert_eq!(*asked.lock().unwrap(), [stranger.device()]);
            let new = info(d, &stranger).unwrap();
            assert!(new.is_new);
            assert_eq!(new.signed_in, Some(SignInWay::Words));
            assert_eq!(new.name, this_device_name());
        }
        // The one that just arrived isn't asked about the devices already there.
        assert!(on_stranger.lock().unwrap().is_empty());
        assert!(!info(&stranger, &laptop).unwrap().is_new);

        // It can't vouch for itself.
        stranger.core.confirm_device(&stranger.device()).unwrap();
        pump(&[&stranger, &laptop, &phone]);
        assert!(info(&laptop, &stranger).unwrap().is_new && info(&phone, &stranger).unwrap().is_new);

        // "It was me" on one device stops the asking on the others.
        phone.core.confirm_device(&stranger.device()).unwrap();
        pump(&[&laptop, &phone]);
        assert!(!info(&laptop, &stranger).unwrap().is_new);
        assert_eq!(on_laptop.lock().unwrap().len(), 1, "asked once");
    }

    #[test]
    fn devices_added_before_the_update_exchange_details() {
        let laptop = Dev::new("Alice");
        let phone = Dev::sibling(&laptop, "Alice");
        laptop.core.finish_link("Phone", &phone.cert(), &[]).unwrap();
        phone.core.finish_link("Laptop", &laptop.cert(), &[]).unwrap();
        let club = crate::store::StoredCommunity {
            id: "club".into(), server: laptop.device(), name: "Book club".into(), relay: None, last_event: 0,
        };
        laptop.core.with(|s| s.store.add_community(&club, None, now_ms())).unwrap();
        phone.core.with(|s| phone.core.announce_update(s)).unwrap();
        pump(&[&laptop, &phone]);
        assert_eq!(phone.core.known_communities().unwrap()[0].id, club.id);
        // A phone that already exchanged versions can ask again.
        phone.core.with(|s| s.store.remove_community(&club.id)).unwrap();
        phone.core.request_communities().unwrap();
        pump(&[&laptop, &phone]);
        assert_eq!(phone.core.known_communities().unwrap()[0].id, club.id);
        assert_eq!(info(&laptop, &phone).unwrap().version.as_deref(), Some(this_version()));
        assert_eq!(info(&phone, &laptop).unwrap().platform.as_deref(), Some(this_platform()));
    }

    #[test]
    fn a_device_added_from_another_one_says_so() {
        let laptop = Dev::new("Alice");
        let phone = Dev::sibling(&laptop, "Alice");
        laptop.core.finish_link("Phone", &phone.cert(), &[]).unwrap();
        phone.core.finish_link("Laptop", &laptop.cert(), &[]).unwrap();
        pump(&[&laptop, &phone]);
        let (on_laptop, on_phone) = (asked(&laptop), asked(&phone));
        let tablet = Dev::sibling(&laptop, "Alice");
        laptop.core.finish_link("Tablet", &tablet.cert(), &[]).unwrap();
        pump(&[&laptop, &phone]);
        assert!(on_laptop.lock().unwrap().is_empty(), "you added it here");
        assert_eq!(*on_phone.lock().unwrap(), [tablet.device()]);
        let seen = info(&phone, &tablet).unwrap();
        assert_eq!((seen.name.as_str(), seen.signed_in, seen.is_new), ("Tablet", Some(SignInWay::Linked), true));
    }

    #[test]
    fn how_this_device_signed_in_is_kept() {
        let way = |d: &Dev| d.core.devices().unwrap()[0].signed_in;
        let laptop = Dev::new("Alice");
        assert_eq!(way(&laptop), Some(SignInWay::Created));
        assert_eq!(way(&Dev::sibling(&laptop, "Alice")), Some(SignInWay::Words));
        // The words friends' help rebuilt.
        let dir = tempfile::tempdir().unwrap();
        let (core, _) = crate::tests::core(dir.path());
        let words = laptop.core.recovery_words().unwrap();
        core.note_friends_helped(&words);
        core.restore_account(&words.join(" "), "Alice", "#c8f542", None).unwrap();
        assert_eq!(core.devices().unwrap()[0].signed_in, Some(SignInWay::Friends));
    }
}
