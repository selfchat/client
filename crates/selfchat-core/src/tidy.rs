//! Tidying the chat list: closing a chat (it goes away until something new
//! arrives, and the friend stays) and clearing a chat's history for
//! yourself (the others keep their copies).

use crate::{now_ms, Core, CoreEvent, Error, Result};

impl Core {
    /// Closes a chat (`closed`) or opens it again. Nothing is deleted, and
    /// you stay in a group. It opens again by itself when a new message
    /// comes or you send one.
    pub fn close_chat(&self, chat_id: &str, closed: bool) -> Result<()> {
        self.with(|s| {
            if !s.store.chat_exists(chat_id)? {
                return Err(Error::UnknownChat);
            }
            s.store.set_chat_closed(chat_id, closed.then(now_ms))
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
            s.store.set_chat_muted(chat_id, until)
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
            s.store.clear_chat(chat_id, before.map_or_else(now_ms, |b| b - 1))
        })?;
        self.remove_blobs(&files);
        self.emit(CoreEvent::Messages { chat_id: chat_id.to_owned() });
        self.emit(CoreEvent::Chats);
        Ok(())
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
