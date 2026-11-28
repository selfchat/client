//! A phone's quiet connection to its mailbox servers.
//!
//! When you have a mailbox server that can take it (`"listen"` in its
//! features), Android's background connection doesn't keep the whole
//! network running. It holds one connection to each such server and sends
//! [`NodeRequest::Listen`]; the server says when mail arrives
//! ([`NodeResponse::Wake`]). The phone then collects the way a push
//! wake-up does ([`crate::wake::wake_and_collect`]) and listens again.
//! Friends who can't reach the phone leave their messages on the server,
//! which is what wakes it.

use std::time::Duration;

use iroh::address_lookup::MemoryLookup;
use iroh::endpoint::{presets, RecvStream};
use iroh::{Endpoint, EndpointAddr, RelayMode, SecretKey};
use iroh_mainline_address_lookup::DhtAddressLookup;
use selfchat_proto::dm;
use selfchat_proto::node::{self, NodeRequest, NodeResponse};
use selfchat_proto::push::WakeKind;

use super::{endpoint_id, net_err, NetConfig, CONNECT_TIMEOUT, REQUEST_TIMEOUT};
use crate::{Core, Error, Result};

/// A mailbox server with this feature takes [`NodeRequest::Listen`].
pub const LISTEN_FEATURE: &str = "listen";

/// Why [`listen_until_woken`] returned.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Woken {
    /// Mail is waiting (or arrived): collect it.
    Mail,
    /// Someone is calling.
    Call,
}

impl Core {
    /// Your mailbox servers a phone can listen to, with their relays:
    /// servers (not built-in mailboxes) that say `"listen"`.
    pub fn listen_servers(&self) -> Result<Vec<(String, Option<String>)>> {
        self.with(|s| {
            Ok(s.store
                .nodes()?
                .into_iter()
                .filter(|n| n.builtin_device.is_none() && n.features.iter().any(|f| f == LISTEN_FEATURE))
                .map(|n| (n.id, n.relay))
                .collect())
        })
    }
}

/// Listens to every server in [`Core::listen_servers`] over one endpoint,
/// and returns as soon as there's something to collect: mail already
/// waiting on one when listening starts, or a wake-up. An error means no
/// server could be listened to, or every one stopped answering; there's
/// nothing to listen to without any.
pub async fn listen_until_woken(core: &Core, cfg: &NetConfig) -> Result<Woken> {
    let servers = core.listen_servers()?;
    if servers.is_empty() {
        return Err(Error::Network("None of your mailbox servers can wake this phone.".into()));
    }
    let ids = core.net_identity()?;
    let endpoint = Closing(bind(&ids.device_secret, cfg, &servers).await?);
    // Dropped with this future (the app's screens opening stop it), which
    // stops every listener: this device's key is then free for the network.
    let mut listeners = tokio::task::JoinSet::new();
    for (id, _) in &servers {
        let (endpoint, cert, id) = (endpoint.0.clone(), ids.cert.clone(), id.clone());
        listeners.spawn(async move { listen_to(&endpoint, &id, cert).await });
    }
    let mut last_err = None;
    let woken = loop {
        match listeners.join_next().await {
            Some(Ok(Ok(w))) => break Ok(w),
            // One server failed: the others may still wake us.
            Some(Ok(Err(e))) => last_err = Some(e),
            Some(Err(_)) => {}
            None => break Err(last_err.unwrap_or_else(|| Error::Network("Your mailbox servers stopped answering.".into()))),
        }
    };
    listeners.shutdown().await;
    endpoint.0.close().await;
    woken
}

/// Closes the endpoint when dropped, also when the listening is stopped
/// half-way, so it never lingers next to the network's own endpoint under
/// the same key (the relay would then cut one of them off).
struct Closing(Endpoint);

impl Drop for Closing {
    fn drop(&mut self) {
        if !self.0.is_closed() {
            let endpoint = self.0.clone();
            if let Ok(rt) = tokio::runtime::Handle::try_current() {
                rt.spawn(async move { endpoint.close().await });
            }
        }
    }
}

/// An endpoint for this device that takes no connections of its own: only
/// the ones it opens to your servers.
async fn bind(secret: &[u8; 32], cfg: &NetConfig, servers: &[(String, Option<String>)]) -> Result<Endpoint> {
    let mut builder = Endpoint::builder(presets::Minimal)
        .secret_key(SecretKey::from_bytes(secret))
        .relay_mode(if cfg.relays { iroh::endpoint::default_relay_mode() } else { RelayMode::Disabled });
    if cfg.localhost_only {
        builder = builder.clear_ip_transports().bind_addr("127.0.0.1:0").map_err(net_err)?;
    }
    if cfg.dht {
        builder = builder.address_lookup(DhtAddressLookup::builder());
    }
    if let Some(lookup) = cfg.static_lookup.clone() {
        builder = builder.address_lookup(lookup);
    }
    let hints = MemoryLookup::new();
    for (id, relay) in servers {
        if let (Ok(id), Some(Ok(url))) = (endpoint_id(id), relay.as_deref().map(|r| r.parse::<iroh::RelayUrl>())) {
            hints.add_endpoint_info(EndpointAddr::new(id).with_relay_url(url));
        }
    }
    builder.address_lookup(hints).bind().await.map_err(net_err)
}

/// Listens to one server until it wakes us, after checking nothing is
/// waiting there already (mail that came before listening started).
async fn listen_to(endpoint: &Endpoint, server: &str, cert: selfchat_proto::identity::DeviceCert) -> Result<Woken> {
    let id = endpoint_id(server)?;
    let conn = tokio::time::timeout(CONNECT_TIMEOUT, endpoint.connect(id, node::ALPN))
        .await
        .map_err(|_| Error::Network("Couldn't reach your mailbox server: it took too long.".into()))?
        .map_err(net_err)?;
    let (mut send, mut recv) = conn.open_bi().await.map_err(net_err)?;
    send.write_all(&dm::encode_frame(&NodeRequest::Listen { cert: cert.clone() })?).await.map_err(net_err)?;
    send.finish().map_err(net_err)?;
    match tokio::time::timeout(REQUEST_TIMEOUT, next_frame(&mut recv)).await {
        Ok(Ok(NodeResponse::Ok)) => {}
        Ok(Ok(NodeResponse::Error { message, .. })) => return Err(Error::Network(message)),
        Ok(Ok(_)) => return Err(Error::Network("Your mailbox server answered something unexpected.".into())),
        Ok(Err(e)) => return Err(e),
        Err(_) => return Err(Error::Network("Your mailbox server took too long to answer.".into())),
    }
    // Listening now, so nothing from here on is missed: is anything
    // already waiting?
    let (mut s2, mut r2) = conn.open_bi().await.map_err(net_err)?;
    s2.write_all(&dm::encode_frame(&NodeRequest::Fetch { cert, limit: 1 })?).await.map_err(net_err)?;
    s2.finish().map_err(net_err)?;
    if let Ok(Ok(body)) = tokio::time::timeout(REQUEST_TIMEOUT, super::read_frame(&mut r2)).await {
        if matches!(dm::decode_frame_body::<NodeResponse>(&body), Ok(NodeResponse::Mail { items }) if !items.is_empty()) {
            return Ok(Woken::Mail);
        }
    }
    loop {
        match next_frame(&mut recv).await? {
            NodeResponse::Wake { kind: WakeKind::Call } => return Ok(Woken::Call),
            // Mail, and kinds from newer servers: collecting covers them.
            NodeResponse::Wake { .. } => return Ok(Woken::Mail),
            _ => {}
        }
    }
}

/// One length-prefixed frame from a stream that stays open.
async fn next_frame(recv: &mut RecvStream) -> Result<NodeResponse> {
    let mut len = [0u8; 4];
    recv.read_exact(&mut len).await.map_err(net_err)?;
    let mut body = vec![0u8; dm::frame_len(len)?];
    recv.read_exact(&mut body).await.map_err(net_err)?;
    Ok(dm::decode_frame_body(&body)?)
}

/// How long to wait before listening again after `failures` failures in a
/// row: quick at first, then no more than every five minutes.
pub fn retry_after(failures: u32) -> Duration {
    Duration::from_secs((5u64 << failures.min(6)).min(300))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::messaging::tests::Dev;
    use selfchat_proto::dm::encode_frame;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Arc;

    /// A stand-in mailbox server: answers Listen with Ok, Fetch with
    /// `waiting` items, then sends `wake` (if any) on the listen stream.
    async fn fake_server(waiting: usize, wake: Option<WakeKind>, refuse: bool) -> (Endpoint, MemoryLookup, Arc<AtomicUsize>) {
        let ep = Endpoint::builder(presets::Minimal)
            .secret_key(SecretKey::generate())
            .alpns(vec![node::ALPN.to_vec()])
            .relay_mode(RelayMode::Disabled)
            .clear_ip_transports()
            .bind_addr("127.0.0.1:0")
            .unwrap()
            .bind()
            .await
            .unwrap();
        let lookup = MemoryLookup::new();
        lookup.add_endpoint_info(ep.addr());
        let server = ep.clone();
        // Listen streams that ended: the phone stopped listening.
        let ended = Arc::new(AtomicUsize::new(0));
        let counter = ended.clone();
        tokio::spawn(async move {
            while let Some(incoming) = server.accept().await {
                let Ok(conn) = incoming.await else { continue };
                let counter = counter.clone();
                tokio::spawn(async move {
                    while let Ok((mut send, mut recv)) = conn.accept_bi().await {
                        let counter = counter.clone();
                        tokio::spawn(async move {
                            let buf = recv.read_to_end(dm::MAX_FRAME + 4).await.unwrap();
                            let req: NodeRequest = dm::decode_frame_body(&buf[4..]).unwrap();
                            match req {
                                NodeRequest::Listen { .. } if refuse => {
                                    let no = NodeResponse::Error { message: "Not yours.".into(), retry: false, code: None };
                                    send.write_all(&encode_frame(&no).unwrap()).await.unwrap();
                                    let _ = send.finish();
                                }
                                NodeRequest::Listen { .. } => {
                                    send.write_all(&encode_frame(&NodeResponse::Ok).unwrap()).await.unwrap();
                                    tokio::time::sleep(Duration::from_millis(200)).await;
                                    if let Some(kind) = wake {
                                        send.write_all(&encode_frame(&NodeResponse::Wake { kind }).unwrap()).await.unwrap();
                                    }
                                    let _ = send.stopped().await;
                                    counter.fetch_add(1, Ordering::SeqCst);
                                }
                                NodeRequest::Fetch { .. } => {
                                    let items = (0..waiting)
                                        .map(|i| selfchat_proto::api::MailboxItem {
                                            id: i.to_string(),
                                            envelope: selfchat_proto::envelope::Envelope::new(
                                                &selfchat_proto::identity::RecoveryWords::generate().identity().id(),
                                                b"x",
                                                0,
                                            )
                                            .unwrap(),
                                            received_at: 0,
                                        })
                                        .collect();
                                    send.write_all(&encode_frame(&NodeResponse::Mail { items }).unwrap()).await.unwrap();
                                    let _ = send.finish();
                                }
                                _ => {}
                            }
                        });
                    }
                });
            }
        });
        (ep, lookup, ended)
    }

    fn phone_with(server: &Endpoint, features: &[&str]) -> Dev {
        let phone = Dev::new("Alice");
        let id = crate::net::device_of(&server.id());
        phone
            .core
            .with(|s| {
                s.store.add_node(&id, None, 0)?;
                s.store.set_node_features(&id, &features.iter().map(|f| f.to_string()).collect::<Vec<_>>())
            })
            .unwrap();
        phone
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_phone_wakes_when_its_server_says_so() {
        let (server, lookup, _) = fake_server(0, Some(WakeKind::Mail), false).await;
        let phone = phone_with(&server, &["mailbox", LISTEN_FEATURE]);
        let woken = tokio::time::timeout(Duration::from_secs(10), listen_until_woken(&phone.core, &NetConfig::local(lookup))).await;
        assert_eq!(woken.unwrap().unwrap(), Woken::Mail);

        let (server, lookup, _) = fake_server(0, Some(WakeKind::Call), false).await;
        let phone = phone_with(&server, &["mailbox", LISTEN_FEATURE]);
        assert_eq!(listen_until_woken(&phone.core, &NetConfig::local(lookup)).await.unwrap(), Woken::Call);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn mail_already_waiting_wakes_it_at_once() {
        let (server, lookup, _) = fake_server(1, None, false).await;
        let phone = phone_with(&server, &["mailbox", LISTEN_FEATURE]);
        let woken = tokio::time::timeout(Duration::from_secs(10), listen_until_woken(&phone.core, &NetConfig::local(lookup))).await;
        assert_eq!(woken.unwrap().unwrap(), Woken::Mail);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn nothing_to_listen_to_is_an_error() {
        // A server without the feature, or one that refuses.
        let (server, lookup, _) = fake_server(0, None, false).await;
        let phone = phone_with(&server, &["mailbox"]);
        assert!(phone.core.listen_servers().unwrap().is_empty());
        assert!(listen_until_woken(&phone.core, &NetConfig::local(lookup)).await.is_err());

        let (server, lookup, _) = fake_server(0, None, true).await;
        let phone = phone_with(&server, &["mailbox", LISTEN_FEATURE]);
        assert!(listen_until_woken(&phone.core, &NetConfig::local(lookup)).await.is_err());
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn stopping_half_way_lets_go_of_the_server() {
        // A server that never wakes us: stop listening, and its connection
        // closes (the listener and its endpoint don't linger).
        let (server, lookup, ended) = fake_server(0, None, false).await;
        let phone = phone_with(&server, &["mailbox", LISTEN_FEATURE]);
        let cfg = NetConfig::local(lookup);
        let stopped = tokio::time::timeout(Duration::from_secs(2), listen_until_woken(&phone.core, &cfg)).await;
        assert!(stopped.is_err(), "nothing woke it");
        let gone = tokio::time::timeout(Duration::from_secs(5), async {
            while ended.load(Ordering::SeqCst) == 0 {
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
        });
        assert!(gone.await.is_ok(), "the server still has a listener");
    }

    #[test]
    fn retries_slow_down_to_five_minutes() {
        assert_eq!(retry_after(0), Duration::from_secs(5));
        assert_eq!(retry_after(2), Duration::from_secs(20));
        assert_eq!(retry_after(30), Duration::from_secs(300));
    }
}
