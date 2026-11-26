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
/// Most shares a session keeps at once. Each set keeps at most its own
/// share count, each sender one share per account, and a set that turns
/// out not to rebuild the words is dropped, so junk from throwaway
/// accounts would need this many accounts to get in the way.
const MAX_SHARES: usize = 500;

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
    /// Shares that arrived, with the account that sent each.
    shares: Vec<(Share, String)>,
    /// Sets that were tried and don't rebuild the words they claim.
    failed: Vec<GroupKey>,
    words: Option<RecoveryWords>,
}

/// Shares that belong together: one account, one split of it.
#[derive(Debug, Clone, PartialEq, Eq)]
struct GroupKey {
    account: String,
    set: String,
    threshold: u8,
    count: u8,
}

impl GroupKey {
    fn of(s: &Share) -> Self {
        Self { account: s.account.clone(), set: s.set.clone(), threshold: s.threshold, count: s.count }
    }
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
        let collected = Arc::new(Mutex::new(Collected { shares: Vec::new(), failed: Vec::new(), words: None }));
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

/// Shares grouped by account, set, threshold and count, one per index.
fn groups(shares: &[(Share, String)]) -> Vec<Vec<Share>> {
    let mut groups: Vec<Vec<Share>> = Vec::new();
    for (s, _) in shares {
        match groups.iter_mut().find(|g| GroupKey::of(&g[0]) == GroupKey::of(s)) {
            Some(g) => {
                if !g.iter().any(|x| x.index == s.index) {
                    g.push(s.clone());
                }
            }
            None => groups.push(vec![s.clone()]),
        }
    }
    groups
}

/// The group closest to rebuilding the words, for what the screen shows.
fn best_group(shares: &[(Share, String)]) -> Option<Vec<Share>> {
    groups(shares).into_iter().max_by_key(|g| (g.len() * 100) / g[0].threshold.max(1) as usize)
}

/// Whether a share could be part of a real split at all.
fn plausible(s: &Share) -> bool {
    s.threshold >= recovery::MIN_THRESHOLD
        && s.threshold <= s.count
        && s.count <= recovery::MAX_FRIENDS
        && s.index >= 1
        && s.index <= s.count
}

/// Rebuilds the words from any `threshold` of `group`'s shares, so one
/// bad share among more than enough doesn't spoil the rest.
fn rebuild(group: &[Share]) -> Option<RecoveryWords> {
    let t = group.first()?.threshold as usize;
    if group.len() < t {
        return None;
    }
    // At most 10 shares, so at most 252 ways to pick.
    let mut pick: Vec<usize> = (0..t).collect();
    loop {
        let chosen: Vec<Share> = pick.iter().map(|&i| group[i].clone()).collect();
        if let Ok(words) = recovery::combine(&chosen) {
            return Some(words);
        }
        // The next combination, in order.
        let mut i = t;
        loop {
            if i == 0 {
                return None;
            }
            i -= 1;
            if pick[i] != i + group.len() - t {
                break;
            }
        }
        pick[i] += 1;
        for j in i + 1..t {
            pick[j] = pick[j - 1] + 1;
        }
    }
}

/// At most this many connections at once: a code or help request is for
/// one or two devices, so more is someone trying their luck.
const MAX_CONNECTIONS: usize = 16;
/// Requests on one connection.
const MAX_REQUESTS: usize = 16;
/// How long a request may take to arrive.
const READ_TIMEOUT: Duration = Duration::from_secs(10);

async fn accept_loop(endpoint: Endpoint, key: Arc<HelpKey>, collected: Arc<Mutex<Collected>>) {
    let slots = Arc::new(tokio::sync::Semaphore::new(MAX_CONNECTIONS));
    while let Some(incoming) = endpoint.accept().await {
        let Ok(slot) = slots.clone().try_acquire_owned() else {
            incoming.refuse();
            continue;
        };
        let key = key.clone();
        let collected = collected.clone();
        tokio::spawn(async move {
            let _slot = slot;
            if let Ok(conn) = incoming.await {
                serve(conn, key, collected).await;
            }
        });
    }
}

async fn serve(conn: Connection, key: Arc<HelpKey>, collected: Arc<Mutex<Collected>>) {
    let remote = device_of(&conn.remote_id());
    let mut served = 0;
    while let Ok(Ok((mut send, mut recv))) = tokio::time::timeout(READ_TIMEOUT, conn.accept_bi()).await {
        served += 1;
        if served > MAX_REQUESTS {
            break;
        }
        let body = tokio::time::timeout(READ_TIMEOUT, read_frame(&mut recv)).await.unwrap_or_else(|_| Err(crate::Error::Network("The request took too long.".into())));
        let answer = match body.and_then(|b| Ok(dm::decode_frame_body::<HelpAnswer>(&b)?)) {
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
    if !plausible(&share) {
        return Err(Error::Protocol("That share isn't valid.".into()));
    }
    let mut c = collected.lock().expect("help lock");
    if c.words.is_some() {
        return Ok(());
    }
    let key = GroupKey::of(&share);
    if c.failed.contains(&key) {
        return Ok(());
    }
    // One share per friend's account.
    if c.shares.iter().any(|(s, from)| *from == answer.from.identity && s.account == share.account) {
        return Ok(());
    }
    // A set never needs more shares than it has.
    if c.shares.iter().filter(|(s, _)| GroupKey::of(s) == key).count() >= share.count as usize {
        return Ok(());
    }
    if c.shares.len() >= MAX_SHARES {
        return Err(Error::Protocol("Too many shares have arrived. Start again with a new help link.".into()));
    }
    c.shares.push((share, answer.from.identity.clone()));
    // Every set with enough shares is tried: one that rebuilds the words
    // of the account it names wins. One that can't, with every share it
    // could ever have, is dropped; one with room left waits for more, in
    // case a bad share is among them.
    for group in groups(&c.shares) {
        if group.len() < group[0].threshold as usize {
            continue;
        }
        if let Some(words) = rebuild(&group) {
            c.words = Some(words);
            return Ok(());
        }
        if group.len() < group[0].count as usize {
            continue;
        }
        let k = GroupKey::of(&group[0]);
        c.shares.retain(|(s, _)| GroupKey::of(s) != k);
        c.failed.push(k);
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

#[cfg(test)]
mod tests {
    use super::*;
    use selfchat_proto::identity::RecoveryWords;

    fn answer(key: &HelpKey, share: &Share) -> (HelpAnswer, String) {
        let words = RecoveryWords::generate();
        let device = DeviceKey::generate();
        let cert = words.identity().certify(&device, 1);
        let sealed = recovery::seal_to(&key.public(), &serde_json::to_vec(share).unwrap()).unwrap();
        let remote = cert.device.clone();
        (HelpAnswer { from: cert, sealed: dm::encode_bytes(&sealed) }, remote)
    }

    fn fresh() -> Mutex<Collected> {
        Mutex::new(Collected { shares: Vec::new(), failed: Vec::new(), words: None })
    }

    #[test]
    fn junk_shares_from_throwaway_accounts_dont_stop_real_ones() {
        let mine = RecoveryWords::generate();
        let real = recovery::split(&mine, 2, 3).unwrap();
        let key = HelpKey::generate();
        let collected = fresh();
        // 40 junk shares from 40 throwaway accounts: splits of other words
        // that claim to be this account, and bigger sets than the real one.
        for i in 0..40u8 {
            let other = RecoveryWords::generate();
            let mut junk = recovery::split(&other, 3, 5).unwrap().remove((i % 5) as usize);
            junk.account = real[0].account.clone();
            junk.set = format!("junk-{}", i / 5);
            let (a, remote) = answer(&key, &junk);
            let _ = take(&a, &remote, &key, &collected);
        }
        assert!(collected.lock().unwrap().words.is_none());
        for share in &real[..2] {
            let (a, remote) = answer(&key, share);
            take(&a, &remote, &key, &collected).unwrap();
        }
        let words = collected.lock().unwrap().words.as_ref().map(|w| w.phrase().to_string());
        assert_eq!(words, Some(mine.phrase().to_string()));
    }

    #[test]
    fn impossible_shares_are_refused_and_one_bad_share_doesnt_spoil_a_set() {
        let mine = RecoveryWords::generate();
        let real = recovery::split(&mine, 2, 3).unwrap();
        let key = HelpKey::generate();
        let collected = fresh();
        for bad in [
            Share { index: 0, ..real[0].clone() },
            Share { threshold: 1, ..real[0].clone() },
            Share { index: 9, ..real[0].clone() },
        ] {
            let (a, remote) = answer(&key, &bad);
            assert!(take(&a, &remote, &key, &collected).is_err());
        }
        // A changed share in the real set, then two good ones.
        let mut spoiled = real[2].clone();
        spoiled.data = real[0].data.clone();
        for share in [&spoiled, &real[0], &real[1]] {
            let (a, remote) = answer(&key, share);
            take(&a, &remote, &key, &collected).unwrap();
        }
        assert!(collected.lock().unwrap().words.is_some());
    }
}
