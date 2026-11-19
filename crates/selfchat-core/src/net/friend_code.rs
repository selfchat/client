//! Friend codes (see `selfchat_proto::friend_code`): publishing yours to the
//! DHT for a while, and finding a friend's.

use std::sync::Arc;
use std::time::Duration;

use iroh::SecretKey;
use iroh_dns::pkarr::SignedPacket;
use n0_mainline::MutableItem;
use selfchat_proto::friend_code;

use super::{net_err, Net};
use crate::{now_ms, Error, FoundFriend, FriendCode, Result};

/// How long to keep looking for a code on the DHT.
const FIND_FOR: Duration = Duration::from_secs(20);
/// A code with less than this left is replaced rather than shown.
const FRESH_FOR_MS: i64 = 2 * 60 * 1000;

impl Net {
    /// Your current friend code, making and publishing a new one if there
    /// isn't one with a couple of minutes left.
    pub fn friend_code(self: &Arc<Self>, fresh: bool) -> Result<FriendCode> {
        let mut current = self.friend_code.lock().unwrap_or_else(|p| p.into_inner());
        if let Some((code, _)) = current.as_ref() {
            if !fresh && code.expires_at - now_ms() > FRESH_FOR_MS {
                return Ok(code.clone());
            }
        }
        if let Some((_, task)) = current.take() {
            task.abort();
        }
        let code = FriendCode {
            code: friend_code::new_code(),
            expires_at: now_ms() + i64::from(friend_code::CODE_SECS) * 1000,
        };
        let link = self.core.friend_link()?.full;
        let name = self.core.state()?.profile.map(|p| p.name).unwrap_or_default();
        let txt = friend_code::record(&link, &name, code.expires_at);
        let task = if let Some(board) = &self.link_board {
            board.lock().expect("board lock").insert(format!("friend:{}", code.code), txt.join("\n"));
            tokio::spawn(async {})
        } else {
            let dht = self.dht.clone().ok_or_else(|| Error::Network("Friend codes need finding devices online, which is turned off.".into()))?;
            let key = SecretKey::from_bytes(&friend_code::rendezvous_secret(&code.code));
            let expires_at = code.expires_at;
            tokio::spawn(async move {
                while now_ms() < expires_at {
                    match SignedPacket::from_txt_strings(&key, friend_code::RECORD_NAME, &txt, friend_code::CODE_SECS) {
                        Ok(packet) => {
                            let item = MutableItem::new_signed_unchecked(
                                *packet.public_key().as_bytes(),
                                packet.signature().to_bytes(),
                                packet.encoded_packet(),
                                packet.timestamp().as_micros() as i64,
                                None,
                            );
                            if let Err(e) = dht.put_mutable(item, None).await {
                                tracing::debug!(error = %e, "couldn't publish the friend code");
                            }
                        }
                        Err(e) => tracing::debug!(error = %e, "couldn't sign the friend code record"),
                    }
                    tokio::time::sleep(Duration::from_secs(60)).await;
                }
            })
        };
        *current = Some((code.clone(), task));
        Ok(code)
    }

    /// Whose code this is, and their link.
    pub async fn find_friend_code(&self, input: &str) -> Result<FoundFriend> {
        let code = friend_code::normalize(input).ok_or_else(|| Error::Protocol("A friend code has 6 digits.".into()))?;
        let txt: Vec<String> = if let Some(board) = &self.link_board {
            let found = board.lock().expect("board lock").get(&format!("friend:{code}")).cloned();
            found.map(|s| s.lines().map(str::to_owned).collect()).unwrap_or_default()
        } else {
            let dht = self.dht.as_ref().ok_or_else(|| Error::Network("Friend codes need finding devices online, which is turned off.".into()))?;
            let key = SecretKey::from_bytes(&friend_code::rendezvous_secret(&code)).public();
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
                    break packet.txt_records(friend_code::RECORD_NAME);
                }
                if started.elapsed() > FIND_FOR {
                    break Vec::new();
                }
                tokio::time::sleep(Duration::from_secs(2)).await;
            }
        };
        let Some((link, name, expires_at)) = friend_code::read_record(&txt) else {
            return Err(Error::Protocol("No one has that code. Check the digits, or ask for a new code.".into()));
        };
        if expires_at < now_ms() {
            return Err(Error::Protocol("That code has expired. Ask your friend for a new one.".into()));
        }
        let theirs = crate::friend_link::decode(&link).map_err(|_| Error::Protocol("That code holds a link that doesn't work.".into()))?;
        if self.core.state()?.profile.is_some_and(|p| p.identity_id == theirs.identity.encode()) {
            return Err(Error::Protocol("That's your own code. Give it to your friend instead.".into()));
        }
        Ok(FoundFriend { name, link })
    }
}
