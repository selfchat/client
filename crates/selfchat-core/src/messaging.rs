//! Chats over MLS: creating and joining groups, the outbox, and handling
//! requests from other devices. The network layer ([`crate::net`]) moves
//! bytes; everything that decides what to send or how to store what arrives
//! lives here.
//!
//! How a chat gets its encryption: the device that starts a chat asks each
//! friend device for a key package, creates the MLS group, and sends each a
//! Welcome. If both sides of a DM start at once, two groups exist; both apps
//! keep reading both, and both send through the one whose creator has the
//! lower identity key, so they converge without talking about it.

use selfchat_proto::dm::{self, AppMessage, ChatInfo, MemberInfo, Request, Response};
use selfchat_proto::identity::{DeviceCert, IdentityId, LABEL_IDENTITY};
use selfchat_proto::record::IdentityRecord;
use zeroize::Zeroizing;

use crate::mls::Processed;
use crate::store::{ContactRow, GroupRow, MessageRow, OutboxRow};
use crate::{
    clean_name, color_for, direct_chat_id, now_ms, ChatKind, ChatSummary, Core, CoreEvent, Error, MessageStatus, Result,
    Session, MAX_MESSAGE_CHARS, MAX_TITLE_CHARS,
};

/// Meta key: the server setup token waiting to be used.
const SETUP_TOKEN: &str = "setup_token";

/// Most people a group update or invite may name.
const MAX_GROUP_MEMBERS: usize = 256;

/// Held messages that never become readable are dropped after a week.
const HOLD_MS: i64 = 7 * 24 * 60 * 60 * 1000;
/// Longest wait between delivery attempts to an offline device.
const MAX_BACKOFF_MS: i64 = 5 * 60 * 1000;

/// What the network layer needs to know about this device.
pub struct NetIdentity {
    pub device_secret: Zeroizing<[u8; 32]>,
    pub identity_secret: Zeroizing<[u8; 32]>,
    pub cert: DeviceCert,
}

/// Devices to ask for key packages so they can join a chat.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AddPlan {
    pub chat_id: String,
    pub devices: Vec<String>,
}

/// How a delivery attempt went.
pub enum Delivery {
    Delivered,
    /// Left on the recipient's mailbox server.
    Stored,
    /// The device refused it for good.
    Rejected(String),
    /// Unreachable or busy; try again later.
    RetryLater,
}

pub(crate) fn gid_bytes(hex_id: &str) -> Result<Vec<u8>> {
    hex::decode(hex_id).map_err(|_| Error::UnknownChat)
}

fn refuse(message: impl Into<String>) -> Response {
    Response::Error { message: message.into(), retry: false }
}

/// Key packages handed out and not yet known to be used: (reference, when).
const ISSUED_KEY_PACKAGES: &str = "issued_key_packages";
/// How long a key package handed out is kept for someone to use.
const KEY_PACKAGE_KEEP_MS: i64 = 30 * 24 * 60 * 60 * 1000;
/// The most kept waiting at once.
const MAX_ISSUED_KEY_PACKAGES: usize = 2_000;

impl Core {
    // Building and sending -------------------------------------------------

    /// Devices in a group other than this one.
    pub(crate) fn other_devices(&self, s: &Session, group_id: &str) -> Result<Vec<DeviceCert>> {
        let me = s.my_device();
        Ok(s.mls
            .members(&gid_bytes(group_id)?)?
            .into_iter()
            .filter(|c| c.device != me)
            .collect())
    }

    pub(crate) fn enqueue_mls(&self, s: &Session, group_id: &str, message: &[u8], to: &[DeviceCert], message_id: Option<&str>) -> Result<()> {
        let request = Request::Mls {
            from: s.cert.clone(),
            group: group_id.to_owned(),
            message: dm::encode_bytes(message),
        };
        let json = serde_json::to_string(&request)?;
        let now = now_ms();
        for d in to {
            s.store.enqueue(&d.device, &json, message_id, now)?;
        }
        Ok(())
    }

    /// Encrypts an application message for the chat's active group and
    /// queues it for every other device. False if encryption isn't set up.
    pub(crate) fn send_app(&self, s: &Session, chat_id: &str, msg: &AppMessage, message_id: Option<&str>) -> Result<bool> {
        // A group you haven't joined (or declined) hears nothing from you.
        if Self::invite_open_or_declined(s, chat_id)? {
            return Ok(false);
        }
        let Some(group) = s.store.active_group(chat_id)? else {
            return Ok(false);
        };
        let others = self.other_devices(s, &group.group_id)?;
        if others.is_empty() {
            return Ok(false);
        }
        let ct = s.mls.encrypt(&gid_bytes(&group.group_id)?, &serde_json::to_vec(msg)?)?;
        s.save_mls()?;
        self.enqueue_mls(s, &group.group_id, &ct, &others, message_id)?;
        Ok(true)
    }

    /// Encrypts and queues your messages that were waiting for encryption
    /// to be set up.
    pub(crate) fn flush_unqueued(&self, s: &Session, chat_id: &str) -> Result<()> {
        for m in s.store.unqueued(chat_id, &s.me())? {
            let msg = Self::text_of(&m);
            if !self.send_app(s, chat_id, &msg, Some(&m.id))? {
                break;
            }
            s.store.set_queued(&m.id)?;
        }
        Ok(())
    }

    pub(crate) fn send_read_receipt(&self, s: &Session, chat_id: &str) -> Result<()> {
        // Someone you haven't accepted doesn't learn you've read it.
        if self.blocked_in_direct(s, chat_id)?.is_some() || self.is_quiet(s, chat_id)? {
            return Ok(());
        }
        let latest = s.store.latest_incoming(chat_id, &s.me())?;
        if latest > s.store.read_sent_up_to(chat_id)? && self.send_app(s, chat_id, &AppMessage::Read { up_to: latest }, None)? {
            s.store.set_read_sent_up_to(chat_id, latest)?;
        }
        Ok(())
    }

    pub(crate) fn broadcast_profile(&self, s: &Session, p: &crate::Profile) -> Result<()> {
        for chat in s.store.chats()? {
            if s.store.chat_left_at(&chat.id)?.is_none() {
                let msg = self.profile_for(s, &chat.id, p)?;
                self.send_app(s, &chat.id, &msg, None)?;
            }
        }
        Ok(())
    }

    /// A direct chat with someone who isn't your friend, whom you share no
    /// group with, and whose only communities with you have more than
    /// [`crate::SMALL_GROUP`] people.
    fn only_big_communities(&self, s: &Session, chat_id: &str) -> Result<bool> {
        if s.store.chat_kind(chat_id)?.as_deref() != Some("direct") {
            return Ok(false);
        }
        let me = s.me();
        let Some(them) = s.store.chat_members(chat_id)?.into_iter().find(|m| *m != me) else { return Ok(false) };
        if !s.store.is_contact_hidden(&them)? || s.store.shares_group(&them)? {
            return Ok(false);
        }
        let shared = s.store.shared_communities(&them)?;
        Ok(!shared.is_empty() && shared.iter().all(|(_, size)| *size > crate::SMALL_GROUP))
    }

    /// Your profile for one chat. With "Your profile: friends only", a chat
    /// with anyone who isn't your friend gets only your name and colour;
    /// what they already had stays as it was.
    pub(crate) fn profile_for(&self, s: &Session, chat_id: &str, p: &crate::Profile) -> Result<AppMessage> {
        let msg = Self::profile_message(p);
        match s.store.settings()?.privacy.profile_now() {
            crate::ProfileTo::Groups => return Ok(msg),
            // Small groups get it too; bigger ones only from friends. A
            // direct chat with someone you know only from big communities
            // counts as one of those communities.
            crate::ProfileTo::SmallGroups
                if s.store.chat_members(chat_id)?.len() <= crate::SMALL_GROUP && !self.only_big_communities(s, chat_id)? =>
            {
                return Ok(msg)
            }
            _ => {}
        }
        let me = s.me();
        let mut strangers = false;
        for m in s.store.chat_members(chat_id)? {
            if m != me && s.store.is_contact_hidden(&m)? {
                strangers = true;
                break;
            }
        }
        Ok(if strangers { AppMessage::Profile { name: p.name.clone(), color: p.color.clone(), avatar: None, about: None, status: None, banner: None, name_color: Some(p.name_color.clone().unwrap_or_default()) } } else { msg })
    }

    /// Your profile as sent to chats: everything set, so "" and an empty
    /// status clear what friends had.
    pub(crate) fn profile_message(p: &crate::Profile) -> AppMessage {
        let empty = crate::CustomStatus { text: String::new(), emoji: None, until: None };
        AppMessage::Profile {
            name: p.name.clone(),
            color: p.color.clone(),
            avatar: Some(p.avatar.clone().unwrap_or_default()),
            about: Some(p.about.clone().unwrap_or_default()),
            status: Some(p.status.clone().filter(crate::status_live).unwrap_or(empty).into()),
            banner: Some(p.banner.clone().unwrap_or_default()),
            name_color: Some(p.name_color.clone().unwrap_or_default()),
        }
    }

    pub(crate) fn chat_info(&self, s: &Session, chat_id: &str) -> Result<ChatInfo> {
        let chat = s.store.chats()?.into_iter().find(|c| c.id == chat_id).ok_or(Error::UnknownChat)?;
        let me = s.me();
        let profile = s.profile()?;
        let members = chat
            .members
            .iter()
            .map(|id| {
                if *id == me {
                    Ok(MemberInfo { identity: me.clone(), name: profile.name.clone(), color: profile.color.clone() })
                } else {
                    let c = s.store.contact(id)?;
                    Ok(MemberInfo {
                        identity: id.clone(),
                        name: c.as_ref().map(|c| c.name.clone()).unwrap_or_default(),
                        color: c.map(|c| c.color).unwrap_or_else(|| "#6c7168".into()),
                    })
                }
            })
            .collect::<Result<Vec<_>>>()?;
        let group = chat.kind == "group";
        Ok(ChatInfo {
            owner: if group { s.store.chat_creator(&chat.id)? } else { None },
            grants: if group { s.store.chat_grants(&chat.id)? } else { Vec::new() },
            id: chat.id,
            kind: if group { dm::ChatKind::Group } else { dm::ChatKind::Direct },
            title: chat.title,
            members,
        })
    }

    // Group chats ------------------------------------------------------------

    /// Starts a group chat with some of your friends.
    pub fn create_group_chat(&self, title: &str, members: &[String]) -> Result<ChatSummary> {
        self.keep_words_safe(title)?;
        let summary = self.with(|s| {
            let me = s.me();
            let mut ids: Vec<&str> = vec![&me];
            for m in members {
                if *m != me && s.store.contact(m)?.is_some() && !ids.contains(&m.as_str()) {
                    ids.push(m);
                }
            }
            if ids.len() < 2 {
                return Err(Error::EmptyGroup);
            }
            let title: String = title.trim().chars().take(MAX_TITLE_CHARS).collect();
            let chat_id = hex::encode(rand::random::<[u8; 16]>());
            s.store.transaction(|st| {
                st.ensure_chat(&chat_id, ChatKind::Group, &ids, now_ms())?;
                st.set_chat_title(&chat_id, (!title.is_empty()).then_some(title.as_str()))?;
                st.set_chat_creator(&chat_id, &me)
            })?;
            self.summary(s, &chat_id)
        })?;
        self.emit(CoreEvent::Chats);
        self.wake();
        Ok(summary)
    }

    /// Adds a friend to a group chat. They join once their device answers.
    pub fn add_to_group(&self, chat_id: &str, identity: &str) -> Result<ChatSummary> {
        let summary = self.with(|s| {
            let chat = s.store.chats()?.into_iter().find(|c| c.id == chat_id).ok_or(Error::UnknownChat)?;
            if chat.kind != "group" || s.store.chat_left_at(chat_id)?.is_some() {
                return Err(Error::UnknownChat);
            }
            if s.store.contact(identity)?.is_none() {
                return Err(Error::UnknownContact);
            }
            self.require(s, chat_id, |r| r.add_people, "Only the group's owner, or people they allow, can add people.")?;
            let me = s.me();
            s.store.ensure_chat(chat_id, ChatKind::Group, &[&me, identity], now_ms())?;
            s.store.add_pending(chat_id, identity)?;
            self.summary(s, chat_id)
        })?;
        self.emit(CoreEvent::Chats);
        self.wake();
        Ok(summary)
    }

    /// Removes someone from a group chat, on every device.
    pub fn remove_from_group(&self, chat_id: &str, identity: &str) -> Result<ChatSummary> {
        let summary = self.with(|s| {
            self.require(s, chat_id, |r| r.remove_people, "Only the group's owner, or people they allow, can remove people.")?;
            if s.store.chat_creator(chat_id)?.as_deref() == Some(identity) {
                return Err(Error::Protocol("The group's owner can't be removed.".into()));
            }
            s.store.remove_chat_member(chat_id, identity)?;
            let mut grants = s.store.chat_grants(chat_id)?;
            grants.retain(|g| g.identity != identity);
            s.store.set_chat_grants(chat_id, &grants)?;
            s.store.remove_pending(chat_id, identity)?;
            if let Some(g) = s.store.active_group(chat_id)? {
                let everyone = self.other_devices(s, &g.group_id)?;
                if let Some(commit) = s.mls.remove_identity(&gid_bytes(&g.group_id)?, identity)? {
                    s.save_mls()?;
                    self.enqueue_mls(s, &g.group_id, &commit, &everyone, None)?;
                }
                let info = self.chat_info(s, chat_id)?;
                self.send_app(s, chat_id, &AppMessage::Chat { info }, None)?;
            }
            self.summary(s, chat_id)
        })?;
        self.emit(CoreEvent::Chats);
        self.wake();
        Ok(summary)
    }

    pub fn rename_group(&self, chat_id: &str, title: &str) -> Result<ChatSummary> {
        self.keep_words_safe(title)?;
        let summary = self.with(|s| {
            self.require(s, chat_id, |r| r.edit_group, "Only the group's owner, or people they allow, can rename it.")?;
            let title: String = title.trim().chars().take(MAX_TITLE_CHARS).collect();
            s.store.set_chat_title(chat_id, (!title.is_empty()).then_some(title.as_str()))?;
            let info = self.chat_info(s, chat_id)?;
            self.send_app(s, chat_id, &AppMessage::Chat { info }, None)?;
            self.summary(s, chat_id)
        })?;
        self.emit(CoreEvent::Chats);
        self.wake();
        Ok(summary)
    }

    // For the network layer ----------------------------------------------

    pub fn net_identity(&self) -> Result<NetIdentity> {
        self.with(|s| {
            Ok(NetIdentity {
                device_secret: s.device.to_bytes(),
                identity_secret: s.words.derive(LABEL_IDENTITY),
                cert: s.cert.clone(),
            })
        })
    }

    /// What this identity publishes to the DHT: its devices.
    pub fn identity_record(&self) -> Result<IdentityRecord> {
        self.with(|s| {
            Ok(IdentityRecord {
                devices: std::iter::once(s.my_device())
                    .chain(s.store.my_devices()?.into_iter().map(|d| d.device))
                    .collect(),
                nodes: s.store.nodes()?.into_iter().map(|n| n.id).collect(),
                mailboxes: self.my_mailboxes(s)?,
                moved: None,
            })
        })
    }

    /// Every known device of every friend, and your other devices: who
    /// hears your status. People who aren't friends hear it only when they
    /// share a group with you and "Your profile" includes groups.
    pub fn contact_devices(&self) -> Result<Vec<String>> {
        self.with(|s| {
            let privacy = s.store.settings()?.privacy;
            // People in your groups hear your status only when they may see
            // your profile, and "Show when I'm online" isn't friends only.
            let groups_too = privacy.profile_now() != crate::ProfileTo::Friends && privacy.online_to == crate::OnlineTo::Everyone;
            Ok(s.store
                .contacts()?
                .into_iter()
                .filter(|c| !Self::is_blocked(s, &c.identity_id))
                .filter(|c| {
                    !s.store.is_contact_hidden(&c.identity_id).unwrap_or(true)
                        || (groups_too && s.store.shares_group(&c.identity_id).unwrap_or(false))
                })
                .flat_map(|c| c.devices)
                .chain(s.store.my_devices()?.into_iter().map(|d| d.device))
                .collect())
        })
    }

    /// Friends' devices in a chat, for typing signals.
    pub fn typing_targets(&self, chat_id: &str) -> Result<Vec<String>> {
        self.with(|s| {
            if Self::invite_open_or_declined(s, chat_id)? || !s.store.settings()?.privacy.show_typing {
                return Ok(Vec::new());
            }
            let me = s.me();
            if let Some(g) = s.store.active_group(chat_id)? {
                return Ok(s
                    .mls
                    .members(&gid_bytes(&g.group_id)?)?
                    .into_iter()
                    .filter(|c| c.identity != me && !Self::is_blocked(s, &c.identity))
                    .map(|c| c.device)
                    .collect());
            }
            let mut out = Vec::new();
            for id in s.store.chat_members(chat_id)?.into_iter().filter(|m| *m != me && !Self::is_blocked(s, m)) {
                out.extend(s.store.contact(&id)?.map(|c| c.devices).unwrap_or_default());
            }
            Ok(out)
        })
    }

    /// Your other devices.
    pub fn my_other_devices(&self) -> Result<Vec<String>> {
        self.with(|s| Ok(s.store.my_devices()?.into_iter().map(|d| d.device).collect()))
    }

    pub fn contact_identities(&self) -> Result<Vec<String>> {
        self.with(|s| Ok(s.store.contacts()?.into_iter().map(|c| c.identity_id).filter(|i| !Self::is_blocked(s, i)).collect()))
    }

    /// Remembers a friend's mailbox servers, from their identity record.
    pub fn set_contact_nodes(&self, identity: &str, nodes: &[String]) -> Result<()> {
        self.with(|s| s.store.set_contact_nodes(identity, nodes))
    }

    /// The mailbox servers of the friend a device belongs to.
    pub fn nodes_for_device(&self, device: &str) -> Result<Vec<String>> {
        self.with(|s| {
            if s.store.may_be_my_device(device)? {
                return Ok(s.store.nodes()?.into_iter().map(|n| n.id).collect());
            }
            match s.store.identity_of_device(device)? {
                Some(identity) => s.store.contact_nodes(&identity),
                None => Ok(vec![]),
            }
        })
    }

    /// Whether `device` belongs to someone you blocked.
    pub fn device_blocked(&self, device: &str) -> bool {
        self.with(|s| Ok(s.store.identity_of_device(device)?.is_some_and(|identity| Self::is_blocked(s, &identity)))).unwrap_or(true)
    }

    pub fn identity_of_device(&self, device: &str) -> Result<Option<String>> {
        self.with(|s| {
            if s.store.may_be_my_device(device)? {
                return Ok(Some(s.me()));
            }
            s.store.identity_of_device(device)
        })
    }

    // Your mailbox servers -----------------------------------------------------

    pub fn mailboxes(&self) -> Result<Vec<crate::Mailbox>> {
        let now = now_ms();
        let selfchats = crate::selfchat_mailbox_id();
        self.with(|s| {
            let me = s.my_device();
            let devices = s.store.my_devices()?;
            Ok(s.store
                .nodes()?
                .into_iter()
                .map(|n| {
                    let builtin_on = n
                        .builtin_device
                        .as_deref()
                        .filter(|d| *d != me)
                        .map(|d| devices.iter().find(|x| x.device == d).map_or_else(|| "another device".to_owned(), |x| x.name.clone()));
                    crate::Mailbox {
                        online: n.last_seen.is_some_and(|t| now - t < 2 * 60 * 1000),
                        builtin: n.builtin_device.as_deref() == Some(me.as_str()),
                        builtin_on,
                        selfchat: selfchats.as_deref() == Some(n.id.as_str()),
                        id: n.id,
                        name: n.name,
                        features: n.features,
                        added_at: n.added_at,
                        last_seen: n.last_seen,
                    }
                })
                .collect())
        })
    }

    /// Node ids and relay hints, for the network layer.
    pub fn mailbox_addresses(&self) -> Result<Vec<(String, Option<String>)>> {
        self.with(|s| Ok(s.store.nodes()?.into_iter().map(|n| (n.id, n.relay)).collect()))
    }

    /// Removes a mailbox here and on all your other devices.
    pub fn remove_node(&self, id: &str) -> Result<()> {
        self.remove_mailbox(id)
    }

    /// Names one of your mailboxes, or clears its name. The name is kept on
    /// the mailbox, so all your devices see it.
    pub fn rename_mailbox(&self, id: &str, name: Option<&str>) -> Result<()> {
        let name = name.map(str::trim).filter(|n| !n.is_empty()).map(str::to_owned);
        if name.as_ref().is_some_and(|n| n.chars().count() > selfchat_proto::mailbox::MAX_NAME_CHARS) {
            return Err(Error::Protocol(format!(
                "Keep the name to {} characters or fewer.",
                selfchat_proto::mailbox::MAX_NAME_CHARS
            )));
        }
        self.with(|s| {
            s.store.nodes()?.iter().find(|n| n.id == id).ok_or(Error::Protocol("That mailbox is gone.".into()))?;
            s.store.set_node_info(id, name.as_deref(), None)?;
            s.store.queue_command(id, &selfchat_proto::mailbox::OwnerCommand::SetName { name: name.clone() })
        })?;
        self.emit(CoreEvent::Network);
        self.wake();
        Ok(())
    }

    /// Lets the friends one of your mailboxes holds mail for search GIFs
    /// through it, or stops it.
    pub fn share_mailbox_gifs(&self, id: &str, on: bool) -> Result<()> {
        self.with(|s| {
            let node = s.store.nodes()?.into_iter().find(|n| n.id == id).ok_or(Error::Protocol("That mailbox is gone.".into()))?;
            // Shown at once; the server says the same once it has the command.
            let mut features: Vec<String> = node.features.into_iter().filter(|f| f != "gifsForFriends").collect();
            if on {
                features.push("gifsForFriends".into());
            }
            s.store.set_node_features(id, &features)?;
            s.store.queue_command(id, &selfchat_proto::mailbox::OwnerCommand::ShareGifs { on })
        })?;
        self.emit(CoreEvent::Network);
        self.wake();
        Ok(())
    }

    /// Tells a mailbox to forget one of your devices: it can't collect mail
    /// or backups there any more.
    pub fn forget_mailbox_device(&self, node: &str, device: &str) -> Result<()> {
        self.with(|s| s.store.queue_command(node, &selfchat_proto::mailbox::OwnerCommand::Unpair { device: device.to_owned() }))?;
        self.wake();
        Ok(())
    }

    /// What a mailbox said about itself: its name (None: it has none).
    pub fn set_mailbox_info(&self, id: &str, name: Option<&str>, features: Option<&[String]>) -> Result<()> {
        self.with(|s| s.store.set_node_info(id, name, features))?;
        self.sync_wake();
        self.sync_siblings();
        Ok(())
    }

    /// The name a mailbox server just reported. The name this device
    /// remembers stays when the server says nothing: an older server has no
    /// names, and a rename that hasn't reached the server yet is still
    /// queued, so neither may turn a named server back into an unnamed one.
    pub fn mailbox_reported_name(&self, id: &str, name: Option<&str>) -> Result<()> {
        self.with(|s| {
            let Some(node) = s.store.nodes()?.into_iter().find(|n| n.id == id) else { return Ok(()) };
            let renaming = s.store.queued_commands()?.iter().any(|(_, n, c)| {
                n == id && matches!(c, selfchat_proto::mailbox::OwnerCommand::SetName { .. })
            });
            let knows_names = node.features.iter().any(|f| f == "name");
            if renaming || (name.is_none() && !knows_names) {
                return Ok(());
            }
            s.store.set_node_info(id, name, None)
        })
    }

    /// What a mailbox can do, keeping the name this device remembers.
    pub fn set_mailbox_features(&self, id: &str, features: &[String]) -> Result<()> {
        self.with(|s| s.store.set_node_features(id, features))?;
        // A mailbox that now takes wake-ups is told where to wake this device,
        // and one that can copy others is told about them.
        self.sync_wake();
        self.sync_siblings();
        Ok(())
    }

    /// The server setup waiting for a server to connect, if any (still valid).
    pub fn pending_setup(&self) -> Result<Option<selfchat_proto::setup::SetupToken>> {
        self.with(|s| {
            let token = s.store.meta(SETUP_TOKEN)?.and_then(|t| selfchat_proto::setup::SetupToken::decode(&t).ok());
            Ok(token.filter(|t| t.expires > now_ms()))
        })
    }

    /// Keeps (or drops) the server setup token until a server uses it.
    pub fn set_pending_setup(&self, token: Option<&selfchat_proto::setup::SetupToken>) -> Result<()> {
        self.with(|s| match token {
            Some(t) => s.store.set_meta(SETUP_TOKEN, &t.encode()),
            None => s.store.delete_meta(SETUP_TOKEN),
        })
    }

    pub(crate) fn mailbox_seen(&self, id: &str) {
        let _ = self.with(|s| s.store.node_seen(id, now_ms()));
    }

    /// Fresh key packages to leave on a node (base64).
    pub fn fresh_key_packages(&self, n: usize) -> Result<Vec<String>> {
        self.with(|s| {
            let kps = (0..n).map(|_| Self::issue_key_package(s).map(|k| dm::encode_bytes(&k))).collect::<Result<Vec<_>>>()?;
            s.save_mls()?;
            Ok(kps)
        })
    }

    /// Handles a request that came through a mailbox server rather than from
    /// the device itself. Certificates are public, so `signed` says whether
    /// the device the certificate names signed this mail (see
    /// [`crate::mail`]). Unsigned mail is only read when the encryption
    /// checks who sent it: MLS messages.
    pub fn handle_relayed(&self, req: Request, signed: bool) -> Response {
        let from = req.from().clone();
        if !from.verify() {
            return refuse("This certificate doesn't check out.");
        }
        match req {
            // Only meaningful live.
            Request::Ping { .. } | Request::Presence { .. } | Request::KeyPackage { .. } => Response::Ok,
            other @ Request::Mls { .. } => self.handle_verified(&from, other, signed),
            _ if !signed => refuse("Mail from a mailbox must be signed by the device that sent it."),
            other => self.handle_verified(&from, other, true),
        }
    }

    /// Learns a friend's devices from their identity record.
    pub fn add_contact_devices(&self, identity: &str, devices: &[String]) -> Result<()> {
        let added = self.with(|s| {
            let Some(mut c) = s.store.contact(identity)? else { return Ok(false) };
            let before = c.devices.len();
            for d in devices {
                if !c.devices.contains(d) && !s.store.is_device_removed(d)? && s.store.device_removal(identity, d)?.is_none() {
                    c.devices.push(d.clone());
                }
            }
            if c.devices.len() == before {
                return Ok(false);
            }
            s.store.put_contact(&c)?;
            Ok(true)
        })?;
        if added {
            self.wake();
        }
        Ok(())
    }

    /// Chats with devices that should be added to their group by this
    /// device: everyone, for a chat with no group yet; anyone missing, for a
    /// group this identity created; and people added here by hand.
    pub fn add_plans(&self) -> Result<Vec<AddPlan>> {
        self.with(|s| {
            let me = s.me();
            let my_device = s.my_device();
            let mine: Vec<String> = s.store.my_devices()?.into_iter().map(|d| d.device).collect();
            let now = now_ms();
            let mut plans = Vec::new();
            for chat in s.store.chats()? {
                if s.store.chat_left_at(&chat.id)?.is_some() {
                    continue;
                }
                let group = s.store.active_group(&chat.id)?;
                if group.is_none() && chat.kind == "direct" && Self::not_written_yet(s, &chat.id)? {
                    continue;
                }
                // A newly linked device waits for your other devices to add
                // it, rather than starting a second group.
                if group.is_none()
                    && s.store.awaiting_welcome(&chat.id)?.is_some_and(|t| now - t < crate::devices::AWAIT_WELCOME_MS)
                {
                    continue;
                }
                let roster: Vec<String> = match &group {
                    Some(g) => s.mls.members(&gid_bytes(&g.group_id)?)?.into_iter().map(|c| c.device).collect(),
                    None => vec![],
                };
                let pending: Vec<String> = s
                    .store
                    .pending_adds()?
                    .into_iter()
                    .filter(|(c, _)| *c == chat.id)
                    .map(|(_, i)| i)
                    .collect();
                let wanted: Vec<&String> = chat
                    .members
                    .iter()
                    .filter(|m| **m != me)
                    .filter(|m| match &group {
                        None => true,
                        Some(g) => g.creator == me || pending.contains(m),
                    })
                    .collect();
                let mut devices = Vec::new();
                for identity in wanted {
                    let known = s.store.contact(identity)?.map(|c| c.devices).unwrap_or_default();
                    let mut missing: Vec<String> = known.into_iter().filter(|d| !roster.contains(d)).collect();
                    missing.retain(|d| !s.store.is_device_removed(d).unwrap_or(true));
                    if missing.is_empty() && group.is_some() {
                        s.store.remove_pending(&chat.id, identity)?;
                    }
                    devices.extend(missing);
                }
                // Your own devices: when starting the group, all of them;
                // later, the first of yours in the group adds any missing.
                let my_leader = roster
                    .iter()
                    .filter(|d| **d == my_device || mine.contains(d))
                    .min()
                    .is_some_and(|d| *d == my_device);
                if group.is_none() || my_leader {
                    devices.extend(mine.iter().filter(|d| !roster.contains(d)).cloned());
                }
                if !devices.is_empty() {
                    plans.push(AddPlan { chat_id: chat.id, devices });
                }
            }
            Ok(plans)
        })
    }

    /// Someone's own device removed one of their devices from a chat (or
    /// added it back): remember it, so this device never adds a device its
    /// owner removed (a lost or stolen one), and drop it from their devices.
    /// Linking it again is them adding it back, which clears it.
    fn note_device_changes(&self, s: &Session, by: &DeviceCert, added: &[DeviceCert], removed: &[DeviceCert]) -> Result<()> {
        let owner = Self::current_id(s, &by.identity);
        // Your own devices hear through your own notes.
        if owner == s.me() {
            return Ok(());
        }
        let theirs = |c: &&DeviceCert| Self::current_id(s, &c.identity) == owner;
        for c in removed.iter().filter(theirs) {
            s.store.mark_device_removed(&c.device, now_ms())?;
            if let Some(mut row) = s.store.contact(&owner)? {
                if row.devices.contains(&c.device) {
                    row.devices.retain(|d| *d != c.device);
                    s.store.put_contact(&row)?;
                }
            }
        }
        for c in added.iter().filter(theirs) {
            s.store.unmark_device_removed(&c.device)?;
            s.store.forget_device_removal(&owner, &c.device)?;
        }
        Ok(())
    }

    /// Adds devices that answered with key packages, creating the chat's
    /// group if it has none, and queues the Welcomes and the commit.
    pub fn apply_key_packages(&self, chat_id: &str, key_packages: &[Vec<u8>]) -> Result<()> {
        self.with(|s| {
            let me = s.me();
            let chat = s.store.chats()?.into_iter().find(|c| c.id == chat_id).ok_or(Error::UnknownChat)?;
            // The chat may have been left or deleted while the key packages
            // were on their way: it never gets a new group then.
            if s.store.chat_left_at(chat_id)?.is_some() {
                return Ok(());
            }
            let group = match s.store.active_group(chat_id)? {
                Some(g) => g,
                None => {
                    let g = GroupRow {
                        group_id: hex::encode(rand::random::<[u8; 16]>()),
                        chat_id: chat_id.to_owned(),
                        creator: me.clone(),
                        active: true,
                    };
                    s.mls.create_group(&gid_bytes(&g.group_id)?)?;
                    s.store.put_group(&g, now_ms())?;
                    s.store.set_chat_creator(chat_id, &me)?;
                    g
                }
            };
            let gid = gid_bytes(&group.group_id)?;
            let roster: Vec<String> = s.mls.members(&gid)?.into_iter().map(|c| c.device).collect();
            let existing = self.other_devices(s, &group.group_id)?;
            let mut kps = Vec::new();
            let mut new_certs = Vec::new();
            for bytes in key_packages {
                let (kp, cert) = match s.mls.validate_key_package(bytes) {
                    Ok(v) => v,
                    Err(e) => {
                        tracing::warn!(error = %e, "ignored a key package");
                        continue;
                    }
                };
                // Only devices of people in this chat, only once, and never
                // one its owner removed.
                if !chat.members.contains(&cert.identity)
                    || roster.contains(&cert.device)
                    || s.store.is_device_removed(&cert.device)?
                    || Self::is_refused(s, &cert)?
                    || new_certs.iter().any(|c: &DeviceCert| c.device == cert.device)
                {
                    continue;
                }
                kps.push(kp);
                new_certs.push(cert);
            }
            if kps.is_empty() {
                s.save_mls()?;
                return Ok(());
            }
            let (commit, welcome) = s.mls.add_members(&gid, &kps)?;
            s.save_mls()?;
            if !existing.is_empty() {
                self.enqueue_mls(s, &group.group_id, &commit, &existing, None)?;
            }
            let info = self.chat_info(s, chat_id)?;
            for cert in &new_certs {
                // Each person's copy carries what a first contact to them needs.
                let first = (cert.identity != s.me()).then(|| Self::first_contact_for(s, &cert.identity)).transpose()?;
                let request = serde_json::to_string(&Request::Welcome {
                    from: s.cert.clone(),
                    welcome: dm::encode_bytes(&welcome),
                    chat: info.clone(),
                    first,
                })?;
                s.store.enqueue(&cert.device, &request, None, now_ms())?;
            }
            if chat.kind == "group" {
                self.send_app(s, chat_id, &AppMessage::Chat { info }, None)?;
            }
            // Whoever just joined learns which devices aren't yours.
            if new_certs.iter().any(|c| c.identity != me) {
                self.tell_removals(s, chat_id)?;
            }
            self.flush_unqueued(s, chat_id)
        })?;
        self.emit(CoreEvent::Chats);
        self.wake();
        Ok(())
    }

    /// The next request for each device whose turn has come.
    pub fn outbox_due(&self, now: i64) -> Result<Vec<OutboxRow>> {
        self.with(|s| s.store.outbox_heads(now))
    }

    pub fn outbox_head(&self, device: &str) -> Result<Option<OutboxRow>> {
        self.with(|s| s.store.outbox_head(device))
    }

    /// Records how sending one outbox row went.
    pub fn outbox_result(&self, row: &OutboxRow, outcome: Delivery) -> Result<()> {
        let changed_chat = self.with(|s| {
            let mut changed = None;
            match outcome {
                Delivery::Delivered => {
                    s.store.outbox_delete(row.seq)?;
                    if let Some(id) = &row.message_id {
                        s.store.mark_reached(id)?;
                        if Self::note_receipt(s, id, &row.device, false)? {
                            changed = s.store.message_chat(id)?;
                        }
                        let status = s.store.message_status(id)?;
                        if matches!(status.as_deref(), Some("waiting" | "stored")) && !Self::someone_still_waiting(s, id)? {
                            s.store.set_status(id, MessageStatus::Delivered)?;
                            changed = s.store.message_chat(id)?;
                        }
                    }
                }
                Delivery::Stored => {
                    s.store.outbox_delete(row.seq)?;
                    if let Some(id) = &row.message_id {
                        s.store.mark_reached(id)?;
                        if Self::note_receipt(s, id, &row.device, true)? {
                            changed = s.store.message_chat(id)?;
                        }
                        if s.store.message_status(id)?.as_deref() == Some("waiting") && !Self::someone_still_waiting(s, id)? {
                            s.store.set_status(id, MessageStatus::Stored)?;
                            changed = s.store.message_chat(id)?;
                        }
                    }
                }
                Delivery::Rejected(reason) => {
                    tracing::warn!(device = %row.device, %reason, "a device refused a message");
                    s.store.outbox_delete(row.seq)?;
                    if let Some(id) = &row.message_id {
                        let was = s.store.message_status(id)?;
                        s.store.set_status(id, MessageStatus::Failed)?;
                        changed = s.store.message_chat(id)?;
                        if was.as_deref() != Some("failed") {
                            if let Some(chat_id) = changed.clone() {
                                self.emit(CoreEvent::SendFailed { chat_id });
                            }
                        }
                    }
                }
                Delivery::RetryLater => {
                    let attempts = row.attempts + 1;
                    let wait = (2_000i64 << attempts.min(10)).min(MAX_BACKOFF_MS);
                    s.store.outbox_retry_later(row.seq, attempts, now_ms() + wait)?;
                }
            }
            Ok(changed)
        })?;
        if let Some(chat_id) = changed_chat {
            self.emit(CoreEvent::Messages { chat_id });
            self.emit(CoreEvent::Chats);
        }
        let outbox = self.with(|s| s.store.outbox_len()).unwrap_or(0);
        self.update_network(|n| n.outbox = outbox as u32);
        Ok(())
    }

    /// Records that a device of someone a message went to has it (`stored`:
    /// on their mailbox server). True if that person's receipt changed.
    fn note_receipt(s: &Session, message_id: &str, device: &str, stored: bool) -> Result<bool> {
        let Some(chat) = s.store.message_chat(message_id)? else { return Ok(false) };
        let Some(group) = s.store.active_group(&chat)? else { return Ok(false) };
        let Some(identity) = s.mls.members(&gid_bytes(&group.group_id)?)?.into_iter().find(|c| c.device == device).map(|c| c.identity)
        else {
            return Ok(false);
        };
        if identity == s.me() {
            return Ok(false);
        }
        s.store.mark_receipt(message_id, &identity, stored, now_ms())
    }

    /// Whether someone else in a message's chat hasn't got it on any of their
    /// devices yet (directly or on a mailbox). A message is delivered once
    /// each person has it somewhere: their devices that were off, and your
    /// own other devices, catch up in the background without holding it at
    /// "waiting".
    fn someone_still_waiting(s: &Session, message_id: &str) -> Result<bool> {
        let left: std::collections::HashSet<String> = s.store.outbox_devices_for_message(message_id)?.into_iter().collect();
        if left.is_empty() {
            return Ok(false);
        }
        let Some(chat) = s.store.message_chat(message_id)? else { return Ok(false) };
        let Some(group) = s.store.active_group(&chat)? else { return Ok(true) };
        let me = s.me();
        // Each other person, and whether any of their devices has it.
        let mut reached: std::collections::HashMap<String, bool> = std::collections::HashMap::new();
        for c in s.mls.members(&gid_bytes(&group.group_id)?)? {
            if c.identity == me {
                continue;
            }
            *reached.entry(c.identity).or_default() |= !left.contains(&c.device);
        }
        Ok(reached.values().any(|r| !r))
    }

    /// A device got in touch, so it's probably reachable: try its queue now.
    pub fn device_seen(&self, device: &str) {
        let _ = self.with(|s| s.store.outbox_wake(device));
    }

    // Receiving --------------------------------------------------------------

    /// Answers one request from another device. `remote` is the device id
    /// iroh authenticated.
    pub fn handle_request(&self, remote: &str, req: Request) -> Response {
        let from = req.from().clone();
        if !from.verify() || from.device != remote {
            return refuse("This device's certificate doesn't match the connection.");
        }
        self.handle_verified(&from, req, true)
    }

    /// `proven`: the device `from` names sent this (it's the connection's
    /// device, or it signed the mail). Unproven requests (unsigned MLS
    /// messages from a mailbox) teach nothing about devices.
    fn handle_verified(&self, from: &DeviceCert, req: Request, proven: bool) -> Response {
        let mut removed_session = None;
        let result = self.with(|s| {
            // Someone who replaced their recovery words: their old key only
            // from devices already known as theirs.
            let Some(from) = Self::admit(s, from)? else {
                return Ok((refuse("That account moved to a new key."), vec![]));
            };
            // A device you removed stays out, whatever it sends, until you
            // link it again.
            if from.identity == s.me() && s.store.is_device_removed(&from.device)? {
                return Ok((refuse("This device was removed from the account."), vec![]));
            }
            // A device its owner took off their account, wherever it asks.
            if from.identity != s.me() {
                if Self::is_refused(s, &from)? {
                    return Ok((refuse("This device was removed from its account."), vec![]));
                }
                if proven {
                    // Added again since, with a newer certificate.
                    s.store.forget_device_removal(&from.identity, &from.device)?;
                }
            }
            if proven {
                s.store.outbox_wake(&from.device)?;
            }
            if proven && from.identity == s.me() && from.device != s.my_device() {
                // Another device of yours. Its certificate is signed by your
                // account key, so it is yours even if this one hasn't met it.
                if !s.store.is_my_device(&from.device)? {
                    self.meet_my_device(s, &from)?;
                }
                s.store.my_device_seen(&from.device, now_ms())?;
            }
            let blocked = from.identity != s.me() && Self::is_blocked(s, &from.identity);
            match req {
                Request::Ping { .. } => Ok((Response::Ok, vec![])),
                Request::Presence { .. } if blocked => Ok((Response::Ok, vec![])),
                Request::Typing { .. } if blocked => Ok((Response::Ok, vec![])),
                Request::KeyPackage { .. } | Request::Blob { .. } if blocked => Ok((refuse("Not available."), vec![])),
                // Nobody you blocked can start a chat with you or add you to a group.
                Request::Welcome { .. } if blocked => Ok((refuse("Not available."), vec![])),
                Request::Presence { presence, .. } => {
                    let p = match presence.state {
                        dm::PresenceState::Online => crate::Presence::Online,
                        dm::PresenceState::Away => crate::Presence::Away,
                        dm::PresenceState::Busy => crate::Presence::Busy,
                        dm::PresenceState::Offline => crate::Presence::Offline,
                    };
                    // Going offline ends the game too.
                    let game = presence.game.filter(|_| p != crate::Presence::Offline);
                    self.set_presence(&from.identity, &from.device, p, game, presence.ttl);
                    Ok((Response::Ok, vec![]))
                }
                Request::KeyPackage { ref first, .. } if !Self::first_contact_allowed(s, &from.identity, first.as_ref())? => {
                    Ok((refuse("Not available."), vec![]))
                }
                Request::KeyPackage { .. } => {
                    let friend = from.identity == s.me() || s.store.contact(&from.identity)?.is_some_and(|_| !s.store.is_contact_hidden(&from.identity).unwrap_or(true));
                    if !self.key_packages_given.lock().unwrap_or_else(|p| p.into_inner()).take(&from.identity, friend, now_ms()) {
                        return Ok((Response::Error { message: "Too many requests. Try again later.".into(), retry: true }, vec![]));
                    }
                    let kp = Self::issue_key_package(s)?;
                    s.save_mls()?;
                    Ok((Response::KeyPackage { key_package: dm::encode_bytes(&kp) }, vec![]))
                }
                Request::Welcome { welcome, chat, first, .. } => self.handle_welcome(s, &from, &welcome, chat, first.as_ref()),
                Request::Mls { group, message, .. } => self.handle_mls(s, &from.identity, &group, &message),
                Request::Blob { id, offset, .. } => Ok((self.blob_chunk(s, &from.identity, &id, offset)?, vec![])),
                Request::Typing { chat, typing, .. } => {
                    // "Show when I'm typing" off: you don't see others typing either.
                    if from.identity != s.me()
                        && s.store.settings()?.privacy.show_typing
                        && s.store.chat_members(&chat)?.contains(&from.identity)
                        && !self.is_quiet(s, &chat)?
                    {
                        self.set_typing_from(&chat, &from.identity, typing);
                    }
                    Ok((Response::Ok, vec![]))
                }
                Request::Own { sealed, .. } => {
                    let events = self.handle_own(s, &from, &sealed)?;
                    if events.contains(&CoreEvent::SignedOut) {
                        removed_session = Some(s.my_device());
                    }
                    Ok((Response::Ok, events))
                }
                // Ringing is the network layer's (`net::call`); it never
                // reaches here.
                Request::Ring { .. } | Request::CallEnd { .. } => Ok((refuse("Not available."), vec![])),
            }
        });
        let response = match result {
            Ok((response, events)) => {
                // The handler held the session lock. Sign out after releasing
                // it, without sending a second removal back to the account.
                if let Some(device) = removed_session {
                    let _setup = self.setup.lock().unwrap_or_else(|p| p.into_inner());
                    if !self.with(|s| Ok(s.my_device() == device)).unwrap_or(false) {
                        return response;
                    }
                    if let Err(e) = self.erase_this_device() {
                        tracing::warn!(error = %e, "couldn't finish signing out this device");
                    }
                }
                for e in events {
                    self.emit(e);
                }
                self.wake();
                response
            }
            Err(e) => {
                tracing::warn!(error = %e, "couldn't handle a request");
                refuse(e.to_string())
            }
        };
        // New recovery words from another of your devices.
        self.finish_pending_switch();
        response
    }

    fn handle_welcome(
        &self,
        s: &Session,
        from: &DeviceCert,
        welcome: &str,
        info: ChatInfo,
        first: Option<&selfchat_proto::first_contact::FirstContact>,
    ) -> Result<(Response, Vec<CoreEvent>)> {
        let me = s.me();
        let now = now_ms();
        let kind = match info.kind {
            dm::ChatKind::Direct => ChatKind::Direct,
            dm::ChatKind::Group => ChatKind::Group,
        };
        // A DM's id is fixed by its two people; a group can't take over a
        // chat its sender isn't in.
        let from_me = from.identity == me;
        if kind == ChatKind::Direct
            && !from_me
            && info.id != direct_chat_id(&me, &from.identity)
        {
            return Ok((refuse("That chat id doesn't match."), vec![]));
        }
        // The other person in a direct chat.
        let other = match kind {
            ChatKind::Direct if from_me => {
                let Some(m) = info.members.iter().find(|m| m.identity != me && info.id == direct_chat_id(&me, &m.identity)) else {
                    return Ok((refuse("That chat id doesn't match."), vec![]));
                };
                Some(m.identity.clone())
            }
            ChatKind::Direct => Some(from.identity.clone()),
            ChatKind::Group => None,
        };
        if !from_me && s.store.chat_exists(&info.id)? && !s.store.chat_members(&info.id)?.contains(&from.identity) {
            return Ok((refuse("That chat belongs to someone else."), vec![]));
        }
        // A direct chat can't be turned into a group, or a group into one.
        let existing_kind = s.store.chat_kind(&info.id)?;
        let kind_name = if kind == ChatKind::Group { "group" } else { "direct" };
        if existing_kind.as_deref().is_some_and(|k| k != kind_name) {
            return Ok((refuse("That chat id doesn't match."), vec![]));
        }
        // A group from someone who isn't your friend waits as an invite. One
        // you declined stays declined, unless a friend adds you again.
        let inviter_is_friend = !s.store.is_contact_hidden(&from.identity)?;
        // Your privacy settings: who may send you a friend request, and
        // whether someone who isn't your friend may invite you to a group.
        if !from_me && !inviter_is_friend && !s.store.chat_exists(&info.id)? {
            let allowed = match kind {
                ChatKind::Direct => Self::may_request(s, &from.identity, first)?,
                ChatKind::Group => s.store.settings()?.privacy.invites_from_anyone,
            };
            if !allowed || !Self::first_contact_allowed(s, &from.identity, first)? {
                return Ok((refuse("Not available."), vec![]));
            }
        }
        let existed = s.store.chat_exists(&info.id)?;
        let existing_group = existed && kind == ChatKind::Group;
        let was_left = existed && s.store.chat_left_at(&info.id)?.is_some();
        let invite = kind == ChatKind::Group && !from_me && !inviter_is_friend;
        if invite && s.store.invite_declined(&info.id)? {
            return Ok((Response::Ok, vec![]));
        }
        let invite = invite && (!existed || s.store.chat_invite(&info.id)?.is_some());
        let mut info = info;
        info.members.truncate(MAX_GROUP_MEMBERS);
        info.grants.truncate(MAX_GROUP_MEMBERS);
        info.title = info.title.map(|t| t.chars().take(MAX_TITLE_CHARS).collect());
        let gid = s.mls.join(&dm::decode_bytes(welcome)?)?;
        let group_id = hex::encode(&gid);
        // Who's in the encrypted group (identity, device), as they're known now.
        let in_group: Vec<(String, String)> = s
            .mls
            .members(&gid)?
            .into_iter()
            .map(|c| (Self::current_id(s, &c.identity), c.device))
            .collect();
        // The device that sent the Welcome must be in the group it's for,
        // and a direct chat's group holds only its two people.
        let stranger = other.as_ref().is_some_and(|o| in_group.iter().any(|(i, _)| *i != me && i != o));
        if !in_group.iter().any(|(_, d)| *d == from.device) || stranger {
            s.mls.discard(&gid)?;
            s.save_mls()?;
            return Ok((refuse("That group doesn't match the chat."), vec![]));
        }
        s.save_mls()?;

        // In a group you're already in, the sender may change only what an
        // update sent inside the group could: its name, people and rights.
        let can = if existing_group && !from_me {
            crate::groups::rights(s, &info.id, &from.identity)?
        } else {
            crate::GroupRights { add_people: true, remove_people: true, edit_group: true, delete_group: true, manage: true }
        };
        // Back into a group you'd left only from someone who may add people.
        if was_left && !can.add_people {
            s.mls.discard(&gid)?;
            s.save_mls()?;
            return Ok((refuse("Not available."), vec![]));
        }
        let current = s.store.chat_members(&info.id)?;

        // People: a direct chat's two; a group's, those in its encrypted
        // group (anyone else named joins with a later commit).
        let mut members: Vec<String> = vec![me.clone()];
        let mut add = |id: &str| {
            if !members.iter().any(|m| m == id) && IdentityId::decode(id).is_some() {
                members.push(id.to_owned());
            }
        };
        match &other {
            Some(o) => add(o),
            None => {
                for m in info.members.iter().filter(|m| in_group.iter().any(|(i, _)| *i == m.identity)) {
                    add(&m.identity);
                }
                for (i, _) in &in_group {
                    add(i);
                }
            }
        }
        if existing_group && !can.add_people {
            members.retain(|m| *m == me || current.contains(m));
        }
        for identity in members.iter().filter(|m| **m != me) {
            let named = info.members.iter().find(|m| m.identity == *identity);
            let devices: Vec<String> = in_group.iter().filter(|(i, _)| i == identity).map(|(_, d)| d.clone()).collect();
            let known = s.store.contact(identity)?.is_some();
            let mut row = s.store.contact(identity)?.unwrap_or_else(|| ContactRow {
                identity_id: identity.clone(),
                name: named.map(|n| clean_name(&n.name)).unwrap_or_else(|| "Someone".into()),
                color: named
                    .map(|n| n.color.clone())
                    .unwrap_or_else(|| IdentityId::decode(identity).map(|i| color_for(&i)).unwrap_or_default()),
                devices: vec![],
                added_at: now,
                avatar: None,
                about: None,
                status: None,
            });
            // People describe themselves; trust that over our old copy.
            if let Some(n) = named.filter(|_| *identity == from.identity || from_me) {
                row.name = clean_name(&n.name);
                if let Some(c) = crate::clean_color(&n.color) {
                    row.color = c;
                }
            }
            for d in devices {
                if !row.devices.contains(&d) && !s.store.is_device_removed(&d)? {
                    row.devices.push(d);
                }
            }
            s.store.put_contact(&row)?;
            // People you meet in a group aren't your friends until you add
            // them, and someone who added you is a friend request until you
            // approve it.
            if !known && (kind == ChatKind::Group || !from_me) {
                s.store.set_contact_hidden(identity, true)?;
            }
        }
        let refs: Vec<&str> = members.iter().map(String::as_str).collect();
        s.store.ensure_chat(&info.id, kind, &refs, now)?;
        if kind == ChatKind::Group && can.edit_group {
            s.store.set_chat_title(&info.id, info.title.as_deref())?;
        }
        // Your other device adding this one to a chat someone else started:
        // the chat's creator came with the link. A group you're already in
        // keeps its owner.
        let creator = match (s.store.chat_creator(&info.id)?, &info.owner) {
            (Some(c), _) if from_me || existing_group => c,
            // A group names its owner; whoever added you may be someone else.
            (_, Some(owner)) if kind == ChatKind::Group && members.contains(owner) => owner.clone(),
            _ => from.identity.clone(),
        };
        s.store.set_chat_creator(&info.id, &creator)?;
        if kind == ChatKind::Group && !from_me && can.manage {
            s.store.set_chat_grants(&info.id, &clean_grants(&info.grants, &members))?;
        }
        s.store.set_chat_left(&info.id, None)?;
        s.store.set_awaiting_welcome(&info.id, None)?;
        if invite {
            s.store.set_chat_invite(&info.id, Some(&from.identity))?;
            self.trim_requests(s)?;
        } else if kind == ChatKind::Group && !from_me {
            // A friend added you: any invite or decline before is over.
            s.store.set_chat_invite(&info.id, None)?;
            s.store.set_invite_declined(&info.id, None)?;
        }

        // Pick the group to send through (see the module docs). Never one
        // with people the chat doesn't have. In a group you're already in,
        // only its owner or your own device moves you to another group, or
        // someone allowed to add people when you'd left; anyone else's is
        // read alongside.
        let from_owner = from_me || from.identity == creator;
        let group_creator = if existing_group && !from_owner { from.identity.clone() } else { creator.clone() };
        let fits = in_group.iter().all(|(i, _)| members.contains(i));
        let take = fits
            && match s.store.active_group(&info.id)? {
                None => true,
                Some(_) if existing_group && !from_owner => was_left && can.add_people,
                Some(current) => group_creator <= current.creator,
            };
        s.store.put_group(
            &GroupRow { group_id: group_id.clone(), chat_id: info.id.clone(), creator: group_creator, active: false },
            now,
        )?;
        if take {
            s.store.set_active_group(&info.id, &group_id)?;
        }
        self.retry_held(s, &group_id)?;
        // A friend's group that came before their friend link did.
        if !from_me && !s.store.is_contact_hidden(&from.identity)? {
            self.accept_invites_from(s, &from.identity)?;
        }
        if take {
            self.flush_unqueued(s, &info.id)?;
            let p = s.profile()?;
            let msg = self.profile_for(s, &info.id, &p)?;
            self.send_app(s, &info.id, &msg, None)?;
            self.tell_removals(s, &info.id)?;
        }
        Ok((Response::Ok, vec![CoreEvent::Chats, CoreEvent::Messages { chat_id: info.id }]))
    }

    fn handle_mls(&self, s: &Session, sender: &str, group_id: &str, message: &str) -> Result<(Response, Vec<CoreEvent>)> {
        let bytes = dm::decode_bytes(message)?;
        let Some(group) = s.store.group(group_id)? else {
            // The Welcome may come from someone else and arrive later. Only
            // kept from yourself and people you know (friends, and people
            // in chats you're in), up to a limit for each and in all.
            if (sender == s.me() || s.store.contact(sender)?.is_some())
                && !s.store.hold_for_later(group_id, sender, &bytes, now_ms())?
            {
                tracing::debug!("not holding more messages for an unknown group");
            }
            return Ok((Response::Ok, vec![]));
        };
        // You declined this group: nothing from it is read.
        if s.store.invite_declined(&group.chat_id)? {
            return Ok((Response::Ok, vec![]));
        }
        let mut events = Vec::new();
        self.process_one(s, sender, &group, &bytes, &mut events)?;
        Ok((Response::Ok, events))
    }

    /// Processes one MLS message from `sender` (as their request said).
    /// Returns false if it must wait.
    fn process_one(&self, s: &Session, sender: &str, group: &GroupRow, bytes: &[u8], events: &mut Vec<CoreEvent>) -> Result<bool> {
        let gid = gid_bytes(&group.group_id)?;
        let chat_id = group.chat_id.clone();
        // People who replaced their recovery words may still have places
        // certified by their old key: they count as who they are now.
        let now = |ids: &[String]| ids.iter().map(|i| Self::current_id(s, i)).collect::<Vec<_>>();
        let ids = |certs: &[DeviceCert]| certs.iter().map(|c| Self::current_id(s, &c.identity)).collect::<Vec<_>>();
        let processed = s.mls.process_checked(&gid, bytes, &|sender, roster, added, removed| {
            let by = Self::current_id(s, &sender.identity);
            // A device its owner removed comes back only when the owner's
            // own devices add it (linking it again), never through anyone else.
            let brings_back = added.iter().any(|c| Self::current_id(s, &c.identity) != by && s.store.is_device_removed(&c.device).unwrap_or(false));
            !brings_back && crate::groups::commit_allowed(s, &chat_id, &by, &now(roster), &ids(added), &ids(removed)).unwrap_or(false)
        })?;
        s.save_mls()?;
        match processed {
            Processed::Later => {
                // Kept for after the next commit only from you and people in
                // this chat, so others can't fill the queue.
                let who = Self::current_id(s, sender);
                if who == s.me() || s.store.chat_members(&group.chat_id)?.contains(&who) {
                    s.store.hold_for_later(&group.group_id, sender, bytes, now_ms())?;
                }
                return Ok(false);
            }
            Processed::Ignored => {}
            Processed::App { mut sender, data } => {
                sender.identity = Self::current_id(s, &sender.identity);
                self.handle_app(s, &group.chat_id, &sender, &data, events)?
            }
            Processed::Commit { sender: by, removed_me, added, removed } => {
                self.note_device_changes(s, &by, &added, &removed)?;
                if removed_me {
                    s.store.set_chat_left(&group.chat_id, Some(now_ms()))?;
                } else {
                    // Someone whose last device left the group's encryption
                    // is out of the chat, even if their own "left" message
                    // never gets read (it's ignored once they're removed).
                    let me = s.me();
                    let still: Vec<String> = s.mls.members(&gid)?.into_iter().map(|c| Self::current_id(s, &c.identity)).collect();
                    let mut gone: Vec<String> = removed.iter().map(|c| Self::current_id(s, &c.identity)).filter(|i| *i != me && !still.contains(i)).collect();
                    gone.dedup();
                    for identity in gone {
                        s.store.remove_chat_member(&group.chat_id, &identity)?;
                        let mut grants = s.store.chat_grants(&group.chat_id)?;
                        grants.retain(|g| g.identity != identity);
                        s.store.set_chat_grants(&group.chat_id, &grants)?;
                        s.store.remove_pending(&group.chat_id, &identity)?;
                    }
                    // Devices this commit added join the chat's people and our
                    // contacts. Only those: going through everyone still in
                    // the group would put back someone who just left, when a
                    // commit made before their removal arrives after it.
                    for mut c in added {
                        c.identity = Self::current_id(s, &c.identity);
                        if c.identity == me {
                            continue;
                        }
                        s.store.ensure_chat(&group.chat_id, ChatKind::Group, &[&c.identity], now_ms())?;
                        if let Some(mut row) = s.store.contact(&c.identity)? {
                            if !row.devices.contains(&c.device) && !s.store.is_device_removed(&c.device)? && !Self::is_refused(s, &c)? {
                                row.devices.push(c.device.clone());
                                s.store.put_contact(&row)?;
                            }
                        } else if let Some(id) = IdentityId::decode(&c.identity) {
                            s.store.put_contact(&ContactRow {
                                identity_id: c.identity.clone(),
                                name: "Someone".into(),
                                color: color_for(&id),
                                devices: vec![c.device.clone()],
                                added_at: now_ms(),
                                avatar: None,
                                about: None,
                                status: None,
                            })?;
                            s.store.set_contact_hidden(&c.identity, true)?;
                        }
                    }
                }
                events.push(CoreEvent::Chats);
                self.retry_held(s, &group.group_id)?;
            }
        }
        Ok(true)
    }

    /// Drops held messages for groups that never arrived. The network calls
    /// it on start and every so often.
    pub fn expire_held(&self) -> Result<()> {
        self.with(|s| {
            s.store.expire_held(now_ms() - HOLD_MS)?;
            Self::expire_key_packages(s, now_ms())
        })
    }

    /// A key package for someone to add this device with, remembered so it
    /// can be deleted if it's never used.
    pub(crate) fn issue_key_package(s: &Session) -> Result<Vec<u8>> {
        let (kp, reference) = s.mls.key_package_with_ref()?;
        let mut issued = Self::issued_key_packages(s)?;
        issued.push((hex::encode(reference), now_ms()));
        // Never more than this many waiting: the oldest go first.
        while issued.len() > MAX_ISSUED_KEY_PACKAGES {
            let (old, _) = issued.remove(0);
            if let Ok(r) = hex::decode(&old) {
                s.mls.forget_key_package(&r)?;
            }
        }
        s.store.set_meta(ISSUED_KEY_PACKAGES, &serde_json::to_string(&issued)?)?;
        s.save_mls()?;
        Ok(kp)
    }

    fn issued_key_packages(s: &Session) -> Result<Vec<(String, i64)>> {
        Ok(s.store.meta(ISSUED_KEY_PACKAGES)?.and_then(|v| serde_json::from_str(&v).ok()).unwrap_or_default())
    }

    /// Deletes key packages handed out longer ago than anyone would still
    /// use them (your mailboxes get fresh ones every few hours), with their
    /// private keys, so the ones never used don't pile up.
    pub(crate) fn expire_key_packages(s: &Session, now: i64) -> Result<()> {
        let issued = Self::issued_key_packages(s)?;
        let (old, keep): (Vec<_>, Vec<_>) = issued.into_iter().partition(|(_, at)| now - at > KEY_PACKAGE_KEEP_MS);
        if old.is_empty() {
            return Ok(());
        }
        for (r, _) in &old {
            if let Ok(r) = hex::decode(r) {
                s.mls.forget_key_package(&r)?;
            }
        }
        s.save_mls()?;
        s.store.set_meta(ISSUED_KEY_PACKAGES, &serde_json::to_string(&keep)?)
    }

    /// Tries held messages for a group again, until none make progress.
    fn retry_held(&self, s: &Session, group_id: &str) -> Result<()> {
        let Some(group) = s.store.group(group_id)? else { return Ok(()) };
        s.store.expire_held(now_ms() - HOLD_MS)?;
        let mut events = Vec::new();
        loop {
            let mut progress = false;
            for (seq, sender, bytes) in s.store.held(group_id)? {
                s.store.release_held(seq)?;
                // One that can't be read is dropped; the rest still go.
                match self.process_one(s, &sender, &group, &bytes, &mut events) {
                    Ok(true) => progress = true,
                    Ok(false) => {}
                    Err(e) => tracing::warn!(error = %e, "dropped a held message that couldn't be read"),
                }
            }
            if !progress {
                break;
            }
        }
        // Held messages that waited again were re-added; drop duplicates of
        // events by emitting once after the caller returns.
        for e in events {
            self.emit(e);
        }
        Ok(())
    }

    fn handle_app(&self, s: &Session, chat_id: &str, sender: &DeviceCert, data: &[u8], events: &mut Vec<CoreEvent>) -> Result<()> {
        let me = s.me();
        let msg: AppMessage = serde_json::from_slice(data).map_err(|_| Error::Protocol("A message couldn't be read.".into()))?;
        if s.store.invite_declined(chat_id)? {
            return Ok(());
        }
        if s.store.chat_invite(chat_id)?.is_some() && !crate::invites::kept_before_accepting(&msg) {
            return Ok(());
        }
        // Nothing from people you blocked, except what keeps a group working.
        if sender.identity != me
            && Self::is_blocked(s, &sender.identity)
            && !matches!(msg, AppMessage::Profile { .. } | AppMessage::DeviceRemovals { .. } | AppMessage::Unknown)
            && !matches!(msg, AppMessage::Chat { .. } | AppMessage::GroupDeleted { .. } | AppMessage::Left { .. })
        {
            return Ok(());
        }
        match msg {
            AppMessage::Text { id, body, sent_at, reply_to, mentions, attachments, forwarded } => {
                if id.len() > 64 {
                    return Ok(());
                }
                // Only a few messages from someone you haven't accepted, and
                // none with "Direct messages from people who aren't your
                // friends: off".
                if self.over_request_limit(s, chat_id, &sender.identity)? || self.messages_off_from(s, chat_id, &sender.identity)? {
                    return Ok(());
                }
                let (reply_to, mentions, attachments) =
                    Self::incoming_extras(s, chat_id, reply_to, mentions, attachments)?;
                let mentions_me = mentions.contains(&me);
                let row = MessageRow {
                    id,
                    chat_id: chat_id.to_owned(),
                    author_id: sender.identity.clone(),
                    body: body.chars().take(MAX_MESSAGE_CHARS).collect(),
                    sent_at,
                    status: "delivered".into(),
                    reply_to,
                    mentions,
                    attachments,
                    forwarded,
                    author_device: Some(sender.device.clone()),
                    ..Default::default()
                };
                let body = row.body.clone();
                if sender.identity != me {
                    // Their message is here, so they've stopped typing it.
                    self.set_typing_from(chat_id, &sender.identity, false);
                }
                if s.store.insert_incoming(&row)? {
                    events.push(CoreEvent::Messages { chat_id: chat_id.to_owned() });
                    events.push(CoreEvent::Chats);
                    if sender.identity == me {
                        // Sent from another of your devices: read receipts
                        // reach this one too, so Message info shows them here.
                        let others: Vec<String> = s.store.chat_members(chat_id)?.into_iter().filter(|m| *m != me).collect();
                        s.store.add_receipts(&row.id, chat_id, &others)?;
                    }
                    // Deleted before it got here: it shows as deleted, quietly.
                    if self.apply_early_delete(s, &row.id)? {
                        return Ok(());
                    }
                    if sender.identity != me {
                        let author = s.store.contact(&sender.identity)?.map(|c| c.name).unwrap_or_else(|| "Someone".into());
                        let chat_title = s
                            .store
                            .chats()?
                            .into_iter()
                            .find(|c| c.id == chat_id)
                            .and_then(|c| c.title)
                            .unwrap_or_else(|| author.clone());
                        let body = if body.trim().is_empty() {
                            row.attachments.first().map(|a| format!("Sent {}", a.name)).unwrap_or_default()
                        } else {
                            body
                        };
                        // A new request may push out the oldest.
                        if s.store.chat_kind(chat_id)?.as_deref() != Some("group")
                            && s.store.count_messages_from(chat_id, &sender.identity)? == 1
                            && self.is_request(s, chat_id)?
                        {
                            self.trim_requests(s)?;
                        }
                        // Requests, invites, declined requests and people you
                        // ignored stay quiet.
                        if !s.store.is_declined(&sender.identity)?
                            && !s.store.is_ignored(&sender.identity)?
                            && !self.is_quiet(s, chat_id)?
                        {
                            let muted = s.store.chat_muted_until(chat_id)?.is_some_and(|t| t > now_ms());
                            events.push(CoreEvent::Incoming { chat_id: chat_id.to_owned(), chat_title, author, body, mentions_me, muted, missed_call: false });
                        }
                        self.wake();
                    }
                }
            }
            AppMessage::Edit { id, body, edited_at, mentions } => {
                if Self::apply_edit(s, chat_id, &sender.identity, &id, &body, mentions, edited_at)? {
                    events.push(CoreEvent::Messages { chat_id: chat_id.to_owned() });
                    events.push(CoreEvent::Chats);
                }
            }
            AppMessage::React { id, emoji, on } => {
                if self.apply_react(s, chat_id, &sender.identity, &id, &emoji, on)? {
                    events.push(CoreEvent::Messages { chat_id: chat_id.to_owned() });
                }
            }
            AppMessage::Pin { id, on } => {
                if self.apply_pin(s, chat_id, &sender.identity, &id, on)? {
                    events.push(CoreEvent::Messages { chat_id: chat_id.to_owned() });
                }
            }
            AppMessage::Embed { id, embed } => {
                if self.apply_embed(s, chat_id, &sender.identity, &id, embed)? {
                    events.push(CoreEvent::Messages { chat_id: chat_id.to_owned() });
                }
            }
            AppMessage::Delete { id } => {
                if self.apply_delete(s, chat_id, &sender.identity, &id)? {
                    events.push(CoreEvent::Messages { chat_id: chat_id.to_owned() });
                    events.push(CoreEvent::Chats);
                }
            }
            m @ (AppMessage::MailboxOffer(_) | AppMessage::MailboxReply(_) | AppMessage::MailboxStop { .. }) => {
                if self.handle_mailbox_message(s, chat_id, &sender.identity, m)? {
                    events.push(CoreEvent::Network);
                }
            }
            m @ AppMessage::Call { .. } => self.handle_call_record(s, chat_id, sender, m, events)?,
            m @ AppMessage::GroupCall { .. } => self.handle_group_call(s, chat_id, sender, m, events)?,
            m @ (AppMessage::GroupDeleted { .. } | AppMessage::Left { .. }) => {
                let files = self.handle_group_end(s, chat_id, &sender.identity, &m)?;
                self.remove_blobs(&files);
                events.push(CoreEvent::Chats);
                events.push(CoreEvent::Messages { chat_id: chat_id.to_owned() });
            }
            AppMessage::KeyChange { change } => {
                // From the old key itself, and signed by both.
                if Self::current_id(s, &change.old) == sender.identity && self.apply_key_change(s, &change)? {
                    events.push(CoreEvent::Chats);
                    events.push(CoreEvent::Recovery);
                }
            }
            AppMessage::Vouch { at, sig } => {
                if self.handle_vouch(s, chat_id, &sender.identity, at, &sig)? {
                    events.push(CoreEvent::Chats);
                }
            }
            m @ (AppMessage::RecoveryShare { .. } | AppMessage::RecoveryDrop { .. }) => {
                if self.handle_recovery_message(s, chat_id, &sender.identity, m)? {
                    events.push(CoreEvent::Recovery);
                }
            }
            AppMessage::Unknown => {}
            AppMessage::Read { up_to } => {
                if sender.identity == me {
                    // Read on another of your devices: read here too.
                    s.store.mark_read(chat_id, up_to)?;
                    s.store.set_read_sent_up_to(chat_id, up_to)?;
                    events.push(CoreEvent::Chats);
                } else if s.store.mark_mine_read(chat_id, &me, &sender.identity, up_to, now_ms())? > 0 {
                    events.push(CoreEvent::Messages { chat_id: chat_id.to_owned() });
                }
            }
            AppMessage::DeviceRemovals { removals } => self.apply_removals(s, &sender.identity, &removals)?,
            AppMessage::Profile { name, color, avatar, about, status, banner, name_color } => {
                // Ignore a picture we wouldn't show; "" removes it.
                let avatar = avatar.filter(|a| a.is_empty() || crate::valid_avatar(a));
                // A banner this version can't read is left as it was; "" removes it.
                let banner = banner.filter(|b| b.is_empty() || dm::Banner::parse(b).is_some());
                // The same for a name colour.
                let name_color = name_color.filter(|c| dm::name_color(c));
                // "" clears "About me"; an empty status clears it. Too long: cut.
                let about = about.map(|a| {
                    let a: String = a.trim().chars().take(dm::MAX_ABOUT_CHARS).collect();
                    (!a.is_empty()).then_some(a)
                });
                let status = status.map(|st| {
                    let mut st = crate::CustomStatus::from(st);
                    st.text = st.text.trim().chars().take(dm::MAX_STATUS_CHARS).collect();
                    st.emoji = st.emoji.filter(|e| e.chars().count() <= 16);
                    crate::status_live(&st).then_some(st)
                });
                if sender.identity != me {
                    let color = match crate::clean_color(&color) {
                        Some(c) => c,
                        None => s.store.contact(&sender.identity)?.map(|c| c.color).unwrap_or_else(|| "#8a8f98".into()),
                    };
                    s.store.update_contact_profile(&sender.identity, &clean_name(&name), &color, avatar.as_deref())?;
                    s.store.update_contact_extras(&sender.identity, about.as_ref().map(|a| a.as_deref()), status.as_ref().map(|st| st.as_ref()))?;
                    if let Some(b) = &banner {
                        s.store.set_banner(&sender.identity, (!b.is_empty()).then_some(b.as_str()))?;
                    }
                    if let Some(c) = &name_color {
                        s.store.set_name_color(&sender.identity, (!c.is_empty()).then_some(c.as_str()))?;
                    }
                    events.push(CoreEvent::Chats);
                } else if let Some(mut p) = s.store.profile()? {
                    // Changed on another of your devices.
                    let name = clean_name(&name);
                    let pic = match avatar {
                        Some(a) if a.is_empty() => None,
                        Some(a) => Some(a),
                        None => p.avatar.clone(),
                    };
                    let about = about.unwrap_or_else(|| p.about.clone());
                    let status = status.unwrap_or_else(|| p.status.clone());
                    let banner = match banner {
                        Some(b) if b.is_empty() => None,
                        Some(b) => Some(b),
                        None => p.banner.clone(),
                    };
                    let name_color = match name_color {
                        Some(c) if c.is_empty() => None,
                        Some(c) => Some(c),
                        None => p.name_color.clone(),
                    };
                    if p.name != name
                        || p.color != color
                        || p.avatar != pic
                        || p.about != about
                        || p.status != status
                        || p.banner != banner
                        || p.name_color != name_color
                    {
                        p.banner = banner;
                        p.name_color = name_color;
                        p.name = name;
                        p.color = color;
                        p.avatar = pic;
                        p.about = about;
                        p.status = status;
                        s.store.put_profile(&p)?;
                        events.push(CoreEvent::Profile);
                    }
                }
            }
            AppMessage::Chat { info } => {
                // Only for groups: a direct chat never takes a group update.
                if info.id != chat_id || info.kind != dm::ChatKind::Group || s.store.chat_kind(chat_id)?.as_deref() != Some("group") {
                    return Ok(());
                }
                let mut info = info;
                info.members.truncate(MAX_GROUP_MEMBERS);
                info.grants.truncate(MAX_GROUP_MEMBERS);
                info.title = info.title.map(|t| t.chars().take(MAX_TITLE_CHARS).collect());
                // Only what the sender was allowed to change.
                let can = crate::groups::rights(s, chat_id, &sender.identity)?;
                let owner = s.store.chat_creator(chat_id)?;
                let current = s.store.chat_members(chat_id)?;
                let title_now = s.store.chats()?.into_iter().find(|c| c.id == chat_id).and_then(|c| c.title);
                if info.title != title_now && can.edit_group {
                    s.store.set_chat_title(chat_id, info.title.as_deref())?;
                }
                if can.manage {
                    // A group from before owners gets one only as every device
                    // would agree: its first member (lowest id) becomes owner,
                    // and only if that's who the update names.
                    if owner.is_none() {
                        let first = current.iter().min();
                        if let Some(o) = info.owner.as_ref().filter(|o| current.contains(o) && Some(*o) == first) {
                            s.store.set_chat_creator(chat_id, o)?;
                        }
                    }
                    // The owner handing the group to another member. Only the
                    // current owner can, so a stale update from an old owner
                    // can't take it back.
                    let to = info.owner.as_ref().filter(|o| owner.as_ref() == Some(&sender.identity) && Some(*o) != owner.as_ref());
                    if let Some(to) = to.filter(|o| current.contains(o) || **o == me) {
                        s.store.set_chat_owner(chat_id, to)?;
                    }
                    let everyone: Vec<String> = info.members.iter().map(|m| m.identity.clone()).collect();
                    let mut grants = clean_grants(&info.grants, &everyone);
                    let owner_now = s.store.chat_creator(chat_id)?;
                    grants.retain(|g| Some(&g.identity) != owner_now.as_ref());
                    s.store.set_chat_grants(chat_id, &grants)?;
                }
                let listed: Vec<&str> = info.members.iter().map(|m| m.identity.as_str()).collect();
                for m in &info.members {
                    if m.identity == me || IdentityId::decode(&m.identity).is_none() {
                        continue;
                    }
                    if !current.contains(&m.identity) && !can.add_people {
                        continue;
                    }
                    s.store.ensure_chat(chat_id, ChatKind::Group, &[&m.identity], now_ms())?;
                    if s.store.contact(&m.identity)?.is_none() {
                        s.store.put_contact(&ContactRow {
                            identity_id: m.identity.clone(),
                            name: clean_name(&m.name),
                            color: m.color.clone(),
                            devices: vec![],
                            added_at: now_ms(),
                            avatar: None,
                            about: None,
                            status: None,
                        })?;
                        s.store.set_contact_hidden(&m.identity, true)?;
                    }
                }
                for existing in s.store.chat_members(chat_id)? {
                    let may = can.remove_people && Some(&existing) != owner.as_ref() || existing == sender.identity;
                    if existing != me && !listed.contains(&existing.as_str()) && may {
                        s.store.remove_chat_member(chat_id, &existing)?;
                    }
                }
                events.push(CoreEvent::Chats);
            }
        }
        Ok(())
    }
}

/// Grants for people in the group, with no duplicates or empty ones.
fn clean_grants(grants: &[dm::Grant], members: &[String]) -> Vec<dm::Grant> {
    let mut out: Vec<dm::Grant> = Vec::new();
    for g in grants {
        if members.contains(&g.identity)
            && (g.add_people || g.remove_people || g.edit_group || g.delete_group)
            && !out.iter().any(|o| o.identity == g.identity)
        {
            out.push(g.clone());
        }
    }
    out
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::tests::core;
    use selfchat_proto::identity::DeviceKey;

    pub(crate) struct Dev {
        pub core: Core,
        _dir: tempfile::TempDir,
    }

    impl Dev {
        pub fn new(name: &str) -> Self {
            let dir = tempfile::tempdir().unwrap();
            let (core, _) = core(dir.path());
            core.create_account(name, "#c8f542").unwrap();
            Self { core, _dir: dir }
        }

        /// Another device on `of`'s account.
        pub fn sibling(of: &Dev, name: &str) -> Self {
            let dir = tempfile::tempdir().unwrap();
            let (core, _) = core(dir.path());
            let words = of.core.with(|s| Ok(s.words.phrase().to_string())).unwrap();
            core.restore_account(&words, name, "#c8f542", None).unwrap();
            Self { core, _dir: dir }
        }

        pub fn id(&self) -> String {
            self.core.with(|s| Ok(s.me())).unwrap()
        }

        pub fn device(&self) -> String {
            self.core.with(|s| Ok(s.my_device())).unwrap()
        }

        pub fn cert(&self) -> DeviceCert {
            self.core.with(|s| Ok(s.cert.clone())).unwrap()
        }
    }

    /// Delivers everything the devices have for each other, directly, the
    /// way the network layer does, until nothing is left.
    pub(crate) fn pump(devs: &[&Dev]) {
        let find = |device: &str| devs.iter().find(|d| d.device() == device).copied();
        for _ in 0..8 {
            for a in devs {
                for plan in a.core.add_plans().unwrap() {
                    let mut kps = Vec::new();
                    for device in &plan.devices {
                        let Some(b) = find(device) else { continue };
                        let first = a.core.first_contact_for_device(device);
                        if let Response::KeyPackage { key_package } =
                            b.core.handle_request(&a.device(), Request::KeyPackage { from: a.cert(), first })
                        {
                            kps.push(dm::decode_bytes(&key_package).unwrap());
                        }
                    }
                    if !kps.is_empty() {
                        a.core.apply_key_packages(&plan.chat_id, &kps).unwrap();
                    }
                }
                while let Some(row) = a.core.outbox_due(i64::MAX).unwrap().into_iter().find(|r| find(&r.device).is_some()) {
                    let b = find(&row.device).unwrap();
                    let req: Request = serde_json::from_str(&row.request).unwrap();
                    let outcome = match b.core.handle_request(&a.device(), req) {
                        Response::Error { message, .. } => Delivery::Rejected(message),
                        _ => Delivery::Delivered,
                    };
                    a.core.outbox_result(&row, outcome).unwrap();
                }
            }
        }
    }

    pub(crate) fn befriend(a: &Dev, b: &Dev) {
        a.core.add_friend(&b.core.friend_link().unwrap().full).unwrap();
        pump(&[a, b]);
        b.core.approve_request(&a.id()).unwrap();
        pump(&[a, b]);
    }

    /// A Welcome `by` builds for a group of its own with `with` in it,
    /// claiming to be the chat `info`.
    fn own_group_welcome(by: &Dev, with: &[&Dev], info: ChatInfo) -> Request {
        let kps: Vec<Vec<u8>> = with
            .iter()
            .map(|d| {
                d.core
                    .with(|s| {
                        let k = s.mls.key_package()?;
                        s.save_mls()?;
                        Ok(k)
                    })
                    .unwrap()
            })
            .collect();
        let welcome = by
            .core
            .with(|s| {
                let gid: [u8; 16] = rand::random();
                s.mls.create_group(&gid)?;
                let kps = kps.iter().map(|k| s.mls.validate_key_package(k).map(|v| v.0)).collect::<Result<Vec<_>>>()?;
                let (_, welcome) = s.mls.add_members(&gid, &kps)?;
                s.save_mls()?;
                Ok(welcome)
            })
            .unwrap();
        Request::Welcome { from: by.cert(), welcome: dm::encode_bytes(&welcome), chat: info, first: None }
    }

    fn claim(mut req: Request, cert: DeviceCert) -> Request {
        if let Request::Welcome { from, .. } = &mut req {
            *from = cert;
        }
        req
    }

    #[test]
    fn a_member_without_rights_cant_change_a_group_with_a_welcome() {
        let (alice, bob, carol, dave) = (Dev::new("Alice"), Dev::new("Bob"), Dev::new("Carol"), Dev::new("Dave"));
        befriend(&alice, &bob);
        befriend(&alice, &carol);
        let chat = alice.core.create_group_chat("Team", &[bob.id(), carol.id()]).unwrap();
        pump(&[&alice, &bob, &carol]);
        let before = carol.core.with(|s| s.store.active_group(&chat.id)).unwrap().expect("Carol is in the group");
        assert_eq!(carol.core.with(|s| s.store.chat_creator(&chat.id)).unwrap(), Some(alice.id()));

        // Bob, with no rights, builds his own group with Carol and Dave in
        // it, names it the team's, and gives himself everything.
        let mut info = bob.core.with(|s| bob.core.chat_info(s, &chat.id)).unwrap();
        info.title = Some("Taken over".into());
        info.owner = Some(bob.id());
        info.grants = vec![dm::Grant { identity: bob.id(), add_people: true, remove_people: true, edit_group: true, delete_group: true }];
        info.members.push(MemberInfo { identity: dave.id(), name: "Dave".into(), color: "#ffffff".into() });
        let req = own_group_welcome(&bob, &[&carol, &dave], info);
        carol.core.handle_request(&bob.device(), req);

        let after = carol.core.chats().unwrap().into_iter().find(|c| c.id == chat.id).unwrap();
        assert_eq!(after.title, "Team");
        carol
            .core
            .with(|s| {
                assert_eq!(s.store.chat_creator(&chat.id)?, Some(alice.id()));
                assert!(s.store.chat_grants(&chat.id)?.is_empty(), "Bob gave himself no rights");
                assert!(!s.store.chat_members(&chat.id)?.contains(&dave.id()), "nobody Bob brought is added");
                assert_eq!(
                    s.store.active_group(&chat.id)?.unwrap().group_id,
                    before.group_id,
                    "Carol still sends through Alice's group"
                );
                Ok(())
            })
            .unwrap();
    }

    #[test]
    fn a_welcome_for_a_group_its_sender_isnt_in_is_refused() {
        let (alice, bob, mallory) = (Dev::new("Alice"), Dev::new("Bob"), Dev::new("Mallory"));
        befriend(&alice, &bob);
        // Mallory's group, with Bob in it, passed off by Alice as hers.
        let info = ChatInfo {
            id: hex::encode(rand::random::<[u8; 16]>()),
            kind: dm::ChatKind::Group,
            title: Some("Hi".into()),
            members: vec![],
            owner: Some(alice.id()),
            grants: vec![],
        };
        let req = claim(own_group_welcome(&mallory, &[&bob], info.clone()), alice.cert());
        assert!(matches!(bob.core.handle_request(&alice.device(), req), Response::Error { .. }));
        assert!(bob.core.chats().unwrap().iter().all(|c| c.id != info.id));
    }

    #[test]
    fn a_welcome_cant_turn_a_direct_chat_into_a_group() {
        let (alice, bob) = (Dev::new("Alice"), Dev::new("Bob"));
        befriend(&alice, &bob);
        let dm_id = direct_chat_id(&alice.id(), &bob.id());
        let info = ChatInfo { id: dm_id.clone(), kind: dm::ChatKind::Group, title: None, members: vec![], owner: None, grants: vec![] };
        let req = own_group_welcome(&alice, &[&bob], info);
        assert!(matches!(bob.core.handle_request(&alice.device(), req), Response::Error { .. }));
        assert_eq!(bob.core.with(|s| s.store.chat_kind(&dm_id)).unwrap().as_deref(), Some("direct"));
    }

    #[test]
    fn forged_mail_from_a_friend_or_your_own_device_is_refused() {
        let (alice, bob, mallory) = (Dev::new("Alice"), Dev::new("Bob"), Dev::new("Mallory"));
        befriend(&alice, &bob);
        let bob_laptop = Dev::sibling(&bob, "Bob");
        let dm_id = direct_chat_id(&alice.id(), &bob.id());
        let active = bob.core.with(|s| s.store.active_group(&dm_id)).unwrap().unwrap();
        let info = ChatInfo {
            id: dm_id.clone(),
            kind: dm::ChatKind::Direct,
            title: None,
            members: vec![MemberInfo { identity: alice.id(), name: "Alice".into(), color: "#000000".into() }],
            owner: None,
            grants: vec![],
        };
        let mallory_key = mallory.core.with(|s| Ok(DeviceKey::from_bytes(&s.device.to_bytes()))).unwrap();

        for claimed in [alice.cert(), bob_laptop.cert()] {
            let req = claim(own_group_welcome(&mallory, &[&bob], info.clone()), claimed);
            // Signed by Mallory, not by the device the certificate names.
            let forged = crate::mail::sign(&mallory_key, &bob.id(), &req).unwrap();
            assert!(bob.core.handle_mail(&forged).is_none());
            // Not signed at all.
            assert!(matches!(bob.core.handle_mail(&serde_json::to_vec(&req).unwrap()), Some(Response::Error { .. })));
        }
        bob.core
            .with(|s| {
                assert_eq!(s.store.active_group(&dm_id)?.unwrap().group_id, active.group_id, "the chat keeps its group");
                assert!(s.store.my_devices()?.is_empty(), "no device was added from forged mail");
                Ok(())
            })
            .unwrap();
    }

    #[test]
    fn mail_signed_by_its_device_still_arrives() {
        let (alice, bob) = (Dev::new("Alice"), Dev::new("Bob"));
        befriend(&alice, &bob);
        let dm_id = direct_chat_id(&alice.id(), &bob.id());
        alice.core.send_message(&dm_id, "through a mailbox").unwrap();
        let row = alice.core.outbox_due(i64::MAX).unwrap().into_iter().find(|r| r.device == bob.device()).unwrap();
        let req: Request = serde_json::from_str(&row.request).unwrap();
        let mail = alice.core.mail_for(&bob.device(), &req).unwrap();
        assert!(matches!(bob.core.handle_mail(&mail), Some(Response::Ok)));
        assert!(bob.core.messages(&dm_id, None, 10).unwrap().iter().any(|m| m.body == "through a mailbox"));
    }

    fn mls_for(group: &str, from: &Dev, bytes: &[u8]) -> Request {
        Request::Mls { from: from.cert(), group: group.into(), message: dm::encode_bytes(bytes) }
    }

    #[test]
    fn messages_for_unknown_groups_are_only_held_from_people_you_know_and_up_to_a_limit() {
        let (alice, bob, mallory) = (Dev::new("Alice"), Dev::new("Bob"), Dev::new("Mallory"));
        befriend(&alice, &bob);
        let held = |group: &str| bob.core.with(|s| s.store.held(group)).unwrap().len();

        // A stranger: nothing is kept.
        bob.core.handle_request(&mallory.device(), mls_for("aa", &mallory, b"junk"));
        assert_eq!(held("aa"), 0);

        // A friend: kept, up to the limit for one sender.
        for _ in 0..250 {
            bob.core.handle_request(&alice.device(), mls_for("bb", &alice, b"later"));
        }
        assert_eq!(held("bb"), 200);

        // Old ones go when the network asks.
        bob.core.with(|s| s.store.expire_held(now_ms() + 1).map(|_| ())).unwrap();
        assert_eq!(held("bb"), 0);
    }

    #[test]
    fn a_held_message_that_cant_be_read_doesnt_stop_the_rest() {
        let (alice, bob) = (Dev::new("Alice"), Dev::new("Bob"));
        befriend(&alice, &bob);
        let dm_id = direct_chat_id(&alice.id(), &bob.id());
        let group = bob.core.with(|s| s.store.active_group(&dm_id)).unwrap().unwrap();
        bob.core
            .with(|s| {
                s.store.hold_for_later(&group.group_id, &alice.id(), b"not an MLS message", now_ms())?;
                bob.core.retry_held(s, &group.group_id)
            })
            .expect("a bad held message is skipped, not an error");
        assert!(bob.core.with(|s| s.store.held(&group.group_id)).unwrap().is_empty());
        // The chat still works.
        alice.core.send_message(&dm_id, "still here").unwrap();
        pump(&[&alice, &bob]);
        assert!(bob.core.messages(&dm_id, None, 10).unwrap().iter().any(|m| m.body == "still here"));
    }

    #[test]
    fn learning_a_mailboxs_features_keeps_its_name() {
        let alice = Dev::new("Alice");
        alice.core.with(|s| s.store.add_node("home-server", None, now_ms())).unwrap();
        alice.core.rename_mailbox("home-server", Some("Home")).unwrap();
        alice.core.set_mailbox_features("home-server", &["gifs".to_owned()]).unwrap();
        alice.core.share_mailbox_gifs("home-server", true).unwrap();
        let m = alice.core.mailboxes().unwrap().into_iter().find(|m| m.id == "home-server").unwrap();
        assert_eq!(m.name.as_deref(), Some("Home"), "never Unnamed mailbox for a server you named");
    }

    /// Key packages for a group arrive after its owner deleted it (the
    /// request for them was on the network meanwhile): no new group starts.
    #[test]
    fn key_packages_arriving_after_a_group_was_deleted_start_nothing() {
        let (alice, bob, carol) = (Dev::new("Alice"), Dev::new("Bob"), Dev::new("Carol"));
        befriend(&alice, &bob);
        befriend(&alice, &carol);
        let chat = alice.core.create_group_chat("Trip", &[bob.id(), carol.id()]).unwrap();
        let plan = alice.core.add_plans().unwrap().into_iter().find(|p| p.chat_id == chat.id).expect("alice plans to set the group up");
        let kps: Vec<Vec<u8>> = [&bob, &carol]
            .iter()
            .filter(|d| plan.devices.contains(&d.device()))
            .map(|d| match d.core.handle_request(&alice.device(), Request::KeyPackage { from: alice.cert(), first: None }) {
                Response::KeyPackage { key_package } => dm::decode_bytes(&key_package).unwrap(),
                other => panic!("{other:?}"),
            })
            .collect();
        assert!(!kps.is_empty());
        alice.core.delete_group(&chat.id).unwrap();
        alice.core.apply_key_packages(&chat.id, &kps).unwrap();
        assert!(alice.core.with(|s| s.store.active_group(&chat.id)).unwrap().is_none());
        assert!(alice.core.with(|s| s.store.outbox_devices()).unwrap().is_empty());
    }

    #[test]
    fn a_deleted_message_stays_deleted() {
        let (alice, bob) = (Dev::new("Alice"), Dev::new("Bob"));
        befriend(&alice, &bob);
        let dm_id = direct_chat_id(&alice.id(), &bob.id());
        let m = alice.core.send_message(&dm_id, "oops").unwrap();
        pump(&[&alice, &bob]);
        let (alice_id, bob_id) = (alice.id(), bob.id());
        bob.core.with(|s| bob.core.apply_delete(s, &dm_id, &alice_id, &m.id)).unwrap();
        bob.core
            .with(|s| {
                assert!(!Core::apply_edit(s, &dm_id, &alice_id, &m.id, "back again", vec![], now_ms() + 1)?);
                assert!(!bob.core.apply_react(s, &dm_id, &bob_id, &m.id, "👍", true)?);
                Ok(())
            })
            .unwrap();
        let msg = bob.core.messages(&dm_id, None, 10).unwrap().into_iter().find(|x| x.id == m.id).unwrap();
        assert!(msg.deleted && msg.body.is_empty());
    }

    #[test]
    fn a_delete_that_arrives_first_is_applied_when_the_message_does() {
        let (alice, bob) = (Dev::new("Alice"), Dev::new("Bob"));
        befriend(&alice, &bob);
        let dm_id = direct_chat_id(&alice.id(), &bob.id());
        let m = alice.core.send_message(&dm_id, "never mind").unwrap();
        // The delete gets to Bob before the message does.
        bob.core.with(|s| bob.core.apply_delete(s, &dm_id, &alice.id(), &m.id)).unwrap();
        pump(&[&alice, &bob]);
        let msg = bob.core.messages(&dm_id, None, 10).unwrap().into_iter().find(|x| x.id == m.id).unwrap();
        assert!(msg.deleted, "the message arrives already deleted");
    }

    #[test]
    fn group_updates_are_limited_and_only_for_groups() {
        let (alice, bob, carol) = (Dev::new("Alice"), Dev::new("Bob"), Dev::new("Carol"));
        befriend(&alice, &bob);
        befriend(&alice, &carol);
        let dm_id = direct_chat_id(&alice.id(), &bob.id());
        let chat = alice.core.create_group_chat("Team", &[bob.id(), carol.id()]).unwrap();
        pump(&[&alice, &bob, &carol]);
        let mut events = Vec::new();
        let sender = alice.cert();
        bob.core
            .with(|s| {
                // A group update in a direct chat: ignored.
                let mut info = alice.core.with(|a| alice.core.chat_info(a, &chat.id)).unwrap();
                info.id = dm_id.clone();
                let msg = serde_json::to_vec(&AppMessage::Chat { info })?;
                bob.core.handle_app(s, &dm_id, &sender, &msg, &mut events)?;
                assert_eq!(s.store.chat_kind(&dm_id)?.as_deref(), Some("direct"));
                // A name longer than the limit is cut.
                let mut info = alice.core.with(|a| alice.core.chat_info(a, &chat.id)).unwrap();
                info.title = Some("x".repeat(500));
                let msg = serde_json::to_vec(&AppMessage::Chat { info })?;
                bob.core.handle_app(s, &chat.id, &sender, &msg, &mut events)?;
                let title = s.store.chats()?.into_iter().find(|c| c.id == chat.id).and_then(|c| c.title).unwrap();
                assert_eq!(title.chars().count(), MAX_TITLE_CHARS);
                Ok(())
            })
            .unwrap();
    }

    #[test]
    fn nobody_claims_a_group_without_an_owner_alone() {
        let (alice, bob, carol) = (Dev::new("Alice"), Dev::new("Bob"), Dev::new("Carol"));
        befriend(&alice, &bob);
        befriend(&alice, &carol);
        let chat = alice.core.create_group_chat("Old group", &[bob.id(), carol.id()]).unwrap();
        pump(&[&alice, &bob, &carol]);
        // A group from before owners, on Carol's device.
        carol.core.with(|s| s.store.clear_chat_creator(&chat.id)).unwrap();
        let members = carol.core.with(|s| s.store.chat_members(&chat.id)).unwrap();
        let first = members.iter().min().unwrap().clone();
        let mut events = Vec::new();
        for (who, cert) in [(alice.id(), alice.cert()), (bob.id(), bob.cert())] {
            let mut info = alice.core.with(|a| alice.core.chat_info(a, &chat.id)).unwrap();
            info.owner = Some(who.clone());
            let msg = serde_json::to_vec(&AppMessage::Chat { info }).unwrap();
            carol.core.with(|s| carol.core.handle_app(s, &chat.id, &cert, &msg, &mut events)).unwrap();
            let owner = carol.core.with(|s| s.store.chat_creator(&chat.id)).unwrap();
            if who == first {
                assert_eq!(owner, Some(who), "the first member may become owner");
            } else {
                assert_ne!(owner, Some(who), "anyone else can't claim it");
            }
        }
    }

    #[test]
    fn a_named_mailbox_server_keeps_its_name_until_the_server_says_otherwise() {
        let alice = Dev::new("Alice");
        alice.core.with(|s| s.store.add_node("home-server", None, now_ms())).unwrap();
        alice.core.rename_mailbox("home-server", Some("Home server")).unwrap();
        let name = || alice.core.mailboxes().unwrap().into_iter().find(|m| m.id == "home-server").unwrap().name;
        // The rename hasn't reached the server: its old answer doesn't undo it.
        alice.core.mailbox_reported_name("home-server", None).unwrap();
        alice.core.mailbox_reported_name("home-server", Some("Old name")).unwrap();
        assert_eq!(name().as_deref(), Some("Home server"));
        // Delivered: the server's answer counts again.
        let (seq, _, _) = alice.core.with(|s| s.store.queued_commands()).unwrap().remove(0);
        alice.core.command_done(seq).unwrap();
        // A server without names says nothing: the name stays.
        alice.core.mailbox_reported_name("home-server", None).unwrap();
        assert_eq!(name().as_deref(), Some("Home server"));
        // One with names, where the name was cleared elsewhere: cleared here.
        alice.core.set_mailbox_features("home-server", &["name".to_owned()]).unwrap();
        alice.core.mailbox_reported_name("home-server", None).unwrap();
        assert_eq!(name(), None);
        alice.core.mailbox_reported_name("home-server", Some("Attic server")).unwrap();
        assert_eq!(name().as_deref(), Some("Attic server"));
    }

    #[test]
    fn a_device_a_friend_removed_doesnt_come_back_through_you() {
        let (laptop, bob) = (Dev::new("Alice"), Dev::new("Bob"));
        let phone = Dev::sibling(&laptop, "Alice");
        laptop.core.finish_link("Phone", &phone.cert(), &[]).unwrap();
        phone.core.finish_link("Laptop", &laptop.cert(), &[]).unwrap();
        // Bob adds Alice, so he started their chat and adds her devices.
        befriend(&bob, &laptop);
        pump(&[&bob, &laptop, &phone]);
        let alices = |b: &Dev| b.core.with(|s| s.store.contact(&laptop.id())).unwrap().unwrap().devices;
        assert!(alices(&bob).contains(&phone.device()), "Bob knows the phone");

        // Alice's phone is stolen: she removes it from her laptop.
        laptop.core.remove_device(&phone.device()).unwrap();
        pump(&[&bob, &laptop]);
        assert!(!alices(&bob).contains(&phone.device()), "Bob forgets it");
        let plans = bob.core.add_plans().unwrap();
        assert!(plans.iter().all(|p| !p.devices.contains(&phone.device())), "and doesn't add it back");
        // Not from her published devices, nor from anyone else's commit.
        bob.core.add_contact_devices(&laptop.id(), &[phone.device()]).unwrap();
        assert!(!alices(&bob).contains(&phone.device()));

        // Linking it again is Alice adding it back: Bob takes it.
        laptop.core.finish_link("Phone", &phone.cert(), &[]).unwrap();
        pump(&[&bob, &laptop, &phone]);
        assert!(alices(&bob).contains(&phone.device()), "linked again, it's back");
    }

    #[test]
    fn new_recovery_words_go_only_to_the_devices_you_keep() {
        let laptop = Dev::new("Alice");
        let (phone, stolen) = (Dev::sibling(&laptop, "Alice"), Dev::sibling(&laptop, "Alice"));
        for d in [&phone, &stolen] {
            laptop.core.finish_link("Device", &d.cert(), &[]).unwrap();
            d.core.finish_link("Laptop", &laptop.cert(), &[]).unwrap();
        }
        let old_words = laptop.core.recovery_words().unwrap();
        let words = laptop.core.replace_recovery_words(&[phone.device()]).unwrap();
        // The device you didn't keep is off your account, and nothing for it waits.
        assert!(laptop.core.devices().unwrap().iter().all(|d| d.id != stolen.device()));
        let queued_for = laptop.core.with(|s| s.store.outbox_devices()).unwrap();
        assert!(!queued_for.contains(&stolen.device()), "nothing goes to the removed device");
        // The note for the phone can't be opened with the old words.
        pump(&[&laptop, &phone]);
        assert_eq!(phone.core.recovery_words().unwrap(), words, "the phone you kept switches");
        assert_ne!(stolen.core.recovery_words().unwrap(), words);
        assert_eq!(stolen.core.recovery_words().unwrap(), old_words);
    }

    #[test]
    fn unused_key_packages_are_forgotten_after_a_month() {
        let (alice, bob) = (Dev::new("Alice"), Dev::new("Bob"));
        let kp = alice.core.with(Core::issue_key_package).unwrap();
        let fresh = alice.core.with(Core::issue_key_package).unwrap();
        assert_eq!(alice.core.with(Core::issued_key_packages).unwrap().len(), 2);
        alice.core.with(|s| Core::expire_key_packages(s, now_ms() + 31 * 24 * 60 * 60 * 1000)).unwrap();
        assert!(alice.core.with(Core::issued_key_packages).unwrap().is_empty());
        // A Welcome made with one can't be opened any more: its keys are gone.
        let welcome = |kp: &[u8], g: &[u8]| {
            bob.core
                .with(|s| {
                    s.mls.create_group(g)?;
                    let k = s.mls.validate_key_package(kp)?.0;
                    let (_, w) = s.mls.add_members(g, &[k])?;
                    Ok(w)
                })
                .unwrap()
        };
        assert!(alice.core.with(|s| s.mls.join(&welcome(&kp, b"g1"))).is_err());
        assert!(alice.core.with(|s| s.mls.join(&welcome(&fresh, b"g2"))).is_err());
    }

    #[test]
    fn a_removed_device_doesnt_come_back() {
        let laptop = Dev::new("Alice");
        let phone = Dev::sibling(&laptop, "Alice");
        let tablet = Dev::sibling(&laptop, "Alice");
        for d in [&phone, &tablet] {
            laptop.core.finish_link("Device", &d.cert(), &[]).unwrap();
        }
        tablet.core.finish_link("Phone", &phone.cert(), &[]).unwrap();
        tablet.core.finish_link("Laptop", &laptop.cert(), &[]).unwrap();

        laptop.core.remove_device(&phone.device()).unwrap();
        // The tablet hears through your own notes.
        pump(&[&laptop, &tablet]);
        for d in [&laptop, &tablet] {
            assert!(d.core.devices().unwrap().iter().all(|x| x.id != phone.device()));
            // The phone gets in touch, directly and through a mailbox.
            assert!(matches!(
                d.core.handle_request(&phone.device(), Request::Ping { from: phone.cert() }),
                Response::Error { .. }
            ));
            let note = phone.core.with(|s| Core::seal_own(s, &crate::own::OwnNote::Left)).unwrap();
            let req = Request::Own { from: phone.cert(), sealed: note };
            let mail = crate::mail::sign(&phone.core.with(|s| Ok(DeviceKey::from_bytes(&s.device.to_bytes()))).unwrap(), &d.id(), &req).unwrap();
            assert!(matches!(d.core.handle_mail(&mail), Some(Response::Error { .. })));
            assert!(d.core.devices().unwrap().iter().all(|x| x.id != phone.device()), "still removed");
        }

        // Linking it again brings it back.
        laptop.core.finish_link("Phone", &phone.cert(), &[]).unwrap();
        assert!(matches!(laptop.core.handle_request(&phone.device(), Request::Ping { from: phone.cert() }), Response::Ok));
    }

    #[test]
    fn a_name_colour_can_be_a_gradient() {
        let alice = Dev::new("Alice");
        let p = alice.core.set_name_color(Some("gradient:#ff6b6b,#7cb8ff,90".into())).unwrap();
        assert_eq!(p.name_color.as_deref(), Some("gradient:#ff6b6b,#7cb8ff,90"));
        assert!(alice.core.set_name_color(Some("gradient:#ff6b6b,90".into())).is_err());
        assert!(alice.core.set_name_color(Some("red".into())).is_err());
    }
}
