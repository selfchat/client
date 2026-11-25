//! Backups on your mailbox servers: putting them there, and getting them
//! back on a new device with only your recovery words.

use std::time::Duration;

use iroh::endpoint::presets;
use iroh::{Endpoint, RelayMode, SecretKey};
use iroh_dns::pkarr::{SignedPacket, Timestamp};
use iroh_mainline_address_lookup::DhtAddressLookup;
use iroh_mdns_address_lookup::MdnsAddressLookup;
use n0_mainline::Dht;
use selfchat_proto::dm;
use selfchat_proto::identity::{DeviceKey, IdentityId, RecoveryWords};
use selfchat_proto::node::{self, NodeRequest, NodeResponse};
use selfchat_proto::record::{IdentityRecord, RECORD_NAME};

use super::{endpoint_id, net_err, read_frame, Net, NetConfig};
use crate::{now_ms, Error, Result};

/// How often to back up to your nodes, when automatic backups are on.
const BACKUP_EVERY_MS: i64 = 24 * 60 * 60 * 1000;
const NODE_TIMEOUT: Duration = Duration::from_secs(30);
/// The biggest backup a restore downloads; a mailbox saying more is refused.
const MAX_BACKUP_BYTES: u64 = 1024 * 1024 * 1024;

impl Net {
    /// Backs up to your mailbox servers once a day, and when asked.
    pub(super) async fn backup_loop(net: std::sync::Weak<Net>) {
        loop {
            let Some(n) = net.upgrade() else { return };
            let asked = n.core.take_backup_request();
            let auto = n.core.state().map(|s| s.settings.auto_backup).unwrap_or(false);
            let due = n.core.last_mailbox_backup().ok().flatten().is_none_or(|t| now_ms() - t > BACKUP_EVERY_MS);
            let nodes = n.core.mailboxes().unwrap_or_default();
            let mut failed = false;
            if !nodes.is_empty() && (asked || (auto && due)) {
                match n.put_backup(&nodes.iter().map(|x| x.id.clone()).collect::<Vec<_>>()).await {
                    Ok(true) => n.core.set_last_mailbox_backup(now_ms()),
                    Ok(false) => {
                        tracing::info!("no mailbox server took the backup; trying again later");
                        failed = true;
                    }
                    Err(e) => {
                        tracing::warn!(error = %e, "couldn't make a backup");
                        failed = true;
                    }
                }
            }
            drop(n);
            // Checking is cheap; a failed backup waits a minute before trying again.
            tokio::time::sleep(Duration::from_secs(if failed { 60 } else { 3 })).await;
        }
    }

    /// Sends a fresh backup to each node. True if at least one has it.
    async fn put_backup(&self, nodes: &[String]) -> Result<bool> {
        let core = self.core.clone();
        let bytes = tokio::task::spawn_blocking(move || core.mailbox_backup()).await.map_err(net_err)??;
        let cert = self.core.net_identity()?.cert;
        let total = bytes.len() as u64;
        let mut any = false;
        'nodes: for node in nodes {
            let mut offset = 0usize;
            while offset < bytes.len() || offset == 0 {
                let end = (offset + node::PART_BYTES).min(bytes.len());
                let req = NodeRequest::PutBackup { cert: cert.clone(), offset: offset as u64, data: dm::encode_bytes(&bytes[offset..end]), total };
                match self.node_call(node, &req).await {
                    Ok(NodeResponse::Ok) => offset = end,
                    _ => continue 'nodes,
                }
                if end == bytes.len() {
                    break;
                }
            }
            any = true;
        }
        Ok(any)
    }
}

/// Finds your backup on your mailbox servers with just your recovery words:
/// looks up the nodes in your identity record on the DHT (or uses
/// `known_nodes`), and fetches it as a new device of yours.
pub async fn fetch_backup(words: &RecoveryWords, cfg: NetConfig, known_nodes: Vec<String>) -> Result<Vec<u8>> {
    let identity = words.identity();
    let device = DeviceKey::generate();
    let cert = identity.certify(&device, now_ms());
    let mut builder = Endpoint::builder(presets::Minimal)
        .secret_key(SecretKey::from_bytes(&device.to_bytes()))
        .relay_mode(if cfg.relays { iroh::endpoint::default_relay_mode() } else { RelayMode::Disabled });
    if cfg.localhost_only {
        builder = builder.clear_ip_transports().bind_addr("127.0.0.1:0").map_err(net_err)?;
    }
    if cfg.dht {
        builder = builder.address_lookup(DhtAddressLookup::builder());
    }
    if cfg.mdns {
        builder = builder.address_lookup(MdnsAddressLookup::builder().service_name("selfchat"));
    }
    if let Some(lookup) = cfg.static_lookup.clone() {
        builder = builder.address_lookup(lookup);
    }
    let endpoint = builder.bind().await.map_err(net_err)?;

    let mut nodes = known_nodes;
    if nodes.is_empty() && cfg.dht {
        let dht = Dht::builder().build().map_err(net_err)?;
        let id: IdentityId = identity.id();
        if let Some(item) = dht.get_mutable_most_recent(&id.0, None).await.map_err(net_err)? {
            let packet = SignedPacket::from_parts_unchecked(item.key(), item.signature(), Timestamp::from_micros(item.seq() as u64), item.value())
                .map_err(net_err)?;
            if let Ok(record) = IdentityRecord::from_txt(&packet.txt_records(RECORD_NAME)) {
                nodes = record.nodes;
            }
        }
    }
    if nodes.is_empty() {
        endpoint.close().await;
        return Err(Error::Protocol("No mailbox was found for these recovery words. Check that your mailbox is on and set up.".into()));
    }

    let mut last_err = Error::Protocol("Your mailbox has no backup yet.".into());
    for node_id in nodes {
        match fetch_from(&endpoint, &node_id, &cert).await {
            Ok(bytes) => {
                endpoint.close().await;
                return Ok(bytes);
            }
            Err(e) => last_err = e,
        }
    }
    endpoint.close().await;
    Err(last_err)
}

async fn fetch_from(endpoint: &Endpoint, node_id: &str, cert: &selfchat_proto::identity::DeviceCert) -> Result<Vec<u8>> {
    let id = endpoint_id(node_id)?;
    let conn = tokio::time::timeout(NODE_TIMEOUT, endpoint.connect(id, node::ALPN))
        .await
        .map_err(|_| Error::Network("Couldn't reach your mailbox.".into()))?
        .map_err(net_err)?;
    let mut out = Vec::new();
    loop {
        let req = NodeRequest::GetBackup { cert: cert.clone(), offset: out.len() as u64 };
        let (mut send, mut recv) = conn.open_bi().await.map_err(net_err)?;
        send.write_all(&dm::encode_frame(&req)?).await.map_err(net_err)?;
        send.finish().map_err(net_err)?;
        let body = tokio::time::timeout(NODE_TIMEOUT, read_frame(&mut recv))
            .await
            .map_err(|_| Error::Network("Your mailbox stopped answering.".into()))??;
        match dm::decode_frame_body::<NodeResponse>(&body)? {
            NodeResponse::Part { data, total, .. } => {
                if total > MAX_BACKUP_BYTES {
                    return Err(Error::Protocol("That backup is too big to restore.".into()));
                }
                let bytes = dm::decode_bytes(&data)?;
                if out.len() as u64 + bytes.len() as u64 > total {
                    return Err(Error::Protocol("Your mailbox sent more than the backup holds.".into()));
                }
                if bytes.is_empty() && (out.len() as u64) < total {
                    return Err(Error::Network("The backup didn't download completely. Try again.".into()));
                }
                out.extend_from_slice(&bytes);
                if out.len() as u64 >= total {
                    return Ok(out);
                }
            }
            NodeResponse::Error { message, .. } => return Err(Error::Protocol(message)),
            _ => return Err(Error::Protocol("Your mailbox gave an unexpected answer.".into())),
        }
    }
}
