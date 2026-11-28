//! The built-in mailbox: a small mailbox server inside the desktop app.
//!
//! While this computer is on, it holds messages for your other devices
//! while they're offline (a phone that's switched off, a laptop that's
//! asleep), and hands friends the keys to start new chats with you. It's
//! the same node as `selfchat-server`, running in-process.

use std::path::PathBuf;
use std::sync::Arc;

use selfchat_core::secrets::{KeyringSecrets, SecretStore};
use selfchat_core::Core;
use selfchat_mailbox::iroh_api::{id_string, IrohConfig, NodeEndpoint};
use selfchat_mailbox::{Node, NodeConfig, StorageKey};
use selfchat_proto::pairing::PairingLink;
use tauri::{AppHandle, Manager};
use tokio::sync::Mutex;

use crate::NetState;

pub struct Mailbox {
    pub dir: PathBuf,
    /// Where the key that encrypts the mailbox's storage lives: the OS key
    /// store, never the data folder.
    key: KeyringSecrets,
    running: Mutex<Option<(String, NodeEndpoint)>>,
}

impl Mailbox {
    pub fn new(dir: PathBuf, key: KeyringSecrets) -> Self {
        Self { dir, key, running: Mutex::new(None) }
    }

    /// The storage key, made the first time.
    fn storage_key(&self) -> Result<StorageKey, String> {
        if let Some(saved) = self.key.get().map_err(|e| e.to_string())? {
            return StorageKey::decode(&saved).ok_or_else(|| "The mailbox's storage key is damaged.".to_owned());
        }
        let key = StorageKey::generate();
        self.key.set(&key.encode()).map_err(|e| e.to_string())?;
        Ok(key)
    }
}

impl Mailbox {
    /// Stops the built-in mailbox and deletes what it held and its storage
    /// key, when selfchat is removed from this device.
    pub async fn erase(&self) -> Result<(), String> {
        if let Some((_, endpoint)) = self.running.lock().await.take() {
            endpoint.shutdown().await;
        }
        self.key.delete().map_err(|e| e.to_string())?;
        if self.dir.exists() {
            std::fs::remove_dir_all(&self.dir).map_err(|e| e.to_string())?;
        }
        Ok(())
    }
}

/// Starts the mailbox again, so it picks up a new GIF key.
pub async fn restart(app: &AppHandle) {
    let mailbox = app.state::<Mailbox>();
    if let Some((_, endpoint)) = mailbox.running.lock().await.take() {
        endpoint.shutdown().await;
    }
    sync(app).await;
}

/// Starts or stops the mailbox to match the setting.
pub async fn sync(app: &AppHandle) {
    let core = app.state::<Arc<Core>>().inner().clone();
    if !core.has_account() {
        return;
    }
    // Phones and tablets have no built-in mailbox, whatever the setting says.
    let want = selfchat_core::BUILTIN_MAILBOX_HERE && core.state().map(|s| s.settings.builtin_mailbox).unwrap_or(false);
    let net = app.state::<NetState>().0.lock().await.clone();
    let Some(net) = net else { return };
    let mailbox = app.state::<Mailbox>();
    let mut running = mailbox.running.lock().await;
    if want && running.is_none() {
        let key = match mailbox.storage_key() {
            Ok(k) => k,
            Err(e) => return tracing::warn!(error = %e, "couldn't get the built-in mailbox's storage key"),
        };
        match start(&mailbox.dir, key, &core, &net).await {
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
    key: StorageKey,
    core: &Core,
    net: &selfchat_core::net::Net,
) -> Result<(String, NodeEndpoint), String> {
    let mut config = NodeConfig::new(dir);
    config.storage_key = Some(key);
    // Your own GIF keys: GIF search through this mailbox, for you and, if
    // you share it, friends whose mail it holds.
    config.gifs = core
        .gif_keys()
        .unwrap_or_default()
        .into_iter()
        .map(|(service, key)| match service {
            selfchat_core::GifKeyService::Klipy => selfchat_mailbox::GifService::klipy(key.as_str()),
            selfchat_core::GifKeyService::Giphy => selfchat_mailbox::GifService::giphy(key.as_str()),
        })
        .collect();
    let node = Node::open(config).await.map_err(|e| e.to_string())?;
    let cfg = IrohConfig { relays: true, own_relay: None, dht: true, mdns: true, localhost_only: false };
    let endpoint = NodeEndpoint::start(node.clone(), cfg).await.map_err(|e| e.to_string())?;
    let id = id_string(&endpoint.id());
    net.learn_addr(endpoint.addr());
    let paired = core.mailboxes().map_err(|e| e.to_string())?.iter().any(|n| n.id == id);
    if !paired {
        let code = node.new_pairing_code().await.map_err(|e| e.to_string())?;
        let relay = endpoint.addr().relay_urls().next().map(|u| u.to_string());
        let link = PairingLink { v: 1, code, node: Some(id.clone()), relay, url: None };
        net.pair_mailbox_server(&link.encode()).await.map_err(|e| e.to_string())?;
    }
    // Shown as "This device" when choosing where friends' mail is held.
    core.set_builtin_mailbox(&id).map_err(|e| e.to_string())?;
    Ok((id, endpoint))
}
