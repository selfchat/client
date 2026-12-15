//! Friend codes (see `selfchat_proto::friend_code`): publishing yours to the
//! DHT for a while, and finding a friend's.
//!
//! A code is 8 characters (`7KQ2-M9XD`), so there are far too many to look
//! up in bulk, and works for 10 minutes. The record under it is signed by
//! your identity key, so nobody can put someone else's link under a code.
//! It works once: whoever adds you with it marks it used, signed with their
//! identity key, and your device stops publishing it. Anyone who sees a code
//! could mark it used, so your device only believes a marker once whoever it
//! names has really asked to be your friend, and otherwise puts the code back.

use std::sync::Arc;
use std::time::Duration;

use iroh::SecretKey;
use iroh_dns::pkarr::SignedPacket;
use n0_mainline::{Dht, MutableItem};
use selfchat_proto::friend_code::{self, FoundRecord};

use super::{net_err, DeviceCodeBoard, Net};
use crate::{now_ms, Error, FoundFriend, FriendCode, Result};

/// How long to keep looking for a code on the DHT.
const FIND_FOR: Duration = Duration::from_secs(20);
/// A code with less than this left is replaced rather than shown.
const FRESH_FOR_MS: i64 = 2 * 60 * 1000;
/// How often your device publishes your code again, and checks it wasn't used.
const REPUBLISH_EVERY: Duration = Duration::from_secs(30);
/// How long a friend request may take to arrive after a used marker, before
/// the code is put back. Once per code, so new markers can't keep it away.
const BELIEVE_FOR: Duration = Duration::from_secs(90);
/// The same, on the board tests use instead of the DHT.
const BOARD_EVERY: Duration = Duration::from_millis(200);
const BOARD_BELIEVE_FOR: Duration = Duration::from_secs(3);
/// The most used markers remembered for a code.
const MAX_MARKERS: usize = 16;

/// Where codes are published: the DHT, or a board in tests.
enum Place {
    Dht(Dht),
    Board(DeviceCodeBoard),
}

impl Place {
    /// What's published under a code, if anything readable.
    async fn read(&self, code: &str) -> Option<Vec<String>> {
        match self {
            Place::Dht(dht) => {
                let key = SecretKey::from_bytes(&friend_code::rendezvous_secret(code));
                let item = dht.get_mutable_most_recent(key.public().as_bytes(), None).await.ok()??;
                let packet = SignedPacket::from_parts_unchecked(
                    item.key(),
                    item.signature(),
                    iroh_dns::pkarr::Timestamp::from_micros(item.seq() as u64),
                    item.value(),
                )
                .ok()?;
                Some(packet.txt_records(friend_code::RECORD_NAME))
            }
            Place::Board(board) => {
                let text = board.lock().expect("board lock").get(&format!("friend:{code}")).cloned()?;
                Some(text.lines().map(str::to_owned).collect())
            }
        }
    }

    /// Publishes TXT strings under a code.
    async fn put(&self, code: &str, txt: &[String]) -> Result<()> {
        match self {
            Place::Dht(dht) => {
                let key = SecretKey::from_bytes(&friend_code::rendezvous_secret(code));
                put_code(dht, &key, txt).await
            }
            Place::Board(board) => {
                board.lock().expect("board lock").insert(format!("friend:{code}"), txt.join("\n"));
                Ok(())
            }
        }
    }

    fn every(&self) -> Duration {
        match self {
            Place::Dht(_) => REPUBLISH_EVERY,
            Place::Board(_) => BOARD_EVERY,
        }
    }

    fn believe_for(&self) -> Duration {
        match self {
            Place::Dht(_) => BELIEVE_FOR,
            Place::Board(_) => BOARD_BELIEVE_FOR,
        }
    }
}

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
        let place = self.code_place()?;
        if let Place::Board(board) = &place {
            board.lock().expect("board lock").insert(format!("friend:{}", code.code), txt.join("\n"));
        }
        let task = tokio::spawn(keep_published(self.weak(), place, code.code.clone(), txt, now_ms(), code.expires_at));
        *current = Some((code.clone(), task));
        Ok(code)
    }

    /// Where friend codes are published and found.
    fn code_place(&self) -> Result<Place> {
        match &self.link_board {
            Some(board) => Ok(Place::Board(board.clone())),
            None => Ok(Place::Dht(self.dht.clone().ok_or_else(no_dht)?)),
        }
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
        let place = self.code_place()?;
        let started = std::time::Instant::now();
        let found = loop {
            if let Some(found) = place.read(&code).await.and_then(|txt| friend_code::read_record(&txt, &code)) {
                break Some(found);
            }
            if matches!(place, Place::Board(_)) || started.elapsed() > FIND_FOR {
                break None;
            }
            tokio::time::sleep(Duration::from_secs(2)).await;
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

    /// After adding someone with their code: mark it used, signed by you, so
    /// nobody else can use it.
    pub async fn use_friend_code(&self, input: &str) -> Result<()> {
        let code = friend_code::normalize(input).ok_or_else(|| Error::Protocol("That isn't a friend code.".into()))?;
        let txt = self.core.friend_code_used_record(&code)?;
        self.code_place()?.put(&code, &txt).await
    }
}

/// Keeps a code published until it expires or someone has used it.
async fn keep_published(net: std::sync::Weak<Net>, place: Place, code: String, txt: Vec<String>, made_at: i64, expires_at: i64) {
    // When a used marker was first seen: from then on there's a while for
    // the friend request to arrive.
    let mut marked: Option<std::time::Instant> = None;
    // The markers seen, to put back if a request arrives after the code was.
    let mut markers: Vec<Vec<String>> = Vec::new();
    while now_ms() < expires_at {
        let found = place.read(&code).await;
        if let Some(marker) = found.as_ref().filter(|t| friend_code::read_record(t, &code) == Some(FoundRecord::Used)) {
            marked.get_or_insert_with(std::time::Instant::now);
            if !markers.contains(marker) && markers.len() < MAX_MARKERS {
                markers.push(marker.clone());
            }
        }
        if !markers.is_empty() {
            let Some(net) = net.upgrade() else { return };
            let core = net.core.clone();
            let used = markers.iter().find(|m| {
                let by = friend_code::used_by(m, &code).map(|u| u.identity);
                core.asked_to_be_your_friend(by.as_deref(), made_at).unwrap_or(false)
            });
            if let Some(marker) = used {
                // The code may have been put back meanwhile.
                if found.as_ref() != Some(marker) {
                    if let Err(e) = place.put(&code, marker).await {
                        tracing::debug!(error = %e, "couldn't mark the friend code used");
                    }
                }
                net.friend_code_used();
                return;
            }
        }
        let waiting = marked.is_some_and(|at| at.elapsed() < place.believe_for());
        // The board keeps what's on it; the DHT needs telling again.
        let there = matches!(place, Place::Board(_)) && found.as_ref() == Some(&txt);
        if !waiting && !there {
            if let Err(e) = place.put(&code, &txt).await {
                tracing::debug!(error = %e, "couldn't publish the friend code");
            }
        }
        tokio::time::sleep(place.every()).await;
    }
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
