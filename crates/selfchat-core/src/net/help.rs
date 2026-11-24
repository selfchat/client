//! Friend recovery over the network (selfchat-proto's `recovery`).
//!
//! - [`HelpSession`]: a new device with nothing on it yet waits for
//!   friends' shares, under its own one-time key, and rebuilds the
//!   recovery words once enough have arrived.
//! - [`Net::help_friend`]: a friend's app sends the share it holds to that
//!   new device, after the friend compared the code.

use std::sync::{Arc, Mutex};
use std::time::Duration;

use iroh::endpoint::{presets, Connection};
use iroh::{Endpoint, EndpointAddr, RelayMode, SecretKey};
use iroh_mainline_address_lookup::DhtAddressLookup;
use iroh_mdns_address_lookup::MdnsAddressLookup;
use selfchat_proto::dm::{self, Response};
use selfchat_proto::identity::{DeviceKey, RecoveryWords};
use selfchat_proto::recovery::{self, HelpAnswer, HelpKey, HelpRequest, Share};
use serde::{Deserialize, Serialize};
use tokio::task::JoinHandle;

use super::{device_of, endpoint_id, net_err, read_frame, Net, NetConfig, CONNECT_TIMEOUT, REQUEST_TIMEOUT};
use crate::{Error, Result};

/// How long a new device waits to be reachable before showing its link.
const ONLINE_WAIT: Duration = Duration::from_secs(10);
/// Most shares a session takes, so a stranger with the link can't fill it.
const MAX_SHARES: usize = 40;

/// What a new device asking for help shows.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct HelpStatus {
    /// The help link to send your friends.
    pub link: String,
    /// The code your friends compare with you.
    pub code: String,
    /// How many friends have helped so far.
    pub helped: u32,
    /// How many are needed, once the first has helped.
    pub needed: Option<u32>,
    /// Enough friends helped: your recovery words are back.
    pub done: bool,
}

struct Collected {
    /// Shares that arrived, with the device that sent each.
    shares: Vec<(Share, String)>,
    words: Option<RecoveryWords>,
}

/// A new device waiting for friends' shares.
pub struct HelpSession {
    endpoint: Endpoint,
    request: HelpRequest,
    collected: Arc<Mutex<Collected>>,
    task: JoinHandle<()>,
}

impl HelpSession {
    /// Starts listening for friends' help. The link it makes works until
    /// [`Self::stop`] or the app closes.
    pub async fn start(cfg: NetConfig) -> Result<Arc<Self>> {
        let device = DeviceKey::generate();
        let mut builder = Endpoint::builder(presets::Minimal)
            .secret_key(SecretKey::from_bytes(&device.to_bytes()))
            .alpns(vec![recovery::ALPN.to_vec()])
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
        if cfg.relays {
            let _ = tokio::time::timeout(ONLINE_WAIT, endpoint.online()).await;
        }
        let relay = endpoint.addr().relay_urls().next().map(|u| u.to_string());
        let key = Arc::new(HelpKey::generate());
        let request = HelpRequest { device: device.public(), key: key.public(), relay };
        let collected = Arc::new(Mutex::new(Collected { shares: Vec::new(), words: None }));
        let task = tokio::spawn(accept_loop(endpoint.clone(), key.clone(), collected.clone()));
        Ok(Arc::new(Self { endpoint, request, collected, task }))
    }

    /// This device's address, for tests.
    pub fn addr(&self) -> EndpointAddr {
        self.endpoint.addr()
    }

    pub fn status(&self) -> HelpStatus {
        let c = self.collected.lock().expect("help lock");
        let best = best_group(&c.shares);
        HelpStatus {
            link: self.request.encode(),
            code: self.request.code(),
            helped: best.as_ref().map(|g| g.len() as u32).unwrap_or(0),
            needed: best.as_ref().and_then(|g| g.first()).map(|s| s.threshold as u32),
            done: c.words.is_some(),
        }
    }

    /// The rebuilt recovery words, once enough friends helped.
    pub fn words(&self) -> Option<Vec<String>> {
        self.collected.lock().expect("help lock").words.as_ref().map(|w| w.words())
    }

    pub async fn stop(&self) {
        self.task.abort();
        self.endpoint.close().await;
    }
}

/// The largest group of shares from one account and set.
fn best_group(shares: &[(Share, String)]) -> Option<Vec<Share>> {
    let mut groups: Vec<Vec<Share>> = Vec::new();
    for (s, _) in shares {
        match groups.iter_mut().find(|g| g[0].account == s.account && g[0].set == s.set) {
            Some(g) => {
                if !g.iter().any(|x| x.index == s.index) {
                    g.push(s.clone());
                }
            }
            None => groups.push(vec![s.clone()]),
        }
    }
    groups.into_iter().max_by_key(|g| g.len())
}

async fn accept_loop(endpoint: Endpoint, key: Arc<HelpKey>, collected: Arc<Mutex<Collected>>) {
    while let Some(incoming) = endpoint.accept().await {
        let key = key.clone();
        let collected = collected.clone();
        tokio::spawn(async move {
            if let Ok(conn) = incoming.await {
                serve(conn, key, collected).await;
            }
        });
    }
}

async fn serve(conn: Connection, key: Arc<HelpKey>, collected: Arc<Mutex<Collected>>) {
    let remote = device_of(&conn.remote_id());
    while let Ok((mut send, mut recv)) = conn.accept_bi().await {
        let answer = match read_frame(&mut recv).await.and_then(|b| Ok(dm::decode_frame_body::<HelpAnswer>(&b)?)) {
            Ok(a) => take(&a, &remote, &key, &collected),
            Err(e) => Err(e),
        };
        let response = match answer {
            Ok(()) => Response::Ok,
            Err(e) => Response::Error { message: e.to_string(), retry: false },
        };
        if let Ok(frame) = dm::encode_frame(&response) {
            let _ = send.write_all(&frame).await;
            let _ = send.finish();
        }
    }
}

/// Checks one friend's answer and keeps its share.
fn take(answer: &HelpAnswer, remote: &str, key: &HelpKey, collected: &Mutex<Collected>) -> Result<()> {
    // The friend's device must be the one that connected, certified by
    // the friend's account.
    if !answer.from.verify() || answer.from.device != remote {
        return Err(Error::Protocol("That device isn't who it says.".into()));
    }
    let plain = key.open(&dm::decode_bytes(&answer.sealed)?).map_err(|_| Error::Protocol("That share couldn't be opened.".into()))?;
    let share: Share = serde_json::from_slice(&plain).map_err(|_| Error::Protocol("That share couldn't be read.".into()))?;
    let mut c = collected.lock().expect("help lock");
    if c.words.is_some() {
        return Ok(());
    }
    if c.shares.len() >= MAX_SHARES {
        return Err(Error::Protocol("Enough shares have arrived.".into()));
    }
    // One share per friend's account.
    if c.shares.iter().any(|(s, from)| *from == answer.from.identity && s.account == share.account) {
        return Ok(());
    }
    c.shares.push((share, answer.from.identity.clone()));
    if let Some(group) = best_group(&c.shares) {
        if group.len() >= group[0].threshold as usize {
            if let Ok(words) = recovery::combine(&group) {
                c.words = Some(words);
            }
        }
    }
    Ok(())
}

impl Net {
    /// Sends the share you hold for `account` to the new device behind
    /// `link`. Only after you compared the code with your friend.
    pub async fn help_friend(&self, link: &str, account: &str) -> Result<()> {
        let (req, answer) = self.core.help_answer(link, account)?;
        let device = req.device.encode();
        self.add_hint(&device, req.relay.as_deref());
        let id = endpoint_id(&device)?;
        let conn = tokio::time::timeout(CONNECT_TIMEOUT, self.endpoint.connect(id, recovery::ALPN))
            .await
            .map_err(|_| Error::Network("Couldn't reach your friend's new device. Check it's still waiting, then try again.".into()))?
            .map_err(net_err)?;
        let result = async {
            let (mut send, mut recv) = conn.open_bi().await.map_err(net_err)?;
            send.write_all(&dm::encode_frame(&answer)?).await.map_err(net_err)?;
            send.finish().map_err(net_err)?;
            let body = tokio::time::timeout(REQUEST_TIMEOUT, read_frame(&mut recv))
                .await
                .map_err(|_| Error::Network("Your friend's new device didn't answer.".into()))??;
            match dm::decode_frame_body::<Response>(&body)? {
                Response::Ok => Ok(()),
                Response::Error { message, .. } => Err(Error::Protocol(message)),
                _ => Err(Error::Protocol("Your friend's new device gave an unexpected answer.".into())),
            }
        }
        .await;
        conn.close(0u32.into(), b"done");
        result
    }
}
