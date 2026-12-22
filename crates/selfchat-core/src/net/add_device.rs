//! Linking a device over the network (see `selfchat_proto::link`).
//!
//! The new device has no account yet, so it runs a [`DeviceCodeListener`]: its own
//! endpoint, keyed with the device key it will keep, that answers only the
//! link protocol and publishes where to find it under the code. An existing
//! device runs [`Net::add_device`] with the code.
//!
//! The code can also start on the existing device: it shows the code (as a
//! QR code, for a phone's camera) and keeps looking for it with
//! [`Net::add_device_within`], while the new device scans it and listens
//! under it with [`DeviceCodeListener::start_with`]. Same protocol either way:
//! whoever made the code, both devices know it and nobody else does.

use std::sync::{Arc, Mutex};
use std::time::Duration;

use iroh::endpoint::{presets, Connection};
use iroh::{Endpoint, EndpointAddr, RelayMode, SecretKey};
use iroh_dns::pkarr::SignedPacket;
use iroh_mainline_address_lookup::DhtAddressLookup;
use iroh_mdns_address_lookup::MdnsAddressLookup;
use n0_mainline::{Dht, MutableItem};
use selfchat_proto::dm;
use selfchat_proto::identity::DeviceKey;
use selfchat_proto::link::{self, LinkAccount, LinkRequest, LinkResponse};
use tokio::sync::watch;
use tokio::task::JoinHandle;

use super::{device_of, endpoint_id, net_err, read_frame, Net, NetConfig};
use crate::{crypto, devices::this_device_name, Core, Error, Result};

/// Wrong codes allowed before the listener stops.
/// Wrong codes from one device before it's refused, and from everyone
/// together before the code stops working. Counted per device, so one
/// person nearby can't stop a link with a few wrong tries.
const MAX_BAD_PROOFS: u32 = 3;
const MAX_BAD_PROOFS_IN_ALL: u32 = 100;
const LINK_TIMEOUT: Duration = Duration::from_secs(60);
/// How long to keep looking for a code's device on the DHT.
const FIND_FOR: Duration = Duration::from_secs(45);
const AAD: &[u8] = b"selfchat/link-account/v1";

/// Where a new device is waiting, in place of the DHT (tests).
pub type DeviceCodeBoard = Arc<Mutex<std::collections::HashMap<String, String>>>;

/// Where linking is up to, on the new device.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DeviceCodeState {
    /// Showing the code, waiting for another device.
    Waiting,
    /// Another device has the code and is sending the account.
    Receiving,
    /// Done: this device has the account.
    Done,
    Failed(String),
}

/// The new device's side: waits for an existing device to send the account.
pub struct DeviceCodeListener {
    pub code: String,
    endpoint: Endpoint,
    state: watch::Receiver<DeviceCodeState>,
    tasks: Vec<JoinHandle<()>>,
}

struct Shared {
    core: Arc<Core>,
    code: String,
    device: DeviceKey,
    /// The existing device that proved it has the code.
    proven: Mutex<Option<String>>,
    /// Wrong codes so far, from each device and in all.
    bad: Mutex<(std::collections::HashMap<String, u32>, u32)>,
    state: watch::Sender<DeviceCodeState>,
}

impl DeviceCodeListener {
    pub async fn start(core: Arc<Core>, cfg: NetConfig) -> Result<Self> {
        Self::start_with(core, cfg, None).await
    }

    /// Like [`start`](Self::start), but listens under `code` when it's given:
    /// one the existing device made and showed, scanned or typed here.
    pub async fn start_with(core: Arc<Core>, cfg: NetConfig, code: Option<&str>) -> Result<Self> {
        let code = match code {
            Some(c) => link::normalize(c).ok_or_else(|| {
                Error::Protocol("That doesn't look like a code. It's 8 letters and numbers, like 7KQ2-M9XD.".into())
            })?,
            None => link::new_code(),
        };
        let device = DeviceKey::generate();
        let mut builder = Endpoint::builder(presets::Minimal)
            .secret_key(SecretKey::from_bytes(&device.to_bytes()))
            .alpns(vec![link::ALPN.to_vec()])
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
        let me = device.public().encode();
        if let Some(board) = &cfg.link_board {
            board.lock().expect("board lock").insert(code.clone(), me.clone());
        }
        let (tx, rx) = watch::channel(DeviceCodeState::Waiting);
        let shared = Arc::new(Shared {
            core,
            code: code.clone(),
            device,
            proven: Mutex::new(None),
            bad: Mutex::new(Default::default()),
            state: tx,
        });
        let mut tasks = vec![tokio::spawn(accept(endpoint.clone(), shared.clone()))];
        if cfg.dht {
            tasks.push(tokio::spawn(publish_loop(endpoint.clone(), code.clone(), me)));
        }
        Ok(Self { code, endpoint, state: rx, tasks })
    }

    /// This endpoint's address, for tests.
    pub fn addr(&self) -> EndpointAddr {
        self.endpoint.addr()
    }

    pub fn state(&self) -> DeviceCodeState {
        self.state.borrow().clone()
    }

    /// Waits until linking finishes or fails.
    pub async fn finished(&self) -> DeviceCodeState {
        let mut rx = self.state.clone();
        loop {
            let s = rx.borrow_and_update().clone();
            if matches!(s, DeviceCodeState::Done | DeviceCodeState::Failed(_)) {
                return s;
            }
            if rx.changed().await.is_err() {
                return self.state();
            }
        }
    }

    pub async fn stop(self) {
        for t in &self.tasks {
            t.abort();
        }
        // Let a last error answer reach the other device before closing.
        // Done is only reported once the other device has the account's
        // answer and has hung up, so there's nothing left to wait for then.
        if self.state() != DeviceCodeState::Done {
            tokio::time::sleep(Duration::from_millis(300)).await;
        }
        self.endpoint.close().await;
    }
}

/// Publishes "the device for this code is here" to the DHT, under a key
/// only the code gives, until the listener stops.
async fn publish_loop(endpoint: Endpoint, code: String, device: String) {
    let Ok(dht) = Dht::builder().build() else { return };
    let key = SecretKey::from_bytes(&link::rendezvous_secret(&code));
    loop {
        let _ = tokio::time::timeout(Duration::from_secs(10), endpoint.online()).await;
        let mut txt = vec![format!("id={device}")];
        if let Some(r) = endpoint.addr().relay_urls().next() {
            txt.push(format!("r={r}"));
        }
        match SignedPacket::from_txt_strings(&key, link::RECORD_NAME, &txt, link::CODE_TTL_SECS) {
            Ok(packet) => {
                let item = MutableItem::new_signed_unchecked(
                    *packet.public_key().as_bytes(),
                    packet.signature().to_bytes(),
                    packet.encoded_packet(),
                    packet.timestamp().as_micros() as i64,
                    None,
                );
                if let Err(e) = dht.put_mutable(item, None).await {
                    tracing::debug!(error = %e, "couldn't publish the link code");
                }
            }
            Err(e) => tracing::debug!(error = %e, "couldn't sign the link record"),
        }
        tokio::time::sleep(Duration::from_secs(60)).await;
    }
}

/// At most this many connections at once: a code or help request is for
/// one or two devices, so more is someone trying their luck.
const MAX_CONNECTIONS: usize = 16;
/// Requests on one connection.
const MAX_REQUESTS: usize = 16;
/// How long a request may take to arrive.
const READ_TIMEOUT: Duration = Duration::from_secs(10);

async fn accept(endpoint: Endpoint, shared: Arc<Shared>) {
    let slots = Arc::new(tokio::sync::Semaphore::new(MAX_CONNECTIONS));
    while let Some(incoming) = endpoint.accept().await {
        let Ok(slot) = slots.clone().try_acquire_owned() else {
            incoming.refuse();
            continue;
        };
        let shared = shared.clone();
        tokio::spawn(async move {
            let _slot = slot;
            if let Ok(conn) = incoming.await {
                serve(conn, shared).await;
            }
        });
    }
}

async fn serve(conn: Connection, shared: Arc<Shared>) {
    let remote = device_of(&conn.remote_id());
    let mut served = 0;
    let mut wait = READ_TIMEOUT;
    while let Ok(Ok((mut send, mut recv))) = tokio::time::timeout(wait, conn.accept_bi()).await {
        served += 1;
        if served > MAX_REQUESTS {
            break;
        }
        let body = tokio::time::timeout(wait, read_frame(&mut recv)).await.unwrap_or_else(|_| Err(crate::Error::Network("The request took too long.".into())));
        let (response, done) = match body.and_then(|b| Ok(dm::decode_frame_body::<LinkRequest>(&b)?)) {
            Ok(req) => {
                let shared = shared.clone();
                let remote = remote.clone();
                tokio::task::spawn_blocking(move || answer(&shared, &remote, req))
                    .await
                    .unwrap_or_else(|_| (LinkResponse::Error { message: "internal error".into() }, false))
            }
            Err(e) => (LinkResponse::Error { message: e.to_string() }, false),
        };
        // Only after a matching code, allow time to prepare and send a large account.
        if matches!(response, LinkResponse::Device { .. }) {
            wait = LINK_TIMEOUT;
        }
        if let Ok(frame) = dm::encode_frame(&response) {
            let _ = send.write_all(&frame).await;
            let _ = send.finish();
        }
        if done {
            // The account is here. Say so only once the other device has read
            // the answer (it hangs up then): the app stops listening as soon
            // as it hears "done", and closing sooner cut off the answer on a
            // slow connection, so the other device never recorded this one.
            let _ = tokio::time::timeout(DONE_WAIT, conn.closed()).await;
            let _ = shared.state.send(DeviceCodeState::Done);
            return;
        }
    }
}

/// How long the new device waits for the other one to hang up after the
/// account arrives, before saying it's done anyway.
const DONE_WAIT: Duration = Duration::from_secs(10);

/// The answer to one request, and whether it finished adding this device.
fn answer(shared: &Shared, remote: &str, req: LinkRequest) -> (LinkResponse, bool) {
    let me = shared.device.public().encode();
    match req {
        LinkRequest::Hello { from, proof } => {
            {
                let bad = shared.bad.lock().expect("bad lock");
                if bad.1 >= MAX_BAD_PROOFS_IN_ALL || bad.0.get(remote).is_some_and(|n| *n >= MAX_BAD_PROOFS) {
                    return (LinkResponse::Error { message: "This code has stopped working.".into() }, false);
                }
            }
            // Compared in constant time, so timing doesn't hint at the code.
            let want = link::hello_proof(&shared.code, &me, remote);
            let same = proof.len() == want.len() && proof.bytes().zip(want.bytes()).fold(0u8, |a, (x, y)| a | (x ^ y)) == 0;
            let ok = from.verify() && from.device == remote && same;
            if !ok {
                let mut bad = shared.bad.lock().expect("bad lock");
                *bad.0.entry(remote.to_owned()).or_default() += 1;
                bad.1 += 1;
                if bad.1 >= MAX_BAD_PROOFS_IN_ALL {
                    let _ = shared.state.send(DeviceCodeState::Failed("Too many wrong codes. Start again.".into()));
                }
                return (LinkResponse::Error { message: "That code doesn't match.".into() }, false);
            }
            *shared.proven.lock().expect("proven lock") = Some(remote.to_owned());
            let _ = shared.state.send(DeviceCodeState::Receiving);
            (LinkResponse::Device { name: this_device_name() }, false)
        }
        LinkRequest::Account { sealed, key_packages_needed } => {
            if shared.proven.lock().expect("proven lock").as_deref() != Some(remote) {
                return (LinkResponse::Error { message: "Say hello first.".into() }, false);
            }
            match receive(shared, remote, &sealed, key_packages_needed) {
                Ok(r) => (r, true),
                Err(e) => {
                    let _ = shared.state.send(DeviceCodeState::Failed(e.to_string()));
                    (LinkResponse::Error { message: e.to_string() }, false)
                }
            }
        }
    }
}

fn receive(shared: &Shared, remote: &str, sealed: &str, key_packages: u32) -> Result<LinkResponse> {
    let me = shared.device.public().encode();
    let key = link::transfer_key(&shared.code, &me, remote);
    let json = crypto::open(&key, &dm::decode_bytes(sealed)?, AAD)?;
    let account: LinkAccount = serde_json::from_slice(&json)?;
    let setup = shared.core.complete_link(&shared.device, account, key_packages)?;
    Ok(LinkResponse::KeyPackages { cert: setup.cert, key_packages: setup.key_packages })
}

impl Net {
    /// On an existing device: finds the new device showing `code` and sends
    /// it the account. Returns the new device's name.
    pub async fn add_device(&self, code: &str) -> Result<String> {
        self.add_device_inner(code, None).await
    }

    /// Like [`add_device`](Self::add_device), but keeps looking for the new
    /// device for up to `find_for`: for a code this device made and shows,
    /// which the new device may not scan for a few minutes.
    pub async fn add_device_within(&self, code: &str, find_for: Duration) -> Result<String> {
        self.add_device_inner(code, Some(find_for)).await
    }

    async fn add_device_inner(&self, code: &str, find_for: Option<Duration>) -> Result<String> {
        let code = link::normalize(code)
            .ok_or_else(|| Error::Protocol("That doesn't look like a code. It's 8 letters and numbers, like 7KQ2-M9XD.".into()))?;
        let device = self.find_link(&code, find_for).await?;
        let id = endpoint_id(&device)?;
        let conn = tokio::time::timeout(LINK_TIMEOUT, self.endpoint.connect(id, link::ALPN))
            .await
            .map_err(|_| Error::Network("Couldn't reach the new device. Check that it's still showing the code.".into()))?
            .map_err(net_err)?;
        let ids = self.core.net_identity()?;
        let me = ids.cert.device.clone();
        let hello = LinkRequest::Hello { from: ids.cert.clone(), proof: link::hello_proof(&code, &device, &me) };
        let name = match call(&conn, &hello).await? {
            LinkResponse::Device { name } => name,
            LinkResponse::Error { message } => return Err(Error::Protocol(message)),
            _ => return Err(Error::Protocol("The new device gave an unexpected answer.".into())),
        };
        let (account, needed) = self.core.link_payload()?;
        let key = link::transfer_key(&code, &device, &me);
        let sealed = dm::encode_bytes(&crypto::seal(&key, &serde_json::to_vec(&account)?, AAD)?);
        let reply = call(&conn, &LinkRequest::Account { sealed, key_packages_needed: needed }).await;
        // A lost reply can race the new device's independent sign-in notice.
        // Only accept confirmation from the exact device we just contacted.
        let reply = match reply {
            Err(Error::Network(_)) => {
                self.wake();
                for _ in 0..10 {
                    if self.core.devices()?.iter().any(|d| d.id == device && !d.this_device && d.platform.is_some()) {
                        return Ok(name.chars().take(64).collect());
                    }
                    tokio::time::sleep(Duration::from_millis(500)).await;
                }
                return Err(Error::Network("Couldn't confirm the sign-in. Check Your devices before trying again.".into()));
            }
            other => other?,
        };
        let (cert, kps) = match reply {
            LinkResponse::KeyPackages { cert, key_packages } => (cert, key_packages),
            LinkResponse::Error { message } => return Err(Error::Protocol(message)),
            _ => return Err(Error::Protocol("The new device gave an unexpected answer.".into())),
        };
        conn.close(0u32.into(), b"linked");
        if cert.device != device {
            return Err(Error::UntrustedMember);
        }
        let name: String = name.chars().take(64).collect();
        let core = self.core.clone();
        let n = name.clone();
        tokio::task::spawn_blocking(move || core.finish_link(&n, &cert, &kps))
            .await
            .map_err(net_err)??;
        if self.dht.is_some() {
            if let Err(e) = self.publish_record().await {
                tracing::debug!(error = %e, "couldn't republish identity record");
            }
        }
        self.wake();
        Ok(name)
    }

    /// The device id waiting under `code`. With `find_for`, the new device
    /// may not be there yet (this device made the code), so keep looking.
    async fn find_link(&self, code: &str, wait: Option<Duration>) -> Result<String> {
        let find_for = wait.unwrap_or(FIND_FOR);
        if let Some(board) = &self.link_board {
            let find_for = wait.unwrap_or_default();
            let started = std::time::Instant::now();
            loop {
                if let Some(id) = board.lock().expect("board lock").get(code).cloned() {
                    return Ok(id);
                }
                if started.elapsed() >= find_for {
                    return Err(Error::Protocol("No device is showing that code.".into()));
                }
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
        }
        let dht = self.dht.as_ref().ok_or_else(|| Error::Network("Finding devices online is turned off.".into()))?;
        let key = SecretKey::from_bytes(&link::rendezvous_secret(code)).public();
        let started = std::time::Instant::now();
        loop {
            if let Some(item) = dht.get_mutable_most_recent(key.as_bytes(), None).await.map_err(net_err)? {
                let packet = SignedPacket::from_parts_unchecked(
                    item.key(),
                    item.signature(),
                    iroh_dns::pkarr::Timestamp::from_micros(item.seq() as u64),
                    item.value(),
                )
                .map_err(net_err)?;
                let txt = packet.txt_records(link::RECORD_NAME);
                let field = |k: &str| txt.iter().find_map(|t| t.strip_prefix(&format!("{k}=")).map(str::to_owned));
                if let Some(id) = field("id") {
                    self.add_hint(&id, field("r").as_deref());
                    return Ok(id);
                }
            }
            if started.elapsed() > find_for {
                return Err(Error::Protocol(
                    "Couldn't find a device showing that code. Check the code, and that the new device is online.".into(),
                ));
            }
            tokio::time::sleep(Duration::from_secs(3)).await;
        }
    }
}

async fn call(conn: &Connection, req: &LinkRequest) -> Result<LinkResponse> {
    tokio::time::timeout(LINK_TIMEOUT, async {
        let (mut send, mut recv) = conn.open_bi().await.map_err(net_err)?;
        send.write_all(&dm::encode_frame(req)?).await.map_err(net_err)?;
        send.finish().map_err(net_err)?;
        let body = read_frame(&mut recv).await?;
        Ok::<_, Error>(dm::decode_frame_body::<LinkResponse>(&body)?)
    })
    .await
    .map_err(|_| Error::Network("The new device stopped answering.".into()))?
}
