//! The built-in mailbox: a small personal node inside the desktop app.
//!
//! While this computer is on, it holds messages for your other devices
//! while they're offline (a phone that's switched off, a laptop that's
//! asleep), and hands friends the keys to start new chats with you. It's
//! the same node as `selfchat-server`, running in-process.

use std::path::PathBuf;
use std::sync::Arc;

use selfchat_core::Core;
use selfchat_node::iroh_api::{id_string, IrohConfig, NodeEndpoint};
use selfchat_node::{Node, NodeConfig};
use selfchat_proto::pairing::PairingLink;
use tauri::{AppHandle, Manager};
use tokio::sync::Mutex;

use crate::NetState;

pub struct Mailbox {
    pub dir: PathBuf,
    running: Mutex<Option<(String, NodeEndpoint)>>,
}

impl Mailbox {
    pub fn new(dir: PathBuf) -> Self {
        Self { dir, running: Mutex::new(None) }
    }
}

/// Starts or stops the mailbox to match the setting.
pub async fn sync(app: &AppHandle) {
    let core = app.state::<Arc<Core>>().inner().clone();
    if !core.has_account() {
        return;
    }
    let want = core.state().map(|s| s.settings.personal_node).unwrap_or(false);
    let net = app.state::<NetState>().0.lock().await.clone();
    let Some(net) = net else { return };
    let mailbox = app.state::<Mailbox>();
    let mut running = mailbox.running.lock().await;
    if want && running.is_none() {
        match start(&mailbox.dir, &core, &net).await {
            Ok(r) => *running = Some(r),
            Err(e) => tracing::warn!(error = %e, "couldn't start the built-in mailbox"),
        }
    } else if !want {
        if let Some((id, endpoint)) = running.take() {
            let _ = core.remove_node(&id);
            endpoint.shutdown().await;
            net.republish().await;
        }
    }
}

async fn start(
    dir: &std::path::Path,
    core: &Core,
    net: &selfchat_core::net::Net,
) -> Result<(String, NodeEndpoint), String> {
    let node = Node::open(NodeConfig::new(dir)).await.map_err(|e| e.to_string())?;
    let cfg = IrohConfig { relays: true, dht: true, mdns: true, localhost_only: false };
    let endpoint = NodeEndpoint::start(node.clone(), cfg).await.map_err(|e| e.to_string())?;
    let id = id_string(&endpoint.id());
    net.learn_addr(endpoint.addr());
    let paired = core.personal_nodes().map_err(|e| e.to_string())?.iter().any(|n| n.id == id);
    if !paired {
        let code = node.new_pairing_code().await.map_err(|e| e.to_string())?;
        let relay = endpoint.addr().relay_urls().next().map(|u| u.to_string());
        let link = PairingLink { v: 1, code, node: Some(id.clone()), relay, url: None };
        net.pair_node(&link.encode()).await.map_err(|e| e.to_string())?;
    }
    Ok((id, endpoint))
}
