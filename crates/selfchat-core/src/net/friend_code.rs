//! Friend codes (see `selfchat_proto::friend_code`): publishing yours to the
//! DHT for a while, and finding a friend's.
//!
//! A code is 8 characters (`7KQ2-M9XD`), so there are far too many to look
//! up in bulk, and works for 10 minutes. The record under it is signed by
//! your identity key, so nobody can put someone else's link under a code.
//! It works once: whoever adds you with it marks it used, and your device
//! stops publishing it.

use std::sync::Arc;
use std::time::Duration;

use iroh::SecretKey;
use iroh_dns::pkarr::SignedPacket;
use n0_mainline::{Dht, MutableItem};
use selfchat_proto::friend_code::{self, FoundRecord};

use super::{net_err, Net};
use crate::{now_ms, Error, FoundFriend, FriendCode, Result};

/// How long to keep looking for a code on the DHT.
const FIND_FOR: Duration = Duration::from_secs(20);
/// A code with less than this left is replaced rather than shown.
const FRESH_FOR_MS: i64 = 2 * 60 * 1000;
/// How often your device publishes your code again, and checks it wasn't used.
const REPUBLISH_EVERY: Duration = Duration::from_secs(30);

fn no_dht() -> Error {
    Error::Network("Friend codes need finding devices online, which is turned off.".into())
}

impl Net {
    /// Your current friend code, making and publishing a new one if there
    /// isn't one with a couple of minutes left (or `fresh`). A code someone
    /// used comes back with `used` set until you ask for a new one.
    pub fn friend_code(self: &Arc<Self>, fresh: bool) -> Result<FriendCode> {
        let mut current = self.friend_code.lock().unwrap_or_else(|p| p.into_inner());
        if let Some((code, _)) = current.as_ref() {
            if !fresh && (code.used || code.expires_at - now_ms() > FRESH_FOR_MS) {
                return Ok(code.clone());
            }
        }
        if let Some((_, task)) = current.take() {
            task.abort();
        }
        let code = FriendCode {
            code: friend_code::new_code(),
            expires_at: now_ms() + i64::from(friend_code::CODE_SECS) * 1000,
            used: false,
        };
        let txt = self.core.friend_code_record(&code.code, code.expires_at)?;
        let task = if let Some(board) = &self.link_board {
            board.lock().expect("board lock").insert(format!("friend:{}", code.code), txt.join("\n"));
            let weak = self.weak();
            let (board, key, expires_at) = (board.clone(), format!("friend:{}", code.code), code.expires_at);
            tokio::spawn(async move {
                while now_ms() < expires_at {
                    let used = board.lock().expect("board lock").get(&key).is_some_and(|t| {
                        let lines: Vec<String> = t.lines().map(str::to_owned).collect();
                        friend_code::read_record(&lines, key.trim_start_matches("friend:")) == Some(FoundRecord::Used)
                    });
                    if used {
                        if let Some(n) = weak.upgrade() {
                            n.friend_code_used();
                        }
                        return;
                    }
                    tokio::time::sleep(Duration::from_millis(200)).await;
                }
            })
        } else {
            let dht = self.dht.clone().ok_or_else(no_dht)?;
            let weak = self.weak();
            let (code_text, expires_at) = (code.code.clone(), code.expires_at);
            tokio::spawn(async move {
                let key = SecretKey::from_bytes(&friend_code::rendezvous_secret(&code_text));
                while now_ms() < expires_at {
                    // Someone added you with it: it's used up, stop.
                    if let Some(FoundRecord::Used) = read_code(&dht, &key, &code_text).await {
                        if let Some(n) = weak.upgrade() {
                            n.friend_code_used();
                        }
                        return;
                    }
                    if let Err(e) = put_code(&dht, &key, &txt).await {
                        tracing::debug!(error = %e, "couldn't publish the friend code");
                    }
                    tokio::time::sleep(REPUBLISH_EVERY).await;
                }
            })
        };
        *current = Some((code.clone(), task));
        Ok(code)
    }

    /// Your code was used: show that until you ask for a new one.
    fn friend_code_used(&self) {
        if let Some((code, _)) = self.friend_code.lock().unwrap_or_else(|p| p.into_inner()).as_mut() {
            code.used = true;
        }
        self.core.emit(crate::CoreEvent::Network);
    }

    /// Whose code this is, and their link.
    pub async fn find_friend_code(&self, input: &str) -> Result<FoundFriend> {
        if friend_code::is_old_code(input) {
            return Err(Error::Protocol(
                "That's an old 6-digit code. Ask your friend to update selfchat: new codes have 8 letters and numbers.".into(),
            ));
        }
        let code = friend_code::normalize(input)
            .ok_or_else(|| Error::Protocol("A friend code has 8 letters and numbers, like 7KQ2-M9XD.".into()))?;
        let found = if let Some(board) = &self.link_board {
            let txt = board.lock().expect("board lock").get(&format!("friend:{code}")).cloned();
            txt.and_then(|t| friend_code::read_record(&t.lines().map(str::to_owned).collect::<Vec<_>>(), &code))
        } else {
            let dht = self.dht.as_ref().ok_or_else(no_dht)?;
            let key = SecretKey::from_bytes(&friend_code::rendezvous_secret(&code));
            let started = std::time::Instant::now();
            loop {
                if let Some(found) = read_code(dht, &key, &code).await {
                    break Some(found);
                }
                if started.elapsed() > FIND_FOR {
                    break None;
                }
                tokio::time::sleep(Duration::from_secs(2)).await;
            }
        };
        let (link, name, expires_at) = match found {
            Some(FoundRecord::Live { link, name, expires_at }) => (link, name, expires_at),
            Some(FoundRecord::Used) => {
                return Err(Error::Protocol("That code has already been used. Ask your friend for a new one.".into()))
            }
            None => return Err(Error::Protocol("No one has that code. Check it, or ask for a new one.".into())),
        };
        if expires_at < now_ms() {
            return Err(Error::Protocol("That code has expired. Ask your friend for a new one.".into()));
        }
        let theirs = crate::friend_link::decode(&link).map_err(|_| Error::Protocol("That code holds a link that doesn't work.".into()))?;
        let me = self.core.state()?.profile.map(|p| p.identity_id).unwrap_or_default();
        if me == theirs.identity.encode() {
            return Err(Error::Protocol("That's your own code. Give it to your friend instead.".into()));
        }
        // The first group of your safety code with them, to check together.
        let safety = crate::IdentityId::decode(&me)
            .map(|m| crate::safety_start(&m, &theirs.identity))
            .unwrap_or_default();
        Ok(FoundFriend { name, link, code, safety })
    }

    /// After adding someone with their code: mark it used, so nobody else can.
    pub async fn use_friend_code(&self, input: &str) -> Result<()> {
        let code = friend_code::normalize(input).ok_or_else(|| Error::Protocol("That isn't a friend code.".into()))?;
        let txt = friend_code::used_record();
        if let Some(board) = &self.link_board {
            board.lock().expect("board lock").insert(format!("friend:{code}"), txt.join("\n"));
            return Ok(());
        }
        let dht = self.dht.as_ref().ok_or_else(no_dht)?;
        let key = SecretKey::from_bytes(&friend_code::rendezvous_secret(&code));
        put_code(dht, &key, &txt).await
    }
}

/// What's published under a code's key, if anything readable.
async fn read_code(dht: &Dht, key: &SecretKey, code: &str) -> Option<FoundRecord> {
    let item = dht.get_mutable_most_recent(key.public().as_bytes(), None).await.ok()??;
    let packet = SignedPacket::from_parts_unchecked(
        item.key(),
        item.signature(),
        iroh_dns::pkarr::Timestamp::from_micros(item.seq() as u64),
        item.value(),
    )
    .ok()?;
    friend_code::read_record(&packet.txt_records(friend_code::RECORD_NAME), code)
}

/// Publishes TXT strings under a code's key.
async fn put_code(dht: &Dht, key: &SecretKey, txt: &[String]) -> Result<()> {
    let packet = SignedPacket::from_txt_strings(key, friend_code::RECORD_NAME, txt, friend_code::CODE_SECS).map_err(net_err)?;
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
