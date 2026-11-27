//! People who aren't friends yet, blocking, and messages that never went.
//!
//! Someone you meet in a group isn't your friend until you add them: they
//! stay off your friends list, and a direct chat from them shows as a
//! request until you add them back. Blocking drops their messages, typing
//! and status in direct chats, refuses new chats from them, and stops
//! sending them anything.

use crate::{now_ms, ChatKind, ChatSummary, Contact, Core, CoreEvent, Error, Result, Session};

/// A message nobody received within this long is marked as not sent, so
/// you can send it again. Until then it waits: a friend who's offline for a
/// few days isn't a failure, and the outbox keeps trying every device and
/// mailbox of theirs. A device that refuses a message fails it at once.
pub const SEND_TIMEOUT_MS: i64 = 7 * 24 * 60 * 60 * 1000;

impl Core {
    /// Adds someone you know from a group as a friend, and opens a direct
    /// chat with them. They see it as a request until they add you back.
    pub fn befriend(&self, identity: &str) -> Result<ChatSummary> {
        let summary = self.with(|s| {
            let me = s.me();
            if identity == me {
                return Err(Error::OwnFriendLink);
            }
            if s.store.contact(identity)?.is_none() {
                return Err(Error::Protocol("You don't know this person yet. Ask them for their link.".into()));
            }
            let chat_id = crate::direct_chat_id(&me, identity);
            s.store.transaction(|st| {
                st.set_blocked(identity, false, now_ms())?;
                st.set_declined(identity, false, now_ms())?;
                st.set_contact_hidden(identity, false)?;
                st.ensure_chat(&chat_id, ChatKind::Direct, &[&me, identity], now_ms())
            })?;
            self.accept_invites_from(s, identity)?;
            self.lookups.lock().unwrap_or_else(|p| p.into_inner()).push(identity.to_owned());
            self.summary(s, &chat_id)
        })?;
        self.emit(CoreEvent::Chats);
        self.wake();
        Ok(summary)
    }

    /// Blocks someone: they're removed from your friends, and nothing more
    /// comes from them in direct chats, or goes to them. Your chats stay.
    pub fn block(&self, identity: &str) -> Result<()> {
        self.with(|s| {
            if identity == s.me() {
                return Err(Error::Protocol("You can't block yourself.".into()));
            }
            s.store.set_blocked(identity, true, now_ms())?;
            // Their vouch no longer says anything about you.
            s.store.drop_vouch(identity)?;
            s.store.set_contact_hidden(identity, true)
        })?;
        self.emit(CoreEvent::Chats);
        Ok(())
    }

    /// Unblocks someone. They don't become your friend again by themselves.
    pub fn unblock(&self, identity: &str) -> Result<()> {
        self.with(|s| s.store.set_blocked(identity, false, now_ms()))?;
        self.emit(CoreEvent::Chats);
        self.wake();
        Ok(())
    }

    /// Approves a friend request: they become your friend.
    pub fn approve_request(&self, identity: &str) -> Result<ChatSummary> {
        self.befriend(identity)
    }

    /// Declines a friend request: the chat goes away, and they aren't told.
    /// Adding them later brings it back.
    pub fn decline_request(&self, identity: &str) -> Result<()> {
        self.with(|s| s.store.set_declined(identity, true, now_ms()))?;
        self.emit(CoreEvent::Chats);
        Ok(())
    }

    /// A direct chat started by someone who isn't your friend, that you
    /// haven't answered: they added you (by your link or code, or from a
    /// group) or wrote to you. With "messages from anyone" on, someone who
    /// wrote is just a chat, not a request.
    pub(crate) fn is_request(&self, s: &Session, chat_id: &str) -> Result<bool> {
        let me = s.me();
        let Some(them) = s.store.chat_members(chat_id)?.into_iter().find(|m| *m != me) else { return Ok(false) };
        if !s.store.is_contact_hidden(&them)?
            || s.store.is_blocked(&them)?
            || s.store.is_declined(&them)?
            || s.store.has_message_from(chat_id, &me)?
        {
            return Ok(false);
        }
        let wrote = s.store.has_message_from(chat_id, &them)?;
        if wrote && s.store.settings()?.privacy.messages_now() == crate::MessagesFrom::Anyone {
            return Ok(false);
        }
        Ok(wrote || s.store.chat_creator(chat_id)?.as_deref() == Some(them.as_str()))
    }

    /// A direct chat with someone whose request you declined (and who isn't
    /// your friend since).
    pub(crate) fn declined_in_direct(&self, s: &Session, chat_id: &str) -> Result<bool> {
        let me = s.me();
        let Some(them) = s.store.chat_members(chat_id)?.into_iter().find(|m| *m != me) else { return Ok(false) };
        Ok(s.store.is_declined(&them)? && s.store.is_contact_hidden(&them)?)
    }

    /// The people you've blocked.
    pub fn blocked_people(&self) -> Result<Vec<Contact>> {
        self.with(|s| {
            let me = s.identity.id();
            let mut out = Vec::new();
            for id in s.store.blocked()? {
                if let Some(c) = s.store.contact(&id)? {
                    let mut c = crate::to_contact(&me, c);
                    c.blocked = true;
                    c.ignored = s.store.is_ignored(&c.identity_id)?;
        c.banner = s.store.banner(&c.identity_id)?;
        c.name_color = s.store.name_color(&c.identity_id)?;
                    out.push(c);
                }
            }
            Ok(out)
        })
    }

    /// Sends a message that wasn't sent again. It moves to the end of the chat.
    pub fn resend(&self, message_id: &str) -> Result<()> {
        self.with(|s| {
            let row = s.store.message(message_id)?.ok_or(Error::UnknownChat)?;
            if row.author_id != s.me() {
                return Err(Error::Protocol("Only your own messages can be sent again.".into()));
            }
            self.require_unblocked(s, &row.chat_id)?;
            s.store.reset_for_resend(message_id, now_ms())?;
            self.flush_unqueued(s, &row.chat_id)?;
            self.emit(CoreEvent::Messages { chat_id: row.chat_id });
            Ok(())
        })?;
        self.emit(CoreEvent::Chats);
        self.wake();
        Ok(())
    }

    /// Marks messages nobody has received for [`SEND_TIMEOUT_MS`] as not
    /// sent, and stops trying them.
    pub fn expire_unsent(&self) {
        self.expire_unsent_at(now_ms());
    }

    #[doc(hidden)]
    pub fn expire_unsent_at(&self, now: i64) {
        let chats = self.with(|s| s.store.expire_unsent(&s.me(), now - SEND_TIMEOUT_MS)).unwrap_or_default();
        if !chats.is_empty() {
            for chat_id in chats {
                self.emit(CoreEvent::Messages { chat_id });
            }
            self.emit(CoreEvent::Chats);
        }
    }

    pub(crate) fn is_blocked(s: &Session, identity: &str) -> bool {
        s.store.is_blocked(identity).unwrap_or(false)
    }

    /// Fails when the chat is a direct chat with someone you blocked.
    pub(crate) fn require_unblocked(&self, s: &Session, chat_id: &str) -> Result<()> {
        if let Some(them) = self.blocked_in_direct(s, chat_id)? {
            let name = s.store.contact(&them)?.map(|c| c.name).unwrap_or_else(|| "them".into());
            return Err(Error::Protocol(format!("You blocked {name}. Unblock them to send messages.")));
        }
        Ok(())
    }

    /// The blocked person in a direct chat, if there is one.
    pub(crate) fn blocked_in_direct(&self, s: &Session, chat_id: &str) -> Result<Option<String>> {
        if !s.store.chats()?.iter().any(|c| c.id == chat_id && c.kind != "group") {
            return Ok(None);
        }
        let me = s.me();
        Ok(s.store.chat_members(chat_id)?.into_iter().find(|m| *m != me && Self::is_blocked(s, m)))
    }

    /// Fills in whether a contact is your friend, blocked or ignored. The
    /// pictures of people who aren't friends stay hidden when you chose so.
    pub(crate) fn with_flags(s: &Session, mut c: Contact) -> Result<Contact> {
        c.friend = !s.store.is_contact_hidden(&c.identity_id)?;
        c.blocked = s.store.is_blocked(&c.identity_id)?;
        c.ignored = s.store.is_ignored(&c.identity_id)?;
        c.banner = s.store.banner(&c.identity_id)?;
        c.name_color = s.store.name_color(&c.identity_id)?;
        c.key_changed_at = s.store.key_changed_at(&c.identity_id)?;
        c.other_key_change_at = s.store.other_key_change_at(&c.identity_id)?;
        c.friends_in_common = s.store.in_common(&c.identity_id)?;
        if !c.friend && !s.store.settings()?.privacy.pictures_from_anyone {
            c.avatar = None;
            // A banner picture is a picture too; colours and gradients stay.
            if c.banner.as_deref().is_some_and(|b| b.starts_with("data:")) {
                c.banner = None;
            }
        }
        Ok(c)
    }

    /// Ignores someone: quieter than blocking. Their messages still arrive
    /// but fold away and never notify; they aren't told.
    pub fn ignore(&self, identity: &str, on: bool) -> Result<()> {
        self.with(|s| {
            if identity == s.me() {
                return Err(Error::Protocol("You can't ignore yourself.".into()));
            }
            s.store.set_ignored(identity, on, now_ms())
        })?;
        self.emit(CoreEvent::Chats);
        Ok(())
    }

    /// The people you've ignored.
    pub fn ignored_people(&self) -> Result<Vec<Contact>> {
        self.with(|s| {
            let me = s.identity.id();
            let mut out = Vec::new();
            for id in s.store.ignored()? {
                if let Some(c) = s.store.contact(&id)? {
                    out.push(Self::with_flags(s, crate::to_contact(&me, c))?);
                }
            }
            Ok(out)
        })
    }
}
