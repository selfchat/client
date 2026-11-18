//! The network layer: iroh connections between devices.
//!
//! - Each device's iroh key is its device key, so iroh's authenticated
//!   endpoint id is the device id in its certificate.
//! - Addresses are found on the Mainline DHT (published relay-only, so IPs
//!   don't go into a public table) and on the local network by mDNS. iroh's
//!   own lookup servers stay off.
//! - iroh tries a direct connection first and falls back to a relay. By
//!   default that is iroh's public relay network; the relay only ever
//!   carries encrypted QUIC traffic.
//! - Each identity's record (its devices) is published to the DHT, signed
//!   by the identity key.
//!
//! Everything about what to send lives in `messaging`; this module only
//! moves requests and keeps queues moving.

use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex, Weak};
use std::time::Duration;

use iroh::address_lookup::MemoryLookup;
use iroh::endpoint::{presets, Connection};
use iroh::{Endpoint, EndpointAddr, EndpointId, RelayMode, SecretKey};
use iroh_dns::pkarr::{SignedPacket, Timestamp};
use iroh_mainline_address_lookup::DhtAddressLookup;
use iroh_mdns_address_lookup::MdnsAddressLookup;
use n0_mainline::{Dht, MutableItem};
use selfchat_proto::dm::{self, Request, Response};
use selfchat_proto::identity::IdentityId;
use selfchat_proto::record::{IdentityRecord, RECORD_NAME};
use tokio::sync::Notify;
use tokio::task::JoinHandle;

use crate::messaging::Delivery;
use crate::{now_ms, Core, Error, Result};

const CONNECT_TIMEOUT: Duration = Duration::from_secs(30);
const REQUEST_TIMEOUT: Duration = Duration::from_secs(20);
const TICK: Duration = Duration::from_secs(3);
const RECORD_TTL: u32 = 60 * 60;
const REPUBLISH_EVERY: Duration = Duration::from_secs(30 * 60);
const RESOLVE_EVERY: Duration = Duration::from_secs(15 * 60);
const HELLO_EVERY: Duration = Duration::from_secs(5 * 60);

#[derive(Debug, Clone)]
pub struct NetConfig {
    /// Fall back to relays when a direct connection fails.
    pub relays: bool,
    /// Publish and look up addresses on the Mainline DHT.
    pub dht: bool,
    /// Find devices on the local network.
    pub mdns: bool,
    /// Addresses known up front (tests).
    pub static_lookup: Option<MemoryLookup>,
    /// Listen only on localhost (tests).
    pub localhost_only: bool,
}

impl Default for NetConfig {
    /// The real app: relays, DHT and mDNS.
    fn default() -> Self {
        Self { relays: true, dht: true, mdns: true, static_lookup: None, localhost_only: false }
    }
}

impl NetConfig {
    /// No relays, DHT or mDNS: only addresses in `lookup`. For tests.
    pub fn local(lookup: MemoryLookup) -> Self {
        Self { relays: false, dht: false, mdns: false, static_lookup: Some(lookup), localhost_only: true }
    }
}

pub struct Net {
    core: Arc<Core>,
    endpoint: Endpoint,
    wake: Notify,
    conns: Mutex<HashMap<EndpointId, Connection>>,
    /// Devices with a delivery task running.
    sending: Mutex<HashSet<String>>,
    /// Chats with a key package fetch running.
    adding: Mutex<HashSet<String>>,
    /// When to next ask a device for a key package, after failures.
    kp_backoff: Mutex<HashMap<String, (u32, i64)>>,
    dht: Option<Dht>,
    tasks: Mutex<Vec<JoinHandle<()>>>,
    /// A weak handle to this Net, for tasks spawned from `&self`.
    me: Mutex<Weak<Net>>,
    /// Addresses learned from friend links' relay hints.
    hints: MemoryLookup,
}

fn net_err<E: std::fmt::Display>(e: E) -> Error {
    Error::Network(e.to_string())
}

/// A device id (base64url) as an iroh endpoint id.
pub fn endpoint_id(device: &str) -> Result<EndpointId> {
    let id = IdentityId::decode(device).ok_or_else(|| Error::Network("bad device id".into()))?;
    EndpointId::from_bytes(&id.0).map_err(net_err)
}

fn device_of(id: &EndpointId) -> String {
    IdentityId(*id.as_bytes()).encode()
}

async fn read_frame(recv: &mut iroh::endpoint::RecvStream) -> Result<Vec<u8>> {
    let buf = recv.read_to_end(dm::MAX_FRAME + 4).await.map_err(net_err)?;
    if buf.len() < 4 {
        return Err(Error::Network("short frame".into()));
    }
    let len = dm::frame_len(buf[..4].try_into().expect("4 bytes"))?;
    if buf.len() != 4 + len {
        return Err(Error::Network("frame length mismatch".into()));
    }
    Ok(buf[4..].to_vec())
}

impl Net {
    /// Starts networking for an account. Keeps running until [`Net::shutdown`].
    pub async fn start(core: Arc<Core>, cfg: NetConfig) -> Result<Arc<Net>> {
        let ids = core.net_identity()?;
        let secret = SecretKey::from_bytes(&ids.device_secret);
        let mut builder = Endpoint::builder(presets::Minimal)
            .secret_key(secret)
            .alpns(vec![dm::ALPN.to_vec()])
            .relay_mode(if cfg.relays { iroh::endpoint::default_relay_mode() } else { RelayMode::Disabled });
        if cfg.localhost_only {
            builder = builder
                .clear_ip_transports()
                .bind_addr("127.0.0.1:0")
                .map_err(net_err)?;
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
        let hints = MemoryLookup::new();
        builder = builder.address_lookup(hints.clone());
        let endpoint = builder.bind().await.map_err(net_err)?;
        let dht = if cfg.dht { Dht::builder().build().map_err(net_err).ok() } else { None };

        let net = Arc::new(Net {
            core: core.clone(),
            endpoint,
            wake: Notify::new(),
            conns: Mutex::new(HashMap::new()),
            sending: Mutex::new(HashSet::new()),
            adding: Mutex::new(HashSet::new()),
            kp_backoff: Mutex::new(HashMap::new()),
            dht,
            tasks: Mutex::new(Vec::new()),
            me: Mutex::new(Weak::new()),
            hints,
        });
        *net.me.lock().expect("self lock") = Arc::downgrade(&net);
        let weak = Arc::downgrade(&net);
        core.set_wake_hook(move || {
            if let Some(n) = weak.upgrade() {
                n.wake.notify_one();
            }
        });
        core.update_network(|s| s.started = true);

        let mut tasks = vec![
            tokio::spawn(Self::hello_loop(Arc::downgrade(&net))),
            tokio::spawn(Self::accept_loop(Arc::downgrade(&net))),
            tokio::spawn(Self::work_loop(Arc::downgrade(&net))),
            tokio::spawn(Self::status_loop(Arc::downgrade(&net))),
        ];
        if net.dht.is_some() {
            tasks.push(tokio::spawn(Self::record_loop(Arc::downgrade(&net))));
        }
        *net.tasks.lock().expect("tasks lock") = tasks;
        net.wake.notify_one();
        Ok(net)
    }

    /// This device's current address, for tests and diagnostics.
    pub fn addr(&self) -> EndpointAddr {
        self.endpoint.addr()
    }

    fn weak(&self) -> Weak<Net> {
        self.me.lock().expect("self lock").clone()
    }

    pub fn wake(&self) {
        self.wake.notify_one();
    }

    pub async fn shutdown(&self) {
        for t in self.tasks.lock().expect("tasks lock").drain(..) {
            t.abort();
        }
        self.endpoint.close().await;
        self.core.update_network(|s| {
            s.started = false;
            s.online = false;
        });
    }

    // Outgoing ---------------------------------------------------------------

    async fn connection(&self, id: EndpointId) -> Result<Connection> {
        let cached = self.conns.lock().expect("conns lock").get(&id).cloned();
        if let Some(c) = cached {
            if c.close_reason().is_none() {
                return Ok(c);
            }
        }
        let conn = tokio::time::timeout(CONNECT_TIMEOUT, self.endpoint.connect(id, dm::ALPN))
            .await
            .map_err(|_| Error::Network("timed out connecting".into()))?
            .map_err(net_err)?;
        self.conns.lock().expect("conns lock").insert(id, conn.clone());
        tokio::spawn(Self::serve(self.weak(), conn.clone()));
        Ok(conn)
    }

    /// Sends one request to a device and waits for its answer.
    pub async fn request(&self, device: &str, req: &Request) -> Result<Response> {
        let id = endpoint_id(device)?;
        let result = tokio::time::timeout(REQUEST_TIMEOUT + CONNECT_TIMEOUT, async {
            let conn = self.connection(id).await?;
            let (mut send, mut recv) = conn.open_bi().await.map_err(net_err)?;
            send.write_all(&dm::encode_frame(req)?).await.map_err(net_err)?;
            send.finish().map_err(net_err)?;
            let body = tokio::time::timeout(REQUEST_TIMEOUT, read_frame(&mut recv))
                .await
                .map_err(|_| Error::Network("timed out waiting for an answer".into()))??;
            Ok::<_, Error>(dm::decode_frame_body::<Response>(&body)?)
        })
        .await
        .map_err(|_| Error::Network("timed out".into()))
        .and_then(|r| r);
        if result.is_err() {
            self.conns.lock().expect("conns lock").remove(&id);
        }
        result
    }

    async fn work_loop(net: Weak<Net>) {
        loop {
            let Some(n) = net.upgrade() else { return };
            n.tick();
            let wait = async { tokio::select! { _ = n.wake.notified() => {}, _ = tokio::time::sleep(TICK) => {} } };
            wait.await;
        }
    }

    fn tick(self: &Arc<Self>) {
        // Friends just added: find their devices on the DHT now.
        let lookups = self.core.take_lookups();
        if !lookups.is_empty() && self.dht.is_some() {
            let n = self.clone();
            tokio::spawn(async move {
                for identity in lookups {
                    match n.resolve_record(&identity).await {
                        Ok(Some(record)) => {
                            let _ = n.core.add_contact_devices(&identity, &record.devices);
                        }
                        Ok(None) => tracing::info!(%identity, "no identity record on the DHT yet"),
                        Err(e) => tracing::debug!(error = %e, "couldn't look up a friend"),
                    }
                }
            });
        }
        for (device, relay) in self.core.take_hints() {
            if let (Ok(id), Ok(url)) = (endpoint_id(&device), relay.parse::<iroh::RelayUrl>()) {
                self.hints.add_endpoint_info(EndpointAddr::new(id).with_relay_url(url));
            }
        }
        // Set up encryption for chats that need it.
        match self.core.add_plans() {
            Ok(plans) => {
                for plan in plans {
                    if self.adding.lock().expect("adding lock").insert(plan.chat_id.clone()) {
                        let n = self.clone();
                        tokio::spawn(async move {
                            n.run_add_plan(&plan.chat_id, &plan.devices).await;
                            n.adding.lock().expect("adding lock").remove(&plan.chat_id);
                        });
                    }
                }
            }
            Err(e) => tracing::warn!(error = %e, "couldn't plan chat setup"),
        }
        // Deliver queued requests, in order, per device.
        match self.core.outbox_due(now_ms()) {
            Ok(heads) => {
                for head in heads {
                    if self.sending.lock().expect("sending lock").insert(head.device.clone()) {
                        let n = self.clone();
                        tokio::spawn(async move {
                            n.deliver_to(&head.device).await;
                            n.sending.lock().expect("sending lock").remove(&head.device);
                        });
                    }
                }
            }
            Err(e) => tracing::warn!(error = %e, "couldn't read the outbox"),
        }
    }

    async fn run_add_plan(&self, chat_id: &str, devices: &[String]) {
        let Ok(ids) = self.core.net_identity() else { return };
        let mut kps = Vec::new();
        for device in devices {
            let now = now_ms();
            let due = self.kp_backoff.lock().expect("backoff lock").get(device).is_none_or(|(_, next)| *next <= now);
            if !due {
                continue;
            }
            match self.request(device, &Request::KeyPackage { from: ids.cert.clone() }).await {
                Ok(Response::KeyPackage { key_package }) => {
                    self.kp_backoff.lock().expect("backoff lock").remove(device);
                    if let Ok(bytes) = dm::decode_bytes(&key_package) {
                        kps.push(bytes);
                    }
                }
                other => {
                    tracing::debug!(%device, ?other, "no key package yet");
                    let mut b = self.kp_backoff.lock().expect("backoff lock");
                    let fails = b.get(device).map_or(0, |(f, _)| *f) + 1;
                    let wait = (5_000i64 << fails.min(6)).min(5 * 60 * 1000);
                    b.insert(device.clone(), (fails, now_ms() + wait));
                }
            }
        }
        if !kps.is_empty() {
            if let Err(e) = self.core.apply_key_packages(chat_id, &kps) {
                tracing::warn!(error = %e, "couldn't set up a chat");
            }
        }
    }

    async fn deliver_to(&self, device: &str) {
        loop {
            let row = match self.core.outbox_head(device) {
                Ok(Some(row)) if row.next_try <= now_ms() => row,
                _ => return,
            };
            let req: Request = match serde_json::from_str(&row.request) {
                Ok(r) => r,
                Err(_) => {
                    let _ = self.core.outbox_result(&row, Delivery::Rejected("unreadable".into()));
                    continue;
                }
            };
            let outcome = match self.request(device, &req).await {
                Ok(Response::Ok) | Ok(Response::KeyPackage { .. }) => Delivery::Delivered,
                Ok(Response::Error { message, retry: false }) => Delivery::Rejected(message),
                Ok(Response::Error { .. }) | Err(_) => Delivery::RetryLater,
            };
            let stop = matches!(outcome, Delivery::RetryLater);
            if let Err(e) = self.core.outbox_result(&row, outcome) {
                tracing::warn!(error = %e, "couldn't update the outbox");
                return;
            }
            if stop {
                return;
            }
        }
    }

    // Incoming ---------------------------------------------------------------

    async fn accept_loop(net: Weak<Net>) {
        loop {
            let incoming = {
                let Some(n) = net.upgrade() else { return };
                let ep = n.endpoint.clone();
                drop(n);
                match ep.accept().await {
                    Some(i) => i,
                    None => return,
                }
            };
            let net = net.clone();
            tokio::spawn(async move {
                match incoming.await {
                    Ok(conn) => {
                        if let Some(n) = net.upgrade() {
                            let remote = device_of(&conn.remote_id());
                            n.core.device_seen(&remote);
                            n.conns.lock().expect("conns lock").insert(conn.remote_id(), conn.clone());
                            n.wake();
                        }
                        Self::serve(net, conn).await;
                    }
                    Err(e) => tracing::debug!(error = %e, "incoming connection failed"),
                }
            });
        }
    }

    /// Answers requests on a connection, whichever side opened it: both
    /// sides send on a shared connection.
    async fn serve(net: Weak<Net>, conn: Connection) {
        let remote = device_of(&conn.remote_id());
        while let Ok((mut send, mut recv)) = conn.accept_bi().await {
            let Some(n) = net.upgrade() else { return };
            let remote = remote.clone();
            tokio::spawn(async move {
                let response = match read_frame(&mut recv).await.and_then(|b| Ok(dm::decode_frame_body::<Request>(&b)?)) {
                    Ok(req) => {
                        let core = n.core.clone();
                        tokio::task::spawn_blocking(move || core.handle_request(&remote, req))
                            .await
                            .unwrap_or(Response::Error { message: "internal error".into(), retry: true })
                    }
                    Err(e) => Response::Error { message: e.to_string(), retry: false },
                };
                if let Ok(frame) = dm::encode_frame(&response) {
                    let _ = send.write_all(&frame).await;
                    let _ = send.finish();
                }
            });
        }
    }

    /// Tells friends' devices this one is online, on start and every few
    /// minutes, so their outboxes send to it straight away.
    async fn hello_loop(net: Weak<Net>) {
        loop {
            let Some(n) = net.upgrade() else { return };
            if let (Ok(devices), Ok(ids)) = (n.core.contact_devices(), n.core.net_identity()) {
                let ping = Request::Ping { from: ids.cert };
                let pings = devices.into_iter().map(|d| {
                    let n = n.clone();
                    let ping = ping.clone();
                    tokio::spawn(async move {
                        if n.request(&d, &ping).await.is_ok() {
                            n.core.device_seen(&d);
                            n.wake();
                        }
                    })
                });
                for p in pings.collect::<Vec<_>>() {
                    let _ = p.await;
                }
            }
            drop(n);
            tokio::time::sleep(HELLO_EVERY).await;
        }
    }

    // Status and records -----------------------------------------------------

    async fn status_loop(net: Weak<Net>) {
        loop {
            let Some(n) = net.upgrade() else { return };
            let online = tokio::time::timeout(Duration::from_secs(15), n.endpoint.online()).await.is_ok();
            let addr = n.endpoint.addr();
            let relay_url = addr.relay_urls().next().map(|u| u.to_string());
            let relay = addr.relay_urls().next().map(|u| u.host_str().unwrap_or_default().trim_end_matches('.').to_string());
            let direct = addr.ip_addrs().next().is_some();
            n.core.set_relay_url(relay_url);
            n.core.update_network(|s| {
                s.online = online || direct;
                s.relay = relay;
            });
            drop(n);
            tokio::time::sleep(Duration::from_secs(30)).await;
        }
    }

    /// Publishes this identity's record and refreshes friends' records.
    async fn record_loop(net: Weak<Net>) {
        let mut last_resolve: Option<std::time::Instant> = None;
        loop {
            let Some(n) = net.upgrade() else { return };
            match n.publish_record().await {
                Ok(()) => n.core.update_network(|s| s.published = true),
                Err(e) => tracing::debug!(error = %e, "couldn't publish identity record"),
            }
            if last_resolve.is_none_or(|t| t.elapsed() >= RESOLVE_EVERY) {
                last_resolve = Some(std::time::Instant::now());
                for identity in n.core.contact_identities().unwrap_or_default() {
                    match n.resolve_record(&identity).await {
                        Ok(Some(record)) => {
                            let _ = n.core.add_contact_devices(&identity, &record.devices);
                        }
                        Ok(None) => {}
                        Err(e) => tracing::debug!(error = %e, "couldn't look up a friend's record"),
                    }
                }
            }
            drop(n);
            tokio::time::sleep(REPUBLISH_EVERY.min(RESOLVE_EVERY)).await;
        }
    }

    async fn publish_record(&self) -> Result<()> {
        let dht = self.dht.as_ref().ok_or_else(|| Error::Network("DHT is off".into()))?;
        let ids = self.core.net_identity()?;
        let key = SecretKey::from_bytes(&ids.identity_secret);
        let txt = self.core.identity_record()?.to_txt()?;
        let packet = SignedPacket::from_txt_strings(&key, RECORD_NAME, &txt, RECORD_TTL).map_err(net_err)?;
        let item = MutableItem::new_signed_unchecked(
            *packet.public_key().as_bytes(),
            packet.signature().to_bytes(),
            packet.encoded_packet(),
            packet.timestamp().as_micros() as i64,
            None,
        );
        dht.put_mutable(item, None).await.map_err(net_err)?;
        Ok(())
    }

    /// Looks up a friend's identity record on the DHT.
    pub async fn resolve_record(&self, identity: &str) -> Result<Option<IdentityRecord>> {
        let dht = self.dht.as_ref().ok_or_else(|| Error::Network("DHT is off".into()))?;
        let id = IdentityId::decode(identity).ok_or_else(|| Error::Network("bad identity".into()))?;
        let Some(item) = dht.get_mutable_most_recent(&id.0, None).await.map_err(net_err)? else {
            return Ok(None);
        };
        let packet = SignedPacket::from_parts_unchecked(
            item.key(),
            item.signature(),
            Timestamp::from_micros(item.seq() as u64),
            item.value(),
        )
        .map_err(net_err)?;
        Ok(IdentityRecord::from_txt(&packet.txt_records(RECORD_NAME)).ok())
    }
}
