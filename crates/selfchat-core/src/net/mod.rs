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
use selfchat_proto::dm::{self, Request, Response, ShownStatus};
use selfchat_proto::envelope::Envelope;
use selfchat_proto::node::{self, NodeRequest, NodeResponse};
use selfchat_proto::pairing::PairingLink;
use selfchat_proto::identity::IdentityId;
use selfchat_proto::record::{IdentityRecord, RECORD_NAME};
use tokio::sync::Notify;
use tokio::task::JoinHandle;

mod call;
mod community;
mod community_files;
mod friend_code;
mod add_device;
mod backups;
mod restore;
mod setup;
mod gifs;
mod versions;
pub mod listen;
pub mod help;
pub use help::{HelpSession, HelpStatus};
pub use gifs::GifRoute;
pub use add_device::{DeviceCodeBoard, DeviceCodeListener, DeviceCodeState};
pub use restore::{fetch_backup, FetchedBackup};

use crate::messaging::Delivery;
use crate::{now_ms, ChatPath, Core, Error, Result};

pub(crate) const CONNECT_TIMEOUT: Duration = Duration::from_secs(30);
/// Connections open at once, in all.
const MAX_CONNECTIONS: usize = 256;
/// Connections open at once from one device you know (yours, or a friend's
/// or someone's in your chats), and from any other.
const MAX_CONNECTIONS_KNOWN: usize = 8;
const MAX_CONNECTIONS_UNKNOWN: usize = 2;
/// Connections open at once from devices you don't know, all together, so
/// strangers can't take the room your friends need.
const MAX_CONNECTIONS_STRANGERS: usize = 64;
/// Requests one connection may have going at once.
const STREAMS_KNOWN: usize = 32;
const STREAMS_UNKNOWN: usize = 4;
/// How long a connection or request may take to arrive, and how long a
/// connection may sit with nothing asked.
const INCOMING_TIMEOUT: Duration = Duration::from_secs(30);
const IDLE_TIMEOUT: Duration = Duration::from_secs(10 * 60);
/// How long a new connection through a relay counts as still connecting:
/// hole punching usually finds the direct way within a few seconds.
const SETTLING: Duration = Duration::from_secs(20);
/// A device you don't know, sitting with nothing asked, is let go sooner.
const IDLE_TIMEOUT_UNKNOWN: Duration = Duration::from_secs(30);
/// How often messages held for groups that never arrived are dropped.
const HELD_SWEEP_EVERY: Duration = Duration::from_secs(60 * 60);
/// How often files to fetch or upload, and backups due, are looked for
/// when nothing woke the loops.
const IDLE_LOOK: Duration = Duration::from_secs(20);
/// How often to check for friends' new devices to greet.
const HELLO_LOOK: Duration = Duration::from_secs(15);
/// When a friend has a mailbox server, don't wait long for their device.
const QUICK_CONNECT_TIMEOUT: Duration = Duration::from_secs(4);
/// Where a device was reached up to this long ago is still worth trying
/// first after a restart.
const KNOWN_ADDR_MAX_AGE_MS: i64 = 30 * 24 * 60 * 60 * 1000;
/// After a device fails, go straight to its node for this long.
const UNREACHABLE_FOR_MS: i64 = 30 * 1000;
pub(crate) const REQUEST_TIMEOUT: Duration = Duration::from_secs(20);
const TICK: Duration = Duration::from_secs(3);
/// How often your other devices are told when your messages were delivered
/// and read, at most.
const SHARE_RECEIPTS_EVERY: Duration = Duration::from_secs(3);
/// How often to check that the relays your mailbox servers run still answer.
const OWN_RELAY_CHECK: Duration = Duration::from_secs(60);
const RECORD_TTL: u32 = 60 * 60;
const REPUBLISH_EVERY: Duration = Duration::from_secs(30 * 60);
const RESOLVE_EVERY: Duration = Duration::from_secs(15 * 60);
/// How often to tell friends' devices this one is here, with its status.
const HELLO_EVERY: Duration = Duration::from_secs(2 * 60);
/// How long friends trust a presence before treating us as offline.
const PRESENCE_TTL_SECS: u32 = 6 * 60;
/// How often to collect mail from your mailbox servers.
/// A friend whose device answered but who hasn't sent a status shows as
/// Checking for at most this long.
const CHECKING_FOR_AT_MOST: Duration = Duration::from_secs(15);
/// Files fetched at once.
const BLOB_PARALLEL: usize = 4;
/// After failing to fetch a file from any device, wait this long.
const BLOB_RETRY_MS: i64 = 60 * 1000;
const MAIL_EVERY: Duration = Duration::from_secs(20);
/// How often to refresh the key packages left on your nodes.
const RESTOCK_EVERY_MS: i64 = 6 * 60 * 60 * 1000;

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
    /// Link codes shared in memory instead of the DHT (tests).
    pub link_board: Option<DeviceCodeBoard>,
    /// How long a call rings before giving up (shorter in tests).
    pub ring_for: Duration,
    /// A call connection that has sent nothing for this long is lost.
    pub silent_for: Duration,
    /// How long to try getting a lost call connection back.
    pub reconnect_for: Duration,
}

/// No audio from the other side for this long: the connection is lost.
const CALL_SILENT_FOR: Duration = Duration::from_secs(8);
/// How long a call tries to get a lost connection back before giving up.
const CALL_RECONNECT_FOR: Duration = Duration::from_secs(20);

impl Default for NetConfig {
    /// The real app: relays, DHT and mDNS.
    fn default() -> Self {
        Self {
            relays: true,
            dht: true,
            mdns: true,
            static_lookup: None,
            localhost_only: false,
            link_board: None,
            ring_for: Duration::from_secs(dm::RING_SECS),
            silent_for: CALL_SILENT_FOR,
            reconnect_for: CALL_RECONNECT_FOR,
        }
    }
}

impl NetConfig {
    /// No relays, DHT or mDNS: only addresses in `lookup`. For tests.
    pub fn local(lookup: MemoryLookup) -> Self {
        Self {
            relays: false,
            dht: false,
            mdns: false,
            static_lookup: Some(lookup),
            localhost_only: true,
            link_board: None,
            ring_for: Duration::from_secs(dm::RING_SECS),
            silent_for: CALL_SILENT_FOR,
            reconnect_for: CALL_RECONNECT_FOR,
        }
    }
}

pub struct Net {
    core: Arc<Core>,
    endpoint: Endpoint,
    wake: Notify,
    /// Woken with `wake`: files to fetch or upload, and backups, are looked
    /// for then (and now and then anyway), not every few seconds.
    files_wake: Notify,
    uploads_wake: Notify,
    pub(crate) backups_wake: Notify,
    hello_wake: Notify,
    conns: Mutex<HashMap<EndpointId, Connection>>,
    /// When each of `conns` opened: a new one starts through a relay and
    /// usually finds a direct way within seconds (see `chat_path`).
    opened: Mutex<HashMap<EndpointId, std::time::Instant>>,
    /// Connections to mailbox servers (a different ALPN).
    node_conns: Mutex<HashMap<EndpointId, Connection>>,
    /// Connections to community servers, signed in: a slot per server, so
    /// connecting to one that's offline never holds up the others.
    community_conns: Mutex<HashMap<EndpointId, Arc<tokio::sync::Mutex<Option<Connection>>>>>,
    /// Community servers with a live subscription running.
    community_subs: Mutex<HashSet<String>>,
    /// The name and name colour each community server last took from us.
    community_profiles: Mutex<HashMap<String, (String, Option<String>)>>,
    /// The device removals each community server was last told, as a
    /// fingerprint, since signing in there.
    community_removals: Mutex<HashMap<String, String>>,
    /// What each community server said it can do when we signed in
    /// ([`selfchat_proto::community::ServerInfo::features`]).
    community_features: Mutex<HashMap<String, Vec<String>>>,
    /// The newest release of each server program, and when we looked.
    latest_releases: versions::Latest,
    /// A number per read of each community, so a read that answers after a
    /// newer one doesn't put back an older name or member list.
    community_reads: Mutex<HashMap<String, u64>>,
    /// Communities last read as offline because their server didn't answer,
    /// and the servers being asked again for them.
    community_unanswered: Mutex<HashSet<String>>,
    community_rechecks: Mutex<HashSet<String>>,
    /// When your other devices were last asked where a server is.
    community_asked: Mutex<HashMap<String, std::time::Instant>>,
    /// Wakes the community loop: your name may have changed.
    community_wake: Arc<Notify>,
    /// Channel messages on their way to their server, by nonce.
    community_sending: Mutex<HashSet<String>>,
    /// Held while a channel's waiting messages are sent, by channel.
    community_flushes: Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>,
    /// The game each community was last told you're playing, by server and
    /// community, and the ones being told now.
    community_games: Mutex<community::Told>,
    /// Files in community messages, fetched for this run only.
    community_files: community_files::CommunityFiles,
    /// When each of your nodes last got fresh key packages.
    restocked: Mutex<HashMap<String, i64>>,
    /// Devices that just failed to connect, until when.
    unreachable: Mutex<HashMap<String, i64>>,
    /// The presence and game last sent to friends.
    sent_presence: Mutex<Option<(ShownStatus, Option<crate::GameActivity>)>>,
    /// Held while sending your status, so an older status (an answer to a
    /// friend's hello) can't arrive after a newer one.
    presence_sending: tokio::sync::Mutex<()>,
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
    link_board: Option<DeviceCodeBoard>,
    /// A lock per device being dialled, so concurrent requests share a dial.
    dialing: Mutex<HashMap<EndpointId, Arc<tokio::sync::Mutex<()>>>>,
    /// Devices this device has answered with its status this run.
    answered: Mutex<HashSet<String>>,
    /// Files being fetched, and when to try a file again after failing.
    blobs: Mutex<(HashSet<String>, HashMap<String, i64>)>,
    /// Your friend code, and the task keeping it published.
    friend_code: Mutex<Option<(crate::FriendCode, JoinHandle<()>)>>,
    /// Setting up a server with a pasted command: how it's going.
    setup: Mutex<setup::SetupProgress>,
    /// The call on this device, if any.
    call: Mutex<Option<call::CallSlot>>,
    /// Your microphone and sound switches from the last call, so the next
    /// call starts the same way: muted stays muted after you leave.
    call_switches: Mutex<call::Switches>,
    /// The microphone and speakers calls use.
    audio: call::CallAudio,
    /// Where video from the call goes (the window that shows it).
    video_sink: call::VideoSink,
    /// The video codecs this device can decode, as the window found them.
    video_decodes: Mutex<Vec<selfchat_proto::call::VideoCodec>>,
    /// How long a call rings before giving up.
    ring_for: Duration,
    /// When a call connection counts as lost, and how long to get it back.
    silent_for: Duration,
    reconnect_for: Duration,
    /// The microphone test running outside a call, if any.
    mic_test: Mutex<Option<crate::audio::MicTest>>,
    /// When messages held for unknown groups were last dropped.
    held_swept: Mutex<Option<std::time::Instant>>,
    /// When your other devices were last told about receipts.
    receipts_shared: Mutex<Option<std::time::Instant>>,
    /// When each person last started calls to you, to limit ringing.
    rings: Mutex<HashMap<String, Vec<i64>>>,
    /// Relays your own mailbox servers run, already added to this device's.
    own_relays: Mutex<HashSet<String>>,
    /// When the own relays were last checked, and whether the shared public
    /// relays are set aside because one of them answers.
    own_relay_check: Mutex<Option<std::time::Instant>>,
    public_relays_off: std::sync::atomic::AtomicBool,
}

/// What to do with the shared public relays after checking your own.
#[derive(Debug, PartialEq, Eq)]
enum RelayStep {
    SetPublicAside,
    BringPublicBack,
    Stay,
}

/// `answers`: one of your mailbox servers' relays answered just now.
/// `off`: the public relays are set aside already.
fn relay_step(answers: bool, off: bool) -> RelayStep {
    match (answers, off) {
        (true, false) => RelayStep::SetPublicAside,
        (false, true) => RelayStep::BringPublicBack,
        _ => RelayStep::Stay,
    }
}

fn net_err<E: std::fmt::Display>(e: E) -> Error {
    Error::Network(format!("Couldn't connect: {e}"))
}

/// A device id (base64url) as an iroh endpoint id.
pub fn endpoint_id(device: &str) -> Result<EndpointId> {
    let id = IdentityId::decode(device).ok_or_else(|| Error::Network("That device ID isn't valid.".into()))?;
    EndpointId::from_bytes(&id.0).map_err(net_err)
}

/// Tailscale gives each device an address in 100.64.0.0/10 (or
/// fd7a:115c:a1e0::/48). Devices on one tailnet reach each other directly,
/// wherever they are.
fn is_tailscale(ip: &std::net::IpAddr) -> bool {
    match ip {
        std::net::IpAddr::V4(v4) => {
            let o = v4.octets();
            o[0] == 100 && (o[1] & 0xc0) == 64
        }
        std::net::IpAddr::V6(v6) => v6.segments()[..3] == [0xfd7a, 0x115c, 0xa1e0],
    }
}

fn device_of(id: &EndpointId) -> String {
    IdentityId(*id.as_bytes()).encode()
}

async fn read_frame(recv: &mut iroh::endpoint::RecvStream) -> Result<Vec<u8>> {
    let buf = recv.read_to_end(dm::MAX_FRAME + 4).await.map_err(net_err)?;
    if buf.len() < 4 {
        return Err(Error::Network("A message arrived incomplete.".into()));
    }
    let len = dm::frame_len(buf[..4].try_into().expect("4 bytes"))?;
    if buf.len() != 4 + len {
        return Err(Error::Network("A message arrived incomplete.".into()));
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
            .alpns(vec![dm::ALPN.to_vec(), selfchat_proto::setup::ALPN.to_vec(), selfchat_proto::call::ALPN.to_vec()])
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
            files_wake: Notify::new(),
            uploads_wake: Notify::new(),
            backups_wake: Notify::new(),
            hello_wake: Notify::new(),
            conns: Mutex::new(HashMap::new()),
            opened: Mutex::new(HashMap::new()),
            node_conns: Mutex::new(HashMap::new()),
            community_conns: Mutex::new(HashMap::new()),
            community_subs: Mutex::new(HashSet::new()),
            community_profiles: Mutex::new(HashMap::new()),
            community_removals: Mutex::new(HashMap::new()),
            community_features: Mutex::new(HashMap::new()),
            latest_releases: Default::default(),
            community_reads: Mutex::new(HashMap::new()),
            community_unanswered: Mutex::default(),
            community_rechecks: Mutex::default(),
            community_asked: Mutex::default(),
            community_wake: Arc::new(Notify::new()),
            community_sending: Mutex::new(HashSet::new()),
            community_flushes: Mutex::new(HashMap::new()),
            community_games: Mutex::default(),
            community_files: community_files::CommunityFiles::new(core.files_dir().with_file_name("community-files")),
            restocked: Mutex::new(HashMap::new()),
            unreachable: Mutex::new(HashMap::new()),
            sent_presence: Mutex::new(None),
            presence_sending: tokio::sync::Mutex::new(()),
            sending: Mutex::new(HashSet::new()),
            adding: Mutex::new(HashSet::new()),
            kp_backoff: Mutex::new(HashMap::new()),
            dht,
            tasks: Mutex::new(Vec::new()),
            me: Mutex::new(Weak::new()),
            hints,
            link_board: cfg.link_board.clone(),
            dialing: Mutex::new(HashMap::new()),
            answered: Mutex::new(HashSet::new()),
            blobs: Mutex::new((HashSet::new(), HashMap::new())),
            friend_code: Mutex::new(None),
            setup: Mutex::new(setup::SetupProgress::default()),
            call: Mutex::new(None),
            call_switches: Mutex::new(call::Switches::default()),
            audio: call::CallAudio::default(),
            video_sink: call::VideoSink::default(),
            video_decodes: Mutex::new(Vec::new()),
            ring_for: cfg.ring_for,
            silent_for: cfg.silent_for,
            reconnect_for: cfg.reconnect_for,
            mic_test: Mutex::new(None),
            held_swept: Mutex::new(None),
            receipts_shared: Mutex::new(None),
            rings: Mutex::new(HashMap::new()),
            own_relays: Mutex::new(HashSet::new()),
            own_relay_check: Mutex::new(None),
            public_relays_off: std::sync::atomic::AtomicBool::new(false),
        });
        *net.me.lock().expect("self lock") = Arc::downgrade(&net);
        let weak = Arc::downgrade(&net);
        core.set_wake_hook(move || {
            if let Some(n) = weak.upgrade() {
                n.wake();
            }
        });
        core.update_network(|s| s.started = true);

        for (id, relay) in core.mailbox_addresses().unwrap_or_default() {
            net.add_hint(&id, relay.as_deref());
        }
        // Friends' devices where they were last reached: connect at once,
        // without waiting ~30 s for a lookup (or 4 s, then using a mailbox).
        net.learn_known_addrs();
        if let Err(e) = core.announce_mailboxes_once() {
            tracing::debug!(error = %e, "couldn't tell your other devices about your mailboxes");
        }
        let mut tasks = vec![
            tokio::spawn(Self::mail_loop(Arc::downgrade(&net))),
            tokio::spawn(Self::mailbox_loop(Arc::downgrade(&net))),
            tokio::spawn(Self::hello_loop(Arc::downgrade(&net))),
            tokio::spawn(Self::accept_loop(Arc::downgrade(&net))),
            tokio::spawn(Self::work_loop(Arc::downgrade(&net))),
            tokio::spawn(Self::status_loop(Arc::downgrade(&net))),
            tokio::spawn(Self::blob_loop(Arc::downgrade(&net))),
            tokio::spawn(Self::upload_loop(Arc::downgrade(&net))),
            tokio::spawn(Self::backup_loop(Arc::downgrade(&net))),
        ];
        if net.dht.is_some() {
            tasks.push(tokio::spawn(Self::record_loop(Arc::downgrade(&net))));
        }
        *net.tasks.lock().expect("tasks lock") = tasks;
        net.start_community_sync();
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
        self.files_wake.notify_one();
        self.uploads_wake.notify_one();
        self.backups_wake.notify_one();
        self.hello_wake.notify_one();
        self.community_wake.notify_one();
    }

    /// Remembers an address this app already knows, such as its own
    /// built-in mailbox, so connecting doesn't wait on a lookup.
    pub fn learn_addr(&self, addr: EndpointAddr) {
        self.hints.set_endpoint_info(addr);
    }

    /// Publishes this identity's record now, after its devices or nodes
    /// change.
    pub async fn republish(&self) {
        if self.dht.is_some() {
            if let Err(e) = self.publish_record().await {
                tracing::debug!(error = %e, "couldn't republish identity record");
            }
        }
    }

    /// How messages reach the others in a chat right now: directly, or
    /// through a relay, from the connections open to their devices. `None`
    /// when none is open (they connect again when there's something to send).
    pub fn chat_path(&self, chat_id: &str) -> Result<Option<ChatPath>> {
        let devices = self.core.typing_targets(chat_id)?;
        let conns = self.conns.lock().expect("conns lock");
        let opened = self.opened.lock().expect("opened lock");
        let mut found: Option<ChatPath> = None;
        for d in devices {
            let Ok(id) = endpoint_id(&d) else { continue };
            let Some(conn) = conns.get(&id).filter(|c| c.close_reason().is_none()) else { continue };
            let paths = conn.paths();
            let Some(path) = paths.iter().find(|p| p.is_selected()) else { continue };
            let direct = path.is_ip();
            let young = opened.get(&id).is_some_and(|t| t.elapsed() < SETTLING);
            let here = ChatPath { direct, settling: !direct && young, rtt_ms: u32::try_from(path.rtt().as_millis()).ok() };
            found = Some(match found {
                // Direct only if every open connection is.
                Some(f) => ChatPath {
                    direct: f.direct && here.direct,
                    settling: f.settling || here.settling,
                    rtt_ms: f.rtt_ms.max(here.rtt_ms),
                },
                None => here,
            });
        }
        Ok(found)
    }

    pub async fn shutdown(&self) {
        self.hang_up();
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

    async fn connection(&self, id: EndpointId, connect_timeout: Duration) -> Result<Connection> {
        let live = |n: &Self| {
            n.conns.lock().expect("conns lock").get(&id).filter(|c| c.close_reason().is_none()).cloned()
        };
        if let Some(c) = live(self) {
            return Ok(c);
        }
        // One dial per device at a time: requests that arrive together (a
        // status update and a key package request for a new friend) share
        // it, instead of racing two connections and losing one.
        let gate = self.dialing.lock().expect("dialing lock").entry(id).or_default().clone();
        let _turn = gate.lock().await;
        if let Some(c) = live(self) {
            return Ok(c);
        }
        let conn = tokio::time::timeout(connect_timeout, self.endpoint.connect(id, dm::ALPN))
            .await
            .map_err(|_| Error::Network("Couldn't connect: it took too long.".into()))?
            .map_err(net_err)?;
        self.conns.lock().expect("conns lock").insert(id, conn.clone());
        self.opened.lock().expect("opened lock").insert(id, std::time::Instant::now());
        // Connections this device opened: to devices it knows.
        tokio::spawn(Self::serve(self.weak(), conn.clone(), STREAMS_KNOWN, IDLE_TIMEOUT));
        Ok(conn)
    }

    /// Sends one request to a device and waits for its answer.
    pub async fn request(&self, device: &str, req: &Request) -> Result<Response> {
        self.request_within(device, req, CONNECT_TIMEOUT).await
    }

    /// Like [`Net::request`], but quick to give up on a device whose owner
    /// has a mailbox server to fall back on, or that just failed.
    async fn request_or_fallback(&self, device: &str, req: &Request) -> Result<Response> {
        let has_node = !self.core.nodes_for_device(device).unwrap_or_default().is_empty();
        if has_node {
            let until = self.unreachable.lock().expect("unreachable lock").get(device).copied();
            if until.is_some_and(|t| t > now_ms()) {
                return Err(Error::Network("Couldn't connect: that device was unreachable a moment ago.".into()));
            }
        }
        let timeout = if has_node { QUICK_CONNECT_TIMEOUT } else { CONNECT_TIMEOUT };
        let result = self.request_within(device, req, timeout).await;
        if result.is_err() && has_node {
            self.unreachable.lock().expect("unreachable lock").insert(device.to_owned(), now_ms() + UNREACHABLE_FOR_MS);
        }
        result
    }

    async fn request_within(&self, device: &str, req: &Request, connect_timeout: Duration) -> Result<Response> {
        let id = endpoint_id(device)?;
        let result = tokio::time::timeout(REQUEST_TIMEOUT + connect_timeout, async {
            let conn = self.connection(id, connect_timeout).await?;
            let (mut send, mut recv) = conn.open_bi().await.map_err(net_err)?;
            send.write_all(&dm::encode_frame(req)?).await.map_err(net_err)?;
            send.finish().map_err(net_err)?;
            let body = tokio::time::timeout(REQUEST_TIMEOUT, read_frame(&mut recv))
                .await
                .map_err(|_| Error::Network("The other device took too long to answer.".into()))??;
            Ok::<_, Error>(dm::decode_frame_body::<Response>(&body)?)
        })
        .await
        .map_err(|_| Error::Network("That took too long. Try again.".into()))
        .and_then(|r| r);
        if result.is_err() {
            self.conns.lock().expect("conns lock").remove(&id);
        } else {
            let conn = self.conns.lock().expect("conns lock").get(&id).cloned();
            if let Some(conn) = conn {
                self.remember_addr(device, &conn);
            }
        }
        result
    }

    /// Adds the relays your mailbox servers run (they say "relay" among
    /// what they can do) to this device's, next to iroh's public ones. This
    /// device then connects through whichever answers fastest, and friends
    /// reach you through it too.
    fn use_mailbox_relays(self: &Arc<Self>) {
        let urls: Vec<iroh::RelayUrl> = self
            .core
            .mailboxes()
            .unwrap_or_default()
            .into_iter()
            .flat_map(|m| m.features)
            .filter_map(|f| f.strip_prefix("relay=").and_then(|u| u.parse().ok()))
            .filter(|u: &iroh::RelayUrl| u.scheme() == "https")
            .filter(|u| !self.own_relays.lock().expect("relays lock").contains(&u.to_string()))
            .collect();
        for url in urls {
            self.own_relays.lock().expect("relays lock").insert(url.to_string());
            let n = self.clone();
            tokio::spawn(async move {
                tracing::info!(relay = %url, "using a relay your mailbox server runs");
                n.endpoint.insert_relay(url.clone(), std::sync::Arc::new(url.into())).await;
            });
        }
    }

    /// Uses only the relays your mailbox servers run while one of them
    /// answers, and the shared public relays again when none does. The
    /// public ones are shared by every app on them and limit each
    /// connection (#159). Friends are unaffected: a device always dials the
    /// other device's own relay, whichever that is.
    fn prefer_own_relays(self: &Arc<Self>) {
        {
            let mut last = self.own_relay_check.lock().expect("relay check lock");
            if last.is_some_and(|t| t.elapsed() < OWN_RELAY_CHECK) {
                return;
            }
            *last = Some(std::time::Instant::now());
        }
        let own: Vec<String> = self.own_relays.lock().expect("relays lock").iter().cloned().collect();
        let n = self.clone();
        tokio::spawn(async move {
            let mut answers = false;
            if !own.is_empty() {
                let _ = rustls::crypto::ring::default_provider().install_default();
                if let Ok(http) = reqwest::Client::builder().timeout(Duration::from_secs(5)).build() {
                    for url in &own {
                        let ping = format!("{}/ping", url.trim_end_matches('/'));
                        if http.get(&ping).send().await.is_ok_and(|r| r.status().is_success()) {
                            answers = true;
                            break;
                        }
                    }
                }
            }
            let off = n.public_relays_off.load(std::sync::atomic::Ordering::SeqCst);
            match relay_step(answers, off) {
                RelayStep::SetPublicAside => {
                    for url in iroh::endpoint::default_relay_mode().relay_map().urls::<Vec<iroh::RelayUrl>>() {
                        n.endpoint.remove_relay(&url).await;
                    }
                    n.public_relays_off.store(true, std::sync::atomic::Ordering::SeqCst);
                    tracing::info!("your mailbox server's relay answers: using it instead of the public relays");
                }
                RelayStep::BringPublicBack => {
                    for url in iroh::endpoint::default_relay_mode().relay_map().urls::<Vec<iroh::RelayUrl>>() {
                        n.endpoint.insert_relay(url.clone(), std::sync::Arc::new(url.into())).await;
                    }
                    n.public_relays_off.store(false, std::sync::atomic::Ordering::SeqCst);
                    tracing::info!("your mailbox server's relay isn't answering: using the public relays again");
                }
                RelayStep::Stay => {}
            }
        });
    }

    /// Saves where a device was just reached: its relay and the direct
    /// addresses the connection used, so after a restart the app connects
    /// at once instead of waiting for a lookup.
    /// Mailbox servers too, so your own server on the same network is
    /// reached directly at once.
    fn remember_addr(&self, device: &str, conn: &Connection) {
        let mut relay = None;
        let mut ips: Vec<String> = Vec::new();
        for p in conn.paths().iter() {
            match p.remote_addr() {
                iroh::TransportAddr::Relay(url) => relay = Some(url.to_string()),
                iroh::TransportAddr::Ip(a) => {
                    let a = a.to_string();
                    if !ips.contains(&a) {
                        ips.push(a);
                    }
                }
                _ => {}
            }
        }
        ips.sort();
        if relay.is_none() && ips.is_empty() {
            return;
        }
        if let Err(e) = self.core.remember_device_addr(device, relay.as_deref(), &ips) {
            tracing::debug!(error = %e, "couldn't save where a device was");
        }
    }

    /// Hands the network where devices were last reached, so the first
    /// connection after starting doesn't wait for a lookup. Lookups still
    /// run, for devices that have moved.
    fn learn_known_addrs(&self) {
        let Ok(known) = self.core.known_device_addrs(KNOWN_ADDR_MAX_AGE_MS) else { return };
        for (device, relay, ips) in known {
            self.learn_reached_at(&device, relay.as_deref(), &ips);
        }
    }

    fn learn_reached_at(&self, device: &str, relay: Option<&str>, ips: &[String]) {
        let Ok(id) = endpoint_id(device) else { return };
        let mut addr = EndpointAddr::new(id);
        if let Some(url) = relay.and_then(|r| r.parse::<iroh::RelayUrl>().ok()) {
            addr = addr.with_relay_url(url);
        }
        for ip in ips.iter().filter_map(|a| a.parse::<std::net::SocketAddr>().ok()) {
            addr = addr.with_ip_addr(ip);
        }
        self.hints.add_endpoint_info(addr);
    }

    /// The device may have moved to another network (Wi-Fi to mobile data)
    /// or just woken up. Android doesn't let the network layer see that for
    /// itself, so the app says so; harmless when nothing changed.
    pub async fn network_changed(&self) {
        self.endpoint.network_change().await;
        self.wake();
        self.community_wake.notify_one();
    }

    fn add_hint(&self, id: &str, relay: Option<&str>) {
        if let (Ok(id), Some(Ok(url))) = (endpoint_id(id), relay.map(|r| r.parse::<iroh::RelayUrl>())) {
            self.hints.add_endpoint_info(EndpointAddr::new(id).with_relay_url(url));
        }
    }

    /// Sends one request to a mailbox server and waits for its answer.
    pub async fn node_call(&self, node_id: &str, req: &NodeRequest) -> Result<NodeResponse> {
        let id = endpoint_id(node_id)?;
        let result = tokio::time::timeout(REQUEST_TIMEOUT + CONNECT_TIMEOUT, async {
            let cached = self.node_conns.lock().expect("node conns lock").get(&id).cloned();
            let conn = match cached.filter(|c| c.close_reason().is_none()) {
                Some(c) => c,
                None => {
                    let c = tokio::time::timeout(CONNECT_TIMEOUT, self.endpoint.connect(id, node::ALPN))
                        .await
                        .map_err(|_| Error::Network("Couldn't reach your mailbox: it took too long.".into()))?
                        .map_err(net_err)?;
                    self.node_conns.lock().expect("node conns lock").insert(id, c.clone());
                    c
                }
            };
            let (mut send, mut recv) = conn.open_bi().await.map_err(net_err)?;
            send.write_all(&dm::encode_frame(req)?).await.map_err(net_err)?;
            send.finish().map_err(net_err)?;
            let body = tokio::time::timeout(REQUEST_TIMEOUT, read_frame(&mut recv))
                .await
                .map_err(|_| Error::Network("Your mailbox took too long to answer.".into()))??;
            Ok::<_, Error>(dm::decode_frame_body::<NodeResponse>(&body)?)
        })
        .await
        .map_err(|_| Error::Network("That took too long. Try again.".into()))
        .and_then(|r| r);
        if result.is_err() {
            self.node_conns.lock().expect("node conns lock").remove(&id);
        } else {
            let conn = self.node_conns.lock().expect("node conns lock").get(&id).cloned();
            if let Some(conn) = conn {
                self.remember_addr(node_id, &conn);
            }
        }
        result
    }

    /// Pairs with a mailbox server from its pairing link.
    pub async fn pair_mailbox_server(&self, link: &str) -> Result<()> {
        let link = PairingLink::decode(link).map_err(|_| Error::Protocol("That isn't a pairing link from selfchat-server.".into()))?;
        let node_id = link
            .node
            .clone()
            .ok_or_else(|| Error::Protocol("This pairing link is from an older selfchat-server. Update it and try again.".into()))?;
        // A server with open sign-up wants a puzzle solved first.
        let me = self.core.net_identity()?.cert.identity;
        let (code, server) = (link.code.clone(), node_id.clone());
        let code = tokio::task::spawn_blocking(move || crate::open_sign_up::code_for(&code, &me, &server))
            .await
            .map_err(|_| Error::Network("Couldn't prepare to join that mailbox server. Try again.".into()))?;
        self.pair_with(&node_id, link.relay.as_deref(), &code).await
    }

    /// Joins selfchat's own mailbox server.
    pub async fn join_selfchat_mailbox(&self) -> Result<()> {
        let link = crate::selfchat_mailbox()
            .ok_or_else(|| Error::Protocol("selfchat's mailbox server isn't running yet. Update selfchat and try again.".into()))?;
        self.pair_mailbox_server(&link).await
    }

    /// Before selfchat's mailbox server is removed: collects what's waiting
    /// there, then has it delete the rest of your messages now rather than
    /// when they expire. Best effort; offline, they expire by themselves.
    pub async fn leave_selfchat_mailbox(&self, id: &str) {
        self.collect_from(id).await;
        let Ok(command) = self.core.release_my_inbox(id) else { return };
        match self.node_call(id, &NodeRequest::Owner { command }).await {
            Ok(NodeResponse::Ok) => {}
            other => tracing::debug!(?other, "couldn't clear the mailbox being removed"),
        }
    }

    /// Pairs with a node given its id, relay hint and pairing code; then
    /// adds it to your mailboxes, stocks it and republishes your record.
    pub(crate) async fn pair_with(&self, node_id: &str, relay: Option<&str>, code: &str) -> Result<()> {
        self.add_hint(node_id, relay);
        let cert = self.core.net_identity()?.cert;
        match self.node_call(node_id, &NodeRequest::Pair { code: code.to_owned(), cert }).await? {
            NodeResponse::Paired { .. } => {}
            NodeResponse::Error { message, .. } => return Err(Error::Protocol(message)),
            _ => return Err(Error::Protocol("Your mailbox gave an unexpected answer.".into())),
        }
        self.core.add_mailbox(node_id, relay)?;
        // What it can do, now rather than at the next hourly check: its page
        // lists it, and a phone needs it to listen there.
        self.learn_features(node_id).await;
        self.restock(node_id).await;
        if self.dht.is_some() {
            if let Err(e) = self.publish_record().await {
                tracing::debug!(error = %e, "couldn't republish identity record");
            }
        }
        self.wake();
        Ok(())
    }

    /// Asks a mailbox what it can do and keeps the answer.
    async fn learn_features(&self, id: &str) {
        if let Ok(NodeResponse::Info { features, .. }) = self.node_call(id, &NodeRequest::Info).await {
            let _ = self.core.set_mailbox_features(id, &features);
        }
    }

    /// Sends owner commands waiting for your mailboxes (or only `only`).
    pub(crate) async fn send_commands(&self, only: Option<&str>) {
        for (seq, node, command) in self.core.signed_commands().unwrap_or_default() {
            if only.is_some_and(|o| o != node) {
                continue;
            }
            match self.node_call(&node, &NodeRequest::Owner { command }).await {
                Ok(NodeResponse::Ok) | Ok(NodeResponse::Error { retry: false, .. }) => {
                    let _ = self.core.command_done(seq);
                }
                other => tracing::debug!(%node, ?other, "a mailbox didn't take a command yet"),
            }
        }
    }

    /// Leaves fresh key packages on a node, so friends can start chats
    /// while this device is offline.
    async fn restock(&self, node_id: &str) {
        let Ok(cert) = self.core.net_identity().map(|i| i.cert) else { return };
        let Ok(key_packages) = self.core.fresh_key_packages(node::KEY_PACKAGE_STOCK) else { return };
        match self.node_call(node_id, &NodeRequest::PutKeyPackages { cert, key_packages }).await {
            Ok(NodeResponse::Ok) => {
                self.restocked.lock().expect("restock lock").insert(node_id.to_owned(), now_ms());
            }
            other => tracing::debug!(?other, "couldn't stock key packages"),
        }
    }

    /// One full round of collecting mail, for a phone woken without a
    /// screen: your mailbox servers, then the inboxes you hold at others,
    /// then the owner commands waiting (such as where to wake this device).
    pub async fn collect_once(&self) {
        let nodes = self.core.mailbox_addresses().unwrap_or_default();
        let me = self.weak();
        let collecting: Vec<_> = nodes
            .into_iter()
            .filter_map(|(node_id, _)| {
                let n = me.upgrade()?;
                Some(tokio::spawn(async move { n.collect_from(&node_id).await }))
            })
            .collect();
        for c in collecting {
            let _ = c.await;
        }
        for (mailbox, key) in self.core.inboxes_to_collect().unwrap_or_default() {
            self.collect_inbox(&mailbox, &key).await;
        }
        self.send_commands(None).await;
    }

    /// Collects mail from your mailbox servers every few seconds.
    async fn mail_loop(net: Weak<Net>) {
        loop {
            let Some(n) = net.upgrade() else { return };
            // All at once: a server that's slow to answer doesn't hold up
            // the others (your home server on the same network).
            let collecting: Vec<_> = n
                .core
                .mailbox_addresses()
                .unwrap_or_default()
                .into_iter()
                .map(|(node_id, _)| {
                    let n = n.clone();
                    tokio::spawn(async move { n.collect_from(&node_id).await })
                })
                .collect();
            for c in collecting {
                let _ = c.await;
            }
            drop(n);
            tokio::time::sleep(MAIL_EVERY).await;
        }
    }

    /// Mailboxes: collects from every inbox you have (your own mailboxes and
    /// friends' you accepted), sends owner commands to your mailboxes,
    /// republishes your record when it changes, and keeps offers to friends
    /// up to date.
    async fn mailbox_loop(net: Weak<Net>) {
        let mut last_sync: Option<std::time::Instant> = None;
        let mut last_info: Option<std::time::Instant> = None;
        let mut last_unknown: Option<std::time::Instant> = None;
        loop {
            let Some(n) = net.upgrade() else { return };
            // What each of your mailbox servers can do (a relay of its own,
            // GIF search): on start, then hourly.
            if last_info.is_none_or(|t| t.elapsed() >= Duration::from_secs(60 * 60)) {
                last_info = Some(std::time::Instant::now());
                last_unknown = last_info;
                for (id, _) in n.core.mailbox_addresses().unwrap_or_default() {
                    n.learn_features(&id).await;
                }
            } else if last_unknown.is_none_or(|t| t.elapsed() >= Duration::from_secs(60)) {
                // Ones added since (on another of your devices, say), or
                // that didn't answer: every minute until they do.
                last_unknown = Some(std::time::Instant::now());
                for m in n.core.mailboxes().unwrap_or_default() {
                    if m.features.is_empty() && !m.builtin {
                        n.learn_features(&m.id).await;
                    }
                }
            }
            if n.core.take_republish() {
                n.republish().await;
            }
            // After replacing your recovery words: your mailboxes move you to
            // the new key before they take anything signed with it.
            if let Some((change, mailboxes)) = n.core.key_change_to_send() {
                for m in mailboxes {
                    match n.node_call(&m, &NodeRequest::KeyChange { change: change.clone() }).await {
                        Ok(NodeResponse::Ok) => n.core.key_change_sent(&m),
                        other => tracing::debug!(mailbox = %m, ?other, "a mailbox didn't take the key change yet"),
                    }
                }
            }
            n.send_commands(None).await;
            // Friends of friends: fresh vouches for friends who need one.
            n.core.send_vouches();
            for id in n.core.take_mailbox_checks() {
                n.check_mailbox(&id).await;
            }
            for (mailbox, key) in n.core.inboxes_to_collect().unwrap_or_default() {
                n.collect_inbox(&mailbox, &key).await;
            }
            if n.core.take_resync_offers() || last_sync.is_none_or(|t| t.elapsed() >= Duration::from_secs(60 * 60)) {
                last_sync = Some(std::time::Instant::now());
                if let Err(e) = n.core.sync_mailbox_offers() {
                    tracing::debug!(error = %e, "couldn't update mailbox offers");
                }
            }
            drop(n);
            tokio::time::sleep(MAIL_EVERY).await;
        }
    }

    /// A mailbox another device of yours added: check it accepts this device
    /// (it does once any of your devices paired with it), learn its name,
    /// and leave key packages on it.
    async fn check_mailbox(&self, id: &str) {
        let Ok(cert) = self.core.net_identity().map(|i| i.cert) else { return };
        match self.node_call(id, &NodeRequest::Status { cert }).await {
            Ok(NodeResponse::Status { status }) => {
                self.core.mailbox_seen(id);
                let _ = self.core.mailbox_reported_name(id, status.name.as_deref());
                self.restock(id).await;
            }
            other => tracing::warn!(%id, ?other, "a mailbox from another of your devices didn't answer this one yet"),
        }
    }

    /// What each of your mailboxes holds, and for whom (owner-only).
    pub async fn held_for(&self) -> Vec<crate::HeldFor> {
        let Ok(cert) = self.core.net_identity().map(|i| i.cert) else { return vec![] };
        let mut out: Vec<crate::HeldFor> = Vec::new();
        for (node, _) in self.core.mailbox_addresses().unwrap_or_default() {
            let Ok(NodeResponse::MailboxStatus { status }) = self.node_call(&node, &NodeRequest::MailboxStatus { cert: cert.clone() }).await else {
                continue;
            };
            let held = status.inboxes.into_iter().map(|i| (i.rule.inbox, i.messages as u32, i.bytes)).collect();
            for h in self.core.name_held(&node, held).unwrap_or_default() {
                match out.iter_mut().find(|o| o.identity == h.identity) {
                    Some(o) => {
                        o.messages += h.messages;
                        o.bytes += h.bytes;
                    }
                    None => out.push(h),
                }
            }
        }
        out
    }

    /// Collects one inbox's mail from a mailbox and acks it.
    async fn collect_inbox(&self, mailbox: &str, key: &str) {
        let items = match self.node_call(mailbox, &NodeRequest::FetchInbox { key: key.to_owned(), limit: 200 }).await {
            Ok(NodeResponse::Mail { items }) => items,
            other => {
                tracing::debug!(?other, "couldn't fetch an inbox");
                return;
            }
        };
        if items.is_empty() {
            return;
        }
        let mut ids = Vec::new();
        for item in items {
            ids.push(item.id.clone());
            let Some(bytes) = item.envelope.payload().and_then(|p| self.core.open_deposit(&p).ok()) else { continue };
            let core = self.core.clone();
            let _ = tokio::task::spawn_blocking(move || core.handle_mail(&bytes)).await;
        }
        // New messages may carry files to fetch.
        self.files_wake.notify_one();
        let _ = self.node_call(mailbox, &NodeRequest::AckInbox { key: key.to_owned(), ids }).await;
    }

    async fn collect_from(&self, node_id: &str) {
        let Ok(cert) = self.core.net_identity().map(|i| i.cert) else { return };
        let items = match self.node_call(node_id, &NodeRequest::Fetch { cert: cert.clone(), limit: 200 }).await {
            Ok(NodeResponse::Mail { items }) => items,
            other => {
                tracing::debug!(?other, "couldn't fetch from mailbox server");
                return;
            }
        };
        self.core.mailbox_seen(node_id);
        if !items.is_empty() {
            let mut ids = Vec::new();
            for item in items {
                ids.push(item.id.clone());
                let Some(bytes) = item.envelope.payload() else { continue };
                let core = self.core.clone();
                let _ = tokio::task::spawn_blocking(move || core.handle_mail(&bytes)).await;
            }
            self.files_wake.notify_one();
            let _ = self.node_call(node_id, &NodeRequest::Ack { cert, ids }).await;
        }
        let due = self
            .restocked
            .lock()
            .expect("restock lock")
            .get(node_id)
            .is_none_or(|t| now_ms() - t > RESTOCK_EVERY_MS);
        if due {
            self.restock(node_id).await;
        }
    }

    /// Leaves a request for a device that's off: in its person's inboxes, in
    /// the order their record lists them (their own mailboxes, then
    /// friends'), padded to a fixed size; one that takes it is enough. Then,
    /// for mailboxes from before inboxes, by identity on their mailbox
    /// servers. True if any took it.
    async fn deposit(&self, device: &str, req: &Request) -> bool {
        self.deposit_with(device, req, false).await
    }

    /// Whether anything can hold mail for `device`: its person's inboxes or
    /// mailbox servers. Only then can a call wake it.
    pub(crate) fn can_leave_mail_for(&self, device: &str) -> bool {
        !self.core.inboxes_for_device(device).unwrap_or_default().is_empty()
            || !self.core.nodes_for_device(device).unwrap_or_default().is_empty()
    }

    /// [`Net::deposit`]; `ring`: it's a call, so the mailbox wakes the
    /// device to ring rather than just to collect.
    pub(crate) async fn deposit_with(&self, device: &str, req: &Request, ring: bool) -> bool {
        // Signed by this device, so the person's app knows who sent it.
        let Ok(json) = self.core.mail_for(device, req) else { return false };
        let inboxes = self.core.inboxes_for_device(device).unwrap_or_default();
        let sealed = if inboxes.is_empty() { None } else { self.core.seal_for_device(device, &json).ok() };
        for (inbox, mailbox) in sealed.as_ref().map(|_| inboxes).unwrap_or_default() {
            let Ok(envelope) = Envelope::for_inbox(&inbox, sealed.as_deref().unwrap_or_default(), now_ms()) else { continue };
            match self.node_call(&mailbox, &NodeRequest::Deposit { envelope, ring }).await {
                Ok(NodeResponse::Ok) => return true,
                // Full, not held there, or unreachable: try the next one.
                other => tracing::debug!(%mailbox, ?other, "a mailbox didn't take mail"),
            }
        }
        let nodes = self.core.nodes_for_device(device).unwrap_or_default();
        let Some(identity) = self.core.identity_of_device(device).ok().flatten().and_then(|i| IdentityId::decode(&i)) else {
            return false;
        };
        let Ok(envelope) = Envelope::new(&identity, &json, now_ms()) else { return false };
        let mut stored = false;
        for node_id in nodes {
            if let Ok(NodeResponse::Ok) = self.node_call(&node_id, &NodeRequest::Deposit { envelope: envelope.clone(), ring }).await {
                stored = true;
            }
        }
        stored
    }

    async fn work_loop(net: Weak<Net>) {
        loop {
            let Some(n) = net.upgrade() else { return };
            n.tick();
            let wait = async { tokio::select! { _ = n.wake.notified() => {}, _ = tokio::time::sleep(TICK) => {} } };
            wait.await;
        }
    }

    fn presence_request(&self, status: ShownStatus) -> Option<Request> {
        let ShownStatus { state, phone } = status;
        let from = self.core.net_identity().ok()?.cert;
        let game = self.core.game_for_friends().filter(|_| state != dm::PresenceState::Offline);
        Some(Request::Presence { from, presence: dm::Presence { state, ttl: PRESENCE_TTL_SECS, game, phone } })
    }

    /// Sends a presence to every friend's devices, in parallel.
    async fn broadcast_presence(self: &Arc<Self>, presence: ShownStatus) {
        let _one_at_a_time = self.presence_sending.lock().await;
        // Your status as it is now, in case it changed while this waited;
        // going offline (the app quitting) is sent as it is.
        let presence = if presence == ShownStatus::OFFLINE { presence } else { self.core.my_status() };
        let friends = self.core.contact_identities().unwrap_or_default();
        let Some(req) = self.presence_request(presence) else {
            self.core.mark_checked(friends);
            return;
        };
        let sends: Vec<_> = self
            .core
            .contact_devices()
            .unwrap_or_default()
            .into_iter()
            .map(|d| {
                let n = self.clone();
                let req = req.clone();
                tokio::spawn(async move {
                    let ok = n.request_within(&d, &req, QUICK_CONNECT_TIMEOUT).await.is_ok();
                    if ok {
                        n.core.device_seen(&d);
                        n.wake();
                    }
                    (d, ok)
                })
            })
            .collect();
        let mut answered = HashSet::new();
        for t in sends {
            if let Ok((d, true)) = t.await {
                if let Ok(Some(identity)) = self.core.identity_of_device(&d) {
                    answered.insert(identity);
                }
            }
        }
        // Friends whose devices didn't answer are offline. Those that did
        // send their own status back within moments; if one doesn't (an
        // older app), stop showing Checking after a while anyway.
        let (up, down): (Vec<String>, Vec<String>) = friends.into_iter().partition(|f| answered.contains(f));
        self.core.mark_checked(down);
        if !up.is_empty() {
            let core = self.core.clone();
            tokio::spawn(async move {
                tokio::time::sleep(CHECKING_FOR_AT_MOST).await;
                core.mark_checked(up);
            });
        }
    }

    /// Sends this device's status to one device that just sent theirs, once
    /// per run, so a friend who restarted sees you without waiting for the
    /// next round.
    fn answer_presence(self: &Arc<Self>, device: &str) {
        // Your status only to devices that may see it, as your privacy
        // settings say. Anyone else gets a ping without it (they reached
        // you already, so it says nothing new), so messages waiting for
        // you still come straight away. People you blocked get nothing.
        let sees_status = self.core.contact_devices().unwrap_or_default().iter().any(|d| d == device);
        if !sees_status && self.core.device_blocked(device) {
            return;
        }
        {
            let mut answered = self.answered.lock().expect("answered lock");
            // Kept small: it's only to answer once per run.
            if answered.len() > 4096 {
                answered.clear();
            }
            if !answered.insert(device.to_owned()) {
                return;
            }
        }
        let n = self.clone();
        let device = device.to_owned();
        tokio::spawn(async move {
            if sees_status {
                // Your status at the moment it's sent, in turn with any
                // broadcast, so it can't overtake a newer one.
                let _one_at_a_time = n.presence_sending.lock().await;
                let Some(req) = n.presence_request(n.core.my_status()) else { return };
                let _ = n.request_within(&device, &req, QUICK_CONNECT_TIMEOUT).await;
            } else {
                let Ok(ids) = n.core.net_identity() else { return };
                let _ = n.request_within(&device, &Request::Ping { from: ids.cert }, QUICK_CONNECT_TIMEOUT).await;
            }
        });
    }

    // Files --------------------------------------------------------------------

    /// Fetches files that messages carry, a couple at a time.
    async fn blob_loop(net: Weak<Net>) {
        loop {
            let Some(n) = net.upgrade() else { return };
            let wants = n.core.blob_wants().unwrap_or_default();
            n.core.set_files_left(wants.len());
            let now = now_ms();
            for want in wants {
                let start = {
                    let mut b = n.blobs.lock().expect("blobs lock");
                    let (running, retry) = &mut *b;
                    let ok = running.len() < BLOB_PARALLEL
                        && !running.contains(&want.id)
                        && retry.get(&want.id).is_none_or(|t| *t <= now);
                    if ok {
                        running.insert(want.id.clone());
                    }
                    ok
                };
                if start {
                    let weak = Arc::downgrade(&n);
                    tokio::spawn(async move {
                        let Some(n) = weak.upgrade() else { return };
                        n.core.set_fetching(&want.id, true, &want.chat_id);
                        let ok = n.fetch_blob(&want).await;
                        n.core.set_fetching(&want.id, false, &want.chat_id);
                        let mut b = n.blobs.lock().expect("blobs lock");
                        b.0.remove(&want.id);
                        if !ok {
                            b.1.insert(want.id.clone(), now_ms() + BLOB_RETRY_MS);
                        }
                    });
                }
            }
            // Busy: look again soon. Otherwise when something changes (a
            // message, a download asked for), or now and then.
            let busy = !n.blobs.lock().expect("blobs lock").0.is_empty();
            let wait = if busy { Duration::from_secs(3) } else { IDLE_LOOK };
            let woken = async { tokio::select! { _ = n.files_wake.notified() => {}, _ = tokio::time::sleep(wait) => {} } };
            woken.await;
        }
    }

    /// Fetches a file into `files/<id>.part`, carrying on from whatever
    /// already arrived: from devices that may have it, then the sender's
    /// mailbox servers. True once it's complete and matches its id.
    async fn fetch_blob(&self, want: &crate::BlobWant) -> bool {
        let Ok(ids) = self.core.net_identity() else { return false };
        // Padded, or the size it had if it was sent before padding: the
        // first answer says which.
        let mut total = if self.core.part_len(&want.id) > 0 && self.core.is_legacy(&want.id) { want.legacy_size } else { want.sealed_size };
        let take = |t: u64, total: &mut u64| {
            if t == *total {
                return true;
            }
            if t == want.legacy_size && self.core.part_len(&want.id) == 0 {
                *total = t;
                self.core.mark_legacy(&want.id);
                return true;
            }
            false
        };
        for device in &want.sources {
            let mut ok = true;
            while self.core.part_len(&want.id) < total {
                let offset = self.core.part_len(&want.id);
                let req = Request::Blob { from: ids.cert.clone(), id: want.id.clone(), offset };
                let part = match self.request_within(device, &req, QUICK_CONNECT_TIMEOUT).await {
                    Ok(Response::Blob { data, total: t }) if take(t, &mut total) => dm::decode_bytes(&data).ok(),
                    _ => None,
                };
                match part {
                    Some(bytes) if !bytes.is_empty() && self.core.append_part(&want.id, offset, &bytes).is_ok() => {
                        self.core.emit_progress(&want.chat_id);
                    }
                    _ => {
                        ok = false;
                        break;
                    }
                }
            }
            if ok {
                return self.finish(want);
            }
        }
        for node in &want.nodes {
            let mut ok = true;
            while self.core.part_len(&want.id) < total {
                let offset = self.core.part_len(&want.id);
                let part = match self.node_call(node, &NodeRequest::GetBlob { id: want.id.clone(), offset }).await {
                    Ok(NodeResponse::Part { data, total: t, .. }) if take(t, &mut total) => dm::decode_bytes(&data).ok(),
                    _ => None,
                };
                match part {
                    Some(bytes) if !bytes.is_empty() && self.core.append_part(&want.id, offset, &bytes).is_ok() => {
                        self.core.emit_progress(&want.chat_id);
                    }
                    _ => {
                        ok = false;
                        break;
                    }
                }
            }
            if ok {
                return self.finish(want);
            }
        }
        false
    }

    fn finish(&self, want: &crate::BlobWant) -> bool {
        match self.core.finish_part(&want.id, &want.chat_id) {
            Ok(true) => true,
            Ok(false) => {
                tracing::warn!(id = %want.id, "a file didn't match its id; fetching it again");
                false
            }
            Err(e) => {
                tracing::warn!(error = %e, "couldn't store a file");
                false
            }
        }
    }

    /// Copies files you sent to your mailbox servers, so friends can fetch
    /// them while your devices are off.
    async fn upload_loop(net: Weak<Net>) {
        loop {
            let Some(n) = net.upgrade() else { return };
            let Ok(ids) = n.core.net_identity() else { return };
            for node in n.core.mailboxes().unwrap_or_default() {
                for (id, total) in n.core.uploads_due(&node.id).unwrap_or_default() {
                    if n.upload_blob(&node.id, &ids.cert, &id, total).await {
                        let _ = n.core.mark_uploaded(&id, &node.id);
                    } else {
                        break; // Node unreachable or full: try again later.
                    }
                }
            }
            let woken = async { tokio::select! { _ = n.uploads_wake.notified() => {}, _ = tokio::time::sleep(IDLE_LOOK) => {} } };
            woken.await;
        }
    }

    async fn upload_blob(&self, node: &str, cert: &selfchat_proto::identity::DeviceCert, id: &str, total: u64) -> bool {
        use std::io::{Read, Seek, SeekFrom};
        let Ok(mut f) = std::fs::File::open(self.core.blob_file(id)) else { return false };
        let mut offset = 0u64;
        while offset < total {
            let mut buf = vec![0u8; node::PART_BYTES.min((total - offset) as usize)];
            if f.seek(SeekFrom::Start(offset)).is_err() || f.read_exact(&mut buf).is_err() {
                return false;
            }
            let req = NodeRequest::PutBlob { cert: cert.clone(), id: id.to_owned(), offset, data: dm::encode_bytes(&buf), total };
            match self.node_call(node, &req).await {
                Ok(NodeResponse::Ok) => offset += buf.len() as u64,
                _ => return false,
            }
        }
        true
    }

    /// Tells friends in a chat that you're typing, or stopped. Uses the
    /// open connection if there is one, or makes one quickly; a device that
    /// just failed to answer is skipped for a while. Never queued.
    pub fn send_typing(&self, chat_id: &str, typing: bool) {
        let Ok(ids) = self.core.net_identity() else { return };
        let req = Request::Typing { from: ids.cert, chat: chat_id.to_owned(), typing };
        let devices = self.core.typing_targets(chat_id).unwrap_or_default();
        let weak = self.weak();
        let now = now_ms();
        for d in devices {
            let skip = self.unreachable.lock().expect("unreachable lock").get(&d).is_some_and(|t| *t > now);
            if skip {
                continue;
            }
            let weak = weak.clone();
            let req = req.clone();
            tokio::spawn(async move {
                let Some(n) = weak.upgrade() else { return };
                if n.request_within(&d, &req, QUICK_CONNECT_TIMEOUT).await.is_err() {
                    n.unreachable.lock().expect("unreachable lock").insert(d, now_ms() + UNREACHABLE_FOR_MS);
                }
            });
        }
    }

    /// Tells friends your status now (e.g. Away, before the computer sleeps).
    pub async fn announce_presence(self: &Arc<Self>) {
        let now = {
            let mut sent = self.sent_presence.lock().expect("presence lock");
            let now = self.core.my_status();
            *sent = Some((now, self.core.game_for_friends()));
            now
        };
        let _ = tokio::time::timeout(Duration::from_secs(2), self.broadcast_presence(now)).await;
    }

    /// Tells friends this device is going offline. Call when the app quits.
    pub async fn announce_offline(self: &Arc<Self>) {
        let _ = tokio::time::timeout(Duration::from_secs(2), self.broadcast_presence(ShownStatus::OFFLINE)).await;
    }

    fn tick(self: &Arc<Self>) {
        // Messages nobody got in time show as not sent, with a way to resend.
        self.core.expire_unsent();
        self.use_mailbox_relays();
        self.prefer_own_relays();
        // Messages held for groups that never arrived: on start, then hourly.
        {
            let mut last = self.held_swept.lock().expect("held lock");
            if last.is_none_or(|t| t.elapsed() >= HELD_SWEEP_EVERY) {
                *last = Some(std::time::Instant::now());
                if let Err(e) = self.core.expire_held() {
                    tracing::debug!(error = %e, "couldn't drop old held messages");
                }
                // Maps of times that only matter until they pass.
                let now = now_ms();
                self.unreachable.lock().expect("unreachable lock").retain(|_, until| *until > now);
                self.kp_backoff.lock().expect("backoff lock").retain(|_, (_, next)| *next > now);
                self.restocked.lock().expect("restocked lock").retain(|_, at| now - *at < RESTOCK_EVERY_MS * 4);
                self.blobs.lock().expect("blobs lock").1.retain(|_, until| *until > now);
                self.conns.lock().expect("conns lock").retain(|_, c| c.close_reason().is_none());
            }
        }
        // Tell friends when your status or game changes. Read under the same lock
        // the first hello takes, so a change can't slip between the two.
        let (now, changed) = {
            let mut sent = self.sent_presence.lock().expect("presence lock");
            let now = self.core.my_status();
            let shown = Some((now, self.core.game_for_friends()));
            let changed = sent.is_some() && *sent != shown;
            if changed {
                *sent = shown;
            }
            (now, changed)
        };
        if changed {
            let n = self.clone();
            tokio::spawn(async move { n.broadcast_presence(now).await });
        }
        // Your communities see your status and game too.
        self.share_status();
        self.share_games();
        // Friends just added: find their devices on the DHT now.
        let lookups = self.core.take_lookups();
        if !lookups.is_empty() && self.dht.is_some() {
            let n = self.clone();
            tokio::spawn(async move {
                for identity in lookups {
                    match n.resolve_record(&identity).await {
                        Ok(Some(record)) if record.moved.is_some() => {
                            // They replaced their recovery words while you were away.
                            let _ = n.core.note_moved_record(&identity, record.moved.as_deref().unwrap_or_default());
                        }
                        Ok(Some(record)) => {
                            let _ = n.core.add_contact_devices(&identity, &record.devices);
                            let _ = n.core.set_contact_nodes(&identity, &record.nodes);
                            let _ = n.core.set_contact_mailboxes(&identity, &record.mailboxes);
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
        // Tell your other devices when your messages were delivered and read.
        {
            let mut last = self.receipts_shared.lock().expect("receipts lock");
            if last.is_none_or(|t| t.elapsed() >= SHARE_RECEIPTS_EVERY) {
                *last = Some(std::time::Instant::now());
                if let Err(e) = self.core.share_receipts() {
                    tracing::debug!(error = %e, "couldn't tell your other devices about receipts");
                }
            }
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
            // A proof of work takes a moment: made off the async threads.
            let core = self.core.clone();
            let d = device.clone();
            let first = tokio::task::spawn_blocking(move || core.first_contact_for_device(&d)).await.ok().flatten();
            match self.request_or_fallback(device, &Request::KeyPackage { from: ids.cert.clone(), first }).await {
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
                    let wait = (2_500i64 << fails.min(7)).min(5 * 60 * 1000);
                    b.insert(device.clone(), (fails, now_ms() + wait));
                }
            }
        }
        // Devices that didn't answer: take key packages their owners left on
        // their mailbox servers, so the chat starts while they're offline.
        let mut asked = HashSet::new();
        for device in devices {
            let answered = self.kp_backoff.lock().expect("backoff lock").get(device).is_none();
            let Some(identity) = self.core.identity_of_device(device).ok().flatten() else { continue };
            if answered || !asked.insert(identity.clone()) {
                continue;
            }
            for node_id in self.core.nodes_for_device(device).unwrap_or_default() {
                if let Ok(NodeResponse::KeyPackages { key_packages }) =
                    self.node_call(&node_id, &NodeRequest::ClaimKeyPackages { identity: identity.clone() }).await
                {
                    kps.extend(key_packages.iter().filter_map(|k| dm::decode_bytes(k).ok()));
                    break;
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
            let mut outcome = match self.request_or_fallback(device, &req).await {
                Ok(Response::Ok) | Ok(Response::KeyPackage { .. }) | Ok(Response::Blob { .. }) => Delivery::Delivered,
                Ok(Response::Error { message, retry: false }) => Delivery::Rejected(message),
                Ok(Response::Error { .. }) | Err(_) => Delivery::RetryLater,
            };
            // Can't reach the device: leave it on their mailbox server.
            if matches!(outcome, Delivery::RetryLater)
                && matches!(req, Request::Welcome { .. } | Request::Mls { .. } | Request::Own { .. })
                && self.deposit(device, &req).await
            {
                outcome = Delivery::Stored;
            }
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
        let slots = Arc::new(tokio::sync::Semaphore::new(MAX_CONNECTIONS));
        let strangers = Arc::new(tokio::sync::Semaphore::new(MAX_CONNECTIONS_STRANGERS));
        let peers: Arc<std::sync::Mutex<HashMap<String, usize>>> = Arc::default();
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
            // Full: refuse rather than queue.
            let Ok(slot) = slots.clone().try_acquire_owned() else {
                incoming.refuse();
                continue;
            };
            let net = net.clone();
            let peers = peers.clone();
            let strangers = strangers.clone();
            tokio::spawn(async move {
                let _slot = slot;
                let conn = match tokio::time::timeout(INCOMING_TIMEOUT, incoming).await {
                    Ok(Ok(conn)) => conn,
                    Ok(Err(e)) => {
                        tracing::debug!(error = %e, "incoming connection failed");
                        return;
                    }
                    Err(_) => return,
                };
                let remote = device_of(&conn.remote_id());
                // Devices you know get more room than anyone else. Every
                // connection counts, whatever it's for.
                let known = net.upgrade().is_some_and(|n| n.core.identity_of_device(&remote).ok().flatten().is_some());
                let _stranger = if known {
                    None
                } else {
                    match strangers.clone().try_acquire_owned() {
                        Ok(p) => Some(p),
                        Err(_) => {
                            conn.close(0u32.into(), b"busy");
                            return;
                        }
                    }
                };
                let most = if known { MAX_CONNECTIONS_KNOWN } else { MAX_CONNECTIONS_UNKNOWN };
                {
                    let mut p = peers.lock().expect("peers lock");
                    let count = p.entry(remote.clone()).or_default();
                    if *count >= most {
                        conn.close(0u32.into(), b"too many connections");
                        return;
                    }
                    *count += 1;
                }
                if conn.alpn() == selfchat_proto::setup::ALPN {
                    // A server being set up, checking in with its token.
                    if let Some(n) = net.upgrade() {
                        n.serve_setup(conn).await;
                    }
                } else if conn.alpn() == selfchat_proto::call::ALPN {
                    // A friend's device answering your call.
                    if let Some(n) = net.upgrade() {
                        n.serve_call(conn).await;
                    }
                } else {
                    if known {
                        if let Some(n) = net.upgrade() {
                            n.core.device_seen(&remote);
                            n.unreachable.lock().expect("unreachable lock").remove(&remote);
                            n.conns.lock().expect("conns lock").insert(conn.remote_id(), conn.clone());
                            n.opened.lock().expect("opened lock").insert(conn.remote_id(), std::time::Instant::now());
                            n.wake();
                        }
                    }
                    let (streams, idle) = if known { (STREAMS_KNOWN, IDLE_TIMEOUT) } else { (STREAMS_UNKNOWN, IDLE_TIMEOUT_UNKNOWN) };
                    Self::serve(net, conn, streams, idle).await;
                }
                let mut p = peers.lock().expect("peers lock");
                if let Some(count) = p.get_mut(&remote) {
                    *count -= 1;
                    if *count == 0 {
                        p.remove(&remote);
                    }
                }
            });
        }
    }

    /// Answers requests on a connection, whichever side opened it: both
    /// sides send on a shared connection.
    /// Answers a connection's requests, at most `streams` at a time, until
    /// it has asked nothing for `idle`.
    async fn serve(net: Weak<Net>, conn: Connection, streams: usize, idle: Duration) {
        let remote = device_of(&conn.remote_id());
        let streams = Arc::new(tokio::sync::Semaphore::new(streams));
        while let Ok(Ok((mut send, mut recv))) = tokio::time::timeout(idle, conn.accept_bi()).await {
            // A request waits here while this connection has too many going.
            let Ok(permit) = streams.clone().acquire_owned().await else { return };
            let Some(n) = net.upgrade() else { return };
            let remote = remote.clone();
            tokio::spawn(async move {
                let _permit = permit;
                let request = match tokio::time::timeout(INCOMING_TIMEOUT, read_frame(&mut recv)).await {
                    Ok(r) => r,
                    Err(_) => Err(Error::Network("The request took too long.".into())),
                };
                let response = match request.and_then(|b| Ok(dm::decode_frame_body::<Request>(&b)?)) {
                    // Ringing needs the network layer, so it stays here.
                    Ok(Request::Ring { from, chat, call }) => n.handle_ring(&remote, &from, &chat, &call),
                    Ok(Request::CallEnd { from, call, reason }) => n.handle_call_end(&remote, &from, &call, reason),
                    Ok(req) => {
                        if matches!(req, Request::Presence { .. }) {
                            n.answer_presence(&remote);
                        }
                        let core = n.core.clone();
                        let response = tokio::task::spawn_blocking(move || core.handle_request(&remote, req))
                            .await
                            .unwrap_or(Response::Error { message: "internal error".into(), retry: true });
                        // A message may have brought files to fetch.
                        n.files_wake.notify_one();
                        response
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
        let mut known: HashSet<String> = HashSet::new();
        let mut last = std::time::Instant::now() - HELLO_EVERY;
        loop {
            let Some(n) = net.upgrade() else { return };
            // Everyone every couple of minutes, and a new friend (or a new
            // device of theirs) straight away, so they see you online.
            let devices: HashSet<String> = n.core.contact_devices().unwrap_or_default().into_iter().collect();
            let new_device = devices.iter().any(|d| !known.contains(d));
            if new_device || last.elapsed() >= HELLO_EVERY {
                // Read and noted together, so a status changed meanwhile is
                // either sent here or seen as a change by the next tick.
                let presence = {
                    let mut sent = n.sent_presence.lock().expect("presence lock");
                    let now = n.core.my_status();
                    *sent = Some((now, n.core.game_for_friends()));
                    now
                };
                n.broadcast_presence(presence).await;
                known = devices;
                last = std::time::Instant::now();
            }
            // A new friend is greeted when something changes (they approved
            // you, a device of theirs appeared), or at the next look.
            let woken = async { tokio::select! { _ = n.hello_wake.notified() => {}, _ = tokio::time::sleep(HELLO_LOOK) => {} } };
            woken.await;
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
            let tailscale = addr.ip_addrs().any(|a| is_tailscale(&a.ip()));
            // A fingerprint of the addresses (ports left out, as they move
            // on their own), so the app can tell the network changed.
            let mut ips: Vec<String> = addr.ip_addrs().map(|a| a.ip().to_string()).collect();
            ips.sort();
            ips.dedup();
            let network_id = if ips.is_empty() {
                String::new()
            } else {
                hex::encode(&blake3::hash(ips.join(",").as_bytes()).as_bytes()[..8])
            };
            // What iroh learned about this network: whether UDP gets out,
            // whether the router hides it behind changing addresses, and
            // how far the home relay is.
            let report = iroh::Watcher::get(&mut n.endpoint.net_report());
            let own_relay = relay_url.as_ref().is_some_and(|u| n.own_relays.lock().expect("relays lock").contains(u));
            n.core.set_relay_url(relay_url.clone());
            n.core.update_network(|s| {
                s.online = online || direct;
                s.relay = relay;
                s.tailscale = tailscale;
                if !network_id.is_empty() {
                    s.network_id = network_id;
                }
                s.own_relay = own_relay;
                if let Some(r) = &report {
                    s.udp = Some(r.udp_v4 || r.udp_v6);
                    s.strict_nat = r.mapping_varies_by_dest_ipv4.or(r.mapping_varies_by_dest_ipv6);
                    s.captive_portal = r.captive_portal.unwrap_or(false);
                    s.relay_ms = relay_url.as_ref().and_then(|u| {
                        r.relay_latency.iter().filter(|(_, url, _)| url.to_string() == *u).map(|(_, _, d)| d.as_millis() as u32).min()
                    });
                }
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
            // Your own record first: mailboxes another device added while
            // this one was off, so this device never publishes without them.
            if last_resolve.is_none_or(|t| t.elapsed() >= RESOLVE_EVERY) {
                if let Some(me) = n.core.net_identity().ok().map(|i| i.cert.identity.to_string()) {
                    match n.resolve_record(&me).await {
                        Ok(Some(record)) => {
                            let _ = n.core.adopt_record_devices(&record.devices);
                            let _ = n.core.adopt_record_mailboxes(&record.nodes);
                        }
                        Ok(None) => {}
                        Err(e) => tracing::debug!(error = %e, "couldn't look up your own record"),
                    }
                }
            }
            match n.publish_record().await {
                Ok(()) => n.core.update_network(|s| s.published = true),
                Err(e) => tracing::debug!(error = %e, "couldn't publish identity record"),
            }
            // After replacing your recovery words, the old key's record says
            // where you moved, for friends who were away.
            if let Some((secret, txt)) = n.core.moved_record() {
                if let Err(e) = n.publish_txt(&secret, &txt).await {
                    tracing::debug!(error = %e, "couldn't publish where you moved");
                }
            }
            if last_resolve.is_none_or(|t| t.elapsed() >= RESOLVE_EVERY) {
                last_resolve = Some(std::time::Instant::now());
                for identity in n.core.contact_identities().unwrap_or_default() {
                    match n.resolve_record(&identity).await {
                        Ok(Some(record)) => {
                            let _ = n.core.add_contact_devices(&identity, &record.devices);
                            let _ = n.core.set_contact_nodes(&identity, &record.nodes);
                            let _ = n.core.set_contact_mailboxes(&identity, &record.mailboxes);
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
        let ids = self.core.net_identity()?;
        let txt = self.core.identity_record()?.to_txt()?;
        self.publish_txt(&ids.identity_secret, &txt).await
    }

    /// Publishes TXT strings as the record of the identity `secret` opens.
    async fn publish_txt(&self, secret: &[u8; 32], txt: &[String]) -> Result<()> {
        let dht = self.dht.as_ref().ok_or_else(|| Error::Network("Finding devices online is turned off.".into()))?;
        let key = SecretKey::from_bytes(secret);
        let packet = SignedPacket::from_txt_strings(&key, RECORD_NAME, txt, RECORD_TTL).map_err(net_err)?;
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
        let dht = self.dht.as_ref().ok_or_else(|| Error::Network("Finding devices online is turned off.".into()))?;
        let id = IdentityId::decode(identity).ok_or_else(|| Error::Network("That account ID isn't valid.".into()))?;
        let Some(item) = dht.get_mutable_most_recent(&id.0, None).await.map_err(net_err)? else {
            return Ok(None);
        };
        // An older record than one already seen (replayed from the network)
        // never replaces what a newer one said.
        if !self.core.record_is_newest(identity, item.seq())? {
            return Ok(None);
        }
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

#[cfg(test)]
mod relay_tests {
    use super::*;

    #[test]
    fn public_relays_step_aside_only_while_your_own_answers() {
        assert_eq!(relay_step(true, false), RelayStep::SetPublicAside);
        assert_eq!(relay_step(true, true), RelayStep::Stay);
        assert_eq!(relay_step(false, true), RelayStep::BringPublicBack);
        // No relay of your own (or it never answered): nothing changes.
        assert_eq!(relay_step(false, false), RelayStep::Stay);
    }
}
