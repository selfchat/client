//! People who aren't friends yet, blocking, and messages that never went.
//!
//! Someone you meet in a group isn't your friend until you add them: they
//! stay off your friends list, and a direct chat from them shows as a
//! request until you add them back. Blocking drops their messages, typing
//! and status in direct chats, refuses new chats from them, and stops
//! sending them anything.

use selfchat_proto::identity::IdentityId;

use crate::store::ContactRow;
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

    /// Opens a direct chat with someone from a community you share, whom you
    /// may not know any other way: their devices are looked up by their
    /// identity. `name` is the one they go by there, until their own arrives.
    /// With `friend`, they're added as a friend (they get a request);
    /// without, they hear nothing until you write to them.
    pub fn meet_member(&self, identity: &str, name: &str, friend: bool) -> Result<ChatSummary> {
        let summary = self.with(|s| {
            let me = s.me();
            if identity == me {
                return Err(Error::OwnFriendLink);
            }
            if s.store.shared_communities(identity)?.is_empty() {
                return Err(Error::Protocol("You don't share a community with them any more.".into()));
            }
            if s.store.is_blocked(identity)? {
                return Err(Error::Protocol("You blocked them. Unblock them first.".into()));
            }
            if s.store.contact(identity)?.is_none() {
                let id = IdentityId::decode(identity).ok_or_else(|| Error::Protocol("That isn't a selfchat identity.".into()))?;
                let name = crate::clean_name(name);
                s.store.put_contact(&ContactRow {
                    identity_id: identity.to_owned(),
                    name: if name.is_empty() { crate::NEW_FRIEND.into() } else { name },
                    color: crate::color_for(&id),
                    devices: Vec::new(),
                    added_at: now_ms(),
                    avatar: None,
                    about: None,
                    status: None,
                })?;
                s.store.set_contact_hidden(identity, true)?;
            }
            let chat_id = crate::direct_chat_id(&me, identity);
            s.store.set_declined(identity, false, now_ms())?;
            s.store.ensure_chat(&chat_id, ChatKind::Direct, &[&me, identity], now_ms())?;
            self.lookups.lock().unwrap_or_else(|p| p.into_inner()).push(identity.to_owned());
            self.summary(s, &chat_id)
        })?;
        if friend {
            return self.befriend(identity);
        }
        self.emit(CoreEvent::Chats);
        self.wake();
        Ok(summary)
    }

    /// A direct chat you opened with someone who isn't your friend and
    /// haven't written in: nothing is sent to them yet.
    pub(crate) fn not_written_yet(s: &Session, chat_id: &str) -> Result<bool> {
        let me = s.me();
        let Some(them) = s.store.chat_members(chat_id)?.into_iter().find(|m| *m != me) else { return Ok(false) };
        Ok(s.store.is_contact_hidden(&them)? && !s.store.has_message_from(chat_id, &me)?)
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
            s.store.note_not_friends(identity, now_ms())?;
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
        if wrote && Self::messages_from(s, &them)? == crate::MessagesFrom::Anyone {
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

#[cfg(test)]
mod tests {
    use crate::messaging::tests::{pump, Dev};
    use crate::store::StoredCommunity;
    use crate::{MessagesFrom, MessageStatus};

    /// Alice and Bob, in one community, who don't know each other.
    fn in_one_community() -> (Dev, Dev) {
        let (alice, bob) = (Dev::new("Alice"), Dev::new("Bob"));
        for (me, them) in [(&alice, &bob), (&bob, &alice)] {
            me.core
                .with(|s| {
                    let c = StoredCommunity { id: "c1".into(), server: "srv".into(), name: "Hikes".into(), relay: None, last_event: 0 };
                    s.store.add_community(&c, None, 1)?;
                    s.store.set_community_members("c1", &[them.id()])
                })
                .unwrap();
        }
        (alice, bob)
    }

    #[test]
    fn writing_to_someone_from_a_community() {
        let (alice, bob) = in_one_community();
        // Alice only wants messages from friends.
        let mut settings = alice.core.state().unwrap().settings;
        settings.privacy.messages = Some(MessagesFrom::Off);
        alice.core.update_settings(settings).unwrap();

        let chat = alice.core.meet_member(&bob.id(), "Bob", false).unwrap();
        assert_eq!((chat.title.as_str(), chat.request, chat.members[0].friend), ("Bob", false, false));
        // His devices are found by his identity (on the DHT).
        assert_eq!(alice.core.take_lookups(), vec![bob.id()]);
        alice.core.add_contact_devices(&bob.id(), &[bob.device()]).unwrap();
        pump(&[&alice, &bob]);
        assert!(bob.core.chats().unwrap().is_empty(), "opening the chat tells him nothing");

        let sent = alice.core.send_message(&chat.id, "Hi, from Hikes").unwrap();
        assert_eq!(sent.status, MessageStatus::Waiting);
        pump(&[&alice, &bob]);
        let his = &bob.core.chats().unwrap()[0];
        assert!(his.request, "a request, since she isn't his friend");
        assert_eq!(bob.core.messages(&his.id, None, 10).unwrap()[0].body, "Hi, from Hikes");

        // She wrote first, so she gets his answer.
        bob.core.approve_request(&alice.id()).unwrap();
        bob.core.send_message(&his.id, "Hi Alice").unwrap();
        pump(&[&alice, &bob]);
        let bodies = || alice.core.messages(&chat.id, None, 10).unwrap().into_iter().map(|m| m.body).collect::<Vec<_>>();
        assert_eq!(bodies(), ["Hi, from Hikes", "Hi Alice"]);

        // Once she adds and removes him, what she wrote before doesn't count.
        alice.core.befriend(&bob.id()).unwrap();
        std::thread::sleep(std::time::Duration::from_millis(5));
        alice.core.remove_friend(&bob.id()).unwrap();
        bob.core.send_message(&his.id, "Still there?").unwrap();
        pump(&[&alice, &bob]);
        assert_eq!(bodies().len(), 2);
    }

    #[test]
    fn adding_someone_from_a_community() {
        let (alice, bob) = in_one_community();
        let chat = alice.core.meet_member(&bob.id(), "Bob", true).unwrap();
        assert!(chat.members[0].friend);
        alice.core.add_contact_devices(&bob.id(), &[bob.device()]).unwrap();
        pump(&[&alice, &bob]);
        assert!(bob.core.chats().unwrap()[0].request, "he gets a friend request");
        // Writing to a friend keeps them a friend.
        assert!(alice.core.meet_member(&bob.id(), "Bob", false).unwrap().members[0].friend);

        // Only people you share a community with, and nobody you blocked.
        let carol = Dev::new("Carol");
        assert!(alice.core.meet_member(&carol.id(), "Carol", false).is_err());
        assert!(alice.core.meet_member(&alice.id(), "Alice", false).is_err());
        alice.core.block(&bob.id()).unwrap();
        assert!(alice.core.meet_member(&bob.id(), "Bob", false).is_err());
    }
}
