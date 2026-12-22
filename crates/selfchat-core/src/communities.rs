//! Communities on community servers (selfchat/community-server), as the app shows
//! them.
//!
//! The protocol is `selfchat_proto::community`: the network side is
//! [`crate::net::Net::community_call`] and the live subscription in
//! `net/community.rs`. Here: what's kept on this device (which server each
//! community is on, and the last event seen), and the shapes the UI gets.
//! Channel messages come out as the app's own [`Message`], so the message
//! list works the same as in direct chats.
//!
//! Channel messages aren't end-to-end encrypted: the community server
//! stores and reads them. Direct chats and groups never go there.

use serde::{Deserialize, Serialize};
use selfchat_proto::community as proto;

use crate::store::{StoredCommunity, WaitingMessage};
use crate::{AttachmentInfo, Core, Message, MessageStatus, ReactionInfo, ReplyPreview, Result};

/// A community you're in, with its channels and members.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct CommunityView {
    /// The community's key.
    pub id: String,
    pub name: String,
    pub description: String,
    /// The community server's key.
    pub server: String,
    /// Your role: "owner", "moderator" or "member".
    pub role: String,
    /// The owner's identity.
    pub owner: String,
    /// The community's roles, highest first; everyone last.
    pub roles: Vec<proto::CommunityRole>,
    /// What you may do in the community as a whole.
    pub can: Vec<proto::Permission>,
    pub members: Vec<CommunityMemberView>,
    pub channels: Vec<CommunityChannelView>,
    /// Channels above every category, in order.
    pub loose: Vec<String>,
    pub categories: Vec<CommunityCategoryView>,
    /// Who's in its voice channels right now.
    pub voice: Vec<CommunityVoiceView>,
    /// The games its members are playing, by identity.
    pub playing: std::collections::HashMap<String, crate::GameActivity>,
    /// The community's own emoji, written `:name:`.
    pub emoji: Vec<CommunityEmojiView>,
    /// Its server can search its messages.
    pub can_search: bool,
    /// Its server keeps emoji of its own.
    pub can_have_emoji: bool,
    /// Its picture and banner: community file ids, shown like a file in a
    /// message.
    pub picture: Option<String>,
    pub banner: Option<String>,
    /// What else its server can do.
    pub server_can: CommunityServerCan,
    /// Its server couldn't be reached: only the name is known.
    pub offline: bool,
    /// Why the server turned this device away, in its words, when it was
    /// reached but refused (with `offline`).
    pub refused: Option<String>,
}

/// What a community's server can do besides the basics: an older server
/// can't, so the app doesn't offer it there.
#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct CommunityServerCan {
    /// Role colours besides the ready-made ones.
    pub role_colors: bool,
    /// Keep its version from people without the permission to see it.
    pub server_version: bool,
    /// Keep a picture and a banner.
    pub pictures: bool,
    /// List who's banned, and lift bans.
    pub bans: bool,
    /// Keep a moderator log.
    pub moderator_log: bool,
    /// Delete the community.
    pub delete_community: bool,
}

impl CommunityServerCan {
    fn from_features(features: &[String]) -> Self {
        let has = |name: &str| features.iter().any(|f| f == name);
        Self {
            role_colors: has("roleColors"),
            server_version: has("serverVersion"),
            pictures: has("pictures"),
            bans: has("bans"),
            moderator_log: has("moderatorLog"),
            delete_community: has("deleteCommunity"),
        }
    }
}

/// A page of a community's moderator log, newest first.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct ModeratorLogPage {
    pub entries: Vec<proto::LogEntry>,
    /// There are older entries.
    pub more: bool,
}

/// One of a community's own emoji.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct CommunityEmojiView {
    pub id: String,
    pub name: String,
    /// Its picture: a community file id, shown like a file in a message.
    pub file: String,
}

/// A page of a community search's results, newest first.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct CommunitySearchPage {
    pub messages: Vec<Message>,
    /// Older pages have more.
    pub more: bool,
}

/// Someone in a voice channel.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct CommunityVoiceView {
    pub channel: String,
    pub identity: String,
    /// Their microphone is off.
    pub muted: bool,
    /// Their sound is off.
    pub deafened: bool,
    /// A moderator turned their microphone off.
    pub muted_by_moderator: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct CommunityMemberView {
    pub identity: String,
    pub role: String,
    pub online: bool,
    /// How they show, where the server knows (0.9 and later). Older ones
    /// only know `online`.
    pub presence: Option<crate::Presence>,
    /// They're on a phone or tablet, and not at a computer.
    pub on_phone: bool,
    /// The name they share with the community; empty until they do.
    pub name: String,
    /// The colour of their name, if they chose one.
    pub name_color: Option<String>,
    /// Their roles, besides everyone.
    pub roles: Vec<String>,
    /// The colour their highest coloured role gives their name, which
    /// shows instead of their own.
    pub role_color: Option<String>,
    /// Where they stand: the position of their highest role, above every
    /// role for the owner.
    pub rank: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct CommunityChannelView {
    pub id: String,
    pub name: String,
    /// "text" or "voice".
    pub kind: String,
    pub topic: String,
    /// It follows its category's permissions instead of its own.
    pub follows_category: bool,
    /// Its own permissions per role or member.
    pub overrides: Vec<proto::PermissionOverride>,
    /// What you may do in it.
    pub can: Vec<proto::Permission>,
    /// A voice channel's most people at once; none for any number.
    pub voice_limit: Option<u32>,
    pub slow_mode_seconds: Option<u32>,
    pub voice_kbps: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct CommunityCategoryView {
    pub id: String,
    pub name: String,
    pub channels: Vec<String>,
    /// Its permissions per role or member, for the channels that follow it.
    pub overrides: Vec<proto::PermissionOverride>,
    /// What you may do in it.
    pub can: Vec<proto::Permission>,
}

/// What an invite leads to, before joining.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct CommunityInvitePreview {
    /// The community's key.
    pub id: String,
    pub name: String,
    pub description: String,
    pub members: u32,
    /// The community server's key.
    pub server: String,
    /// You're in it already.
    pub joined: bool,
}

/// A page of a channel's messages, oldest first.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct CommunityMessagePage {
    pub messages: Vec<Message>,
    /// There are older messages.
    pub more: bool,
    /// Yours that haven't reached the server: waiting for it, or refused
    /// (with the newest page only). Their ids start with `local-`.
    pub waiting: Vec<Message>,
}

/// An invite you made, to share.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct CommunityInviteView {
    pub code: String,
    /// The invite link to share.
    pub link: String,
    pub uses: u32,
    pub max_uses: Option<u32>,
    /// Seconds since the epoch.
    pub expires_at: Option<i64>,
    /// Who made it: their identity.
    pub by: String,
}

impl From<proto::Invite> for CommunityInviteView {
    fn from(i: proto::Invite) -> Self {
        Self { code: i.code, link: i.link, uses: i.uses, max_uses: i.max_uses, expires_at: i.expires_at, by: i.by }
    }
}

fn role_text(role: proto::Role) -> String {
    match role {
        proto::Role::Owner => "owner",
        proto::Role::Moderator => "moderator",
        _ => "member",
    }
    .into()
}

/// What `who` may do at `place`, in the order apps list permissions.
fn can(who: proto::Who<'_>, roles: &[proto::CommunityRole], place: proto::Place<'_>) -> Vec<proto::Permission> {
    proto::permissions(who, roles, place).into_iter().collect()
}

/// The community as you see it; `me` is your identity.
pub(crate) fn view(state: proto::CommunityState, server: &str, me: &str, features: &[String]) -> CommunityView {
    let roles = state.roles;
    let my_roles: Vec<String> = state.members.iter().find(|m| m.identity == me).map(|m| m.roles.clone()).unwrap_or_default();
    let who = proto::Who { identity: me, owner: state.owner == me, roles: &my_roles };
    let category_overrides =
        |id: &str| state.categories.iter().find(|c| c.id == id).map(|c| c.overrides.as_slice());
    let channel_category = |id: &str| state.layout.categories.iter().find(|c| c.channels.iter().any(|ch| ch == id)).map(|c| c.id.as_str());
    CommunityView {
        id: state.summary.id,
        name: state.summary.name,
        description: state.summary.description,
        server: server.into(),
        role: role_text(state.role),
        can: can(who, &roles, proto::Place::community()),
        members: state
            .members
            .iter()
            .map(|m| CommunityMemberView {
                identity: m.identity.clone(),
                role: role_text(m.role),
                online: m.online,
                presence: m.status.map(|s| crate::status::presence_of(s.state)),
                on_phone: m.status.is_some_and(|s| s.phone),
                name: m.name.clone(),
                name_color: m.name_color.clone().filter(|c| selfchat_proto::dm::name_color(c)),
                role_color: proto::role_color(&m.roles, &roles).map(String::from),
                rank: proto::rank(proto::Who { identity: &m.identity, owner: m.identity == state.owner, roles: &m.roles }, &roles),
                roles: m.roles.clone(),
            })
            .collect(),
        channels: state
            .channels
            .iter()
            .map(|c| {
                let category = c.category.as_deref().or_else(|| channel_category(&c.id)).and_then(category_overrides);
                CommunityChannelView {
                    id: c.id.clone(),
                    name: c.name.clone(),
                    kind: if c.kind == proto::ChannelKind::Voice { "voice" } else { "text" }.into(),
                    topic: c.topic.clone(),
                    follows_category: c.follows_category,
                    overrides: c.overrides.clone(),
                    can: can(who, &roles, proto::Place::channel(&c.overrides, c.follows_category, category)),
                    voice_limit: c.voice_limit,
                    slow_mode_seconds: c.slow_mode_seconds,
                    voice_kbps: c.voice_kbps,
                }
            })
            .collect(),
        loose: state.layout.loose.clone(),
        categories: state
            .layout
            .categories
            .iter()
            .map(|lc| {
                let found = state.categories.iter().find(|c| c.id == lc.id);
                let overrides = found.map(|c| c.overrides.clone()).unwrap_or_default();
                CommunityCategoryView {
                    id: lc.id.clone(),
                    name: found.map(|c| c.name.clone()).unwrap_or_default(),
                    channels: lc.channels.clone(),
                    can: can(who, &roles, proto::Place::category(&overrides)),
                    overrides,
                }
            })
            .collect(),
        owner: state.owner.clone(),
        roles,
        voice: state
            .voice
            .into_iter()
            .map(|m| CommunityVoiceView {
                channel: m.channel,
                identity: m.identity,
                muted: m.muted,
                deafened: m.sound_off,
                muted_by_moderator: m.muted_by_moderator,
            })
            .collect(),
        // Checked again here: the server only passes them on.
        playing: state.playing.into_iter().filter(|p| p.game.valid()).map(|p| (p.identity, p.game)).collect(),
        emoji: state.emoji.into_iter().map(|e| CommunityEmojiView { id: e.id, name: e.name, file: e.file }).collect(),
        can_search: features.iter().any(|f| f == "search"),
        can_have_emoji: features.iter().any(|f| f == "emoji"),
        picture: state.summary.picture,
        banner: state.summary.banner,
        server_can: CommunityServerCan::from_features(features),
        offline: false,
        refused: None,
    }
}

/// A community whose server can't be reached right now.
pub(crate) fn offline_view(c: &StoredCommunity) -> CommunityView {
    CommunityView {
        id: c.id.clone(),
        name: c.name.clone(),
        description: String::new(),
        server: c.server.clone(),
        role: "member".into(),
        owner: String::new(),
        roles: vec![],
        can: vec![],
        members: vec![],
        channels: vec![],
        loose: vec![],
        categories: vec![],
        voice: vec![],
        playing: Default::default(),
        emoji: vec![],
        can_search: false,
        can_have_emoji: false,
        picture: None,
        banner: None,
        server_can: CommunityServerCan::default(),
        offline: true,
        refused: None,
    }
}

/// A channel message as the app's [`Message`]. `others` finds the text of
/// a message it replies to, when it's on the same page.
pub(crate) fn message(m: proto::Message, me: &str, others: &[proto::Message]) -> Message {
    let reply_to = m.reply_to.as_ref().map(|id| {
        let original = others.iter().find(|o| &o.id == id);
        ReplyPreview {
            id: id.clone(),
            author_id: original.map(|o| o.author.clone()),
            snippet: original.map(|o| o.text.chars().take(120).collect()).unwrap_or_default(),
        }
    });
    Message {
        id: m.id,
        chat_id: m.channel,
        mine: m.author == me,
        author_id: m.author,
        body: m.text,
        sent_at: m.sent_at,
        status: MessageStatus::Delivered,
        reply_to,
        mentions: m.mentions,
        // Fetched from the community server when shown (see net::community_files).
        attachments: m
            .files
            .into_iter()
            .map(|f| AttachmentInfo {
                id: f.id,
                name: f.name,
                mime: f.mime,
                size: f.size,
                width: f.width,
                height: f.height,
                ready: true,
                fetching: false,
                progress: 1.0,
                thumb: None,
            })
            .collect(),
        embed: m.embed.map(selfchat_proto::dm::Embed::cleaned).filter(selfchat_proto::dm::Embed::valid).map(Into::into),
        forwarded: false,
        edited_at: m.edited_at,
        reactions: m
            .reactions
            .into_iter()
            .map(|r| ReactionInfo { count: r.by.len() as u32, mine: r.by.iter().any(|b| b == me), emoji: r.emoji, people: r.by })
            .collect(),
        pinned: m.pinned.is_some(),
        deleted: false,
        call: None,
        media: crate::MediaRule::Show,
    }
}

/// The id a channel message shows with until its server gives it one.
pub(crate) fn waiting_id(nonce: &str) -> String {
    format!("local-{nonce}")
}

/// A message that hasn't reached its community server yet, as the app's
/// [`Message`].
pub(crate) fn waiting(m: WaitingMessage, me: &str, others: &[proto::Message]) -> Message {
    let reply_to = m.reply_to.as_ref().map(|id| {
        let original = others.iter().find(|o| &o.id == id);
        ReplyPreview {
            id: id.clone(),
            author_id: original.map(|o| o.author.clone()),
            snippet: original.map(|o| o.text.chars().take(120).collect()).unwrap_or_default(),
        }
    });
    let file_name = |f: &crate::OutgoingFile| {
        let from_path = || f.path.as_deref().and_then(|p| p.rsplit(['/', '\\']).next()).unwrap_or("file").to_string();
        crate::rich::clean_file_name(&f.name.clone().unwrap_or_else(from_path))
    };
    let refused = m.error.is_some();
    Message {
        id: waiting_id(&m.nonce),
        chat_id: m.channel,
        author_id: me.into(),
        mine: true,
        body: m.body,
        sent_at: m.sent_at,
        status: if refused { MessageStatus::Failed } else { MessageStatus::Waiting },
        reply_to,
        mentions: m.mentions,
        attachments: m
            .files
            .iter()
            .enumerate()
            .map(|(i, f)| {
                let name = file_name(f);
                AttachmentInfo {
                    id: format!("local-{}-{i}", m.nonce),
                    mime: crate::rich::clean_mime(f.mime.as_deref().filter(|m| !m.is_empty()).unwrap_or_else(|| crate::rich::mime_for(&name))),
                    name,
                    size: 0,
                    width: f.width,
                    height: f.height,
                    ready: false,
                    fetching: !refused,
                    progress: 0.0,
                    thumb: f.thumb.clone(),
                }
            })
            .collect(),
        embed: None,
        forwarded: false,
        edited_at: None,
        reactions: Vec::new(),
        pinned: false,
        deleted: false,
        call: None,
        media: crate::MediaRule::Show,
    }
}

/// Meta key: when the column of communities last changed (ms), to sync it.
const RAIL_AT: &str = "community_rail_changed_at";

impl Core {
    /// The column of communities changed on this device: tell your other devices.
    pub(crate) fn rail_changed(&self, s: &crate::Session, rail: &[crate::RailEntry]) -> Result<()> {
        let at = crate::now_ms().max(Self::rail_at(s)? + 1);
        s.store.set_meta(RAIL_AT, &at.to_string())?;
        self.tell_own(s, &crate::own::OwnNote::CommunityRail { rail: rail.to_vec(), at })
    }

    fn rail_at(s: &crate::Session) -> Result<i64> {
        Ok(s.store.meta(RAIL_AT)?.and_then(|v| v.parse::<i64>().ok()).unwrap_or(0))
    }

    /// The column of communities from another of your devices, if it's newer.
    pub(crate) fn apply_rail(&self, s: &crate::Session, rail: Vec<crate::RailEntry>, at: i64) -> Result<()> {
        if at <= Self::rail_at(s)? {
            return Ok(());
        }
        let mut settings = s.store.settings()?;
        settings.community_rail = rail;
        s.store.put_settings(&settings)?;
        s.store.set_meta(RAIL_AT, &at.to_string())
    }

    /// Your identity, as community servers know you.
    pub(crate) fn my_identity(&self) -> Result<String> {
        self.with(|s| Ok(s.me()))
    }

    /// The name and name colour you show with in communities: the same
    /// ones friends see.
    pub(crate) fn community_profile(&self) -> Result<(String, Option<String>)> {
        self.with(|s| {
            let p = s.profile()?;
            Ok((p.name, p.name_color.filter(|c| !c.is_empty())))
        })
    }

    /// The communities you're in, as kept on this device.
    pub fn known_communities(&self) -> Result<Vec<StoredCommunity>> {
        self.with(|s| s.store.communities())
    }

    /// Keeps a community you made or joined here, and tells your other
    /// devices, which join it too.
    pub(crate) fn remember_community(&self, c: &StoredCommunity, secret: Option<&[u8]>) -> Result<()> {
        self.with(|s| {
            s.store.add_community(c, secret, crate::now_ms())?;
            let copy = crate::backup::CommunityCopy::of(&s.store, c.clone())?;
            self.tell_own(s, &crate::own::OwnNote::CommunityJoined { community: copy })
        })
    }

    /// Forgets a community you left or deleted, on all your devices.
    pub(crate) fn forget_community(&self, id: &str) -> Result<()> {
        self.with(|s| {
            s.store.remove_community(id)?;
            self.tell_own(s, &crate::own::OwnNote::CommunityLeft { id: id.to_owned() })
        })
    }

    /// Forgets a community its server says you're out of (removed, banned
    /// or deleted). Each of your devices hears that from the server itself.
    pub(crate) fn drop_community(&self, id: &str) -> Result<()> {
        self.with(|s| s.store.remove_community(id))
    }

    /// Marks an event seen; false when it already was.
    pub(crate) fn community_event_seen(&self, id: &str, event: i64) -> Result<bool> {
        self.with(|s| s.store.set_community_event(id, event))
    }

    /// Who is in a community now, for your privacy settings.
    pub(crate) fn community_members_now(&self, id: &str, members: &[String]) -> Result<()> {
        self.with(|s| s.store.set_community_members(id, members))
    }

    /// Someone joined (`true`) or left one of your communities.
    pub(crate) fn community_member(&self, id: &str, identity: &str, member: bool) -> Result<()> {
        self.with(|s| s.store.set_community_member(id, identity, member))
    }

    /// How pictures and files from someone in a community's channels show,
    /// by your privacy settings.
    pub(crate) fn community_media(&self, mut m: crate::Message) -> crate::Message {
        if let Ok(rule) = self.with(|s| Self::community_media_rule(s, &m.author_id)) {
            m.media = rule;
        }
        m
    }

    pub(crate) fn put_waiting(&self, m: &WaitingMessage) -> Result<()> {
        self.with(|s| s.store.put_waiting(m))
    }

    pub(crate) fn waiting_messages(&self, channel: Option<&str>) -> Result<Vec<WaitingMessage>> {
        self.with(|s| s.store.waiting_messages(channel))
    }

    pub(crate) fn set_waiting_error(&self, nonce: &str, error: Option<&str>) -> Result<bool> {
        self.with(|s| s.store.set_waiting_error(nonce, error))
    }

    pub(crate) fn delete_waiting(&self, nonce: &str) -> Result<bool> {
        self.with(|s| s.store.delete_waiting(nonce))
    }

    pub(crate) fn community_renamed(&self, id: &str, name: &str) -> Result<()> {
        self.with(|s| s.store.set_community_name(id, name))
    }

    pub(crate) fn community_changed(&self, community_id: &str, channel: Option<&str>) {
        self.emit(crate::CoreEvent::Community { community_id: community_id.into(), channel: channel.map(String::from) });
    }

    /// A new message from someone else in a community's channel, for its
    /// unread count, sound and notification.
    pub(crate) fn community_message(&self, community_id: &str, message: &selfchat_proto::community::Message, mentions_me: bool) {
        let text = match (message.text.trim().is_empty(), message.files.len()) {
            (false, _) | (true, 0) => message.text.chars().take(200).collect(),
            (true, 1) => message.files[0].name.clone(),
            (true, n) => format!("{n} files"),
        };
        self.emit(crate::CoreEvent::CommunityMessage {
            community_id: community_id.into(),
            channel: message.channel.clone(),
            message_id: message.id.clone(),
            author: message.author.clone(),
            text,
            mentions_me,
        });
    }

    pub(crate) fn community_typing(&self, community_id: &str, channel: &str, identity: &str) {
        self.emit(crate::CoreEvent::CommunityTyping {
            community_id: community_id.into(),
            channel: channel.into(),
            identity: identity.into(),
        });
    }
}
