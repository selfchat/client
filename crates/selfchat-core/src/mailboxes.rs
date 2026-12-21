//! Mailboxes: what holds your mail while your devices are off, and holding
//! mail for friends.
//!
//! Each person has an opaque inbox on every mailbox that holds their mail
//! (`selfchat_proto::inbox`): their own mailbox servers and built-in mailbox
//! first, then friends' mailboxes they accepted. Every device derives the
//! same inboxes from the recovery words, lists them in the identity record
//! in that order, collects from all of them, and senders try them in turn.
//! Mail is padded to fixed sizes, and a mailbox never learns whose inbox is
//! whose.
//!
//! Holding mail for friends: with "Hold messages for my friends" on, your
//! app offers each chosen friend a place on each mailbox you chose to hold
//! their mail (all of them unless you picked), in your order, so they try
//! the next one when one is full or offline. Their
//! app shows the offer like a friend request; accepting sends back their
//! inbox id, which your device adds to the mailbox's allow-list. Changes to
//! a mailbox are signed owner commands, queued here and sent by the network
//! layer.

use selfchat_proto::dm::AppMessage;
use selfchat_proto::inbox::InboxKey;
use selfchat_proto::mailbox::{InboxRule, Keep, MailboxLimits, MailboxOffer, MailboxReply, OwnerCommand, WhenFull};
use selfchat_proto::record::MailboxEntry;
use serde::{Deserialize, Serialize};

use crate::store::OfferRow;
use crate::{direct_chat_id, now_ms, Core, CoreEvent, Error, HoldSettings, Result, Session};

const MB: u64 = 1024 * 1024;

/// A friend's offer to hold your mail, or yours to hold theirs.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct MailboxOfferInfo {
    pub id: String,
    /// The friend.
    pub identity: String,
    pub name: String,
    /// True: you offered to hold their mail. False: they offered to hold yours.
    pub outgoing: bool,
    /// "pending", "accepted", "declined" or "stopped".
    pub state: String,
    pub at: i64,
}

/// How much one mailbox of yours holds for someone.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct HeldFor {
    /// The friend, or None for your own mail.
    pub identity: Option<String>,
    pub name: String,
    pub messages: u32,
    pub bytes: u64,
}

impl HoldSettings {
    fn limits(&self) -> MailboxLimits {
        MailboxLimits {
            total_bytes: self.total_mb.map(|m| u64::from(m) * MB),
            per_inbox_bytes: self.per_person_mb.map(|m| u64::from(m) * MB),
            keep: self.keep(),
            when_full: if self.delete_oldest { WhenFull::DeleteOldest } else { WhenFull::Refuse },
            ..Default::default()
        }
    }

    fn keep(&self) -> Keep {
        self.keep_days.map_or(Keep::Forever, Keep::Days)
    }
}

impl Core {
    /// The limits for one of your mailboxes: "Hold messages for my friends",
    /// and how many backups it keeps once you chose (Settings › Backups).
    pub(crate) fn mailbox_limits(s: &Session, mailbox: &str) -> Result<MailboxLimits> {
        Ok(MailboxLimits { backups_kept: Self::mailbox_backups_kept(s, mailbox)?, ..s.store.settings()?.hold.limits() })
    }

    /// Your inbox on `mailbox`.
    pub(crate) fn inbox_key(s: &Session, mailbox: &str) -> InboxKey {
        InboxKey::derive(&s.words.inbox_root(), mailbox)
    }

    /// Every mailbox holding your mail, in the order senders should try
    /// them: your own first, then friends' you accepted.
    pub(crate) fn my_mailboxes(&self, s: &Session) -> Result<Vec<MailboxEntry>> {
        let mut out: Vec<MailboxEntry> = s
            .store
            .nodes()?
            .into_iter()
            .map(|n| MailboxEntry { inbox: Self::inbox_key(s, &n.id).id(), mailbox: n.id })
            .collect();
        for o in s.store.offers()? {
            if !o.outgoing && o.state == "accepted" && !out.iter().any(|m| m.mailbox == o.mailbox) {
                out.push(MailboxEntry { inbox: Self::inbox_key(s, &o.mailbox).id(), mailbox: o.mailbox });
            }
        }
        Ok(out)
    }

    /// Friends' mailboxes that hold mail for you: (mailbox, your inbox key
    /// there, the friend's name). For searching GIFs through one.
    pub fn friend_mailboxes(&self) -> Result<Vec<(String, String, String)>> {
        self.with(|s| {
            let mut out: Vec<(String, String, String)> = Vec::new();
            for o in s.store.offers()? {
                if o.outgoing || o.state != "accepted" || out.iter().any(|(m, ..)| *m == o.mailbox) {
                    continue;
                }
                let name = s.store.contact(&o.identity)?.map(|c| c.name).unwrap_or_else(|| "a friend".into());
                out.push((o.mailbox.clone(), Self::inbox_key(s, &o.mailbox).encode(), name));
            }
            Ok(out)
        })
    }

    /// Where to collect your mail: each mailbox with your key for it. For a
    /// while after you replaced your recovery words, also your old inbox on
    /// each, for mail sent before friends heard.
    pub fn inboxes_to_collect(&self) -> Result<Vec<(String, String)>> {
        self.with(|s| {
            let mut out: Vec<(String, String)> =
                self.my_mailboxes(s)?.into_iter().map(|m| (m.mailbox.clone(), Self::inbox_key(s, &m.mailbox).encode())).collect();
            if let Some(old) = Self::retired_words(s) {
                let old: Vec<(String, String)> =
                    out.iter().map(|(mailbox, _)| (mailbox.clone(), InboxKey::derive(&old.inbox_root(), mailbox).encode())).collect();
                out.extend(old);
            }
            Ok(out)
        })
    }

    /// Where to leave mail for the person a device belongs to, in order:
    /// (inbox id, mailbox). Yours for your own devices.
    pub fn inboxes_for_device(&self, device: &str) -> Result<Vec<(String, String)>> {
        self.with(|s| {
            let list = if s.store.may_be_my_device(device)? {
                self.my_mailboxes(s)?
            } else {
                match s.store.identity_of_device(device)? {
                    Some(identity) => s.store.contact_mailboxes(&identity)?,
                    None => vec![],
                }
            };
            Ok(list.into_iter().map(|m| (m.inbox, m.mailbox)).collect())
        })
    }

    /// `request` (JSON) sealed to the identity a device belongs to, for a
    /// mailbox: only that person's devices can open it, and the mailbox
    /// can't see who sent it.
    pub fn seal_for_device(&self, device: &str, request: &[u8]) -> Result<Vec<u8>> {
        let identity = self.identity_of_device(device)?.ok_or(Error::UnknownChat)?;
        let key = selfchat_proto::identity::IdentityId::decode(&identity)
            .and_then(|i| i.verifying_key())
            .ok_or(Error::Crypto)?;
        crate::crypto::seal_to(&key, request)
    }

    /// A request as mail for a device that's off: signed by this device for
    /// the person the device belongs to (see [`crate::mail`]).
    pub fn mail_for(&self, device: &str, req: &selfchat_proto::dm::Request) -> Result<Vec<u8>> {
        let identity = self.identity_of_device(device)?.ok_or(Error::UnknownChat)?;
        self.with(|s| crate::mail::sign(&s.device, &identity, req))
    }

    /// Reads mail collected from a mailbox and handles it: signed mail
    /// fully; unsigned mail (from apps before signatures) only when the
    /// encryption checks its sender itself.
    pub fn handle_mail(&self, bytes: &[u8]) -> Option<selfchat_proto::dm::Response> {
        let me = self
            .with(|s| {
                let mut me = vec![s.me()];
                if let Some(old) = Self::retired_words(s) {
                    me.push(old.identity().id().encode());
                }
                Ok(me)
            })
            .ok()?;
        let opened = crate::mail::open(bytes, &me)?;
        Some(self.handle_relayed(opened.request, opened.signed))
    }

    /// Opens mail collected from an inbox: sealed to you, or (from a
    /// mailbox that held it before sealing) as it was sent.
    pub fn open_deposit(&self, payload: &[u8]) -> Result<Vec<u8>> {
        let (seed, old) = self.with(|s| {
            let label = selfchat_proto::identity::LABEL_IDENTITY;
            Ok((s.words.derive(label), Self::retired_words(s).map(|w| w.derive(label))))
        })?;
        if let Ok(plain) = crate::crypto::open_sealed(&seed, payload) {
            return Ok(plain);
        }
        // Sealed to the key you replaced, before the sender heard.
        if let Some(plain) = old.and_then(|old| crate::crypto::open_sealed(&old, payload).ok()) {
            return Ok(plain);
        }
        Ok(payload.to_vec())
    }

    /// A friend's mailboxes, from their identity record.
    pub fn set_contact_mailboxes(&self, identity: &str, mailboxes: &[MailboxEntry]) -> Result<()> {
        self.with(|s| s.store.set_contact_mailboxes(identity, mailboxes))
    }

    /// Offers to and from friends, newest first.
    pub fn mailbox_offers(&self) -> Result<Vec<MailboxOfferInfo>> {
        self.with(|s| {
            let mut out = Vec::new();
            for o in s.store.offers()? {
                let name = s.store.contact(&o.identity)?.map(|c| c.name).unwrap_or_else(|| "Someone".into());
                out.push(MailboxOfferInfo { id: o.id, identity: o.identity, name, outgoing: o.outgoing, state: o.state, at: o.at });
            }
            out.sort_by_key(|o| std::cmp::Reverse(o.at));
            Ok(out)
        })
    }

    /// Accepts or declines a friend's offer to hold your mail.
    pub fn answer_mailbox_offer(&self, offer_id: &str, accept: bool) -> Result<()> {
        self.with(|s| {
            let o = s.store.offer(offer_id)?.filter(|o| !o.outgoing).ok_or(Error::Protocol("That offer is gone.".into()))?;
            let inbox = accept.then(|| Self::inbox_key(s, &o.mailbox).id());
            s.store.set_offer_state(offer_id, if accept { "accepted" } else { "declined" }, None)?;
            let chat = direct_chat_id(&s.me(), &o.identity);
            self.send_app(s, &chat, &AppMessage::MailboxReply(MailboxReply { id: o.id, accept, inbox }), None)?;
            Ok(())
        })?;
        self.republish_soon();
        self.emit(CoreEvent::Network);
        self.wake();
        Ok(())
    }

    /// Stops letting a friend hold your mail (their mailboxes leave your record).
    pub fn stop_friend_holding_mine(&self, identity: &str) -> Result<()> {
        self.with(|s| {
            for o in s.store.offers()? {
                if !o.outgoing && o.identity == identity && o.state == "accepted" {
                    s.store.set_offer_state(&o.id, "stopped", None)?;
                    let chat = direct_chat_id(&s.me(), identity);
                    self.send_app(s, &chat, &AppMessage::MailboxStop { mailbox: o.mailbox }, None)?;
                }
            }
            Ok(())
        })?;
        self.republish_soon();
        self.emit(CoreEvent::Network);
        self.wake();
        Ok(())
    }

    /// After "Hold messages for my friends" or its details change: offers
    /// for friends newly in scope, stops for those no longer, and the limits
    /// and your own inbox on each of your mailboxes.
    pub fn sync_mailbox_offers(&self) -> Result<()> {
        self.with(|s| {
            let hold = s.store.settings()?.hold;
            let me = s.me();
            let nodes = s.store.nodes()?;
            let friends: Vec<String> = s
                .store
                .contacts()?
                .into_iter()
                .map(|c| c.identity_id)
                .filter(|id| *id != me)
                .filter(|id| !s.store.is_contact_hidden(id).unwrap_or(true) && !s.store.is_blocked(id).unwrap_or(false))
                .filter(|id| hold.everyone || hold.chosen.contains(id))
                .collect();
            let offers = s.store.offers()?;
            // Your own inbox always, and the limits, on every mailbox.
            for n in &nodes {
                s.store.queue_command(&n.id, &OwnerCommand::Hold { rule: InboxRule { inbox: Self::inbox_key(s, &n.id).id(), limit_bytes: None, keep: Some(Keep::Forever) } })?;
                s.store.queue_command(&n.id, &OwnerCommand::SetLimits { limits: Self::mailbox_limits(s, &n.id)? })?;
            }
            // Friends' mail only on the mailboxes you ticked, offered in your order.
            let ids: Vec<String> = nodes.iter().map(|n| n.id.clone()).collect();
            let holding: Vec<String> = hold.holding_on(&ids).into_iter().cloned().collect();
            for id in &holding {
                let Some(n) = nodes.iter().find(|n| n.id == *id) else { continue };
                // One device of yours offers each mailbox, so friends get one offer.
                if !Self::manages(s, n)? {
                    continue;
                }
                for f in &friends {
                    let live = offers.iter().find(|o| o.outgoing && o.identity == *f && o.mailbox == n.id && (o.state == "pending" || o.state == "accepted"));
                    // Pending: ask again, in case it didn't reach them (they ignore repeats).
                    if let Some(o) = live.filter(|o| hold.on && o.state == "pending") {
                        let offer = MailboxOffer {
                            id: o.id.clone(),
                            mailbox: n.id.clone(),
                            relay: n.relay.clone(),
                            limit_bytes: hold.per_person_mb.map(|m| u64::from(m) * MB),
                            keep: Some(hold.keep()),
                        };
                        self.send_app(s, &direct_chat_id(&me, f), &AppMessage::MailboxOffer(offer), None)?;
                    }
                    if hold.on && live.is_none() {
                        let id = uuid_like();
                        s.store.put_offer(&OfferRow { id: id.clone(), outgoing: true, identity: f.clone(), mailbox: n.id.clone(), relay: n.relay.clone(), state: "pending".into(), inbox: None, at: now_ms() })?;
                        let offer = MailboxOffer {
                            id,
                            mailbox: n.id.clone(),
                            relay: n.relay.clone(),
                            limit_bytes: hold.per_person_mb.map(|m| u64::from(m) * MB),
                            keep: Some(hold.keep()),
                        };
                        self.send_app(s, &direct_chat_id(&me, f), &AppMessage::MailboxOffer(offer), None)?;
                    }
                }
            }
            // Offers for people no longer in scope, on mailboxes you unticked,
            // or everyone when it's off.
            for o in offers.iter().filter(|o| o.outgoing && (o.state == "pending" || o.state == "accepted")) {
                if hold.on && friends.contains(&o.identity) && holding.contains(&o.mailbox) {
                    if let Some(inbox) = &o.inbox {
                        let rule = InboxRule { inbox: inbox.clone(), limit_bytes: hold.per_person_mb.map(|m| u64::from(m) * MB), keep: Some(hold.keep()) };
                        s.store.queue_command(&o.mailbox, &OwnerCommand::Hold { rule })?;
                    }
                    continue;
                }
                s.store.set_offer_state(&o.id, "stopped", None)?;
                if let Some(inbox) = &o.inbox {
                    s.store.queue_command(&o.mailbox, &OwnerCommand::Release { inbox: inbox.clone() })?;
                }
                self.send_app(s, &direct_chat_id(&me, &o.identity), &AppMessage::MailboxStop { mailbox: o.mailbox.clone() }, None)?;
            }
            Ok(())
        })?;
        self.emit(CoreEvent::Network);
        self.wake();
        Ok(())
    }

    /// Deletes what your mailboxes hold for a friend (they stay allowed).
    pub fn clear_held_for(&self, identity: &str) -> Result<()> {
        self.with(|s| {
            for o in s.store.offers()? {
                if o.outgoing && o.identity == identity {
                    if let Some(inbox) = o.inbox {
                        s.store.queue_command(&o.mailbox, &OwnerCommand::Clear { inbox })?;
                    }
                }
            }
            Ok(())
        })?;
        self.wake();
        Ok(())
    }

    /// Owner commands waiting to go to your mailboxes, signed now:
    /// (queue position, mailbox, command).
    pub fn signed_commands(&self) -> Result<Vec<(i64, String, selfchat_proto::mailbox::SignedCommand)>> {
        self.with(|s| {
            let now = now_ms();
            Ok(s.store
                .queued_commands()?
                .into_iter()
                .enumerate()
                .map(|(i, (seq, node, cmd))| {
                    // Each later than the last, so the mailbox never takes one as a replay.
                    let signed = selfchat_proto::mailbox::SignedCommand::sign(&s.device, &s.cert, &node, &cmd, now + i as i64);
                    (seq, node, signed)
                })
                .collect())
        })
    }

    /// A signed command telling a mailbox to stop holding your messages and
    /// delete those waiting.
    pub(crate) fn release_my_inbox(&self, mailbox: &str) -> Result<selfchat_proto::mailbox::SignedCommand> {
        self.with(|s| {
            let inbox = Self::inbox_key(s, mailbox).id();
            let cmd = OwnerCommand::Release { inbox };
            Ok(selfchat_proto::mailbox::SignedCommand::sign(&s.device, &s.cert, mailbox, &cmd, now_ms()))
        })
    }

    pub fn command_done(&self, seq: i64) -> Result<()> {
        self.with(|s| s.store.drop_command(seq))
    }

    /// Names for your mailboxes' inboxes, to show what's held for whom.
    pub fn name_held(&self, mailbox: &str, held: Vec<(String, u32, u64)>) -> Result<Vec<HeldFor>> {
        self.with(|s| {
            let mine = Self::inbox_key(s, mailbox).id();
            let offers = s.store.offers()?;
            let mut out = Vec::new();
            for (inbox, messages, bytes) in held {
                if inbox == mine {
                    out.push(HeldFor { identity: None, name: "You".into(), messages, bytes });
                } else if let Some(o) = offers.iter().find(|o| o.outgoing && o.inbox.as_deref() == Some(&inbox)) {
                    let name = s.store.contact(&o.identity)?.map(|c| c.name).unwrap_or_else(|| "Someone".into());
                    out.push(HeldFor { identity: Some(o.identity.clone()), name, messages, bytes });
                }
            }
            Ok(out)
        })
    }

    /// Asks the network layer to publish your identity record again.
    pub(crate) fn republish_soon(&self) {
        self.republish.store(true, std::sync::atomic::Ordering::SeqCst);
        self.wake();
    }

    /// Whether the identity record should be published again.
    pub fn take_republish(&self) -> bool {
        self.republish.swap(false, std::sync::atomic::Ordering::SeqCst)
    }

    /// An offer, reply or stop about mailboxes, in a direct chat.
    pub(crate) fn handle_mailbox_message(&self, s: &Session, chat_id: &str, from: &str, msg: AppMessage) -> Result<bool> {
        let me = s.me();
        if from == me {
            return self.handle_my_mailbox_answer(s, chat_id, msg);
        }
        if chat_id != direct_chat_id(&me, from) || s.store.is_contact_hidden(from)? {
            return Ok(false);
        }
        match msg {
            AppMessage::MailboxOffer(offer) => {
                if offer.id.len() > 64 || offer.mailbox.len() > 128 || s.store.offer(&offer.id)?.is_some() {
                    return Ok(false);
                }
                s.store.put_offer(&OfferRow {
                    id: offer.id,
                    outgoing: false,
                    identity: from.to_owned(),
                    mailbox: offer.mailbox,
                    relay: offer.relay,
                    state: "pending".into(),
                    inbox: None,
                    at: now_ms(),
                })?;
            }
            AppMessage::MailboxReply(reply) => {
                // A friend who replaced their recovery words has a new inbox
                // on a mailbox that already holds their mail.
                if let Some(o) = s.store.offer(&reply.id)?.filter(|o| o.outgoing && o.identity == from && o.state == "accepted") {
                    let Some(inbox) = reply.inbox.filter(|i| reply.accept && selfchat_proto::inbox::valid_id(i) && o.inbox.as_deref() != Some(i.as_str()))
                    else {
                        return Ok(false);
                    };
                    let hold = s.store.settings()?.hold;
                    s.store.set_offer_state(&o.id, "accepted", Some(&inbox))?;
                    let rule = InboxRule { inbox, limit_bytes: hold.per_person_mb.map(|m| u64::from(m) * MB), keep: Some(hold.keep()) };
                    s.store.queue_command(&o.mailbox, &OwnerCommand::Hold { rule })?;
                    return Ok(true);
                }
                let Some(o) = s.store.offer(&reply.id)?.filter(|o| o.outgoing && o.identity == from && o.state == "pending") else {
                    return Ok(false);
                };
                match reply.inbox.filter(|i| reply.accept && selfchat_proto::inbox::valid_id(i)) {
                    Some(inbox) => {
                        let hold = s.store.settings()?.hold;
                        s.store.set_offer_state(&o.id, "accepted", Some(&inbox))?;
                        let rule = InboxRule { inbox, limit_bytes: hold.per_person_mb.map(|m| u64::from(m) * MB), keep: Some(hold.keep()) };
                        s.store.queue_command(&o.mailbox, &OwnerCommand::Hold { rule })?;
                    }
                    None => s.store.set_offer_state(&o.id, "declined", None)?,
                }
            }
            AppMessage::MailboxStop { mailbox } => {
                for o in s.store.offers()? {
                    if o.identity == from && o.mailbox == mailbox && o.state != "stopped" {
                        s.store.set_offer_state(&o.id, "stopped", None)?;
                        if o.outgoing {
                            if let Some(inbox) = o.inbox {
                                s.store.queue_command(&o.mailbox, &OwnerCommand::Release { inbox })?;
                            }
                        } else {
                            self.republish_soon();
                        }
                    }
                }
            }
            _ => return Ok(false),
        }
        Ok(true)
    }
}

impl Core {
    /// Your answer to a friend's offer, sent from another of your devices:
    /// this device takes the same answer, so every device's identity
    /// record lists the same mailboxes.
    fn handle_my_mailbox_answer(&self, s: &Session, chat_id: &str, msg: AppMessage) -> Result<bool> {
        let friend = s.store.chat_members(chat_id)?.into_iter().find(|m| *m != s.me());
        let Some(friend) = friend.filter(|f| chat_id == direct_chat_id(&s.me(), f)) else { return Ok(false) };
        match msg {
            AppMessage::MailboxReply(reply) => {
                let Some(o) = s.store.offer(&reply.id)?.filter(|o| !o.outgoing && o.identity == friend) else { return Ok(false) };
                s.store.set_offer_state(&o.id, if reply.accept { "accepted" } else { "declined" }, None)?;
            }
            AppMessage::MailboxStop { mailbox } => {
                for o in s.store.offers()? {
                    if !o.outgoing && o.identity == friend && o.mailbox == mailbox && o.state == "accepted" {
                        s.store.set_offer_state(&o.id, "stopped", None)?;
                    }
                }
            }
            _ => return Ok(false),
        }
        self.republish_soon();
        Ok(true)
    }
}

/// A random id for an offer.
fn uuid_like() -> String {
    hex::encode(&crate::crypto::random_key()[..16])
}

#[cfg(test)]
mod tests {
    use crate::tests::core;
    use crate::types::HoldSettings;

    #[test]
    fn offers_go_to_friends_in_scope_and_stop_when_turned_off() {
        let (dir, dir2) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let (a, _) = core(dir.path());
        let (b, _) = core(dir2.path());
        a.create_account("Alice", "#c8f542").unwrap();
        b.create_account("Bob", "#42d6f5").unwrap();
        a.add_friend(&b.friend_link().unwrap().full).unwrap();
        a.add_mailbox("aW5ib3gtbm9kZS1mb3ItdGVzdHMtb25seS0xMjM0NTY", None).unwrap();
        let mut s = a.state().unwrap().settings;
        s.hold = HoldSettings { on: true, ..Default::default() };
        a.update_settings(s.clone()).unwrap();
        a.sync_mailbox_offers().unwrap();
        let offers = a.mailbox_offers().unwrap();
        assert_eq!(offers.len(), 1);
        assert!(offers[0].outgoing && offers[0].state == "pending");
        // Again changes nothing.
        a.sync_mailbox_offers().unwrap();
        assert_eq!(a.mailbox_offers().unwrap().len(), 1);
        // Your own inbox and the limits are queued for the mailbox.
        assert!(a.signed_commands().unwrap().len() >= 2);
        s.hold.on = false;
        a.update_settings(s).unwrap();
        a.sync_mailbox_offers().unwrap();
        assert_eq!(a.mailbox_offers().unwrap()[0].state, "stopped");
        // Your record lists your own mailbox, with an inbox that isn't your identity.
        let record = a.identity_record().unwrap();
        assert_eq!(record.mailboxes.len(), 1);
        assert_eq!(record.mailboxes[0].inbox.len(), selfchat_proto::inbox::ID_LEN);
    }

    #[test]
    fn friends_mail_is_held_only_on_ticked_mailboxes() {
        let (dir, dir2) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let (a, _) = core(dir.path());
        let (b, _) = core(dir2.path());
        a.create_account("Alice", "#c8f542").unwrap();
        b.create_account("Bob", "#42d6f5").unwrap();
        a.add_friend(&b.friend_link().unwrap().full).unwrap();
        let (home, cloud) = ("aW5ib3gtbm9kZS1mb3ItdGVzdHMtb25seS0xMjM0NTY", "Y2xvdWQtbm9kZS1mb3ItdGVzdHMtb25seS0xMjM0NTY");
        a.add_mailbox(home, None).unwrap();
        a.add_mailbox(cloud, None).unwrap();
        let mut s = a.state().unwrap().settings;
        s.hold = HoldSettings { on: true, mailboxes: Some(vec![cloud.into()]), ..Default::default() };
        a.update_settings(s.clone()).unwrap();
        a.sync_mailbox_offers().unwrap();
        let offers = a.mailbox_offers().unwrap();
        assert_eq!(offers.len(), 1, "one offer, for the ticked mailbox only");
        // Tick both, home first: a second offer.
        s.hold.mailboxes = Some(vec![home.into(), cloud.into()]);
        a.update_settings(s.clone()).unwrap();
        a.sync_mailbox_offers().unwrap();
        assert_eq!(a.mailbox_offers().unwrap().iter().filter(|o| o.state == "pending").count(), 2);
        // Untick the cloud one: its offer stops, home's stays.
        s.hold.mailboxes = Some(vec![home.into()]);
        a.update_settings(s).unwrap();
        a.sync_mailbox_offers().unwrap();
        let offers = a.mailbox_offers().unwrap();
        assert_eq!(offers.iter().filter(|o| o.state == "pending").count(), 1);
        assert_eq!(offers.iter().filter(|o| o.state == "stopped").count(), 1);
    }
}
