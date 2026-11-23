//! GIF search through one of your mailbox servers, so the GIF service never
//! learns who's searching (see selfchat-node's `gifs`). Only servers set up
//! with a GIF service offer it; the built-in mailbox never does.

use std::sync::Mutex;
use std::time::{Duration, Instant};

use selfchat_proto::dm;
use selfchat_proto::node::{NodeRequest, NodeResponse, PART_BYTES};

use super::Net;
use crate::{Error, GifInfo, GifPage, Result};

/// How often to ask your servers again whether one now offers GIFs.
const RECHECK: Duration = Duration::from_secs(10 * 60);
/// The largest GIF taken from a server.
const MAX_GIF_BYTES: u64 = 15 * 1024 * 1024;

static CHECKED: Mutex<Option<Instant>> = Mutex::new(None);

impl Net {
    /// One of your mailbox servers that offers GIF search, if any.
    pub async fn gif_server(&self) -> Option<String> {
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
                let _ = self.core.set_mailbox_info(&m.id, None, Some(&features));
                if features.iter().any(|f| f == "gifs") {
                    return Some(m.id.clone());
                }
            }
        }
        None
    }

    /// GIFs matching `query`, or trending ones when it's empty.
    pub async fn gif_search(&self, query: &str, page: u32) -> Result<GifPage> {
        let node = self.gif_server().await.ok_or_else(no_server)?;
        let cert = self.core.net_identity()?.cert;
        match self.node_call(&node, &NodeRequest::GifSearch { cert, query: query.to_owned(), page }).await? {
            NodeResponse::Gifs { gifs, next } => Ok(GifPage {
                gifs: gifs.into_iter().map(|g| GifInfo { id: g.id, title: g.title, width: g.width, height: g.height }).collect(),
                next,
            }),
            other => Err(answer_error(other)),
        }
    }

    /// A GIF from the last searches: its small preview, or the whole GIF
    /// to send.
    pub async fn gif_bytes(&self, id: &str, preview: bool) -> Result<Vec<u8>> {
        let node = self.gif_server().await.ok_or_else(no_server)?;
        let cert = self.core.net_identity()?.cert;
        let mut bytes = Vec::new();
        loop {
            let req = NodeRequest::GifGet { cert: cert.clone(), id: id.to_owned(), preview, offset: bytes.len() as u64 };
            match self.node_call(&node, &req).await? {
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

fn no_server() -> Error {
    Error::Protocol("GIF search needs a mailbox server set up for GIFs.".into())
}

fn answer_error(r: NodeResponse) -> Error {
    match r {
        NodeResponse::Error { message, .. } => Error::Network(message),
        _ => Error::Network("Your mailbox server gave an answer selfchat didn't expect.".into()),
    }
}
