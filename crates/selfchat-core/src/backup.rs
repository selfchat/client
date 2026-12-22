//! Encrypted backup files, locked with a key derived from the recovery words.
//! With the words any backup opens; without them nobody can open it.

use std::path::Path;

use base64::Engine as _;
use serde::{Deserialize, Serialize};

use crate::crypto;
use crate::error::{Error, Result};
use crate::identity::RecoveryWords;
use crate::store::{ChatExtras, ChatRow, ContactRow, MessageRow, PersonState, ReceiptCopy, Store, WallpaperRow};
use crate::types::{ChatKind, GifInfo, Profile, Settings};

const MAGIC: &[u8] = b"SELFCHAT-BACKUP\x01";

#[derive(Serialize, Deserialize)]
pub(crate) struct BackupData {
    pub profile: Profile,
    pub settings: Settings,
    pub contacts: Vec<ContactRow>,
    pub chats: Vec<ChatRow>,
    pub messages: Vec<MessageRow>,
    /// Pinned messages: (chat, message, pinned by, when).
    #[serde(default)]
    pub pins: Vec<(String, String, String, i64)>,
    /// Reactions: (message, identity, emoji, when).
    #[serde(default)]
    pub reactions: Vec<(String, String, String, i64)>,
    /// When your messages were delivered to each person and read.
    #[serde(default)]
    pub receipts: Vec<ReceiptCopy>,
    /// Group owners and permissions, and chats you left, closed, muted or cleared.
    #[serde(default)]
    pub chat_extras: Vec<ChatExtras>,
    /// People off your friends list, blocked, or whose request you declined.
    #[serde(default)]
    pub people: Vec<PersonState>,
    /// Messages you deleted for yourself.
    #[serde(default)]
    pub deleted_for_me: Vec<String>,
    /// Your mailboxes, so a new device starts with them.
    #[serde(default)]
    pub mailboxes: Vec<MailboxCopy>,
    /// Mailboxes you removed, and when, so they stay removed.
    #[serde(default)]
    pub removed_mailboxes: Vec<(String, i64)>,
    /// Devices people took off their accounts, yours included: (identity,
    /// device, when).
    #[serde(default)]
    pub device_removals: Vec<(String, String, i64)>,
    /// Friend recovery: which friends hold a share of yours (JSON).
    #[serde(default)]
    pub friend_recovery: Option<String>,
    /// Shares of friends' recovery words you keep: (account, share JSON, when).
    #[serde(default)]
    pub held_shares: Vec<(String, String, i64)>,
    /// People who replaced their recovery words: (old key, new key, when).
    #[serde(default)]
    pub retired_keys: Vec<(String, String, i64)>,
    /// Backup storage you set up, without keys (see `backup_storage`).
    #[serde(default)]
    pub backup_storage: Vec<serde_json::Value>,
    /// Backup storage you removed, and when, so it stays removed.
    #[serde(default)]
    pub removed_backup_storage: Vec<(String, i64)>,
    /// Your favourite GIFs, whole, so a restore has them even with none of
    /// your other devices online.
    #[serde(default)]
    pub gif_favorites: Vec<GifFavoriteCopy>,
    /// Wallpapers, and when each was set or taken away.
    #[serde(default)]
    pub wallpapers: Vec<WallpaperRow>,
    /// The communities you're in, so a new device or a restore is in them
    /// too.
    #[serde(default)]
    pub communities: Vec<CommunityCopy>,
    /// When it was made (ms), sealed in with the rest, so a mailbox server
    /// can't pass an older backup off as the latest. 0 for backups made
    /// before this was kept.
    #[serde(default)]
    pub made_at: i64,
}

/// A favourite GIF in a backup: the GIF itself in base64, and when you
/// starred it, for the order they show in.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct GifFavoriteCopy {
    pub gif: GifInfo,
    pub data: String,
    pub added_at: i64,
}

/// A community you're in, in a backup, a new device's link or a note to
/// your other devices: where it is, and its own key if you made it.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CommunityCopy {
    pub id: String,
    pub server: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub relay: Option<String>,
    /// Addresses its server was last reached at directly.
    #[serde(default)]
    pub ips: Vec<String>,
    /// The community's secret key in base64, for one you made.
    #[serde(default)]
    pub secret: Option<String>,
    /// The last event seen from its server, so old ones aren't news.
    #[serde(default)]
    pub last_event: i64,
}

impl CommunityCopy {
    /// One community as kept in `store`, with where its server was last
    /// reached: the relay saved when joining may be missing or out of date.
    pub fn of(store: &Store, c: crate::store::StoredCommunity) -> Result<Self> {
        let secret = store.community_secret(&c.id)?.map(|k| base64::engine::general_purpose::STANDARD.encode(k));
        let (relay, ips) = store.device_addr(&c.server)?.unwrap_or_default();
        Ok(Self { id: c.id, server: c.server, name: c.name, relay: relay.or(c.relay), ips, secret, last_event: c.last_event })
    }

    /// Keeps it in `store`. One that doesn't read is left out.
    pub fn keep(&self, store: &Store, now: i64) -> Result<()> {
        let valid = |v: &str| !v.is_empty() && v.len() <= 128;
        if !valid(&self.id) || !valid(&self.server) || crate::net::endpoint_id(&self.server).is_err() {
            return Ok(());
        }
        let secret = match &self.secret {
            Some(k) => match base64::engine::general_purpose::STANDARD.decode(k) {
                Ok(k) if k.len() == 32 => Some(k),
                _ => None,
            },
            None => None,
        };
        let stored = crate::store::StoredCommunity {
            id: self.id.clone(),
            server: self.server.clone(),
            name: self.name.chars().take(100).collect(),
            relay: self.relay.clone().filter(|r| r.len() <= 512),
            last_event: self.last_event.max(0),
        };
        // Reached from here before: that's kept.
        if store.device_addr(&self.server)?.is_none() {
            keep_server_addr(store, &self.server, self.relay.as_deref(), &self.ips, now)?;
        }
        store.add_community(&stored, secret.as_deref(), now)
    }
}

/// Keeps where another of your devices reached a community server. What
/// doesn't read as an address is left out.
pub(crate) fn keep_server_addr(store: &Store, server: &str, relay: Option<&str>, ips: &[String], now: i64) -> Result<()> {
    let relay = relay.filter(|r| r.len() <= 512 && r.parse::<iroh::RelayUrl>().is_ok());
    let ips: Vec<String> = ips.iter().take(8).filter_map(|a| a.parse::<std::net::SocketAddr>().ok()).map(|a| a.to_string()).collect();
    if relay.is_some() || !ips.is_empty() {
        store.put_device_addr(server, relay, &ips, now)?;
    }
    Ok(())
}

/// One of your mailboxes, in a backup or a new device's link.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct MailboxCopy {
    pub id: String,
    pub relay: Option<String>,
    pub added_at: i64,
    pub added_by: Option<String>,
    pub builtin_device: Option<String>,
    pub name: Option<String>,
}

impl BackupData {
    pub fn collect(store: &Store) -> Result<Self> {
        Ok(Self {
            profile: store.profile()?.ok_or(Error::NoAccount)?,
            settings: store.settings()?,
            contacts: store.contacts()?,
            chats: store.chats()?,
            messages: store.all_messages()?,
            pins: store.all_pins()?,
            reactions: store.all_reactions()?,
            receipts: store.all_receipts()?,
            chat_extras: store.chat_extras()?,
            people: store.people_state()?,
            deleted_for_me: store.deleted_for_me_ids()?,
            mailboxes: store
                .nodes()?
                .into_iter()
                .map(|n| MailboxCopy {
                    id: n.id,
                    relay: n.relay,
                    added_at: n.added_at,
                    added_by: n.added_by,
                    builtin_device: n.builtin_device,
                    name: n.name,
                })
                .collect(),
            removed_mailboxes: store.removed_nodes()?,
            device_removals: store.all_device_removals()?,
            friend_recovery: store.meta("friend_recovery")?,
            held_shares: store.held_shares()?,
            retired_keys: store.retired_keys()?,
            backup_storage: crate::backup_storage::raw_records(store)?,
            removed_backup_storage: crate::backup_storage::removed_records(store)?,
            gif_favorites: store
                .all_gif_favorites()?
                .into_iter()
                .map(|(gif, data, added_at)| GifFavoriteCopy { gif, data: base64::engine::general_purpose::STANDARD.encode(data), added_at })
                .collect(),
            wallpapers: store.wallpapers()?,
            communities: store.communities()?.into_iter().map(|c| CommunityCopy::of(store, c)).collect::<Result<_>>()?,
            made_at: crate::now_ms(),
        })
    }

    pub fn apply(self, store: &Store) -> Result<()> {
        store.transaction(|s| {
            s.put_profile(&self.profile)?;
            s.put_settings(&self.settings)?;
            for c in &self.contacts {
                s.put_contact(c)?;
            }
            for c in &self.chats {
                let kind = if c.kind == "group" { ChatKind::Group } else { ChatKind::Direct };
                let members: Vec<&str> = c.members.iter().map(String::as_str).collect();
                s.ensure_chat(&c.id, kind, &members, c.created_at)?;
                s.mark_read(&c.id, c.read_up_to)?;
            }
            for id in &self.deleted_for_me {
                s.put_deleted_for_me(id)?;
            }
            for (id, at) in &self.removed_mailboxes {
                s.mark_node_removed(id, *at)?;
            }
            for (identity, device, at) in &self.device_removals {
                s.put_device_removal(identity, device, *at)?;
                if *identity == self.profile.identity_id {
                    s.mark_device_removed(device, *at)?;
                }
            }
            for m in &self.mailboxes {
                s.put_node(&m.id, m.relay.as_deref(), m.added_at, m.added_by.as_deref(), m.builtin_device.as_deref())?;
                if m.name.is_some() {
                    s.set_node_info(&m.id, m.name.as_deref(), None)?;
                }
            }
            for m in &self.messages {
                s.put_message(m)?;
            }
            for (chat, message, by, at) in &self.pins {
                s.set_pin(chat, message, by, true, *at)?;
            }
            for (message, identity, emoji, at) in &self.reactions {
                s.set_reaction(message, identity, emoji, true, *at)?;
            }
            for r in &self.receipts {
                s.merge_receipt(&self.profile.identity_id, r)?;
            }
            for e in &self.chat_extras {
                s.put_chat_extras(e)?;
            }
            for p in &self.people {
                s.put_person_state(p)?;
            }
            if let Some(fr) = &self.friend_recovery {
                s.set_meta("friend_recovery", fr)?;
            }
            for (account, share, at) in &self.held_shares {
                s.put_held_share(account, share, *at)?;
            }
            for (old, new, at) in &self.retired_keys {
                s.retire_key(old, new, *at)?;
            }
            for (id, at) in &self.removed_backup_storage {
                crate::backup_storage::merge_removed(s, id, *at)?;
            }
            for storage in &self.backup_storage {
                crate::backup_storage::merge_record(s, storage)?;
            }
            for w in &self.wallpapers {
                s.put_wallpaper(&w.place, w.wallpaper.as_ref(), w.changed_at)?;
            }
            let now = crate::now_ms();
            for c in &self.communities {
                c.keep(s, now)?;
            }
            for f in &self.gif_favorites {
                // One that doesn't read is left out, not the whole restore.
                let Ok(data) = base64::engine::general_purpose::STANDARD.decode(&f.data) else { continue };
                if !crate::gif_key::favorite_fits(&f.gif, &data) || s.gif_favorite_count()? as usize >= crate::gif_key::MAX_FAVORITES {
                    continue;
                }
                let gif = GifInfo { title: f.gif.title.chars().take(100).collect(), ..f.gif.clone() };
                s.add_gif_favorite(&gif, &data, f.added_at)?;
            }
            Ok(())
        })
    }
}

/// A backup as bytes: the same as a backup file.
pub(crate) fn seal(words: &RecoveryWords, data: &BackupData) -> Result<Vec<u8>> {
    let json = zeroize::Zeroizing::new(serde_json::to_vec(data)?);
    let sealed = crypto::seal(&words.backup_key(), &json, MAGIC)?;
    let mut out = Vec::with_capacity(MAGIC.len() + sealed.len());
    out.extend_from_slice(MAGIC);
    out.extend_from_slice(&sealed);
    Ok(out)
}

/// When a sealed backup was made (0 if it doesn't say), or None if these
/// words don't open it.
pub(crate) fn made_at(raw: &[u8], words: &RecoveryWords) -> Option<i64> {
    open(raw, words).ok().map(|d| d.made_at)
}

/// Opens backup bytes with the recovery words.
pub(crate) fn open(raw: &[u8], words: &RecoveryWords) -> Result<BackupData> {
    let body = raw.strip_prefix(MAGIC).ok_or(Error::NotABackup)?;
    let json = crypto::open(&words.backup_key(), body, MAGIC).map_err(|_| Error::BackupLocked)?;
    let json = zeroize::Zeroizing::new(json);
    Ok(serde_json::from_slice(&json)?)
}

pub(crate) fn write(path: &Path, words: &RecoveryWords, data: &BackupData) -> Result<()> {
    let out = seal(words, data)?;
    // Write next to the target, then rename, so a crash never leaves half a file.
    let tmp = path.with_extension("partial");
    std::fs::write(&tmp, out)?;
    std::fs::rename(&tmp, path)?;
    Ok(())
}

pub(crate) fn read(path: &Path, words: &RecoveryWords) -> Result<BackupData> {
    open(&std::fs::read(path)?, words)
}
