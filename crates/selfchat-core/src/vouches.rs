//! Friends of friends (selfchat-proto's `vouch`), and the privacy rules for
//! what reaches you from people who aren't your friends.
//!
//! Each of your devices gives every friend a vouch ("you're my friend"),
//! signed by your identity key, in your direct chat with them, and renews it
//! every [`RENEW_MS`]. The vouches friends give you go with your friend
//! requests, so someone who knows one of those friends sees who you both
//! know, and can let friends of friends in without opening up to everyone
//! with their link.

use selfchat_proto::dm::AppMessage;
use selfchat_proto::first_contact::FirstContact;
use selfchat_proto::identity::IdentityId;
use selfchat_proto::vouch::{Hinted, Vouch, MAX_VOUCHES};

use crate::{now_ms, Core, MediaRule, MessagesFrom, Result, Session};

/// How often a friend gets a fresh vouch from you.
const RENEW_MS: i64 = 30 * 24 * 60 * 60 * 1000;

fn sent_key(friend: &str) -> String {
    format!("vouch_sent:{friend}")
}

impl Core {
    /// Your friends: on your friends list and not blocked.
    fn friend_ids(s: &Session) -> Result<Vec<String>> {
        let me = s.me();
        Ok(s.store
            .contacts()?
            .into_iter()
            .map(|c| c.identity_id)
            .filter(|id| *id != me && !s.store.is_contact_hidden(id).unwrap_or(true) && !Self::is_blocked(s, id))
            .collect())
    }

    /// Gives friends who need one a fresh vouch: a new friend straight away,
    /// the others every [`RENEW_MS`]. True if any went out.
    pub fn send_vouches(&self) -> bool {
        let sent = self.with(|s| {
            let now = now_ms();
            let mut any = false;
            for f in Self::friend_ids(s)? {
                let last = s.store.meta(&sent_key(&f))?.and_then(|v| v.parse::<i64>().ok()).unwrap_or(0);
                if now - last < RENEW_MS {
                    continue;
                }
                let (Some(chat), Some(id)) = (self.direct_chat_with(s, &f)?, IdentityId::decode(&f)) else { continue };
                if s.store.active_group(&chat)?.is_none() {
                    continue;
                }
                let v = Vouch::sign(&s.identity, &id, now);
                if self.send_app(s, &chat, &AppMessage::Vouch { at: v.at, sig: v.sig }, None)? {
                    s.store.set_meta(&sent_key(&f), &now.to_string())?;
                    any = true;
                }
            }
            Ok(any)
        });
        let sent = sent.unwrap_or(false);
        if sent {
            self.wake();
        }
        sent
    }

    /// A vouch in a direct chat. From a friend: keep it. From another of
    /// your devices: note that this friend has a fresh one.
    pub(crate) fn handle_vouch(&self, s: &Session, chat_id: &str, from: &str, at: i64, sig: &str) -> Result<bool> {
        let me = s.me();
        if from == me {
            if let Some(friend) = s.store.chat_members(chat_id)?.into_iter().find(|m| *m != me) {
                if self.is_direct_with(s, chat_id, &friend)? {
                    s.store.set_meta(&sent_key(&friend), &at.to_string())?;
                }
            }
            return Ok(false);
        }
        if !self.is_direct_with(s, chat_id, from)? || s.store.is_contact_hidden(from)? || Self::is_blocked(s, from) {
            return Ok(false);
        }
        let v = Vouch { by: from.to_owned(), friend: me, at, sig: sig.to_owned() };
        if !v.verify(now_ms()) {
            return Ok(false);
        }
        s.store.put_vouch(from, at, sig)?;
        Ok(true)
    }

    /// What your first request to `target` carries: your friends' vouches,
    /// as hints only `target` can match to friends of theirs.
    pub(crate) fn vouches_for(s: &Session, target: &str) -> Result<Vec<Hinted>> {
        let me = s.me();
        let now = now_ms();
        let friends = Self::friend_ids(s)?;
        Ok(s.store
            .vouches()?
            .into_iter()
            .filter(|(by, _, _)| friends.contains(by) && by != target)
            .map(|(by, at, sig)| Vouch { by, friend: me.clone(), at, sig })
            .filter(|v| v.verify(now))
            .take(MAX_VOUCHES)
            .map(|v| v.hinted(target))
            .collect())
    }

    /// Which of your friends vouched for `from` in their request.
    pub(crate) fn vouched_by(s: &Session, from: &str, first: Option<&FirstContact>) -> Result<Vec<String>> {
        let Some(first) = first.filter(|f| !f.vouches.is_empty()) else { return Ok(Vec::new()) };
        let me = s.me();
        let now = now_ms();
        let friends: Vec<String> = Self::friend_ids(s)?.into_iter().filter(|f| f != from).collect();
        let mut out: Vec<String> = Vec::new();
        for h in first.vouches.iter().take(MAX_VOUCHES) {
            if let Some(f) = h.open(&me, from, friends.iter().map(String::as_str), now) {
                if !out.iter().any(|x| x == f) {
                    out.push(f.to_owned());
                }
            }
        }
        Ok(out)
    }

    /// How pictures and files from `author` show.
    pub(crate) fn media_rule(s: &Session, author: &str) -> Result<MediaRule> {
        if author == s.me() {
            return Ok(MediaRule::Show);
        }
        let privacy = s.store.settings()?.privacy;
        Ok(if s.store.contact(author)?.is_some() && !s.store.is_contact_hidden(author)? {
            privacy.media_from_friends
        } else {
            privacy.media_from_others
        })
    }

    /// How pictures and files from `author` show in a community's
    /// channels: friends by your rule for friends, everyone else by your
    /// rule for communities.
    pub(crate) fn community_media_rule(s: &Session, author: &str) -> Result<MediaRule> {
        if author == s.me() {
            return Ok(MediaRule::Show);
        }
        let privacy = s.store.settings()?.privacy;
        Ok(if s.store.contact(author)?.is_some() && !s.store.is_contact_hidden(author)? {
            privacy.media_from_friends
        } else {
            privacy.media_from_communities
        })
    }

    /// Direct messages from `author`, who isn't your friend. Someone you know
    /// only from communities gets the most open of those communities'
    /// choices (each its own, or your default); anyone else, your default.
    pub(crate) fn messages_from(s: &Session, author: &str) -> Result<MessagesFrom> {
        let privacy = s.store.settings()?.privacy;
        let default = privacy.messages_now();
        let shared = s.store.shared_communities(author)?;
        if shared.is_empty() || s.store.shares_group(author)? {
            let communities = shared.iter().filter_map(|(c, _)| privacy.community_messages.get(c).copied());
            return Ok(communities.chain([default]).max_by_key(|m| openness(*m)).unwrap_or(default));
        }
        Ok(shared
            .iter()
            .map(|(c, _)| privacy.community_messages.get(c).copied().unwrap_or(default))
            .max_by_key(|m| openness(*m))
            .unwrap_or(default))
    }

    /// Whether `who` is in a community you share whose people may send you a
    /// friend request ("People in your groups and communities", less the
    /// communities you left out).
    pub(crate) fn requests_from_communities(s: &Session, who: &str) -> Result<bool> {
        let privacy = s.store.settings()?.privacy;
        if !privacy.requests_now().groups {
            return Ok(false);
        }
        Ok(s.store.shared_communities(who)?.iter().any(|(c, _)| !privacy.requests_not_from.contains(c)))
    }

    /// "Direct messages from people who aren't your friends: off": their
    /// messages in a direct chat don't reach you, unless you wrote to them
    /// first: then you get their answers.
    pub(crate) fn messages_off_from(&self, s: &Session, chat_id: &str, author: &str) -> Result<bool> {
        Ok(author != s.me()
            && s.store.chat_kind(chat_id)?.as_deref() == Some("direct")
            && s.store.is_contact_hidden(author)?
            && Self::messages_from(s, author)? == MessagesFrom::Off
            && !s.store.wrote_as_not_friends(chat_id, &s.me(), author)?)
    }
}

/// How far a direct-messages choice lets people in: higher is more open.
fn openness(m: MessagesFrom) -> u8 {
    match m {
        MessagesFrom::Off => 0,
        MessagesFrom::Request => 1,
        MessagesFrom::Anyone => 2,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::core;
    use crate::{OnlineTo, Presence, PrivacySettings, ProfileTo, RequestSwitches, RequestsFrom};

    #[test]
    fn settings_from_older_apps_keep_their_meaning() {
        // What an app before 0.6 saved or sent: no switches.
        let old: PrivacySettings =
            serde_json::from_str(r#"{"friendRequests":"groupMembers","messagesFromAnyone":true,"profileToGroups":false}"#).unwrap();
        assert_eq!(old.requests_now(), RequestSwitches { link: false, friends_of_friends: false, groups: true });
        assert_eq!(old.messages_now(), MessagesFrom::Anyone);
        assert_eq!(old.profile_now(), ProfileTo::Friends);
        // Saved again, both forms agree, so older devices read it the same.
        let n = old.normalized();
        assert_eq!(n.friend_requests, RequestsFrom::GroupMembers);
        assert!(n.messages_from_anyone && !n.profile_to_groups);
        let only_link = PrivacySettings { requests: Some(RequestSwitches { link: false, friends_of_friends: false, groups: false }), ..Default::default() }.normalized();
        assert_eq!(only_link.friend_requests, RequestsFrom::Nobody);
        // New accounts: requests from anyone with your link, profile for
        // friends and small groups, pictures from others blurred.
        let d = PrivacySettings::default();
        assert!(d.requests_now().link);
        assert_eq!(d.profile_now(), ProfileTo::SmallGroups);
        assert_eq!(d.media_from_others, MediaRule::Blur);
        assert_eq!(d.media_from_friends, MediaRule::Show);
    }

    #[test]
    fn pictures_and_files_follow_who_sent_them() {
        let dirs: Vec<_> = (0..2).map(|_| tempfile::tempdir().unwrap()).collect();
        let (alice, _) = core(dirs[0].path());
        let (bob, _) = core(dirs[1].path());
        alice.create_account("Alice", "#c8f542").unwrap();
        bob.create_account("Bob", "#42d6f5").unwrap();
        alice.add_friend(&bob.friend_link().unwrap().full).unwrap();
        let bob_id = bob.with(|s| Ok(s.me())).unwrap();
        let stranger = selfchat_proto::identity::RecoveryWords::generate().identity().id().encode();
        alice
            .with(|s| {
                assert_eq!(Core::media_rule(s, &s.me())?, MediaRule::Show);
                assert_eq!(Core::media_rule(s, &bob_id)?, MediaRule::Show);
                assert_eq!(Core::media_rule(s, &stranger)?, MediaRule::Blur);
                Ok(())
            })
            .unwrap();
        let mut st = alice.state().unwrap().settings;
        st.privacy.media_from_others = MediaRule::DontDownload;
        st.privacy.media_from_friends = MediaRule::Blur;
        alice.update_settings(st).unwrap();
        alice
            .with(|s| {
                assert_eq!(Core::media_rule(s, &bob_id)?, MediaRule::Blur);
                assert_eq!(Core::media_rule(s, &stranger)?, MediaRule::DontDownload);
                Ok(())
            })
            .unwrap();
    }

    #[test]
    fn online_to_nobody_and_typing_off() {
        let dirs: Vec<_> = (0..2).map(|_| tempfile::tempdir().unwrap()).collect();
        let (alice, _) = core(dirs[0].path());
        let (bob, _) = core(dirs[1].path());
        alice.create_account("Alice", "#c8f542").unwrap();
        bob.create_account("Bob", "#42d6f5").unwrap();
        let chat = alice.add_friend(&bob.friend_link().unwrap().full).unwrap();
        let bob_id = bob.with(|s| Ok(s.me())).unwrap();
        assert_eq!(alice.my_presence(), Presence::Online);
        let mut st = alice.state().unwrap().settings;
        st.privacy.online_to = OnlineTo::Nobody;
        st.privacy.show_typing = false;
        alice.update_settings(st).unwrap();
        assert_eq!(alice.my_presence(), Presence::Offline, "you show as offline");
        assert!(alice.typing_targets(&chat.id).unwrap().is_empty(), "your typing isn't sent");
        alice.set_typing_from(&chat.id, &bob_id, true);
        assert!(alice.typing_in(&chat.id).unwrap().is_empty(), "and you don't see others typing");
    }

    /// People you know only from communities, by your privacy settings:
    /// friend requests (with a community left out), direct messages (each
    /// community's own choice), pictures and files, and the choices
    /// arriving from your other devices.
    #[test]
    fn community_privacy_choices() {
        let dirs: Vec<_> = (0..2).map(|_| tempfile::tempdir().unwrap()).collect();
        let (alice, _) = core(dirs[0].path());
        let (bob, _) = core(dirs[1].path());
        alice.create_account("Alice", "#c8f542").unwrap();
        bob.create_account("Bob", "#42d6f5").unwrap();
        alice.add_friend(&bob.friend_link().unwrap().full).unwrap();
        let bob_id = bob.with(|s| Ok(s.me())).unwrap();
        let someone = || selfchat_proto::identity::RecoveryWords::generate().identity().id().encode();
        let (carol, dave, erin, stranger) = (someone(), someone(), someone(), someone());
        // Carol is in a small community, Dave in a big one, Erin in both.
        alice
            .with(|s| {
                for (id, n) in [("small", 3usize), ("big", 250)] {
                    s.store.add_community(&crate::store::StoredCommunity { id: id.into(), server: "srv".into(), name: id.into(), relay: None, last_event: 0 }, None, 1)?;
                    let mut members: Vec<String> = (0..n - 2).map(|i| format!("member-{id}-{i}")).collect();
                    members.push(erin.clone());
                    members.push(if id == "small" { carol.clone() } else { dave.clone() });
                    s.store.set_community_members(id, &members)?;
                }
                assert_eq!(s.store.shared_communities(&erin)?, vec![("big".into(), 250), ("small".into(), 3)]);
                assert!(s.store.shared_communities(&stranger)?.is_empty());
                Ok(())
            })
            .unwrap();
        let set = |f: &dyn Fn(&mut PrivacySettings)| {
            let mut st = alice.state().unwrap().settings;
            f(&mut st.privacy);
            alice.update_settings(st).unwrap();
        };

        // Friend requests: from both communities, until one is left out.
        set(&|p| p.requests = Some(RequestSwitches { link: false, friends_of_friends: false, groups: true }));
        alice
            .with(|s| {
                assert!(Core::requests_from_communities(s, &carol)? && Core::requests_from_communities(s, &dave)?);
                assert!(Core::first_contact_allowed(s, &dave, None)?, "Dave may ask without your link");
                assert!(!Core::first_contact_allowed(s, &stranger, None)?, "someone from nowhere may not");
                Ok(())
            })
            .unwrap();
        set(&|p| p.requests_not_from = vec!["big".into()]);
        alice
            .with(|s| {
                assert!(Core::requests_from_communities(s, &carol)?);
                assert!(!Core::requests_from_communities(s, &dave)?, "the big community is left out");
                assert!(Core::requests_from_communities(s, &erin)?, "Erin is in the small one too");
                Ok(())
            })
            .unwrap();
        set(&|p| p.requests = Some(RequestSwitches { link: false, friends_of_friends: false, groups: false }));
        alice.with(|s| { assert!(!Core::requests_from_communities(s, &carol)?); Ok(()) }).unwrap();

        // Direct messages: each community's choice, the most open one wins.
        set(&|p| {
            p.messages = Some(MessagesFrom::Off);
            p.community_messages = [("big".to_string(), MessagesFrom::Anyone)].into();
        });
        alice
            .with(|s| {
                assert_eq!(Core::messages_from(s, &dave)?, MessagesFrom::Anyone);
                assert_eq!(Core::messages_from(s, &carol)?, MessagesFrom::Off, "the small one follows the default");
                assert_eq!(Core::messages_from(s, &erin)?, MessagesFrom::Anyone);
                assert_eq!(Core::messages_from(s, &stranger)?, MessagesFrom::Off);
                Ok(())
            })
            .unwrap();

        // Pictures and files in channels: friends by the friends' rule.
        alice
            .with(|s| {
                assert_eq!(Core::community_media_rule(s, &dave)?, MediaRule::Blur);
                assert_eq!(Core::community_media_rule(s, &bob_id)?, MediaRule::Show);
                Ok(())
            })
            .unwrap();
        set(&|p| p.media_from_communities = MediaRule::DontDownload);
        alice.with(|s| { assert_eq!(Core::community_media_rule(s, &dave)?, MediaRule::DontDownload); Ok(()) }).unwrap();

        // From another of your devices: the community choices come along.
        let mut theirs = alice.state().unwrap().settings.privacy;
        theirs.requests_not_from = vec!["small".into()];
        theirs.community_messages = [("small".to_string(), MessagesFrom::Request)].into();
        theirs.media_from_communities = MediaRule::Show;
        alice.with(|s| alice.apply_privacy(s, theirs.clone(), crate::now_ms() + 1_000)).unwrap();
        let now = alice.state().unwrap().settings.privacy;
        assert_eq!(now.requests_not_from, vec!["small".to_string()]);
        assert_eq!(now.community_messages.get("small"), Some(&MessagesFrom::Request));
        assert_eq!(now.media_from_communities, MediaRule::Show);

        // Who sees when you're online, community by community.
        let mut online = PrivacySettings::default();
        assert!(online.online_in("big"));
        online.online_to = OnlineTo::Friends;
        assert!(!online.online_in("big"), "as it was before communities had a switch");
        online.online_in_communities = Some(true);
        online.community_online = [("small".to_string(), false)].into();
        assert!(online.online_in("big") && !online.online_in("small"));
        online.online_to = OnlineTo::Nobody;
        assert!(!online.online_in("big"), "nobody is nobody");

        // Leaving a community forgets who was in it.
        alice.with(|s| s.store.remove_community("big")).unwrap();
        alice.with(|s| { assert!(s.store.shared_communities(&dave)?.is_empty()); Ok(()) }).unwrap();

        // Settings from before communities had choices read as the defaults.
        let old: PrivacySettings = serde_json::from_str(r#"{"mediaFromOthers":"dontDownload"}"#).unwrap();
        assert_eq!(old.media_from_communities, MediaRule::Blur);
        assert!(old.requests_not_from.is_empty() && old.community_messages.is_empty());
        assert!(old.online_in_communities.is_none() && old.community_online.is_empty());
    }
}
