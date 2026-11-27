//! Getting your backup back from a mailbox server on a new device, with
//! only your recovery words.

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

use super::{endpoint_id, net_err, read_frame, NetConfig};
use crate::{now_ms, Error, Result};

const NODE_TIMEOUT: Duration = Duration::from_secs(30);
/// The biggest backup a restore downloads; a mailbox saying more is refused.
const MAX_BACKUP_BYTES: u64 = 1024 * 1024 * 1024;

/// A backup fetched from your mailbox servers.
pub struct FetchedBackup {
    pub bytes: Vec<u8>,
    /// When it was made (ms); 0 for a backup from before this was kept.
    pub made_at: i64,
    /// Another of your mailbox servers handed back an older one.
    pub older_elsewhere: bool,
}

/// Finds your backup on your mailbox servers with just your recovery words:
/// looks up the nodes in your identity record on the DHT (or uses
/// `known_nodes`), and fetches it as a new device of yours. Asks each of
/// them and keeps the newest, so one server can't hold you to an older one.
pub async fn fetch_backup(words: &RecoveryWords, cfg: NetConfig, known_nodes: Vec<String>) -> Result<FetchedBackup> {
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
    let mut found: Vec<(i64, Vec<u8>)> = Vec::new();
    for node_id in nodes {
        match fetch_from(&endpoint, &node_id, &cert).await {
            Ok(bytes) => match crate::backup::made_at(&bytes, words) {
                Some(at) => found.push((at, bytes)),
                None => last_err = Error::BackupLocked,
            },
            Err(e) => last_err = e,
        }
    }
    endpoint.close().await;
    let oldest = found.iter().map(|(at, _)| *at).min();
    let Some((made_at, bytes)) = found.into_iter().max_by_key(|(at, _)| *at) else { return Err(last_err) };
    Ok(FetchedBackup { bytes, made_at, older_elsewhere: oldest.is_some_and(|o| o < made_at) })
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
