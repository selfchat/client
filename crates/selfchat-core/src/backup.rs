//! Encrypted backup files, locked with a key derived from the recovery words.
//! With the words any backup opens; without them nobody can open it.

use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::crypto;
use crate::error::{Error, Result};
use crate::identity::RecoveryWords;
use crate::store::{ChatExtras, ChatRow, ContactRow, MessageRow, PersonState, Store};
use crate::types::{ChatKind, Profile, Settings};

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
    /// Group owners and permissions, and chats you left, closed, muted or cleared.
    #[serde(default)]
    pub chat_extras: Vec<ChatExtras>,
    /// People off your friends list, blocked, or whose request you declined.
    #[serde(default)]
    pub people: Vec<PersonState>,
    /// Messages you deleted for yourself.
    #[serde(default)]
    pub deleted_for_me: Vec<String>,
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
            chat_extras: store.chat_extras()?,
            people: store.people_state()?,
            deleted_for_me: store.deleted_for_me_ids()?,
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
            for m in &self.messages {
                s.put_message(m)?;
            }
            for (chat, message, by, at) in &self.pins {
                s.set_pin(chat, message, by, true, *at)?;
            }
            for (message, identity, emoji, at) in &self.reactions {
                s.set_reaction(message, identity, emoji, true, *at)?;
            }
            for e in &self.chat_extras {
                s.put_chat_extras(e)?;
            }
            for p in &self.people {
                s.put_person_state(p)?;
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
