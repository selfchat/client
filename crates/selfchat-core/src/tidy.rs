//! Tidying up: closing a chat (it goes away until something new arrives,
//! and the friend stays), muting it, clearing its history for yourself (the
//! others keep their copies), and deleting messages for you or everyone.
//! What's only for you reaches your other devices as an own-device note.

use selfchat_proto::dm::AppMessage;

use crate::own::OwnNote;
use crate::{now_ms, Core, CoreEvent, Error, Message, Result, Session};

/// A sound's name: short letters and digits.
pub(crate) fn valid_sound(name: &str) -> bool {
    !name.is_empty() && name.len() <= 32 && name.chars().all(|c| c.is_ascii_alphanumeric())
}

impl Core {
    /// Closes a chat (`closed`) or opens it again. Nothing is deleted, and
    /// you stay in a group. It opens again by itself when a new message
    /// comes or you send one.
    pub fn close_chat(&self, chat_id: &str, closed: bool) -> Result<()> {
        self.with(|s| {
            if !s.store.chat_exists(chat_id)? {
                return Err(Error::UnknownChat);
            }
            s.store.set_chat_closed(chat_id, closed.then(now_ms))?;
            self.tell_own(s, &OwnNote::Close { chat: chat_id.to_owned(), closed })
        })?;
        self.emit(CoreEvent::Chats);
        Ok(())
    }

    /// Mutes a chat until `until` (ms; [`crate::types::MUTED_FOREVER`] for
    /// until you unmute it), or unmutes it (`None`). Muted chats don't
    /// notify or chime, except when you're @-mentioned.
    pub fn mute_chat(&self, chat_id: &str, until: Option<i64>) -> Result<()> {
        self.with(|s| {
            if !s.store.chat_exists(chat_id)? {
                return Err(Error::UnknownChat);
            }
            s.store.set_chat_muted(chat_id, until)?;
            self.tell_own(s, &OwnNote::Mute { chat: chat_id.to_owned(), until })
        })?;
        self.emit(CoreEvent::Chats);
        Ok(())
    }

    /// Gives a chat its own notification sound (the name of one of the
    /// app's sounds), or the default (`None`). Follows you to your other
    /// devices.
    pub fn set_chat_sound(&self, chat_id: &str, sound: Option<&str>) -> Result<()> {
        let sound = sound.filter(|n| !n.is_empty());
        if sound.is_some_and(|n| !valid_sound(n)) {
            return Err(Error::Protocol("That isn't one of selfchat's sounds.".into()));
        }
        self.with(|s| {
            if !s.store.chat_exists(chat_id)? {
                return Err(Error::UnknownChat);
            }
            s.store.set_chat_sound(chat_id, sound)?;
            self.tell_own(s, &OwnNote::Sound { chat: chat_id.to_owned(), sound: sound.map(str::to_owned) })
        })?;
        self.emit(CoreEvent::Chats);
        Ok(())
    }

    /// Deletes every message in a chat from this device, with its files,
    /// pins and reactions, or only those sent before `before` (ms). The chat
    /// stays, and the others keep their copies.
    pub fn clear_chat(&self, chat_id: &str, before: Option<i64>) -> Result<()> {
        let files = self.with(|s| {
            if !s.store.chat_exists(chat_id)? {
                return Err(Error::UnknownChat);
            }
            let up_to = before.map_or_else(now_ms, |b| b - 1);
            let files = s.store.clear_chat(chat_id, up_to)?;
            self.tell_own(s, &OwnNote::Clear { chat: chat_id.to_owned(), up_to })?;
            Ok(files)
        })?;
        self.remove_blobs(&files);
        self.emit(CoreEvent::Messages { chat_id: chat_id.to_owned() });
        self.emit(CoreEvent::Chats);
        Ok(())
    }
}

impl Core {
    /// Deletes a message. For you: from this device and your other devices.
    /// For everyone: your own messages, or anyone's in a group with an owner
    /// when you may edit it; the others see "This message was deleted".
    pub fn delete_message(&self, message_id: &str, for_everyone: bool) -> Result<()> {
        let chat_id = self.with(|s| {
            let row = s.store.message(message_id)?.ok_or(Error::UnknownChat)?;
            if for_everyone {
                if !Self::may_delete(s, &row.chat_id, &row.author_id, &s.me())? {
                    return Err(Error::Protocol("You can only delete your own messages for everyone.".into()));
                }
                if !row.deleted {
                    let files = s.store.delete_for_everyone(message_id)?;
                    self.remove_blobs(&s.store.unused_files(files)?);
                    self.send_app(s, &row.chat_id, &AppMessage::Delete { id: message_id.to_owned() }, None)?;
                }
            } else {
                let files = s.store.delete_for_me(message_id)?;
                self.remove_blobs(&s.store.unused_files(files)?);
                self.tell_own(s, &OwnNote::DeleteForMe { ids: vec![message_id.to_owned()] })?;
            }
            Ok(row.chat_id)
        })?;
        self.emit(CoreEvent::Messages { chat_id });
        self.emit(CoreEvent::Chats);
        self.wake();
        Ok(())
    }

    /// Whether `who` may delete `author`'s message in this chat for everyone.
    pub(crate) fn may_delete(s: &Session, chat_id: &str, author: &str, who: &str) -> Result<bool> {
        if author == who {
            return Ok(true);
        }
        let group = s.store.chats()?.iter().any(|c| c.id == chat_id && c.kind == "group");
        let owned = group && s.store.chat_creator(chat_id)?.is_some();
        Ok(owned && crate::groups::rights(s, chat_id, who)?.edit_group)
    }

    /// Someone deleted a message for everyone. Ignored unless they may.
    pub(crate) fn apply_delete(&self, s: &Session, chat_id: &str, who: &str, id: &str) -> Result<bool> {
        let Some(row) = s.store.message(id)? else { return Ok(false) };
        if row.chat_id != chat_id || row.deleted || !Self::may_delete(s, chat_id, &row.author_id, who)? {
            return Ok(false);
        }
        let files = s.store.delete_for_everyone(id)?;
        self.remove_blobs(&s.store.unused_files(files)?);
        Ok(true)
    }
}

impl Core {
    /// Finds messages on this device: every word of `query` must appear (as
    /// the start of a word) in the text or a file's name. Newest first, at
    /// most `limit`. Optionally only in one chat, from one person, or with files.
    pub fn search_messages(&self, query: &str, chat_id: Option<&str>, from: Option<&str>, files_only: bool, limit: u32) -> Result<Vec<Message>> {
        self.with(|s| {
            let mut rows = s.store.search(query, chat_id, from, files_only, limit.clamp(1, 200))?;
            // Groups you haven't joined don't show, even in search.
            let mut hidden = std::collections::HashMap::new();
            let mut keep = Vec::with_capacity(rows.len());
            for row in rows.drain(..) {
                let skip = match hidden.get(&row.chat_id) {
                    Some(h) => *h,
                    None => {
                        let h = Self::invite_open_or_declined(s, &row.chat_id)?;
                        hidden.insert(row.chat_id.clone(), h);
                        h
                    }
                };
                if !skip {
                    keep.push(row);
                }
            }
            self.enrich(s, keep)
        })
    }
}

#[cfg(test)]
mod tests {
    use crate::tests::core;

    #[test]
    fn a_closed_chat_comes_back_with_a_new_message() {
        let (dir, dir2) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let (a, _) = core(dir.path());
        let (b, _) = core(dir2.path());
        a.create_account("Alice", "#c8f542").unwrap();
        b.create_account("Bob", "#42d6f5").unwrap();
        let chat = a.add_friend(&b.friend_link().unwrap().full).unwrap();
        a.send_message(&chat.id, "hi").unwrap();
        let closed = || a.chats().unwrap().iter().find(|c| c.id == chat.id).unwrap().closed;
        a.close_chat(&chat.id, true).unwrap();
        assert!(closed());
        // Alice's friend stays.
        assert_eq!(a.contacts().unwrap().len(), 1);
        std::thread::sleep(std::time::Duration::from_millis(5));
        a.send_message(&chat.id, "back again").unwrap();
        assert!(!closed());
    }

    #[test]
    fn deleting_for_me_and_for_everyone() {
        let (dir, dir2) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let (a, _) = core(dir.path());
        let (b, _) = core(dir2.path());
        a.create_account("Alice", "#c8f542").unwrap();
        b.create_account("Bob", "#42d6f5").unwrap();
        let chat = a.add_friend(&b.friend_link().unwrap().full).unwrap();
        let gone = a.send_message(&chat.id, "oops").unwrap();
        let kept = a.send_message(&chat.id, "fine").unwrap();
        a.delete_message(&gone.id, false).unwrap();
        let left = a.messages(&chat.id, None, 10).unwrap();
        assert_eq!(left.iter().map(|m| m.id.as_str()).collect::<Vec<_>>(), vec![kept.id.as_str()]);
        a.delete_message(&kept.id, true).unwrap();
        let left = a.messages(&chat.id, None, 10).unwrap();
        assert!(left[0].deleted);
        assert_eq!(left[0].body, "");
    }

    #[test]
    fn muting_lasts_until_its_time() {
        let (dir, dir2) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let (a, _) = core(dir.path());
        let (b, _) = core(dir2.path());
        a.create_account("Alice", "#c8f542").unwrap();
        b.create_account("Bob", "#42d6f5").unwrap();
        let chat = a.add_friend(&b.friend_link().unwrap().full).unwrap();
        let muted = || a.chats().unwrap().iter().find(|c| c.id == chat.id).unwrap().muted_until;
        a.mute_chat(&chat.id, Some(crate::types::MUTED_FOREVER)).unwrap();
        assert_eq!(muted(), Some(crate::types::MUTED_FOREVER));
        // A mute that has run out counts as unmuted.
        a.mute_chat(&chat.id, Some(crate::now_ms() - 1)).unwrap();
        assert_eq!(muted(), None);
    }

    #[test]
    fn clearing_a_chat_deletes_its_messages_and_keeps_them_gone() {
        let (dir, dir2) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let (a, _) = core(dir.path());
        let (b, _) = core(dir2.path());
        a.create_account("Alice", "#c8f542").unwrap();
        b.create_account("Bob", "#42d6f5").unwrap();
        let chat = a.add_friend(&b.friend_link().unwrap().full).unwrap();
        let old = a.send_message(&chat.id, "old").unwrap();
        a.pin(&old.id, true).unwrap();
        std::thread::sleep(std::time::Duration::from_millis(5));
        let newer = a.send_message(&chat.id, "newer").unwrap();
        // Only messages before the newer one.
        a.clear_chat(&chat.id, Some(newer.sent_at)).unwrap();
        let left = a.messages(&chat.id, None, 10).unwrap();
        assert_eq!(left.iter().map(|m| m.body.as_str()).collect::<Vec<_>>(), vec!["newer"]);
        assert!(a.pinned(&chat.id).unwrap().is_empty());
        // Everything; the chat stays, empty.
        a.clear_chat(&chat.id, None).unwrap();
        assert!(a.messages(&chat.id, None, 10).unwrap().is_empty());
        assert!(a.chats().unwrap().iter().any(|c| c.id == chat.id));
    }
}
