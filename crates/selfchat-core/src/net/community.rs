//! Talking to community servers (`selfchat_proto::community`): one
//! connection per server, signed in with this device's certificate, a
//! request per stream, and a live subscription per server that catches up
//! on what was missed and then streams changes.

use std::collections::HashSet;
use std::sync::Weak;
use std::time::Duration;

use iroh::endpoint::{Connection, RecvStream};
use selfchat_proto::dm::{self, ShownStatus};
use selfchat_proto::identity::DeviceKey;
use selfchat_proto::community::{
    self as proto, CommunityErrorCode, CommunityRequest, CommunityResponse, EventKind, InviteLink, LiveEvent, OwnerLink,
};

use super::versions::Program;
use super::{endpoint_id, net_err, Net, CONNECT_TIMEOUT, REQUEST_TIMEOUT};
use crate::communities::{self, CommunityInvitePreview, CommunityInviteView, CommunityMessagePage, CommunitySearchPage, CommunityView, ModeratorLogPage};
use crate::store::StoredCommunity;
use crate::store::WaitingMessage;
use crate::{Error, Message, OutgoingFile, Result, VersionStatus};

/// How often to look for servers whose subscription isn't running.
const SYNC_EVERY: Duration = Duration::from_secs(15);
/// How long reading a community (or the list of them) waits for its server.
/// A slower one shows offline, and its subscription reads it again once it
/// answers.
const LIST_WAIT: Duration = Duration::from_secs(8);
/// How long an open connection may stay quiet before a read also tries a
/// new one: the old one may have died while a phone slept.
const QUIET_CONNECTION: Duration = Duration::from_secs(3);
/// How often a server that didn't answer is asked again.
const RECHECK_EVERY: Duration = Duration::from_secs(3);
/// How often to ask your other devices where a server that doesn't answer is.
const ASK_WHERE_EVERY: Duration = Duration::from_secs(30 * 60);

fn unexpected() -> Error {
    Error::Protocol("The community server gave an unexpected answer.".into())
}

/// Reads one length-prefixed frame from a stream that stays open.
pub(super) async fn read_frame(recv: &mut RecvStream) -> Result<Vec<u8>> {
    let mut header = [0u8; 4];
    recv.read_exact(&mut header).await.map_err(net_err)?;
    let len = dm::frame_len(header)?;
    let mut body = vec![0u8; len];
    recv.read_exact(&mut body).await.map_err(net_err)?;
    Ok(body)
}

pub(super) fn decode<T: for<'de> serde::Deserialize<'de>>(body: &[u8]) -> Result<T> {
    serde_json::from_slice(body).map_err(|_| unexpected())
}

/// Your status and games told to communities; games by (server, community).
#[derive(Default)]
pub(super) struct Told {
    /// By server.
    statuses: std::collections::HashMap<String, ShownStatus>,
    telling_status: std::collections::HashSet<String>,
    games: std::collections::HashMap<(String, String), crate::GameActivity>,
    /// Being told now: one at a time each, so they arrive in order.
    telling: std::collections::HashSet<(String, String)>,
}

/// A channel message on its way to its server, until this is dropped.
struct Sending<'a> {
    net: &'a Net,
    nonce: &'a str,
}

impl Drop for Sending<'_> {
    fn drop(&mut self) {
        self.net.community_sending.lock().expect("community sending lock").remove(self.nonce);
    }
}

impl Net {
    /// A signed-in connection to a community server, reusing an open one.
    pub(super) async fn community_conn(&self, server: &str) -> Result<Connection> {
        let id = endpoint_id(server)?;
        let slot = self.community_conns.lock().expect("community conns lock").entry(id).or_default().clone();
        // Held while connecting, so two requests don't sign in twice.
        let mut slot = slot.lock().await;
        if let Some(c) = slot.as_ref().filter(|c| c.close_reason().is_none()) {
            return Ok(c.clone());
        }
        let conn = tokio::time::timeout(CONNECT_TIMEOUT, self.endpoint.connect(id, proto::ALPN))
            .await
            .map_err(|_| Error::Network("Couldn't reach the community server: it took too long.".into()))?
            .map_err(net_err)?;
        // The protocol's certificate is the same shape as ours, from a newer
        // copy of the protocol crate.
        let cert = serde_json::from_value(serde_json::to_value(self.core.net_identity()?.cert).map_err(|_| unexpected())?)
            .map_err(|_| unexpected())?;
        // Your status goes with it, so you're never shown as online first
        // when you're Invisible. Older servers ignore it.
        let status = self.core.community_status(server);
        match Self::ask(&conn, &CommunityRequest::Hello { cert, status: Some(status) }).await? {
            CommunityResponse::Welcome { server: info, .. } => {
                self.community_games.lock().expect("community games lock").statuses.insert(server.to_string(), status);
                self.community_features.lock().expect("community features lock").insert(server.to_string(), info.features);
            }
            CommunityResponse::Error { message, .. } => return Err(Error::Protocol(message)),
            _ => return Err(unexpected()),
        }
        self.remember_addr(server, &conn);
        if let Err(e) = self.core.server_reached(server) {
            tracing::debug!(error = %e, "couldn't tell your other devices where a server is");
        }
        *slot = Some(conn.clone());
        // A new sign-in: tell it your name again (it may have been
        // updated meanwhile to know names). The community loop does.
        self.community_profiles.lock().expect("community profiles lock").remove(server);
        self.community_removals.lock().expect("community removals lock").remove(server);
        // It forgot your game when the last connection closed.
        self.community_games.lock().expect("community games lock").games.retain(|(s, _), _| s != server);
        self.community_wake.notify_one();
        Ok(conn)
    }

    /// One request on its own stream, and its answer.
    async fn ask(conn: &Connection, req: &CommunityRequest) -> Result<CommunityResponse> {
        let (mut send, mut recv) = conn.open_bi().await.map_err(net_err)?;
        send.write_all(&dm::encode_frame(req)?).await.map_err(net_err)?;
        send.finish().map_err(net_err)?;
        let body = tokio::time::timeout(REQUEST_TIMEOUT, read_frame(&mut recv))
            .await
            .map_err(|_| Error::Network("The community server took too long to answer.".into()))??;
        decode(&body)
    }

    /// Sends one request to a community server, signed in, and returns its
    /// answer. A server's error comes back as an [`Error::Protocol`] with
    /// its words.
    ///
    /// Everything you write for a community goes through here, so this is
    /// where your recovery words stop.
    pub async fn community_call(&self, server: &str, req: &CommunityRequest) -> Result<CommunityResponse> {
        self.core.keep_words_safe(&serde_json::to_string(req).map_err(|_| unexpected())?)?;
        for attempt in 0..2 {
            let conn = self.community_conn(server).await?;
            let res = Self::ask(&conn, req).await;
            match res {
                // The connection dropped, or the server forgot us: sign in again once.
                Err(_) | Ok(CommunityResponse::Error { code: CommunityErrorCode::SignInFirst, .. }) if attempt == 0 => {
                    self.drop_community_conn(server).await;
                }
                Ok(CommunityResponse::Error { message, .. }) => return Err(Error::Protocol(message)),
                other => return other,
            }
        }
        Err(Error::Network("Couldn't reach the community server.".into()))
    }

    /// Forgets a server's connection, so the next request connects again.
    pub(super) async fn drop_community_conn(&self, server: &str) {
        let Ok(id) = endpoint_id(server) else { return };
        let slot = self.community_conns.lock().expect("community conns lock").get(&id).cloned();
        if let Some(slot) = slot {
            *slot.lock().await = None;
        }
    }

    /// Asks a server without signing in, for what works before that.
    async fn community_call_anonymous(&self, server: &str, req: &CommunityRequest) -> Result<CommunityResponse> {
        let id = endpoint_id(server)?;
        let conn = tokio::time::timeout(CONNECT_TIMEOUT, self.endpoint.connect(id, proto::ALPN))
            .await
            .map_err(|_| Error::Network("Couldn't reach the community server: it took too long.".into()))?
            .map_err(net_err)?;
        let res = Self::ask(&conn, req).await;
        conn.close(0u32.into(), b"done");
        match res? {
            CommunityResponse::Error { message, .. } => Err(Error::Protocol(message)),
            other => Ok(other),
        }
    }

    /// What a community server said it can do, as of signing in.
    fn features_of(&self, server: &str) -> Vec<String> {
        self.community_features.lock().expect("community features lock").get(server).cloned().unwrap_or_default()
    }

    pub(super) fn stored(&self, community: &str) -> Result<StoredCommunity> {
        self.core
            .known_communities()?
            .into_iter()
            .find(|c| c.id == community)
            .ok_or_else(|| Error::Protocol("You aren't in that community.".into()))
    }

    // Joining ---------------------------------------------------------------

    /// What an invite link leads to, before joining. Asked without signing
    /// in, so an invite in a chat can show its card without telling a
    /// server you've never joined who you are; whether you're in it already
    /// comes from this device.
    pub async fn preview_community_invite(&self, link: &str) -> Result<CommunityInvitePreview> {
        let invite = InviteLink::decode(link).ok_or_else(|| Error::Protocol("That isn't a community invite link.".into()))?;
        self.add_hint(&invite.server, invite.relay.as_deref());
        let req = CommunityRequest::PreviewInvite { code: invite.code.clone() };
        let CommunityResponse::Invite { preview } = self.community_call_anonymous(&invite.server, &req).await? else {
            return Err(unexpected());
        };
        let joined = preview.joined || self.core.known_communities()?.iter().any(|c| c.id == preview.community.id);
        Ok(CommunityInvitePreview {
            id: preview.community.id,
            name: preview.community.name,
            description: preview.community.description,
            members: preview.community.members,
            server: invite.server,
            joined,
        })
    }

    /// Joins a community with an invite link.
    pub async fn join_community(&self, link: &str) -> Result<CommunityView> {
        let invite = InviteLink::decode(link).ok_or_else(|| Error::Protocol("That isn't a community invite link.".into()))?;
        self.add_hint(&invite.server, invite.relay.as_deref());
        let res = self.community_call(&invite.server, &CommunityRequest::Join { code: invite.code }).await?;
        let CommunityResponse::Community { community } = res else { return Err(unexpected()) };
        self.joined(community, &invite.server, invite.relay.as_deref(), None)
    }

    /// Creates a community with an owner link and becomes its owner. The
    /// community's key is made here: a community is its key, not its server.
    pub async fn create_community(&self, owner_link: &str, name: &str) -> Result<CommunityView> {
        let link = OwnerLink::decode(owner_link).ok_or_else(|| Error::Protocol("That isn't an owner link.".into()))?;
        let name = name.trim();
        if name.is_empty() {
            return Err(Error::Protocol("Give the community a name.".into()));
        }
        self.add_hint(&link.server, link.relay.as_deref());
        let key = DeviceKey::generate();
        let req = CommunityRequest::CreateCommunity { token: link.token, key: key.public().encode(), name: name.into() };
        let res = self.community_call(&link.server, &req).await?;
        let CommunityResponse::Community { community } = res else { return Err(unexpected()) };
        self.joined(community, &link.server, link.relay.as_deref(), Some(&key.to_bytes()[..]))
    }

    fn joined(
        &self,
        state: proto::CommunityState,
        server: &str,
        relay: Option<&str>,
        secret: Option<&[u8]>,
    ) -> Result<CommunityView> {
        let stored = StoredCommunity {
            id: state.summary.id.clone(),
            server: server.into(),
            name: state.summary.name.clone(),
            relay: relay.map(String::from),
            last_event: state.latest as i64,
        };
        self.core.remember_community(&stored, secret)?;
        self.sync_communities();
        // It may have changed how you show to others on this server.
        self.share_status();
        Ok(communities::view(state, server, &self.core.my_identity()?, &self.features_of(server)))
    }

    /// Leaves a community. Owners can't.
    pub async fn leave_community(&self, community: &str) -> Result<()> {
        let c = self.stored(community)?;
        match self.community_call(&c.server, &CommunityRequest::Leave { community: c.id.clone() }).await {
            Ok(_) => {}
            // Removed already, or the community is gone: forget it anyway.
            Err(Error::Protocol(_)) if self.community_gone(&c).await => {}
            Err(e) => return Err(e),
        }
        self.core.forget_community(&c.id)
    }

    /// Deletes a community for everyone in it, for good. The owner only.
    pub async fn delete_community(&self, community: &str) -> Result<()> {
        let c = self.stored(community)?;
        match self.community_call(&c.server, &CommunityRequest::DeleteCommunity { community: c.id.clone() }).await {
            Ok(_) => {}
            // Gone already: a first try got through, but its answer didn't.
            Err(Error::Protocol(_)) if self.community_gone(&c).await => {}
            Err(e) => return Err(e),
        }
        self.core.forget_community(&c.id)
    }

    async fn community_gone(&self, c: &StoredCommunity) -> bool {
        matches!(
            self.community_call(&c.server, &CommunityRequest::MyCommunities).await,
            Ok(CommunityResponse::Communities { communities }) if !communities.iter().any(|x| x.id == c.id)
        )
    }

    // Reading ---------------------------------------------------------------

    /// One community, read from its server; offline when it can't be reached.
    pub async fn community(&self, community: &str) -> Result<CommunityView> {
        let c = self.stored(community)?;
        let ticket = {
            let mut reads = self.community_reads.lock().unwrap_or_else(|e| e.into_inner());
            let n = reads.entry(c.id.clone()).or_insert(0);
            *n += 1;
            *n
        };
        // Not answering within the list's wait counts as offline, so the app
        // says so in seconds rather than after every connection attempt.
        let read = tokio::time::timeout(LIST_WAIT, self.read_community(&c.server, &CommunityRequest::Community { community: c.id.clone() }))
            .await
            .unwrap_or_else(|_| Err(Error::Network("The community server took too long to answer.".into())));
        {
            let mut unanswered = self.community_unanswered.lock().expect("community unanswered lock");
            if matches!(read, Err(Error::Network(_))) {
                // Asked again until it answers, then the app is told.
                if unanswered.insert(c.id.clone()) {
                    self.community_wake.notify_one();
                }
            } else {
                unanswered.remove(&c.id);
            }
        }
        match read {
            Ok(CommunityResponse::Community { community }) => {
                let newest = self.community_reads.lock().unwrap_or_else(|e| e.into_inner()).get(&c.id) == Some(&ticket);
                if newest {
                    self.refresh_voice_tuning(&c.id, &community.channels);
                    if community.summary.name != c.name {
                        let _ = self.core.community_renamed(&c.id, &community.summary.name);
                    }
                    let members: Vec<String> = community.members.iter().map(|m| m.identity.clone()).collect();
                    let _ = self.core.community_members_now(&c.id, &members);
                }
                self.remember_emoji_files(&c.id, &community.emoji);
                self.remember_community_pictures(&c.id, &community.summary);
                Ok(communities::view(community, &c.server, &self.core.my_identity()?, &self.features_of(&c.server)))
            }
            Ok(_) => Err(unexpected()),
            Err(Error::Network(e)) => {
                tracing::debug!(community, error = %e, "community server unreachable");
                Ok(communities::offline_view(&c))
            }
            Err(e) => Err(e),
        }
    }

    /// A read, over the open connection if there is one. If that stays
    /// quiet, a new one is tried next to it, and the first answer counts.
    async fn read_community(&self, server: &str, req: &CommunityRequest) -> Result<CommunityResponse> {
        let first = self.community_call(server, req);
        tokio::pin!(first);
        let slot = self.community_conns.lock().expect("community conns lock").get(&endpoint_id(server)?).cloned();
        // Busy or empty: it's connecting already, and a second try wouldn't help.
        let open = slot.and_then(|s| s.try_lock().ok().and_then(|c| c.as_ref().map(|c| c.stable_id())));
        let Some(open) = open else { return first.await };
        if let Ok(res) = tokio::time::timeout(QUIET_CONNECTION, &mut first).await {
            return res;
        }
        self.drop_quiet_conn(server, open);
        tokio::select! {
            res = &mut first => res,
            res = self.community_call(server, req) => res,
        }
    }

    /// Forgets a server's connection if it's still the one that went quiet.
    fn drop_quiet_conn(&self, server: &str, quiet: usize) {
        let Ok(id) = endpoint_id(server) else { return };
        let slot = self.community_conns.lock().expect("community conns lock").get(&id).cloned();
        let Some(slot) = slot else { return };
        let Ok(mut slot) = slot.try_lock() else { return };
        if slot.as_ref().is_some_and(|c| c.stable_id() == quiet) {
            *slot = None;
        }
    }

    /// Asks the servers that didn't answer again, and says so once one
    /// does, so the app never keeps showing a community as offline after
    /// its server is back. A live subscription can outlast a short silence,
    /// so its end can't be what tells the app.
    fn recheck_unanswered(&self) {
        let unanswered = self.community_unanswered.lock().expect("community unanswered lock").clone();
        if unanswered.is_empty() {
            return;
        }
        let Ok(known) = self.core.known_communities() else { return };
        self.community_unanswered
            .lock()
            .expect("community unanswered lock")
            .retain(|id| known.iter().any(|c| c.id == *id));
        for server in known.into_iter().filter(|c| unanswered.contains(&c.id)).map(|c| c.server).collect::<HashSet<_>>() {
            if !self.community_rechecks.lock().expect("community rechecks lock").insert(server.clone()) {
                continue;
            }
            self.find_server(&server);
            let weak = self.weak();
            tokio::spawn(async move {
                let Some(n) = weak.upgrade() else { return };
                let res = n.read_community(&server, &CommunityRequest::Info).await;
                n.community_rechecks.lock().expect("community rechecks lock").remove(&server);
                if matches!(res, Err(Error::Network(_))) {
                    return;
                }
                for c in n.core.known_communities().unwrap_or_default().iter().filter(|c| c.server == server) {
                    if n.community_unanswered.lock().expect("community unanswered lock").remove(&c.id) {
                        n.core.community_changed(&c.id, None);
                    }
                }
            });
        }
    }

    /// A server that didn't answer may only be known to another of your
    /// devices (it moved, or can't be looked up from here): uses what they
    /// said, and asks them now and then.
    fn find_server(&self, server: &str) {
        self.learn_server_addr(server);
        {
            let mut asked = self.community_asked.lock().expect("community asked lock");
            if asked.get(server).is_some_and(|t| t.elapsed() < ASK_WHERE_EVERY) {
                return;
            }
            asked.insert(server.to_owned(), std::time::Instant::now());
        }
        if let Err(e) = self.core.ask_where_server_is(server) {
            tracing::debug!(error = %e, "couldn't ask your other devices where a server is");
        }
    }

    /// Hands the network where a server was last reached by any of your devices.
    fn learn_server_addr(&self, server: &str) {
        if let Ok(Some((relay, ips))) = self.core.server_addr(server) {
            self.learn_reached_at(server, relay.as_deref(), &ips);
        }
    }

    /// Every community you're in, each read from its server at once. One
    /// whose server refuses this device says why.
    pub async fn communities(&self) -> Result<Vec<CommunityView>> {
        let known = self.core.known_communities()?;
        let mut reads = tokio::task::JoinSet::new();
        for (i, c) in known.iter().enumerate() {
            let weak = self.weak();
            let id = c.id.clone();
            reads.spawn(async move {
                let Some(n) = weak.upgrade() else { return (i, None) };
                // It gives up by itself within `LIST_WAIT`.
                (i, Some(n.community(&id).await))
            });
        }
        let mut views: Vec<CommunityView> = known.iter().map(communities::offline_view).collect();
        while let Some(Ok((i, view))) = reads.join_next().await {
            match view {
                Some(Ok(view)) => views[i] = view,
                Some(Err(Error::Protocol(why))) => {
                    tracing::debug!(community = %views[i].id, error = %why, "a community server refused this device");
                    views[i].refused = Some(why);
                }
                Some(Err(e)) => tracing::debug!(community = %views[i].id, error = %e, "couldn't read a community"),
                None => {}
            }
        }
        Ok(views)
    }

    /// A page of a channel's messages, oldest first, older than `before`.
    pub async fn community_messages(&self, community: &str, channel: &str, before: Option<String>) -> Result<CommunityMessagePage> {
        let c = self.stored(community)?;
        let newest = before.is_none();
        let req = CommunityRequest::Messages { channel: channel.into(), before, limit: proto::limits::PAGE };
        let CommunityResponse::Messages { mut messages, more } = self.community_call(&c.server, &req).await? else {
            return Err(unexpected());
        };
        messages.reverse();
        self.remember_community_files(community, &messages);
        let me = self.core.my_identity()?;
        let page = messages.iter().map(|m| self.core.community_media(communities::message(m.clone(), &me, &messages))).collect();
        let waiting = if newest { self.core.waiting_messages(Some(channel))? } else { Vec::new() };
        let waiting = waiting.into_iter().map(|m| communities::waiting(m, &me, &messages)).collect();
        Ok(CommunityMessagePage { messages: page, more, waiting })
    }

    /// Searches a community's messages for `words` with the same filters
    /// as a chat's search (`filter.chat_id` is a channel), newest first: a
    /// page older than `older_than` (a message id) when given.
    pub async fn search_community(&self, community: &str, words: &str, filter: &crate::SearchFilter, older_than: Option<String>) -> Result<CommunitySearchPage> {
        let c = self.stored(community)?;
        let has = filter.has.map(|h| match h {
            crate::SearchHas::File => proto::SearchHas::File,
            crate::SearchHas::Image => proto::SearchHas::Image,
            crate::SearchHas::Video => proto::SearchHas::Video,
            crate::SearchHas::Link => proto::SearchHas::Link,
        });
        let query = proto::SearchQuery {
            words: words.trim().into(),
            channel: filter.chat_id.clone(),
            from: filter.from.clone(),
            mentions: filter.mentions.clone(),
            has,
            before: filter.before,
            after: filter.after,
            older_than,
            limit: 50,
        };
        let req = CommunityRequest::Search { community: c.id.clone(), query };
        let CommunityResponse::Messages { messages, more } = self.community_call(&c.server, &req).await? else {
            return Err(unexpected());
        };
        self.remember_community_files(community, &messages);
        let me = self.core.my_identity()?;
        let page = messages.iter().map(|m| self.core.community_media(communities::message(m.clone(), &me, &messages))).collect();
        Ok(CommunitySearchPage { messages: page, more })
    }

    // Emoji -----------------------------------------------------------------

    /// Adds an emoji of the community's own from a picture you chose.
    pub async fn add_community_emoji(&self, community: &str, name: &str, picture: &OutgoingFile) -> Result<()> {
        let c = self.stored(community)?;
        if !proto::valid_emoji_name(name) {
            return Err(Error::Protocol("An emoji's name is 2 to 32 lowercase letters, digits or _.".into()));
        }
        self.upload_community_emoji(&c.server, &c.id, name, picture).await
    }

    /// Gives one of a community's emoji another name.
    pub async fn rename_community_emoji(&self, community: &str, emoji: &str, name: &str) -> Result<()> {
        let c = self.stored(community)?;
        if !proto::valid_emoji_name(name) {
            return Err(Error::Protocol("An emoji's name is 2 to 32 lowercase letters, digits or _.".into()));
        }
        self.community_call(&c.server, &CommunityRequest::RenameEmoji { emoji: emoji.into(), name: name.into() }).await?;
        Ok(())
    }

    /// Removes one of a community's emoji.
    pub async fn remove_community_emoji(&self, community: &str, emoji: &str) -> Result<()> {
        let c = self.stored(community)?;
        self.community_call(&c.server, &CommunityRequest::RemoveEmoji { emoji: emoji.into() }).await?;
        Ok(())
    }

    // Its picture and banner ------------------------------------------------

    /// Gives a community a picture or a banner you chose.
    pub async fn set_community_picture(&self, community: &str, kind: proto::PictureKind, picture: &OutgoingFile) -> Result<()> {
        let c = self.stored(community)?;
        self.upload_community_picture(&c.server, &c.id, kind, picture).await
    }

    /// Takes a community's picture or banner away.
    pub async fn remove_community_picture(&self, community: &str, kind: proto::PictureKind) -> Result<()> {
        self.community_do(community, CommunityRequest::RemoveCommunityPicture { community: community.into(), kind }).await
    }

    // Writing ---------------------------------------------------------------

    /// Sends a message to a channel, with its files uploaded first.
    /// `nonce` is the app's own id for it, so sending again after a lost
    /// answer doesn't post it twice. `mentions` are identities.
    ///
    /// It's kept on this device until the server has it. When the server
    /// can't be reached, this returns the message as waiting, and it goes
    /// once the server is back; when the server refuses it, this fails and
    /// the message stays as not sent (see [`Net::resend_community_message`]).
    #[allow(clippy::too_many_arguments)]
    pub async fn send_community_message(
        &self,
        community: &str,
        channel: &str,
        text: &str,
        nonce: &str,
        reply_to: Option<String>,
        files: Vec<crate::OutgoingFile>,
        mentions: Vec<String>,
    ) -> Result<Message> {
        let text = text.trim();
        if text.is_empty() && files.is_empty() {
            return Err(Error::EmptyMessage);
        }
        self.core.keep_words_safe(text)?;
        if files.len() > proto::limits::FILES {
            return Err(Error::Protocol("You can send up to 10 files at once.".into()));
        }
        self.stored(community)?;
        let m = WaitingMessage {
            nonce: nonce.into(),
            community: community.into(),
            channel: channel.into(),
            body: text.into(),
            reply_to,
            files,
            mentions,
            sent_at: crate::now_ms(),
            error: None,
        };
        self.core.put_waiting(&m)?;
        self.send_waiting(m).await
    }

    /// Sends a message the server refused again.
    pub async fn resend_community_message(&self, channel: &str, nonce: &str) -> Result<Message> {
        self.core.set_waiting_error(nonce, None)?;
        let found = self.core.waiting_messages(Some(channel))?.into_iter().find(|m| m.nonce == nonce);
        self.send_waiting(found.ok_or_else(|| Error::Protocol("That message was sent or deleted already.".into()))?).await
    }

    /// Deletes a message that hasn't reached the server.
    pub fn delete_waiting_message(&self, community: &str, channel: &str, nonce: &str) -> Result<()> {
        if self.community_sending.lock().expect("community sending lock").contains(nonce) {
            return Err(Error::Protocol("It's being sent right now.".into()));
        }
        self.core.delete_waiting(nonce)?;
        self.core.community_changed(community, Some(channel));
        Ok(())
    }

    /// Sends one message now, after any that were already waiting in its
    /// channel, so they arrive in the order you wrote them.
    async fn send_waiting(&self, m: WaitingMessage) -> Result<Message> {
        let server = self.stored(&m.community)?.server;
        if !self.community_connected(&server) {
            // Don't hold you up while it's looked for: the message waits,
            // and the channel says how it went.
            if let Some(n) = self.weak().upgrade() {
                let channel = m.channel.clone();
                tokio::spawn(async move { n.flush_channel(&channel, None).await });
            }
            return Ok(communities::waiting(m, &self.core.my_identity()?, &[]));
        }
        let before = self.core.waiting_messages(Some(&m.channel))?.into_iter().take_while(|w| w.nonce != m.nonce).any(|w| {
            w.error.is_none() && !self.community_sending.lock().expect("community sending lock").contains(&w.nonce)
        });
        if before {
            self.flush_channel(&m.channel, Some(&m.nonce)).await?;
        }
        match self.post_waiting(&m).await {
            Ok(Some(sent)) => Ok(sent),
            // On its way already, or its server can't be reached.
            Ok(None) | Err(Error::Network(_)) => Ok(communities::waiting(m, &self.core.my_identity()?, &[])),
            Err(e) => Err(e),
        }
    }

    /// Sends what waits in a channel, oldest first, up to `until`. Stops
    /// when the server can't be reached.
    async fn flush_channel(&self, channel: &str, until: Option<&str>) -> Result<()> {
        // One at a time for each channel, to keep the order.
        let turn = self.community_flushes.lock().expect("community flushes lock").entry(channel.into()).or_default().clone();
        let _turn = turn.lock().await;
        for m in self.core.waiting_messages(Some(channel))? {
            if until == Some(m.nonce.as_str()) {
                break;
            }
            if m.error.is_some() {
                continue;
            }
            let community = m.community.clone();
            match self.post_waiting(&m).await {
                Ok(None) => {}
                Err(Error::Network(_)) => break,
                // Sent, or refused: the channel shows which.
                Ok(Some(_)) | Err(_) => self.core.community_changed(&community, Some(channel)),
            }
        }
        Ok(())
    }

    /// Hands one waiting message to its server. `None` when it's being sent
    /// already, or was sent or deleted meanwhile.
    async fn post_waiting(&self, m: &WaitingMessage) -> Result<Option<Message>> {
        if !self.community_sending.lock().expect("community sending lock").insert(m.nonce.clone()) {
            return Ok(None);
        }
        // Given back however this ends, even when the app stops waiting.
        let _sending = Sending { net: self, nonce: &m.nonce };
        if !self.core.waiting_messages(Some(&m.channel))?.iter().any(|w| w.nonce == m.nonce) {
            return Ok(None);
        }
        match self.post(m).await {
            Ok(message) => {
                self.core.delete_waiting(&m.nonce)?;
                Ok(Some(message))
            }
            Err(e @ Error::Network(_)) => Err(e),
            Err(e) => {
                self.core.set_waiting_error(&m.nonce, Some(&e.to_string()))?;
                Err(e)
            }
        }
    }

    async fn post(&self, m: &WaitingMessage) -> Result<Message> {
        let c = self.stored(&m.community)?;
        let mut uploaded = Vec::with_capacity(m.files.len());
        for f in &m.files {
            uploaded.push(self.upload_community_file(&c.server, &m.channel, f).await?);
        }
        let req = CommunityRequest::Send {
            channel: m.channel.clone(),
            text: m.body.clone(),
            nonce: m.nonce.clone(),
            reply_to: m.reply_to.clone(),
            files: uploaded,
            mentions: m.mentions.clone(),
        };
        let CommunityResponse::Message { message } = self.community_call(&c.server, &req).await? else {
            return Err(unexpected());
        };
        self.remember_community_files(&m.community, std::slice::from_ref(&message));
        Ok(self.core.community_media(communities::message(message, &self.core.my_identity()?, &[])))
    }

    /// Sends what waits for servers that answer now.
    fn send_waiting_messages(&self) {
        let Ok(waiting) = self.core.waiting_messages(None) else { return };
        let mut channels = std::collections::HashSet::new();
        for m in waiting.into_iter().filter(|m| m.error.is_none()) {
            let reachable = self.stored(&m.community).is_ok_and(|c| self.community_connected(&c.server));
            if reachable && channels.insert(m.channel.clone()) {
                let Some(n) = self.weak().upgrade() else { return };
                tokio::spawn(async move {
                    if let Err(e) = n.flush_channel(&m.channel, None).await {
                        tracing::debug!(error = %e, "couldn't send waiting channel messages");
                    }
                });
            }
        }
    }

    /// Whether there's an open connection to a community server right now.
    fn community_connected(&self, server: &str) -> bool {
        let Ok(id) = endpoint_id(server) else { return false };
        let slot = self.community_conns.lock().expect("community conns lock").get(&id).cloned();
        slot.is_some_and(|s| s.try_lock().is_ok_and(|c| c.as_ref().is_some_and(|c| c.close_reason().is_none())))
    }

    /// Pins or unpins a message (owners and moderators).
    pub async fn pin_community_message(&self, community: &str, message: &str, on: bool) -> Result<()> {
        self.community_do(community, CommunityRequest::Pin { message: message.into(), on }).await
    }

    /// A channel's pinned messages, newest pin first.
    pub async fn community_pins(&self, community: &str, channel: &str) -> Result<Vec<crate::PinnedMessage>> {
        let c = self.stored(community)?;
        let CommunityResponse::Messages { messages, .. } = self.community_call(&c.server, &CommunityRequest::Pins { channel: channel.into() }).await? else {
            return Err(unexpected());
        };
        self.remember_community_files(community, &messages);
        let me = self.core.my_identity()?;
        Ok(messages
            .iter()
            .filter_map(|m| {
                let pin = m.pinned.clone()?;
                Some(crate::PinnedMessage { message: self.core.community_media(communities::message(m.clone(), &me, &messages)), pinned_by: pin.by, pinned_at: pin.at })
            })
            .collect())
    }

    /// Sends a request that's answered with `Ok` or an error.
    async fn community_do(&self, community: &str, req: CommunityRequest) -> Result<()> {
        let c = self.stored(community)?;
        self.community_call(&c.server, &req).await.map(|_| ())
    }

    pub async fn edit_community_message(&self, community: &str, message: &str, text: &str) -> Result<()> {
        self.community_do(community, CommunityRequest::Edit { message: message.into(), text: text.trim().into() }).await
    }

    /// Adds a link preview to one of your channel messages. Does nothing on
    /// a server too old to keep them.
    pub async fn set_community_embed(&self, community: &str, message: &str, embed: crate::EmbedInfo) -> Result<()> {
        let embed = dm::Embed::from(embed).cleaned();
        if !embed.valid() {
            return Err(Error::Protocol("That preview can't be used.".into()));
        }
        let c = self.stored(community)?;
        if !self.features_of(&c.server).iter().any(|f| f == "linkPreviews") {
            return Ok(());
        }
        self.community_do(community, CommunityRequest::SetEmbed { message: message.into(), embed }).await
    }

    pub async fn delete_community_message(&self, community: &str, message: &str) -> Result<()> {
        self.community_do(community, CommunityRequest::Delete { message: message.into() }).await
    }

    pub async fn react_community_message(&self, community: &str, message: &str, emoji: &str, on: bool) -> Result<()> {
        self.community_do(community, CommunityRequest::React { message: message.into(), emoji: emoji.into(), on }).await
    }

    pub async fn community_typing(&self, community: &str, channel: &str) -> Result<()> {
        self.community_do(community, CommunityRequest::Typing { channel: channel.into() }).await
    }

    /// Adds a channel or voice channel at the end of `category`, or above
    /// every category.
    pub async fn create_community_channel(&self, community: &str, name: &str, voice: bool, category: Option<String>) -> Result<String> {
        self.create_channel_with_access(community, name, voice, category, None).await
    }

    pub async fn create_channel_with_access(&self, community: &str, name: &str, voice: bool, category: Option<String>, roles: Option<Vec<String>>) -> Result<String> {
        let c = self.stored(community)?;
        let kind = if voice { proto::ChannelKind::Voice } else { proto::ChannelKind::Text };
        let name = name.trim().into();
        let req = match roles {
            Some(roles) => CommunityRequest::CreatePrivateChannel { community: c.id.clone(), name, kind, category, roles },
            None => CommunityRequest::CreateChannel { community: c.id.clone(), name, kind, category },
        };
        let CommunityResponse::Channel { channel } = self.community_call(&c.server, &req).await? else { return Err(unexpected()) };
        Ok(channel.id)
    }

    /// Adds a category after the others, returning its id.
    pub async fn create_community_category(&self, community: &str, name: &str) -> Result<String> {
        let c = self.stored(community)?;
        let req = CommunityRequest::CreateCategory { community: c.id.clone(), name: name.trim().into() };
        let CommunityResponse::Category { category } = self.community_call(&c.server, &req).await? else { return Err(unexpected()) };
        Ok(category.id)
    }

    /// Renames a channel or changes its topic (`""` clears it). Owners and
    /// moderators.
    /// `voice_limit`: a voice channel's most people at once, 0 for any number.
    pub async fn update_community_channel(&self, community: &str, channel: &str, name: Option<String>, topic: Option<String>, voice_limit: Option<u32>) -> Result<()> {
        let req = CommunityRequest::UpdateChannel {
            channel: channel.into(),
            name: name.map(|n| n.trim().to_string()),
            topic: topic.map(|t| t.trim().to_string()),
            voice_limit,
        };
        self.community_do(community, req).await
    }

    pub async fn set_channel_limit(&self, community: &str, channel: String, value: u32, voice: bool) -> Result<()> {
        let request = if voice { CommunityRequest::SetVoiceQuality { channel, kbps: value } } else { CommunityRequest::SetSlowMode { channel, seconds: value } };
        self.community_do(community, request).await
    }

    pub async fn delete_category_with_channels(&self, community: &str, category: String, channels: Vec<String>) -> Result<()> {
        self.community_do(community, CommunityRequest::DeleteCategoryWithChannels { category, channels }).await
    }

    /// Deletes a channel and its messages. Owners and moderators.
    pub async fn delete_community_channel(&self, community: &str, channel: &str) -> Result<()> {
        self.community_do(community, CommunityRequest::DeleteChannel { channel: channel.into() }).await
    }

    pub async fn rename_community_category(&self, community: &str, category: &str, name: &str) -> Result<()> {
        self.community_do(community, CommunityRequest::UpdateCategory { category: category.into(), name: name.trim().into() }).await
    }

    /// Deletes a category; its channels move above the categories.
    pub async fn delete_community_category(&self, community: &str, category: &str) -> Result<()> {
        self.community_do(community, CommunityRequest::DeleteCategory { category: category.into() }).await
    }

    /// Changes the community's name or description. The owner only.
    pub async fn update_community(&self, community: &str, name: Option<String>, description: Option<String>) -> Result<()> {
        let req = CommunityRequest::UpdateCommunity {
            community: community.into(),
            name: name.map(|n| n.trim().to_string()),
            description: description.map(|d| d.trim().to_string()),
        };
        self.community_do(community, req).await
    }

    /// Removes someone from a community; with `ban`, they can't join again.
    pub async fn remove_community_member(&self, community: &str, identity: &str, ban: bool) -> Result<()> {
        let (community, identity) = (community.to_string(), identity.to_string());
        let req = if ban {
            CommunityRequest::Ban { community: community.clone(), identity }
        } else {
            CommunityRequest::Remove { community: community.clone(), identity }
        };
        self.community_do(&community, req).await
    }

    /// Who's banned from a community, the newest ban first.
    pub async fn community_bans(&self, community: &str) -> Result<Vec<proto::Ban>> {
        let c = self.stored(community)?;
        let CommunityResponse::Bans { bans } = self.community_call(&c.server, &CommunityRequest::Bans { community: c.id.clone() }).await? else {
            return Err(unexpected());
        };
        Ok(bans)
    }

    /// Lifts a ban: they can join again with an invite.
    pub async fn lift_community_ban(&self, community: &str, identity: &str) -> Result<()> {
        self.community_do(community, CommunityRequest::Unban { community: community.into(), identity: identity.into() }).await
    }

    /// What moderators did, the newest first; older than `before` for the
    /// next page.
    pub async fn community_moderator_log(&self, community: &str, before: Option<u64>) -> Result<ModeratorLogPage> {
        let c = self.stored(community)?;
        let req = CommunityRequest::ModeratorLog { community: c.id.clone(), before, limit: 50 };
        let CommunityResponse::ModeratorLog { entries, more } = self.community_call(&c.server, &req).await? else {
            return Err(unexpected());
        };
        Ok(ModeratorLogPage { entries, more })
    }

    /// Puts the community's channels and categories in this order.
    pub async fn set_community_layout(&self, community: &str, loose: Vec<String>, categories: Vec<(String, Vec<String>)>) -> Result<()> {
        let layout = proto::Layout {
            loose,
            categories: categories.into_iter().map(|(id, channels)| proto::LayoutCategory { id, channels }).collect(),
        };
        self.community_do(community, CommunityRequest::SetLayout { community: community.into(), layout }).await
    }

    /// Makes an invite link for a community.
    pub async fn create_community_invite(&self, community: &str, max_uses: Option<u32>, expires_at: Option<i64>) -> Result<CommunityInviteView> {
        let c = self.stored(community)?;
        let req = CommunityRequest::CreateInvite { community: c.id.clone(), max_uses, expires_at };
        let CommunityResponse::CreatedInvite { invite } = self.community_call(&c.server, &req).await? else {
            return Err(unexpected());
        };
        Ok(invite.into())
    }

    /// Which version the community's server runs, and whether a newer one
    /// is out. Asked again each time: the server tells only people who may
    /// see it, and your roles may have changed since you signed in.
    pub async fn community_server_status(&self, community: &str) -> Result<VersionStatus> {
        let c = self.stored(community)?;
        let CommunityResponse::Info { server: info } = self.community_call(&c.server, &CommunityRequest::Info).await? else {
            return Err(unexpected());
        };
        // Servers leave it empty for people who may not see it.
        let version = Some(info.version).filter(|v| !v.is_empty());
        Ok(self.version_status(Program::CommunityServer, version).await)
    }

    /// The community's invites that still work: all of them for owners and
    /// moderators, your own for everyone else.
    pub async fn community_invites(&self, community: &str) -> Result<Vec<CommunityInviteView>> {
        let c = self.stored(community)?;
        let CommunityResponse::Invites { invites } = self.community_call(&c.server, &CommunityRequest::Invites { community: c.id.clone() }).await? else {
            return Err(unexpected());
        };
        Ok(invites.into_iter().map(Into::into).collect())
    }

    /// Stops an invite working (its maker, owners and moderators).
    pub async fn revoke_community_invite(&self, community: &str, code: &str) -> Result<()> {
        self.community_do(community, CommunityRequest::RevokeInvite { community: community.into(), code: code.into() }).await
    }

    // Roles and permissions -------------------------------------------------

    /// Makes a role just above everyone, returning its id.
    pub async fn create_community_role(&self, community: &str, name: &str, color: Option<String>, permissions: Vec<proto::Permission>) -> Result<String> {
        let c = self.stored(community)?;
        let req = CommunityRequest::CreateRole { community: c.id.clone(), name: name.trim().into(), color, permissions };
        let CommunityResponse::Role { role } = self.community_call(&c.server, &req).await? else { return Err(unexpected()) };
        Ok(role.id)
    }

    /// Changes a role below your own; `None` leaves a field as it is, and
    /// a colour of `""` takes it away.
    pub async fn update_community_role(
        &self,
        community: &str,
        role: &str,
        name: Option<String>,
        color: Option<String>,
        listed: Option<bool>,
        permissions: Option<Vec<proto::Permission>>,
    ) -> Result<()> {
        let req = CommunityRequest::UpdateRole {
            community: community.into(),
            role: role.into(),
            name: name.map(|n| n.trim().to_string()),
            color,
            listed,
            permissions,
        };
        self.community_do(community, req).await
    }

    pub async fn delete_community_role(&self, community: &str, role: &str) -> Result<()> {
        self.community_do(community, CommunityRequest::DeleteRole { community: community.into(), role: role.into() }).await
    }

    /// Puts the roles in this order, highest first, without everyone.
    pub async fn set_community_role_order(&self, community: &str, roles: Vec<String>) -> Result<()> {
        self.community_do(community, CommunityRequest::SetRoleOrder { community: community.into(), roles }).await
    }

    /// Gives someone exactly these roles, besides everyone.
    pub async fn set_community_member_roles(&self, community: &str, identity: &str, roles: Vec<String>) -> Result<()> {
        let req = CommunityRequest::SetMemberRoles { community: community.into(), identity: identity.into(), roles };
        self.community_do(community, req).await
    }

    /// Sets what a role or member may do differently in a channel or
    /// category (`place`). Empty `allow` and `deny` remove it.
    pub async fn set_community_override(
        &self,
        community: &str,
        place: &str,
        who: proto::OverrideTarget,
        allow: Vec<proto::Permission>,
        deny: Vec<proto::Permission>,
    ) -> Result<()> {
        self.community_do(community, CommunityRequest::SetOverride { place: place.into(), who, allow, deny }).await
    }

    /// Makes a channel follow its category's permissions, or keep its own.
    pub async fn follow_community_category(&self, community: &str, channel: &str, on: bool) -> Result<()> {
        self.community_do(community, CommunityRequest::FollowCategory { channel: channel.into(), on }).await
    }

    // Reports ---------------------------------------------------------------

    /// Reports a message or a person to the community's moderators.
    pub async fn report_community(&self, community: &str, message: Option<String>, identity: Option<String>, reason: &str) -> Result<()> {
        let req = CommunityRequest::Report { community: community.into(), message, identity, reason: reason.trim().into() };
        self.community_do(community, req).await
    }

    /// Open reports, newest first, for people who may manage messages.
    pub async fn community_reports(&self, community: &str) -> Result<Vec<proto::Report>> {
        let c = self.stored(community)?;
        let CommunityResponse::Reports { reports } = self.community_call(&c.server, &CommunityRequest::Reports { community: c.id.clone() }).await? else {
            return Err(unexpected());
        };
        Ok(reports)
    }

    pub async fn close_community_report(&self, community: &str, report: &str) -> Result<()> {
        self.community_do(community, CommunityRequest::CloseReport { report: report.into() }).await
    }

    /// Turns someone's microphone off in voice channels, or lets them turn
    /// it on again. People who may turn off others' microphones.
    pub async fn mute_in_voice(&self, community: &str, identity: &str, muted: bool) -> Result<()> {
        let req = CommunityRequest::MuteInVoice { community: community.into(), identity: identity.into(), muted };
        self.community_do(community, req).await
    }

    /// Moves someone to another voice channel. People who may move others.
    pub async fn move_in_voice(&self, community: &str, identity: &str, channel: &str) -> Result<()> {
        let req = CommunityRequest::MoveInVoice { community: community.into(), identity: identity.into(), channel: channel.into() };
        self.community_do(community, req).await
    }

    /// Takes someone out of their voice channel. People who may move others.
    pub async fn disconnect_from_voice(&self, community: &str, identity: &str) -> Result<()> {
        let req = CommunityRequest::DisconnectFromVoice { community: community.into(), identity: identity.into() };
        self.community_do(community, req).await
    }

    // Live updates ----------------------------------------------------------

    /// Starts keeping a live subscription to every community server you're
    /// in, and each of them up to date with your name.
    pub(crate) fn start_community_sync(&self) {
        let weak = self.weak();
        let task = tokio::spawn(async move {
            loop {
                let Some(n) = weak.upgrade() else { return };
                n.sync_communities();
                n.share_profile();
                n.share_removals();
                n.share_status();
                n.share_games();
                n.send_waiting_messages();
                n.recheck_unanswered();
                let every = if n.community_unanswered.lock().expect("community unanswered lock").is_empty() { SYNC_EVERY } else { RECHECK_EVERY };
                // Woken early when something changes, such as your name.
                let wake = n.community_wake.clone();
                drop(n);
                tokio::select! {
                    _ = tokio::time::sleep(every) => {}
                    _ = wake.notified() => {}
                }
            }
        });
        self.tasks.lock().expect("tasks lock").push(task);
    }

    /// Tells each community server you're in your name and name colour,
    /// where it doesn't have them yet.
    fn share_profile(&self) {
        let Ok(known) = self.core.known_communities() else { return };
        let Ok(mine) = self.core.community_profile() else { return };
        let mut servers: Vec<String> = known.into_iter().map(|c| c.server).collect();
        servers.sort();
        servers.dedup();
        for server in servers {
            if self.community_profiles.lock().expect("community profiles lock").get(&server) == Some(&mine) {
                continue;
            }
            let weak = self.weak();
            tokio::spawn(async move {
                if let Some(n) = weak.upgrade() {
                    n.share_profile_with(&server).await;
                }
            });
        }
    }

    /// Sends one community server your name and name colour. An older
    /// server that doesn't know names says so, and isn't asked again until
    /// the next sign-in.
    async fn share_profile_with(&self, server: &str) {
        let Ok((name, name_color)) = self.core.community_profile() else { return };
        let req = CommunityRequest::SetProfile { name: name.clone(), name_color: name_color.clone() };
        match self.community_call(server, &req).await {
            Ok(_) | Err(Error::Protocol(_)) => {
                self.community_profiles.lock().expect("community profiles lock").insert(server.into(), (name, name_color));
            }
            Err(e) => tracing::debug!(%server, error = %e, "couldn't share your name with a community server"),
        }
    }

    /// Tells community servers which devices aren't yours any more, where
    /// they don't know yet, so they refuse them too. Ones without the
    /// `deviceRemovals` feature, and ones you aren't signed in to, aren't
    /// asked: signing in comes back here.
    fn share_removals(&self) {
        let Ok(known) = self.core.known_communities() else { return };
        let Ok(removals) = self.core.my_device_removals() else { return };
        if removals.is_empty() {
            return;
        }
        let fingerprint = removals.iter().map(|r| r.signature.as_str()).collect::<Vec<_>>().join(",");
        let mut servers: Vec<String> = known.into_iter().map(|c| c.server).collect();
        servers.sort();
        servers.dedup();
        for server in servers {
            if !self.features_of(&server).iter().any(|f| f == "deviceRemovals")
                || self.community_removals.lock().expect("community removals lock").get(&server) == Some(&fingerprint)
            {
                continue;
            }
            let (weak, req, fingerprint) = (self.weak(), CommunityRequest::RemoveDevices { removals: removals.clone() }, fingerprint.clone());
            tokio::spawn(async move {
                let Some(n) = weak.upgrade() else { return };
                match n.community_call(&server, &req).await {
                    Ok(_) => {
                        n.community_removals.lock().expect("community removals lock").insert(server, fingerprint);
                    }
                    // Refused: asking again would be refused too.
                    Err(Error::Protocol(e)) => {
                        tracing::debug!(%server, error = %e, "a community server refused your removed devices");
                        n.community_removals.lock().expect("community removals lock").insert(server, fingerprint);
                    }
                    Err(e) => tracing::debug!(%server, error = %e, "couldn't tell a community server about a removed device"),
                }
            });
        }
    }

    /// Tells each community server your status, where it has another. Ones
    /// without the `statuses` feature only know whether you're connected.
    /// Servers you aren't signed in to hear it as you sign in.
    pub(super) fn share_status(&self) {
        let Ok(known) = self.core.known_communities() else { return };
        let servers: std::collections::HashSet<String> = known.into_iter().map(|c| c.server).collect();
        for server in servers {
            if !self.features_of(&server).iter().any(|f| f == "statuses") {
                continue;
            }
            let status = self.core.community_status(&server);
            {
                let mut told = self.community_games.lock().expect("community games lock");
                if told.statuses.get(&server) == Some(&status) || !told.telling_status.insert(server.clone()) {
                    continue;
                }
            }
            let weak = self.weak();
            tokio::spawn(async move {
                let Some(n) = weak.upgrade() else { return };
                let res = n.community_call(&server, &CommunityRequest::SetStatus { status }).await;
                {
                    let mut told = n.community_games.lock().expect("community games lock");
                    told.telling_status.remove(&server);
                    if res.is_ok() {
                        told.statuses.insert(server, status);
                    }
                }
                match res {
                    // It may have changed meanwhile.
                    Ok(_) => n.community_wake.notify_one(),
                    // Tried again on the next look, a while from now.
                    Err(e) => tracing::debug!(error = %e, "couldn't tell a community server your status"),
                }
            });
        }
    }

    /// Tells each community the game you're playing, or that you stopped,
    /// where it doesn't know yet. Servers without the `games` feature, and
    /// ones you aren't signed in to, aren't asked: signing in comes back
    /// here.
    pub(super) fn share_games(&self) {
        let Ok(known) = self.core.known_communities() else { return };
        for c in known {
            if !self.features_of(&c.server).iter().any(|f| f == "games") {
                continue;
            }
            let game = self.core.game_for_community(&c.server, &c.id);
            let key = (c.server, c.id);
            {
                let mut told = self.community_games.lock().expect("community games lock");
                if told.games.get(&key) == game.as_ref() || !told.telling.insert(key.clone()) {
                    continue;
                }
            }
            let weak = self.weak();
            tokio::spawn(async move {
                let Some(n) = weak.upgrade() else { return };
                let req = CommunityRequest::SetGame { community: key.1.clone(), game: game.clone() };
                let res = n.community_call(&key.0, &req).await;
                let done = match res {
                    Ok(_) => true,
                    // Refused (or too often): tried again when it changes.
                    Err(Error::Protocol(ref e)) => {
                        tracing::debug!(error = %e, "a community refused your game");
                        true
                    }
                    Err(ref e) => {
                        tracing::debug!(error = %e, "couldn't tell a community your game");
                        false
                    }
                };
                {
                    let mut told = n.community_games.lock().expect("community games lock");
                    told.telling.remove(&key);
                    if done {
                        match game {
                            Some(g) => told.games.insert(key, g),
                            None => told.games.remove(&key),
                        };
                    }
                }
                // It may have changed meanwhile.
                if done {
                    n.community_wake.notify_one();
                }
            });
        }
    }

    /// Subscribes to each community server you're in that has no
    /// subscription running.
    fn sync_communities(&self) {
        let Ok(known) = self.core.known_communities() else { return };
        let mut servers: Vec<(String, Option<String>)> = known.iter().map(|c| (c.server.clone(), c.relay.clone())).collect();
        servers.sort();
        servers.dedup_by(|a, b| a.0 == b.0);
        for (server, relay) in servers {
            if !self.community_subs.lock().expect("community subs lock").insert(server.clone()) {
                continue;
            }
            self.add_hint(&server, relay.as_deref());
            self.learn_server_addr(&server);
            let weak = self.weak();
            tokio::spawn(async move {
                let mut subscribed = false;
                if let Err(e) = Self::subscribe(weak.clone(), &server, &mut subscribed).await {
                    tracing::debug!(%server, error = %e, "community subscription ended");
                }
                if let Some(n) = weak.upgrade() {
                    n.community_subs.lock().expect("community subs lock").remove(&server);
                    // The server stopped answering: its communities are read
                    // again, so the app shows them offline until it's back
                    // (the next sync subscribes again and says so).
                    if subscribed {
                        n.drop_community_conn(&server).await;
                        for c in n.core.known_communities().unwrap_or_default().iter().filter(|c| c.server == server) {
                            n.core.community_changed(&c.id, None);
                        }
                    }
                }
            });
        }
    }

    /// Catches up on a server's events since the last one seen, then
    /// streams new ones until the connection ends.
    /// `subscribed` turns true once the server has answered, so a
    /// subscription that ends afterwards means the server went away.
    async fn subscribe(net: Weak<Net>, server: &str, subscribed: &mut bool) -> Result<()> {
        // The send side stays open with it: closing it ends the subscription.
        let (_send, mut recv) = {
            let Some(n) = net.upgrade() else { return Ok(()) };
            let after = n
                .core
                .known_communities()?
                .iter()
                .filter(|c| c.server == server)
                .map(|c| c.last_event.max(0) as u64)
                .min()
                .unwrap_or(0);
            let conn = n.community_conn(server).await?;
            let (mut send, mut recv) = conn.open_bi().await.map_err(net_err)?;
            send.write_all(&dm::encode_frame(&CommunityRequest::Subscribe { after })?).await.map_err(net_err)?;
            let first = tokio::time::timeout(REQUEST_TIMEOUT, read_frame(&mut recv))
                .await
                .map_err(|_| Error::Network("The community server took too long to answer.".into()))??;
            match decode::<CommunityResponse>(&first)? {
                CommunityResponse::Subscribed { .. } => {
                    *subscribed = true;
                    // Whatever waited for it can go now.
                    n.community_wake.notify_one();
                }
                CommunityResponse::Error { message, .. } => return Err(Error::Protocol(message)),
                _ => return Err(unexpected()),
            }
            // Whatever changed while it wasn't subscribed: read it again.
            for c in n.core.known_communities()?.iter().filter(|c| c.server == server) {
                n.core.community_changed(&c.id, None);
            }
            (send, recv)
        };
        loop {
            let body = read_frame(&mut recv).await?;
            let Some(n) = net.upgrade() else { return Ok(()) };
            let Ok(event) = decode::<LiveEvent>(&body) else { continue };
            n.live_event(event);
        }
    }

    fn live_event(&self, e: LiveEvent) {
        let community = e.community.as_str();
        // Replayed after a reconnect and already handled: don't alert twice.
        if e.id > 0 && !self.core.community_event_seen(community, e.id as i64).unwrap_or(true) {
            return;
        }
        match &e.event {
            EventKind::Typing { channel, by } => self.core.community_typing(community, channel, by),
            EventKind::VoiceTalking { channel, talking } => self.core.emit(crate::CoreEvent::CommunityTalking {
                community_id: community.into(),
                channel: channel.clone(),
                talking: talking.clone(),
            }),
            EventKind::MessageNew { message } => {
                self.remember_community_files(community, std::slice::from_ref(message));
                self.core.community_changed(community, Some(&message.channel));
                if let Ok(me) = self.core.my_identity() {
                    if me != message.author {
                        self.core.community_message(community, message, message.mentions.contains(&me));
                    }
                }
            }
            EventKind::MessageEdited { message } | EventKind::MessagePinned { message } => {
                self.core.community_changed(community, Some(&message.channel))
            }
            EventKind::MessageDeleted { channel, .. } | EventKind::Reaction { channel, .. } => {
                self.core.community_changed(community, Some(channel))
            }
            EventKind::MessagePreview { channel, .. } => self.core.community_changed(community, Some(channel)),
            EventKind::MemberJoined { member } => {
                let _ = self.core.community_member(community, &member.identity, true);
                self.core.community_changed(community, None);
            }
            EventKind::MemberLeft { identity } if self.core.my_identity().is_ok_and(|me| &me != identity) => {
                let _ = self.core.community_member(community, identity, false);
                self.core.community_changed(community, None);
            }
            EventKind::MemberLeft { identity } if self.core.my_identity().is_ok_and(|me| &me == identity) => {
                // Removed or banned: it's no longer yours.
                let _ = self.core.drop_community(community);
                self.core.community_changed(community, None);
            }
            EventKind::CommunityDeleted => {
                // Gone for everyone in it.
                let _ = self.core.drop_community(community);
                self.core.community_changed(community, None);
            }
            EventKind::CommunityUpdated { summary } => {
                let _ = self.core.community_renamed(community, &summary.name);
                self.core.community_changed(community, None);
            }
            EventKind::VoiceJoined { member, by } | EventKind::VoiceUpdated { member, by } => {
                self.voice_changed(community, Some(member), None, by.as_deref());
                self.core.community_changed(community, None);
            }
            EventKind::VoiceLeft { channel, identity, by } => {
                self.voice_changed(community, None, Some((channel, identity)), by.as_deref());
                self.core.community_changed(community, None);
            }
            EventKind::Unknown => {}
            _ => self.core.community_changed(community, None),
        }
    }
}
