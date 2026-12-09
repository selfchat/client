//! First contact from someone who isn't a friend yet (selfchat-proto
//! `first_contact`): your friend link carries an invite token, and a
//! request from a stranger carries it back with a small proof of work.
//!
//! - "Reset my link" raises a counter every device of yours knows (an
//!   own-device note), which changes the token. After the first reset, a
//!   stranger needs the current token: older links and QR codes stop
//!   working for new requests. Friends and people you share a chat with
//!   never need one.
//! - With "Slow down bots" on, a stranger's first contact must also carry a
//!   recent proof of work for you: a second of CPU for a person, a real cost
//!   for a bot sending thousands. Off by default until most apps send it.

use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};

use selfchat_proto::first_contact::{self, FirstContact, ProofOfWork, DEFAULT_WORK_BITS};

use crate::own::OwnNote;
use crate::{now_ms, Core, CoreEvent, FriendLinks, Result, Session};

const LABEL_INVITE: &str = "selfchat/invite-token/v1";
/// Meta key: how many times you've reset your link.
const INVITE_COUNTER: &str = "invite_counter";

/// Proofs of work already made, by recipient: one lasts several minutes.
static WORK: LazyLock<Mutex<HashMap<String, ProofOfWork>>> = LazyLock::new(|| Mutex::new(HashMap::new()));
/// A cached proof is reused while younger than this (seconds).
const REUSE_WORK_SECS: i64 = 8 * 60;

fn meta_invite_key(identity: &str) -> String {
    format!("invite:{identity}")
}

impl Core {
    fn invite_secret(s: &Session) -> [u8; 32] {
        let key = s.words.derive(LABEL_INVITE);
        let mut out = [0u8; 32];
        out.copy_from_slice(&key[..32]);
        out
    }

    pub(crate) fn invite_counter(s: &Session) -> Result<u32> {
        Ok(s.store.meta(INVITE_COUNTER)?.and_then(|v| v.parse().ok()).unwrap_or(0))
    }

    /// The invite token your friend links carry now.
    pub(crate) fn my_invite_token(s: &Session) -> Result<String> {
        Ok(first_contact::invite_token(&Self::invite_secret(s), Self::invite_counter(s)?))
    }

    /// "Reset my link": links and QR codes you shared before stop working
    /// for new friend requests, on all your devices. Friends you have stay.
    pub fn reset_friend_link(&self) -> Result<FriendLinks> {
        self.with(|s| {
            let next = Self::invite_counter(s)? + 1;
            s.store.set_meta(INVITE_COUNTER, &next.to_string())?;
            self.tell_own(s, &OwnNote::LinkReset { counter: next })
        })?;
        self.emit(CoreEvent::Profile);
        self.friend_link()
    }

    /// A reset from another of your devices. Counters only go up.
    pub(crate) fn apply_link_reset(&self, s: &Session, counter: u32) -> Result<()> {
        if counter > Self::invite_counter(s)? {
            s.store.set_meta(INVITE_COUNTER, &counter.to_string())?;
        }
        Ok(())
    }

    /// Remembers the invite token from the link you used to add someone,
    /// to send back with your first request.
    pub(crate) fn remember_invite(s: &Session, identity: &str, token: Option<&str>) -> Result<()> {
        if let Some(t) = token {
            s.store.set_meta(&meta_invite_key(identity), t)?;
        }
        Ok(())
    }

    /// What a first request to `identity` carries: their invite token, if
    /// you have one, and a proof of work for them.
    pub(crate) fn first_contact_for(s: &Session, identity: &str) -> Result<FirstContact> {
        let invite = s.store.meta(&meta_invite_key(identity))?;
        Ok(FirstContact { invite, work: Some(Self::work_for(&s.me(), identity)), vouches: Self::vouches_for(s, identity)? })
    }

    /// What a key package request to `device` carries, if it belongs to
    /// someone else.
    pub fn first_contact_for_device(&self, device: &str) -> Option<FirstContact> {
        let identity = self.identity_of_device(device).ok().flatten()?;
        self.with(|s| if identity == s.me() { Ok(None) } else { Self::first_contact_for(s, &identity).map(Some) }).ok().flatten()
    }

    /// A proof of work from `me` to `them`, made now or reused.
    pub(crate) fn work_for(me: &str, them: &str) -> ProofOfWork {
        let now = now_ms() / 1000;
        if let Some(w) = WORK.lock().unwrap_or_else(|p| p.into_inner()).get(them).copied() {
            if now - w.at < REUSE_WORK_SECS {
                return w;
            }
        }
        let w = first_contact::solve(me, them, now, DEFAULT_WORK_BITS);
        WORK.lock().unwrap_or_else(|p| p.into_inner()).insert(them.to_owned(), w);
        w
    }

    /// Whether a first contact from `from` may go ahead: always for your own
    /// devices, friends and people you share a chat with; for a stranger,
    /// only with your current invite token once you've reset your link, and
    /// only with a valid proof of work when "Slow down bots" is on.
    pub(crate) fn first_contact_allowed(s: &Session, from: &str, first: Option<&FirstContact>) -> Result<bool> {
        let me = s.me();
        if from == me || s.store.contact(from)?.is_some() {
            return Ok(true);
        }
        // A friend of a friend doesn't need your link; with "Anyone with
        // your link or code" off, nobody else gets in.
        // Someone from a community you share, when its people may ask.
        if Self::requests_from_communities(s, from)? {
            return Ok(true);
        }
        let sw = s.store.settings()?.privacy.requests_now();
        let vouched = sw.friends_of_friends && !Self::vouched_by(s, from, first)?.is_empty();
        if !sw.link && !vouched {
            return Ok(false);
        }
        let counter = Self::invite_counter(s)?;
        if counter > 0 && !vouched {
            let ok = first
                .and_then(|f| f.invite.as_deref())
                .is_some_and(|t| first_contact::invite_matches(&Self::invite_secret(s), counter, t));
            if !ok {
                return Ok(false);
            }
        }
        if s.store.settings()?.privacy.require_first_contact_work {
            let ok = first
                .and_then(|f| f.work.as_ref())
                .is_some_and(|w| first_contact::verify(w, from, &me, now_ms() / 1000, DEFAULT_WORK_BITS));
            if !ok {
                return Ok(false);
            }
        }
        Ok(true)
    }
}

#[cfg(test)]
mod tests {
    use crate::tests::core;
    use crate::Core;

    #[test]
    fn resetting_the_link_changes_the_token() {
        let dir = tempfile::tempdir().unwrap();
        let (a, _) = core(dir.path());
        a.create_account("Alice", "#c8f542").unwrap();
        let before = a.friend_link().unwrap().full;
        assert!(before.contains("t="), "links carry an invite token: {before}");
        let after = a.reset_friend_link().unwrap().full;
        assert_ne!(before, after);
        let token = |l: &str| selfchat_proto::friend_link::decode(l).unwrap().invite;
        assert_ne!(token(&before), token(&after));
    }

    #[test]
    fn strangers_need_the_current_token_and_a_proof_of_work() {
        use selfchat_proto::first_contact::{solve, FirstContact, DEFAULT_WORK_BITS};
        let dir = tempfile::tempdir().unwrap();
        let (a, _) = core(dir.path());
        a.create_account("Alice", "#c8f542").unwrap();
        let stranger = selfchat_proto::identity::RecoveryWords::generate().identity().id().encode();
        let token = |l: &str| selfchat_proto::friend_link::decode(l).unwrap().invite;
        let old = token(&a.friend_link().unwrap().full);
        let allowed = |first: Option<FirstContact>| a.with(|s| Core::first_contact_allowed(s, &stranger, first.as_ref())).unwrap();
        // Before any reset, links without a token (older apps) still work.
        assert!(allowed(None));
        let new = token(&a.reset_friend_link().unwrap().full);
        assert!(!allowed(None), "after a reset, a token is needed");
        assert!(!allowed(Some(FirstContact { invite: old, work: None, vouches: Vec::new() })), "the old one no longer works");
        assert!(allowed(Some(FirstContact { invite: new.clone(), work: None, vouches: Vec::new() })));
        // Slow down bots: a valid proof of work is needed too.
        let mut st = a.state().unwrap().settings;
        st.privacy.require_first_contact_work = true;
        a.update_settings(st).unwrap();
        assert!(!allowed(Some(FirstContact { invite: new.clone(), work: None, vouches: Vec::new() })));
        let me = a.state().unwrap().profile.unwrap().identity_id;
        let work = solve(&stranger, &me, crate::now_ms() / 1000, DEFAULT_WORK_BITS);
        assert!(allowed(Some(FirstContact { invite: new, work: Some(work), vouches: Vec::new() })));
    }
}
