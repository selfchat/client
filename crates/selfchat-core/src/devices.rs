//! Your devices: linking a new one, listing them, removing one.
//!
//! An account isn't tied to a device. Every device that holds the account
//! is equal: each is a member of every chat, so messages, read status and
//! profile changes reach all of them. Linking copies the account, friends,
//! chats and history from an existing device; the existing device then
//! adds the new one to every chat.

use std::collections::HashMap;

use selfchat_proto::dm;
use selfchat_proto::identity::{DeviceCert, DeviceKey, RecoveryWords};
use selfchat_proto::link::LinkAccount;
use serde::{Deserialize, Serialize};

use crate::own::OwnNote;
use crate::messaging::gid_bytes;
use crate::{backup, now_ms, Core, CoreEvent, DeviceInfo, Error, Result, Session};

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
}

/// The new device after setting itself up from a link.
pub struct AddDeviceSetup {
    pub cert: DeviceCert,
    pub key_packages: Vec<String>,
}

/// A name for this device, shown on your other devices.
pub fn this_device_name() -> String {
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

impl Core {
    /// Every device on this account, this one first.
    pub fn devices(&self) -> Result<Vec<DeviceInfo>> {
        let now = now_ms();
        self.with(|s| {
            let mut out = vec![DeviceInfo {
                id: s.my_device(),
                name: this_device_name(),
                this_device: true,
                added_at: s.cert.created_at,
                last_seen: Some(now),
                online: true,
            }];
            for d in s.store.my_devices()? {
                out.push(DeviceInfo {
                    online: d.last_seen.is_some_and(|t| now - t < ONLINE_MS),
                    id: d.device,
                    name: d.name,
                    this_device: false,
                    added_at: d.added_at,
                    last_seen: d.last_seen,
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
            names.insert(s.my_device(), this_device_name());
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
            let data = serde_json::to_string(&LinkData { backup, names, creators, removed })?;
            Ok((LinkAccount { words: s.words.phrase().to_string(), devices, data }, chats as u32 + 2))
        })
    }

    /// On the new device: sets up the account from a link, with `device`
    /// as this device's key (the one the link connection used).
    pub fn complete_link(&self, device: &DeviceKey, account: LinkAccount, key_packages: u32) -> Result<AddDeviceSetup> {
        self.ensure_no_account()?;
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
        for d in account.devices.iter().filter(|d| **d != me && !data.removed.contains(d)) {
            let name = data.names.get(d).cloned().unwrap_or_else(|| "Another device".into());
            session.store.put_my_device(d, &name, now)?;
        }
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
            s.store.unmark_device_removed(&cert.device)?;
            s.store.put_my_device(&cert.device, name, now_ms())?;
            s.store.my_device_seen(&cert.device, now_ms())?;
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
            self.tell_own(s, &OwnNote::DeviceRemoved { device: device.to_owned(), at })?;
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
        }
        Ok(())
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
