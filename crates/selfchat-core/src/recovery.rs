//! Friend recovery: friends you trust keep pieces of your recovery words,
//! and enough of them together can help you get back in
//! (selfchat-proto's `recovery`).
//!
//! - **Your side:** you pick friends and how many are needed. Each gets one
//!   share in your direct chat with them (`AppMessage::RecoveryShare`).
//!   Your other devices are in those chats too, so they see who holds one.
//!   Picking again makes a new set, and friends left out are asked to
//!   delete theirs (`AppMessage::RecoveryDrop`).
//! - **Their side:** a friend keeps your newest share, never shows it as a
//!   message, and keeps it in their backups. When you ask for help, they
//!   open your help link, pick your account, compare the code with you,
//!   and send their share to your new device ([`crate::net::help`]).

use selfchat_proto::dm::AppMessage;
use selfchat_proto::recovery::{self, HelpAnswer, HelpRequest, Share};
use serde::{Deserialize, Serialize};

use crate::{now_ms, Core, CoreEvent, Error, Result, Session};

/// Where your own split is kept: the set, how many are needed, who has one.
const META: &str = "friend_recovery";

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RecoveryState {
    pub set: String,
    pub threshold: u8,
    pub count: u8,
    /// Friends (identities) who hold a share of this set.
    pub friends: Vec<String>,
    pub at: i64,
}

/// Friend recovery, for Settings › Recovery words.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct FriendRecovery {
    /// Friends hold shares of your recovery words.
    pub on: bool,
    /// How many of them are needed to help you back in.
    pub needed: u8,
    /// The friends who hold one.
    pub friends: Vec<RecoveryFriend>,
    /// When you last chose them (ms).
    pub chosen_at: Option<i64>,
}

/// A friend in friend recovery: one who holds a share of yours, or one
/// whose share you hold.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct RecoveryFriend {
    pub identity_id: String,
    pub name: String,
    pub color: String,
    pub avatar: Option<String>,
}

/// What opening a friend's help link shows.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct HelpCheck {
    /// The code to compare with your friend: their new device shows it too.
    pub code: String,
    /// Friends whose share you hold: the request is from one of them.
    pub people: Vec<RecoveryFriend>,
}

impl Core {
    pub(crate) fn recovery_state(s: &Session) -> Result<Option<RecoveryState>> {
        Ok(s.store.meta(META)?.and_then(|json| serde_json::from_str::<RecoveryState>(&json).ok()).filter(|st| !st.friends.is_empty()))
    }

    pub(crate) fn put_recovery_state(s: &Session, state: Option<&RecoveryState>) -> Result<()> {
        match state.filter(|st| !st.friends.is_empty()) {
            Some(st) => s.store.set_meta(META, &serde_json::to_string(st)?),
            None => s.store.delete_meta(META),
        }
    }

    fn recovery_friend(s: &Session, identity: &str) -> Result<RecoveryFriend> {
        let c = s.store.contact(identity)?;
        Ok(RecoveryFriend {
            identity_id: identity.to_owned(),
            name: c.as_ref().map(|c| c.name.clone()).unwrap_or_else(|| crate::NEW_FRIEND.into()),
            color: c.as_ref().map(|c| c.color.clone()).unwrap_or_else(|| crate::AVATAR_COLORS[7].into()),
            avatar: c.and_then(|c| c.avatar),
        })
    }

    /// Who holds a share of your recovery words.
    pub fn friend_recovery(&self) -> Result<FriendRecovery> {
        self.with(|s| {
            Ok(match Self::recovery_state(s)? {
                Some(st) => FriendRecovery {
                    on: true,
                    needed: st.threshold,
                    friends: st.friends.iter().map(|f| Self::recovery_friend(s, f)).collect::<Result<_>>()?,
                    chosen_at: Some(st.at),
                },
                None => FriendRecovery { on: false, needed: 0, friends: Vec::new(), chosen_at: None },
            })
        })
    }

    /// Gives each of `friends` a share of your recovery words, any `needed`
    /// of which can help you back in. Friends who held one before and
    /// aren't chosen now are asked to delete theirs.
    pub fn set_friend_recovery(&self, friends: &[String], needed: u8) -> Result<FriendRecovery> {
        let mut chosen: Vec<String> = Vec::new();
        for f in friends {
            if !chosen.contains(f) {
                chosen.push(f.clone());
            }
        }
        let count = u8::try_from(chosen.len()).unwrap_or(u8::MAX);
        if needed < recovery::MIN_THRESHOLD || count < needed || count > recovery::MAX_FRIENDS {
            return Err(Error::Protocol(format!(
                "Choose up to {} friends, and need at least {} of them.",
                recovery::MAX_FRIENDS,
                recovery::MIN_THRESHOLD
            )));
        }
        self.with(|s| {
            // Every share goes in a direct chat that's ready, or none do.
            let mut chats = Vec::new();
            for f in &chosen {
                let name = s.store.contact(f)?.map(|c| c.name).unwrap_or_else(|| crate::NEW_FRIEND.into());
                if s.store.contact(f)?.is_none() || s.store.is_contact_hidden(f)? || Self::is_blocked(s, f) {
                    return Err(Error::Protocol(format!("{name} isn't on your friends list.")));
                }
                match self.direct_chat_with(s, f)?.filter(|c| s.store.active_group(c).ok().flatten().is_some()) {
                    Some(chat) => chats.push(chat),
                    None => return Err(Error::Protocol(format!("Your chat with {name} isn't ready yet. Try again once you've talked."))),
                }
            }
            let old = Self::recovery_state(s)?;
            let shares = recovery::split(&s.words, needed, count)?;
            let set = shares[0].set.clone();
            for (chat, share) in chats.iter().zip(shares) {
                self.send_app(s, chat, &AppMessage::RecoveryShare { share }, None)?;
            }
            if let Some(old) = &old {
                self.drop_shares(s, old, |f| !chosen.contains(&f.to_owned()))?;
            }
            Self::put_recovery_state(s, Some(&RecoveryState { set, threshold: needed, count, friends: chosen, at: now_ms() }))
        })?;
        self.wake();
        self.emit(CoreEvent::Recovery);
        self.friend_recovery()
    }

    /// Asks every friend holding a share to delete it.
    pub fn turn_off_friend_recovery(&self) -> Result<FriendRecovery> {
        self.with(|s| {
            if let Some(old) = Self::recovery_state(s)? {
                self.drop_shares(s, &old, |_| true)?;
            }
            Self::put_recovery_state(s, None)
        })?;
        self.wake();
        self.emit(CoreEvent::Recovery);
        self.friend_recovery()
    }

    /// Asks the friends in `old` that `pick` chooses to delete their share.
    fn drop_shares(&self, s: &Session, old: &RecoveryState, pick: impl Fn(&str) -> bool) -> Result<()> {
        for f in old.friends.iter().filter(|f| pick(f)) {
            if let Some(chat) = self.direct_chat_with(s, f)? {
                self.send_app(s, &chat, &AppMessage::RecoveryDrop { set: old.set.clone() }, None)?;
            }
        }
        Ok(())
    }

    /// A share arriving, or a request to delete one, in a direct chat.
    /// From a friend: keep or delete what you hold for them. From another
    /// of your devices: note which friend holds one.
    pub(crate) fn handle_recovery_message(&self, s: &Session, chat_id: &str, from: &str, msg: AppMessage) -> Result<bool> {
        let me = s.me();
        if from == me {
            // In your direct chat with this friend.
            let Some(friend) = s.store.chat_members(chat_id)?.into_iter().find(|m| *m != me) else { return Ok(false) };
            if !self.is_direct_with(s, chat_id, &friend)? {
                return Ok(false);
            }
            let mut st = Self::recovery_state(s)?.unwrap_or_default();
            match msg {
                AppMessage::RecoveryShare { share } => {
                    if share.account != me {
                        return Ok(false);
                    }
                    if st.set != share.set {
                        st = RecoveryState { set: share.set, threshold: share.threshold, count: share.count, friends: Vec::new(), at: now_ms() };
                    }
                    if !st.friends.contains(&friend) {
                        st.friends.push(friend);
                    }
                }
                AppMessage::RecoveryDrop { set } => {
                    if st.set != set {
                        return Ok(false);
                    }
                    st.friends.retain(|f| *f != friend);
                }
                _ => return Ok(false),
            }
            Self::put_recovery_state(s, Some(&st))?;
            return Ok(true);
        }
        if !self.is_direct_with(s, chat_id, from)? || s.store.is_contact_hidden(from)? {
            return Ok(false);
        }
        match msg {
            AppMessage::RecoveryShare { share } => {
                // Only their own account, and a share that could be real.
                let ok = share.account == from
                    && share.threshold >= recovery::MIN_THRESHOLD
                    && share.count <= recovery::MAX_FRIENDS
                    && (1..=share.count).contains(&share.index)
                    && share.set.len() <= 64
                    && share.data.len() <= 64;
                if !ok {
                    return Ok(false);
                }
                s.store.put_held_share(from, &serde_json::to_string(&share)?, now_ms())?;
            }
            AppMessage::RecoveryDrop { set } => {
                let held: Option<Share> = s.store.held_share(from)?.and_then(|j| serde_json::from_str(&j).ok());
                if held.is_some_and(|h| h.set == set) {
                    s.store.drop_held_share(from)?;
                }
            }
            _ => return Ok(false),
        }
        Ok(true)
    }

    /// Friends whose share you hold, newest first.
    pub fn held_shares(&self) -> Result<Vec<RecoveryFriend>> {
        self.with(|s| s.store.held_shares()?.into_iter().map(|(account, _, _)| Self::recovery_friend(s, &account)).collect())
    }

    /// Reads a help link a friend sent: the code to compare with them, and
    /// whose share you could send.
    pub fn check_help_link(&self, link: &str) -> Result<HelpCheck> {
        let req = HelpRequest::parse(link).map_err(|_| Error::Protocol("That isn't a help link. Ask your friend to send it again.".into()))?;
        let people = self.held_shares()?;
        if people.is_empty() {
            return Err(Error::Protocol("You don't hold anyone's recovery share, so you can't help with this one.".into()));
        }
        Ok(HelpCheck { code: req.code(), people })
    }

    /// The answer to send to a help link: `account`'s share, sealed to the
    /// new device's key.
    pub(crate) fn help_answer(&self, link: &str, account: &str) -> Result<(HelpRequest, HelpAnswer)> {
        let req = HelpRequest::parse(link).map_err(|_| Error::Protocol("That isn't a help link. Ask your friend to send it again.".into()))?;
        self.with(|s| {
            let share = s.store.held_share(account)?.ok_or_else(|| Error::Protocol("You don't hold a share for them.".into()))?;
            let sealed = recovery::seal_to(&req.key, share.as_bytes())?;
            Ok((req.clone(), HelpAnswer { from: s.cert.clone(), sealed: selfchat_proto::dm::encode_bytes(&sealed) }))
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::core;

    #[test]
    fn a_share_is_kept_only_from_its_own_account() {
        let dirs: Vec<_> = (0..2).map(|_| tempfile::tempdir().unwrap()).collect();
        let (alice, _) = core(dirs[0].path());
        let (bob, _) = core(dirs[1].path());
        alice.create_account("Alice", "#c8f542").unwrap();
        bob.create_account("Bob", "#42d6f5").unwrap();
        let chat = alice.add_friend(&bob.friend_link().unwrap().full).unwrap();
        let bob_id = bob.with(|s| Ok(s.me())).unwrap();

        // Bob tries to leave a share of Carol's account with Alice.
        let carol = selfchat_proto::identity::RecoveryWords::generate();
        let planted = recovery::split(&carol, 2, 2).unwrap().remove(0);
        let handled = alice.with(|s| alice.handle_recovery_message(s, &chat.id, &bob_id, AppMessage::RecoveryShare { share: planted })).unwrap();
        assert!(!handled);
        assert!(alice.held_shares().unwrap().is_empty());

        // His own is kept, and deleted when he asks, but only for its set.
        let words = bob.recovery_words().unwrap().join(" ");
        let own = recovery::split(&selfchat_proto::identity::RecoveryWords::parse(&words).unwrap(), 2, 3).unwrap().remove(1);
        assert!(alice.with(|s| alice.handle_recovery_message(s, &chat.id, &bob_id, AppMessage::RecoveryShare { share: own.clone() })).unwrap());
        assert_eq!(alice.held_shares().unwrap()[0].identity_id, bob_id);
        alice.with(|s| alice.handle_recovery_message(s, &chat.id, &bob_id, AppMessage::RecoveryDrop { set: "another".into() })).unwrap();
        assert_eq!(alice.held_shares().unwrap().len(), 1);
        alice.with(|s| alice.handle_recovery_message(s, &chat.id, &bob_id, AppMessage::RecoveryDrop { set: own.set.clone() })).unwrap();
        assert!(alice.held_shares().unwrap().is_empty());
    }

    #[test]
    fn needs_at_least_two_friends() {
        let dir = tempfile::tempdir().unwrap();
        let (alice, _) = core(dir.path());
        alice.create_account("Alice", "#c8f542").unwrap();
        let someone = selfchat_proto::identity::RecoveryWords::generate().identity().id().encode();
        assert!(alice.set_friend_recovery(std::slice::from_ref(&someone), 1).is_err());
        assert!(alice.set_friend_recovery(&[someone.clone(), someone.clone()], 2).is_err(), "the same friend twice is one");
        let other = selfchat_proto::identity::RecoveryWords::generate().identity().id().encode();
        assert!(alice.set_friend_recovery(&[someone, other], 2).is_err(), "not friends");
        assert!(!alice.friend_recovery().unwrap().on);
    }

    #[test]
    fn a_help_link_shows_its_code_and_whose_shares_you_hold() {
        let dir = tempfile::tempdir().unwrap();
        let (alice, _) = core(dir.path());
        alice.create_account("Alice", "#c8f542").unwrap();
        let req = HelpRequest {
            device: selfchat_proto::identity::DeviceKey::generate().public(),
            key: recovery::HelpKey::generate().public(),
            relay: None,
        };
        assert!(alice.check_help_link(&req.encode()).is_err(), "Alice holds nobody's share");
        assert!(alice.check_help_link("selfchat://add/nope").is_err());
    }
}
