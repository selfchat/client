//! Requests from people who aren't your friends: a direct chat someone you
//! met in a group started (a friend request), and a group someone who isn't
//! your friend added you to (a group invite).
//!
//! Both are quiet until you answer: no chime, notification or unread count,
//! no files downloaded, and only a few messages kept. A group invite shows
//! nothing of the group but its name and who's in it, and nothing you do
//! there (reading, typing, your profile) reaches anyone until you accept.
//! Declining one leaves the group on this device without telling anyone.

use selfchat_proto::dm::AppMessage;

use crate::own::OwnNote;
use crate::{now_ms, ChatSummary, Core, CoreEvent, Error, Result, Session};

/// Messages kept from someone whose friend request you haven't answered.
/// More are dropped.
pub const MAX_REQUEST_MESSAGES: u32 = 5;
/// Messages kept from a group whose invite you haven't answered.
pub const MAX_INVITE_MESSAGES: u32 = 50;
/// Friend requests and group invites waiting at once. A new one past this
/// declines the oldest.
pub const MAX_PENDING_REQUESTS: usize = 50;

/// Meta key: when privacy settings last changed (ms), to sync them.
const PRIVACY_AT: &str = "privacy_changed_at";

impl Core {
    /// Privacy changed on this device: tell your other devices.
    pub(crate) fn privacy_changed(&self, s: &Session, privacy: &crate::PrivacySettings) -> Result<()> {
        let at = now_ms().max(Self::privacy_at(s)? + 1);
        s.store.set_meta(PRIVACY_AT, &at.to_string())?;
        self.tell_own(s, &OwnNote::Privacy { privacy: privacy.clone(), at })
    }

    fn privacy_at(s: &Session) -> Result<i64> {
        Ok(s.store.meta(PRIVACY_AT)?.and_then(|v| v.parse::<i64>().ok()).unwrap_or(0))
    }

    /// Privacy settings from another of your devices, if they're newer.
    pub(crate) fn apply_privacy(&self, s: &Session, privacy: crate::PrivacySettings, at: i64) -> Result<()> {
        if at <= Self::privacy_at(s)? {
            return Ok(());
        }
        let mut settings = s.store.settings()?;
        settings.privacy = privacy.normalized();
        s.store.put_settings(&settings)?;
        s.store.set_meta(PRIVACY_AT, &at.to_string())
    }

    /// Whether someone who isn't your friend may start a direct chat with
    /// you (a friend request), by your privacy settings: anyone with your
    /// link, friends of friends (their request carries a friend's vouch),
    /// or people in your groups. Notes who you both know.
    pub(crate) fn may_request(s: &Session, identity: &str, first: Option<&selfchat_proto::first_contact::FirstContact>) -> Result<bool> {
        let sw = s.store.settings()?.privacy.requests_now();
        let vouched = if sw.friends_of_friends { Self::vouched_by(s, identity, first)? } else { Vec::new() };
        if !vouched.is_empty() {
            s.store.set_in_common(identity, &vouched)?;
        }
        // Someone you know of only from a group has a contact row; someone
        // from a community is in its members.
        Ok(sw.link
            || !vouched.is_empty()
            || (sw.groups && s.store.contact(identity)?.is_some())
            || Self::requests_from_communities(s, identity)?)
    }

    /// Joins a group you were invited to by someone who isn't your friend.
    /// Its messages show from now on, and the group learns your profile.
    pub fn accept_invite(&self, chat_id: &str) -> Result<ChatSummary> {
        let summary = self.with(|s| {
            if s.store.chat_invite(chat_id)?.is_none() {
                return Err(Error::UnknownChat);
            }
            self.accept_invite_in(s, chat_id)?;
            self.tell_own(s, &OwnNote::Invite { chat: chat_id.to_owned(), accepted: true })?;
            self.summary(s, chat_id)
        })?;
        self.emit(CoreEvent::Chats);
        self.emit(CoreEvent::Messages { chat_id: chat_id.to_owned() });
        self.wake();
        Ok(summary)
    }

    /// Declines a group invite: you leave the group on this device, its
    /// messages are deleted, and nobody is told. With `block`, the person
    /// who invited you is blocked too.
    pub fn decline_invite(&self, chat_id: &str, block: bool) -> Result<()> {
        let inviter = self.with(|s| {
            let Some(inviter) = s.store.chat_invite(chat_id)? else {
                return Err(Error::UnknownChat);
            };
            self.decline_invite_in(s, chat_id)?;
            self.tell_own(s, &OwnNote::Invite { chat: chat_id.to_owned(), accepted: false })?;
            Ok(inviter)
        })?;
        if block {
            self.block(&inviter)?;
        }
        self.emit(CoreEvent::Chats);
        Ok(())
    }

    /// Declines every friend request and group invite waiting.
    pub fn decline_all_requests(&self) -> Result<()> {
        self.with(|s| {
            for (chat, _) in s.store.pending_invites()? {
                self.decline_invite_in(s, &chat)?;
                self.tell_own(s, &OwnNote::Invite { chat, accepted: false })?;
            }
            for (_, them) in self.direct_requests(s)? {
                s.store.set_declined(&them, true, now_ms())?;
            }
            Ok(())
        })?;
        self.emit(CoreEvent::Chats);
        Ok(())
    }

    pub(crate) fn accept_invite_in(&self, s: &Session, chat_id: &str) -> Result<()> {
        s.store.set_chat_invite(chat_id, None)?;
        s.store.set_invite_declined(chat_id, None)?;
        // Now the group may learn who you are.
        let p = s.profile()?;
        let msg = self.profile_for(s, chat_id, &p)?;
        self.send_app(s, chat_id, &msg, None)?;
        self.tell_removals(s, chat_id)
    }

    /// Someone became your friend: their invites are a friend's now, and
    /// join as one would.
    pub(crate) fn accept_invites_from(&self, s: &Session, identity: &str) -> Result<()> {
        for (chat, _) in s.store.pending_invites()? {
            if s.store.chat_invite(&chat)?.as_deref() == Some(identity) {
                self.accept_invite_in(s, &chat)?;
            }
        }
        Ok(())
    }

    pub(crate) fn decline_invite_in(&self, s: &Session, chat_id: &str) -> Result<()> {
        let now = now_ms();
        s.store.set_chat_invite(chat_id, None)?;
        s.store.set_invite_declined(chat_id, Some(now))?;
        s.store.set_chat_left(chat_id, Some(now))?;
        let files = s.store.clear_chat(chat_id, now)?;
        self.remove_blobs(&files);
        Ok(())
    }

    /// A group invite you haven't answered, or one you declined: nothing
    /// from it shows, and nothing of yours goes to it.
    pub(crate) fn invite_open_or_declined(s: &Session, chat_id: &str) -> Result<bool> {
        Ok(s.store.chat_invite(chat_id)?.is_some() || s.store.invite_declined(chat_id)?)
    }

    /// A chat that mustn't get your attention: a friend request or a group
    /// invite you haven't answered, or one you declined.
    pub(crate) fn is_quiet(&self, s: &Session, chat_id: &str) -> Result<bool> {
        match s.store.chat_kind(chat_id)?.as_deref() {
            Some("group") => Self::invite_open_or_declined(s, chat_id),
            Some(_) => Ok(self.is_request(s, chat_id)? || self.declined_in_direct(s, chat_id)?),
            None => Ok(false),
        }
    }

    /// Whether a new message from `author` would go over what's kept from
    /// someone you haven't accepted.
    pub(crate) fn over_request_limit(&self, s: &Session, chat_id: &str, author: &str) -> Result<bool> {
        let me = s.me();
        if author == me {
            return Ok(false);
        }
        match s.store.chat_kind(chat_id)?.as_deref() {
            Some("group") => {
                Ok(s.store.chat_invite(chat_id)?.is_some() && s.store.count_messages(chat_id)? >= MAX_INVITE_MESSAGES)
            }
            Some(_) => Ok(s.store.is_contact_hidden(author)?
                && Self::messages_from(s, author)? != crate::MessagesFrom::Anyone
                && !s.store.has_message_from(chat_id, &me)?
                && s.store.count_messages_from(chat_id, author)? >= MAX_REQUEST_MESSAGES),
            None => Ok(false),
        }
    }

    /// Direct chats that are friend requests: (chat, the person asking).
    fn direct_requests(&self, s: &Session) -> Result<Vec<(String, String)>> {
        let me = s.me();
        let mut out = Vec::new();
        for c in s.store.chats()? {
            if c.kind != "group" && self.is_request(s, &c.id)? {
                if let Some(them) = c.members.into_iter().find(|m| *m != me) {
                    out.push((c.id, them));
                }
            }
        }
        Ok(out)
    }

    /// Declines the oldest friend requests and group invites while more
    /// than [`MAX_PENDING_REQUESTS`] wait.
    pub(crate) fn trim_requests(&self, s: &Session) -> Result<()> {
        enum Waiting {
            Request(String),
            Invite(String),
        }
        let mut waiting: Vec<(i64, Waiting)> = Vec::new();
        for (chat, them) in self.direct_requests(s)? {
            let at = s.store.first_message_from(&chat, &them)?.unwrap_or(0);
            waiting.push((at, Waiting::Request(them)));
        }
        for (chat, at) in s.store.pending_invites()? {
            waiting.push((at, Waiting::Invite(chat)));
        }
        if waiting.len() <= MAX_PENDING_REQUESTS {
            return Ok(());
        }
        waiting.sort_by_key(|(at, _)| *at);
        let extra = waiting.len() - MAX_PENDING_REQUESTS;
        for (_, w) in waiting.into_iter().take(extra) {
            match w {
                Waiting::Request(them) => s.store.set_declined(&them, true, now_ms())?,
                Waiting::Invite(chat) => self.decline_invite_in(s, &chat)?,
            }
        }
        Ok(())
    }

    /// An answer to a group invite from another of your devices.
    pub(crate) fn apply_invite_note(&self, s: &Session, chat_id: &str, accepted: bool) -> Result<()> {
        if s.store.chat_invite(chat_id)?.is_none() {
            return Ok(());
        }
        if accepted {
            // Your other device already told the group who you are.
            s.store.set_chat_invite(chat_id, None)?;
            s.store.set_invite_declined(chat_id, None)
        } else {
            self.decline_invite_in(s, chat_id)
        }
    }

    /// For tests: whether a message would still show as a request's.
    #[doc(hidden)]
    pub fn is_quiet_chat(&self, chat_id: &str) -> Result<bool> {
        self.with(|s| self.is_quiet(s, chat_id))
    }
}

/// Only what keeps a group working gets through from a group you haven't
/// joined yet; everything else waits until you accept.
pub(crate) fn kept_before_accepting(msg: &AppMessage) -> bool {
    matches!(
        msg,
        AppMessage::Text { .. }
            | AppMessage::Edit { .. }
            | AppMessage::Delete { .. }
            | AppMessage::Profile { .. }
            | AppMessage::DeviceRemovals { .. }
            | AppMessage::Chat { .. }
            | AppMessage::Unknown
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::{ContactRow, MessageRow};
    use crate::tests::core;
    use crate::ChatKind;

    /// A stranger from a group writes once: a friend request, sent at `at`.
    fn request_from(s: &Session, n: usize, at: i64) -> String {
        let me = s.me();
        let them = selfchat_proto::identity::RecoveryWords::generate().identity().id().encode();
        s.store
            .put_contact(&ContactRow {
                identity_id: them.clone(),
                name: format!("Stranger {n}"),
                color: "#42d6f5".into(),
                devices: vec![],
                added_at: at,
                avatar: None,
                about: None,
                status: None,
            })
            .unwrap();
        s.store.set_contact_hidden(&them, true).unwrap();
        let chat = crate::direct_chat_id(&me, &them);
        s.store.ensure_chat(&chat, ChatKind::Direct, &[&me, &them], at).unwrap();
        s.store
            .insert_incoming(&MessageRow {
                id: format!("m{n}"),
                chat_id: chat,
                author_id: them.clone(),
                body: "hi".into(),
                sent_at: at,
                status: "delivered".into(),
                ..Default::default()
            })
            .unwrap();
        them
    }

    #[test]
    fn the_oldest_requests_go_first() {
        let dir = tempfile::tempdir().unwrap();
        let (a, _) = core(dir.path());
        a.create_account("Alice", "#c8f542").unwrap();
        let people: Vec<String> = a.with(|s| Ok((0..MAX_PENDING_REQUESTS + 2).map(|n| request_from(s, n, 1000 + n as i64)).collect())).unwrap();
        assert_eq!(a.chats().unwrap().iter().filter(|c| c.request).count(), MAX_PENDING_REQUESTS + 2);
        a.with(|s| a.trim_requests(s)).unwrap();
        let left: Vec<String> = a.chats().unwrap().into_iter().filter(|c| c.request).map(|c| c.members[0].identity_id.clone()).collect();
        assert_eq!(left.len(), MAX_PENDING_REQUESTS);
        assert!(!left.contains(&people[0]) && !left.contains(&people[1]), "the two oldest were declined");
        assert!(left.contains(&people[2]));
    }

    #[test]
    fn decline_all_clears_every_request() {
        let dir = tempfile::tempdir().unwrap();
        let (a, _) = core(dir.path());
        a.create_account("Alice", "#c8f542").unwrap();
        a.with(|s| {
            for n in 0..3 {
                request_from(s, n, 1000 + n as i64);
            }
            Ok(())
        })
        .unwrap();
        assert_eq!(a.chats().unwrap().iter().filter(|c| c.request).count(), 3);
        a.decline_all_requests().unwrap();
        assert!(a.chats().unwrap().iter().all(|c| !c.request));
    }
}
