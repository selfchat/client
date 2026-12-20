//! GIF search through a server, so the GIF service never learns who's
//! searching (see selfchat-gifs): a mailbox server of yours set up with a
//! GIF service, or else a friend's that holds mail for you and shares GIF
//! search, or else a GIF relay (selfchat's, or your own). The built-in
//! mailbox never offers it. Searching directly, for people who choose that,
//! is the app shell's job (it holds the key).

use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use selfchat_proto::dm;
use selfchat_proto::node::{NodeRequest, NodeResponse, PART_BYTES};

use super::Net;
use super::versions::Program;
use crate::{Error, GifInfo, GifPage, Result, VersionStatus};

/// How often to ask servers again whether one now offers GIFs.
const RECHECK: Duration = Duration::from_secs(10 * 60);
/// The largest GIF taken from a server.
const MAX_GIF_BYTES: u64 = 15 * 1024 * 1024;

/// When your own servers were last asked.
static CHECKED: Mutex<Option<Instant>> = Mutex::new(None);
/// Friends' mailboxes: whether each shares GIF search, and when we asked.
static FRIENDS: Mutex<Option<HashMap<String, (bool, Instant)>>> = Mutex::new(None);
/// GIF relays: whether each answered, and when we asked.
static RELAYS: Mutex<Option<HashMap<String, (bool, Instant)>>> = Mutex::new(None);
/// How long a GIF relay that didn't answer is left before asking again.
const RELAY_RETRY: Duration = Duration::from_secs(60);

/// Where GIF searches go.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum GifRoute {
    /// One of your mailbox servers.
    Own { node: String },
    /// A friend's mailbox server that holds mail for you, with your inbox
    /// key there and the friend's name.
    Friend { node: String, key: String, friend: String },
    /// A GIF relay, by its address.
    Relay { node: String },
}

impl Net {
    /// Where GIF searches can go, if anywhere: your own server first.
    pub async fn gif_route(&self) -> Option<GifRoute> {
        if let Some(node) = self.own_gif_server().await {
            return Some(GifRoute::Own { node });
        }
        self.friend_gif_server().await
    }

    /// One of your mailbox servers that offers GIF search.
    async fn own_gif_server(&self) -> Option<String> {
        let servers: Vec<crate::Mailbox> =
            self.core.mailboxes().ok()?.into_iter().filter(|m| !m.builtin && m.builtin_on.is_none()).collect();
        if let Some(m) = servers.iter().find(|m| m.features.iter().any(|f| f == "gifs")) {
            return Some(m.id.clone());
        }
        // A server may have been set up for GIFs since it was added.
        {
            let mut checked = CHECKED.lock().unwrap_or_else(|p| p.into_inner());
            if checked.is_some_and(|t| t.elapsed() < RECHECK) {
                return None;
            }
            *checked = Some(Instant::now());
        }
        for m in &servers {
            if let Ok(NodeResponse::Info { features, .. }) = self.node_call(&m.id, &NodeRequest::Info).await {
                let _ = self.core.set_mailbox_features(&m.id, &features);
                if features.iter().any(|f| f == "gifs") {
                    return Some(m.id.clone());
                }
            }
        }
        None
    }

    /// A friend's mailbox server that holds mail for you and shares GIF
    /// search with the friends it holds mail for.
    async fn friend_gif_server(&self) -> Option<GifRoute> {
        let friends = self.core.friend_mailboxes().ok()?;
        for (node, key, friend) in friends {
            let known = FRIENDS
                .lock()
                .unwrap_or_else(|p| p.into_inner())
                .get_or_insert_with(HashMap::new)
                .get(&node)
                .filter(|(_, at)| at.elapsed() < RECHECK)
                .map(|(shares, _)| *shares);
            let shares = match known {
                Some(s) => s,
                None => {
                    let s = matches!(
                        self.node_call(&node, &NodeRequest::Info).await,
                        Ok(NodeResponse::Info { ref features, .. }) if features.iter().any(|f| f == "gifsForFriends")
                    );
                    FRIENDS
                        .lock()
                        .unwrap_or_else(|p| p.into_inner())
                        .get_or_insert_with(HashMap::new)
                        .insert(node.clone(), (s, Instant::now()));
                    s
                }
            };
            if shares {
                return Some(GifRoute::Friend { node, key, friend });
            }
        }
        None
    }

    /// The GIF relay at `address`, if it answers. Asked again every few
    /// minutes, and a minute after it didn't answer.
    pub async fn gif_relay_route(&self, address: &str) -> Option<GifRoute> {
        let known = RELAYS
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .get_or_insert_with(HashMap::new)
            .get(address)
            .filter(|(ok, at)| at.elapsed() < if *ok { RECHECK } else { RELAY_RETRY })
            .map(|(ok, _)| *ok);
        let ok = match known {
            Some(ok) => ok,
            None => {
                let ok = self.check_gif_relay(address).await.is_ok();
                RELAYS.lock().unwrap_or_else(|p| p.into_inner()).get_or_insert_with(HashMap::new).insert(address.to_owned(), (ok, Instant::now()));
                ok
            }
        };
        ok.then(|| GifRoute::Relay { node: address.to_owned() })
    }

    /// Checks `address` is a GIF relay (or a server) that searches GIFs,
    /// for Settings › Files › Your own GIF relay.
    pub async fn check_gif_relay(&self, address: &str) -> Result<()> {
        let address = address.trim();
        if super::endpoint_id(address).is_err() {
            return Err(Error::Protocol("That isn't a GIF relay address. Copy it from `selfchat-gif-relay address`.".into()));
        }
        match self.node_call(address, &NodeRequest::Info).await {
            Ok(NodeResponse::Info { features, .. }) if features.iter().any(|f| f == "gifs") => {
                RELAYS
                    .lock()
                    .unwrap_or_else(|p| p.into_inner())
                    .get_or_insert_with(HashMap::new)
                    .insert(address.to_owned(), (true, Instant::now()));
                Ok(())
            }
            Ok(_) => Err(Error::Protocol("That server doesn't search GIFs.".into())),
            Err(_) => Err(Error::Network("That GIF relay didn't answer. Check the address, and that it's running.".into())),
        }
    }

    /// Which version your own GIF relay runs, and whether a newer one is out.
    pub async fn gif_relay_version(&self, address: &str) -> Result<VersionStatus> {
        match self.node_call(address.trim(), &NodeRequest::Info).await {
            Ok(NodeResponse::Info { version, .. }) => Ok(self.version_status(Program::GifRelay, Some(version).filter(|v| !v.is_empty())).await),
            Ok(other) => Err(answer_error(other)),
            Err(_) => Err(Error::Network("That GIF relay didn't answer. Check the address, and that it's running.".into())),
        }
    }

    /// GIFs matching `query`, or trending ones when it's empty.
    pub async fn gif_search(&self, route: &GifRoute, query: &str, page: u32) -> Result<GifPage> {
        let query = query.to_owned();
        let (node, req) = match route {
            GifRoute::Own { node } | GifRoute::Relay { node } => (node, NodeRequest::GifSearch { cert: self.core.net_identity()?.cert, query, page }),
            GifRoute::Friend { node, key, .. } => (node, NodeRequest::GifSearchFor { key: key.clone(), query, page }),
        };
        match self.node_call(node, &req).await? {
            NodeResponse::Gifs { gifs, next } => Ok(GifPage {
                gifs: gifs.into_iter().map(|g| GifInfo { id: g.id, title: g.title, width: g.width, height: g.height }).collect(),
                next,
            }),
            other => Err(answer_error(other)),
        }
    }

    /// A GIF from the last searches: its small preview, or the whole GIF
    /// to send.
    pub async fn gif_bytes(&self, route: &GifRoute, id: &str, preview: bool) -> Result<Vec<u8>> {
        let cert = match route {
            GifRoute::Own { .. } | GifRoute::Relay { .. } => Some(self.core.net_identity()?.cert),
            GifRoute::Friend { .. } => None,
        };
        let mut bytes = Vec::new();
        loop {
            let offset = bytes.len() as u64;
            let (node, req) = match route {
                GifRoute::Own { node } | GifRoute::Relay { node } => {
                    (node, NodeRequest::GifGet { cert: cert.clone().expect("own route has a cert"), id: id.to_owned(), preview, offset })
                }
                GifRoute::Friend { node, key, .. } => (node, NodeRequest::GifGetFor { key: key.clone(), id: id.to_owned(), preview, offset }),
            };
            match self.node_call(node, &req).await? {
                NodeResponse::Part { data, total, .. } => {
                    if total > MAX_GIF_BYTES {
                        return Err(Error::Protocol("That GIF is too big.".into()));
                    }
                    let part = dm::decode_bytes(&data)?;
                    if part.is_empty() && (bytes.len() as u64) < total {
                        return Err(Error::Network("The GIF stopped part-way. Try again.".into()));
                    }
                    bytes.extend_from_slice(&part);
                    if bytes.len() as u64 >= total || part.len() < PART_BYTES {
                        return Ok(bytes);
                    }
                }
                other => return Err(answer_error(other)),
            }
        }
    }
}

fn answer_error(r: NodeResponse) -> Error {
    match r {
        NodeResponse::Error { message, .. } => Error::Network(message),
        _ => Error::Network("The server gave an answer selfchat didn't expect.".into()),
    }
}
