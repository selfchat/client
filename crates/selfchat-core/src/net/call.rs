//! Voice calls between two devices: ringing, answering, the audio itself
//! and hanging up. See `selfchat_proto::call` for the protocol.
//!
//! - **Ringing.** The caller sends `Ring` to every device of the friend at
//!   once. Each that answers `Ok` rings until the caller sends `CallEnd`, or
//!   for a while on its own if that never comes.
//! - **Answering.** The device that answers connects to the caller's device
//!   with the call protocol and says which call. The first one gets it; the
//!   caller tells the friend's other devices to stop ringing.
//! - **Audio.** 20 ms Opus packets as datagrams on that connection, which
//!   iroh keeps direct when it can and sends through a relay when it can't.
//! - **The end.** Either side closes the connection. The caller then leaves
//!   a record of the call in the chat; nobody answering leaves a missed
//!   call.
//!
//! One call at a time: a device in a call answers a ring with "busy".

use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, Mutex, Weak};
use std::time::{Duration, Instant};

use iroh::endpoint::{Connection, ConnectionError};
use iroh::TransportAddr;
use selfchat_proto::call::{self, Answer, Answered, AudioPacket, FRAME_SAMPLES, HANG_UP, LOST};
use selfchat_proto::dm::{self, CallEndReason, Request, Response};
use selfchat_proto::identity::DeviceCert;

use super::{device_of, endpoint_id, net_err, read_frame, Net, CONNECT_TIMEOUT};
use crate::audio::{
    level_db, quality_for, rms, tuning_for, AudioDevice, AudioPorts, EchoCanceller, JitterBuffer, JitterMeter, Next, NullAudio,
    QualityControl, Speaker, Tuning, VoiceDecoder, VoiceEncoder, FRAME_10MS, VOICE_BITRATE,
};
use crate::{now_ms, CallInfo, CallLevels, CallOutcome, CallQuality, CallState, CallStats, CallTrouble, CoreEvent, Error, Result};

/// Louder than this (dB below full scale) counts as talking.
/// Calls one person may start to you in a few minutes.
const MAX_RINGS_PER_WINDOW: usize = 5;
const RING_WINDOW_MS: i64 = 5 * 60 * 1000;

const TALKING_DB: f32 = -45.0;
/// How fast a held level falls back, in dB a 20 ms frame: about a quarter
/// second from talking to quiet, so the ring doesn't flicker between words.
const LEVEL_FALL_DB: f32 = 2.0;

/// The loudness of each side right now, held a moment.
struct Levels {
    mic: AtomicU32,
    speaker: AtomicU32,
}

impl Default for Levels {
    fn default() -> Self {
        Self { mic: AtomicU32::new((-90.0f32).to_bits()), speaker: AtomicU32::new((-90.0f32).to_bits()) }
    }
}

impl Levels {
    fn hold(cell: &AtomicU32, db: f32) {
        let was = f32::from_bits(cell.load(Ordering::Relaxed));
        cell.store(db.max(was - LEVEL_FALL_DB).to_bits(), Ordering::Relaxed);
    }

    fn get(cell: &AtomicU32) -> f32 {
        f32::from_bits(cell.load(Ordering::Relaxed))
    }
}

/// What a device answers a ring with when it's already on a call.
const BUSY: &str = "busy";

/// Whether a call's connection closed because it was lost, not because
/// someone hung up: the other side gave up on it (`LOST`), or it timed out,
/// was reset or failed.
fn connection_lost(reason: Option<ConnectionError>) -> bool {
    match reason {
        None | Some(ConnectionError::LocallyClosed) => false,
        Some(ConnectionError::ApplicationClosed(c)) => u64::from(c.error_code) == u64::from(LOST),
        Some(_) => true,
    }
}

/// How long to try reaching each of a friend's devices to ring it.
const RING_CONNECT_TIMEOUT: Duration = Duration::from_secs(8);
/// A ring stops on its own this long after the caller's limit, in case the
/// caller never says it's over.
const RING_GRACE: Duration = Duration::from_secs(15);
/// No audio from the other side for this long: the call is lost.
const SILENT_FOR: Duration = Duration::from_secs(15);
/// No microphone frames for this long: send silence so the call keeps going.
const MIC_QUIET: Duration = Duration::from_millis(100);
/// Most microphone audio to hold before dropping the oldest.
const MIC_MAX: usize = FRAME_SAMPLES * 5;
/// Speakers already holding this much: skip a packet to catch up.
const SPEAKER_AHEAD: usize = FRAME_SAMPLES * 6;
/// How often to look at the connection's path.
const PATH_EVERY: Duration = Duration::from_secs(1);

/// The call on this device.
pub(crate) struct CallSlot {
    info: CallInfo,
    /// Your call: the friend's devices that are ringing.
    rung: Vec<String>,
    /// Their device: the one ringing you, or the one on the call.
    device: Option<String>,
    conn: Option<Connection>,
    mic: Arc<AtomicBool>,
    /// You hear nothing from the call.
    deaf: Arc<AtomicBool>,
    /// Whether the microphone was on before you deafened, to put it back.
    mic_before_deaf: bool,
    /// Call details, once the call is on.
    stats: Option<CallStats>,
    /// Who's talking, once the audio runs.
    levels: Option<Arc<Levels>>,
}

impl CallSlot {
    fn new(info: CallInfo) -> Self {
        Self { info, rung: Vec::new(), device: None, conn: None, mic: Arc::new(AtomicBool::new(true)), deaf: Arc::new(AtomicBool::new(false)), mic_before_deaf: true, stats: None, levels: None }
    }

    fn is(&self, id: &str, outgoing: bool, state: CallState) -> bool {
        self.info.id == id && self.info.outgoing == outgoing && self.info.state == state
    }
}

/// Where the call's microphone and speakers come from.
pub(crate) struct CallAudio(pub(crate) Mutex<Arc<dyn AudioDevice>>);

impl Default for CallAudio {
    fn default() -> Self {
        Self(Mutex::new(Arc::new(NullAudio)))
    }
}

impl Net {
    fn slot<T>(&self, f: impl FnOnce(&mut Option<CallSlot>) -> T) -> T {
        f(&mut self.call.lock().unwrap_or_else(|p| p.into_inner()))
    }

    fn call_changed(&self) {
        self.core.emit(CoreEvent::Call);
    }

    /// The microphone and speakers calls use. Silence until set.
    pub fn set_audio_device(&self, device: Arc<dyn AudioDevice>) {
        *self.audio.0.lock().unwrap_or_else(|p| p.into_inner()) = device;
    }

    /// The call on this device right now, if any.
    pub fn current_call(&self) -> Option<CallInfo> {
        self.slot(|s| s.as_ref().map(|s| s.info.clone()))
    }

    /// The numbers behind the call that's on, for Call details. Updated
    /// once a second; `None` before the call starts.
    pub fn call_stats(&self) -> Option<CallStats> {
        self.slot(|s| s.as_ref().and_then(|s| s.stats.clone()))
    }

    /// Who's talking right now, while the call's audio runs.
    pub fn call_levels(&self) -> Option<CallLevels> {
        self.slot(|s| {
            let s = s.as_ref()?;
            let l = s.levels.as_ref()?;
            let mic_on = s.mic.load(Ordering::Relaxed);
            let mic = Levels::get(&l.mic);
            Some(CallLevels { me: mic_on && mic > TALKING_DB, them: Levels::get(&l.speaker) > TALKING_DB, microphone_db: mic })
        })
    }

    /// Calls the friend in a direct chat: rings all their devices. Returns
    /// once each has rung or couldn't be reached; fails if none rang, which
    /// leaves a missed call in the chat.
    pub async fn start_call(&self, chat_id: &str) -> Result<CallInfo> {
        let (friend, name) = self.core.call_friend(chat_id)?;
        let devices = self.core.typing_targets(chat_id)?;
        let cert = self.core.net_identity()?.cert;
        let id = uuid::Uuid::new_v4().simple().to_string();
        let info = CallInfo {
            id: id.clone(),
            chat_id: chat_id.to_owned(),
            friend_id: friend,
            friend_name: name.clone(),
            outgoing: true,
            state: CallState::Ringing,
            answered_at: None,
            microphone: true,
            deafened: false,
            direct: None,
            rtt_ms: None,
            problem: None,
            quality: None,
        };
        self.slot(|s| {
            if s.is_some() {
                return Err(Error::Protocol("You're already in a call.".into()));
            }
            *s = Some(CallSlot::new(info.clone()));
            Ok(())
        })?;
        self.call_changed();

        let req = Request::Ring { from: cert, chat: chat_id.to_owned(), call: id.clone() };
        let mut rings = tokio::task::JoinSet::new();
        for d in devices {
            let weak = self.weak();
            let req = req.clone();
            rings.spawn(async move {
                let (ok, busy) = match weak.upgrade() {
                    Some(n) => match n.request_within(&d, &req, RING_CONNECT_TIMEOUT).await {
                        Ok(Response::Ok) => (true, false),
                        Ok(Response::Error { message, .. }) => (false, message == BUSY),
                        _ => (false, false),
                    },
                    None => (false, false),
                };
                (d, ok, busy)
            });
        }
        let mut busy_devices = 0;
        while let Some(done) = rings.join_next().await {
            if let Ok((_, _, true)) = done {
                busy_devices += 1;
            }
            if let Ok((d, true, _)) = done {
                // Rang after the call moved on (answered elsewhere, or you
                // hung up): tell it straight away rather than let it ring.
                let late = self.slot(|s| match s.as_mut() {
                    Some(s) if s.is(&id, true, CallState::Ringing) => {
                        s.rung.push(d.clone());
                        None
                    }
                    Some(s) if s.info.id == id => Some(CallEndReason::Answered),
                    _ => Some(CallEndReason::Cancelled),
                });
                if let Some(reason) = late {
                    self.send_call_end(&id, vec![d], reason);
                }
            }
        }

        let nobody = self.slot(|s| s.as_ref().is_some_and(|s| s.is(&id, true, CallState::Ringing) && s.rung.is_empty()));
        if nobody {
            // Every device that answered at all was on another call: a busy tone.
            let trouble = (busy_devices > 0).then_some(CallTrouble::Busy);
            self.end_ringing(&id, CallOutcome::Missed, None, trouble);
            return Err(Error::Protocol(format!("{name} can't take a call right now.")));
        }
        let weak = self.weak();
        let ring_for = self.ring_for;
        let call_id = id.clone();
        tokio::spawn(async move {
            tokio::time::sleep(ring_for).await;
            if let Some(n) = weak.upgrade() {
                n.end_ringing(&call_id, CallOutcome::Missed, None, None);
            }
        });
        Ok(self.current_call().filter(|c| c.id == id).unwrap_or(info))
    }

    /// Your call stops ringing without being answered: tells the devices
    /// still ringing, and leaves the call in the chat. Does nothing if the
    /// call isn't ringing any more. `trouble` is told to the screen first,
    /// so it can play the right sound when the call goes.
    fn end_ringing(&self, id: &str, outcome: CallOutcome, except: Option<&str>, trouble: Option<CallTrouble>) {
        let Some(slot) = self.slot(|s| s.take_if(|s| s.is(id, true, CallState::Ringing))) else { return };
        if let Some(trouble) = trouble {
            self.core.emit(CoreEvent::CallTrouble { call_id: id.to_owned(), trouble });
        }
        self.call_changed();
        let others: Vec<String> = slot.rung.into_iter().filter(|d| Some(d.as_str()) != except).collect();
        self.send_call_end(id, others, CallEndReason::Cancelled);
        if let Err(e) = self.core.record_call(&slot.info.chat_id, outcome, 0) {
            tracing::warn!(error = %e, "couldn't save the call in its chat");
        }
    }

    /// Tells devices a call that hasn't started is over. Best effort.
    fn send_call_end(&self, id: &str, devices: Vec<String>, reason: CallEndReason) {
        let Ok(cert) = self.core.net_identity().map(|i| i.cert) else { return };
        for d in devices {
            let req = Request::CallEnd { from: cert.clone(), call: id.to_owned(), reason };
            let weak = self.weak();
            tokio::spawn(async move {
                if let Some(n) = weak.upgrade() {
                    let _ = n.request_within(&d, &req, RING_CONNECT_TIMEOUT).await;
                }
            });
        }
    }

    /// A friend's device rings this one.
    pub(super) fn handle_ring(&self, remote: &str, from: &DeviceCert, chat: &str, id: &str) -> Response {
        let name = match self.core.check_caller(remote, from, chat) {
            Ok(n) => n,
            Err(e) => return Response::Error { message: e.to_string(), retry: false },
        };
        // A friend can't keep you busy by ringing over and over.
        {
            let now = now_ms();
            let mut rings = self.rings.lock().expect("rings lock");
            rings.retain(|_, at| at.last().is_some_and(|t| now - t < RING_WINDOW_MS));
            let at = rings.entry(from.identity.clone()).or_default();
            at.retain(|t| now - t < RING_WINDOW_MS);
            if !at.is_empty() && at.len() >= MAX_RINGS_PER_WINDOW {
                return Response::Error { message: "busy".into(), retry: false };
            }
            at.push(now);
        }
        let busy = self.slot(|s| match s {
            Some(s) => s.info.id != id,
            None => {
                let mut slot = CallSlot::new(CallInfo {
                    id: id.to_owned(),
                    chat_id: chat.to_owned(),
                    friend_id: from.identity.clone(),
                    friend_name: name,
                    outgoing: false,
                    state: CallState::Ringing,
                    answered_at: None,
                    microphone: true,
                    deafened: false,
                    direct: None,
                    rtt_ms: None,
                    problem: None,
                    quality: None,
                });
                slot.device = Some(remote.to_owned());
                *s = Some(slot);
                false
            }
        });
        if busy {
            return Response::Error { message: BUSY.into(), retry: false };
        }
        self.call_changed();
        let weak = self.weak();
        let id = id.to_owned();
        let stop_after = self.ring_for + RING_GRACE;
        tokio::spawn(async move {
            tokio::time::sleep(stop_after).await;
            if let Some(n) = weak.upgrade() {
                if n.slot(|s| s.take_if(|s| s.is(&id, false, CallState::Ringing))).is_some() {
                    n.call_changed();
                }
            }
        });
        Response::Ok
    }

    /// A call that hadn't started is over: the caller gave up or another
    /// device answered (this one stops ringing), or they declined (yours).
    pub(super) fn handle_call_end(&self, remote: &str, from: &DeviceCert, id: &str, reason: CallEndReason) -> Response {
        if !from.verify() || from.device != remote {
            return Response::Error { message: "This device's certificate doesn't match the connection.".into(), retry: false };
        }
        let stopped = self.slot(|s| {
            s.take_if(|s| {
                s.is(id, false, CallState::Ringing)
                    && s.device.as_deref() == Some(remote)
                    && matches!(reason, CallEndReason::Cancelled | CallEndReason::Answered)
            })
            .is_some()
        });
        if stopped {
            self.call_changed();
        }
        let declined = reason == CallEndReason::Declined
            && self.slot(|s| s.as_ref().is_some_and(|s| s.is(id, true, CallState::Ringing) && s.info.friend_id == from.identity));
        if declined {
            self.end_ringing(id, CallOutcome::Declined, Some(remote), Some(CallTrouble::Declined));
        }
        Response::Ok
    }

    /// Answers the call ringing this device.
    pub async fn answer_call(&self) -> Result<()> {
        let (id, device, mic) = self.slot(|s| match s.as_mut() {
            Some(s) if !s.info.outgoing && s.info.state == CallState::Ringing => {
                s.info.state = CallState::Connecting;
                Ok((s.info.id.clone(), s.device.clone().unwrap_or_default(), s.mic.clone()))
            }
            _ => Err(Error::Protocol("There's no call to answer.".into())),
        })?;
        self.call_changed();
        let cert = self.core.net_identity()?.cert;
        let reached = async {
            let eid = endpoint_id(&device)?;
            let conn = tokio::time::timeout(CONNECT_TIMEOUT, self.endpoint.connect(eid, call::ALPN))
                .await
                .map_err(|_| Error::Protocol("Their device didn't answer.".into()))?
                .map_err(net_err)?;
            let (mut send, mut recv) = conn.open_bi().await.map_err(net_err)?;
            send.write_all(&dm::encode_frame(&Answer { from: cert, call: id.clone() })?).await.map_err(net_err)?;
            let _ = send.finish();
            let reply: Answered = dm::decode_frame_body(&read_frame(&mut recv).await?)?;
            Ok::<_, Error>((conn, reply))
        }
        .await;
        match reached {
            Ok((conn, Answered::Ok)) => {
                let live = self.slot(|s| match s.as_mut() {
                    Some(s) if s.is(&id, false, CallState::Connecting) => {
                        s.info.state = CallState::Active;
                        s.info.answered_at = Some(now_ms());
                        s.conn = Some(conn.clone());
                        true
                    }
                    _ => false,
                });
                if !live {
                    // You hung up while it was connecting.
                    conn.close(HANG_UP.into(), b"hang up");
                    return Ok(());
                }
                self.call_changed();
                tokio::spawn(run_call(self.weak(), conn, id, mic));
                Ok(())
            }
            Ok((conn, Answered::Gone)) => {
                conn.close(HANG_UP.into(), b"gone");
                self.forget_call(&id);
                Err(Error::Protocol("The call has already ended.".into()))
            }
            Err(e) => {
                tracing::debug!(error = %e, "couldn't answer the call");
                self.forget_call(&id);
                Err(Error::Protocol("Couldn't reach their device to answer.".into()))
            }
        }
    }

    fn forget_call(&self, id: &str) {
        if self.slot(|s| s.take_if(|s| s.info.id == id)).is_some() {
            self.call_changed();
        }
    }

    /// Declines the call ringing this device. Your other devices stop
    /// ringing once the caller hears.
    pub fn decline_call(&self) {
        let Some(slot) = self.slot(|s| s.take_if(|s| !s.info.outgoing && s.info.state == CallState::Ringing)) else { return };
        self.call_changed();
        self.send_call_end(&slot.info.id, slot.device.into_iter().collect(), CallEndReason::Declined);
    }

    /// Hangs up: ends the call, stops your call ringing, or declines one
    /// ringing you.
    pub fn hang_up(&self) {
        let Some((id, outgoing, state, conn)) =
            self.slot(|s| s.as_ref().map(|s| (s.info.id.clone(), s.info.outgoing, s.info.state, s.conn.clone())))
        else {
            return;
        };
        match (outgoing, state, conn) {
            (true, CallState::Ringing, _) => self.end_ringing(&id, CallOutcome::Missed, None, None),
            (false, CallState::Ringing, _) => self.decline_call(),
            // The call's task notices, tidies up and leaves the record.
            (_, _, Some(conn)) => conn.close(HANG_UP.into(), b"hang up"),
            (_, _, None) => self.forget_call(&id),
        }
    }

    /// Lets your voice reach the call, or stops it. Turning it on while
    /// deafened lets you hear the call again too.
    pub fn set_microphone(&self, on: bool) {
        let changed = self.slot(|s| match s.as_mut() {
            Some(s) if s.info.microphone != on || (on && s.info.deafened) => {
                s.mic.store(on, Ordering::Relaxed);
                s.info.microphone = on;
                if on {
                    s.deaf.store(false, Ordering::Relaxed);
                    s.info.deafened = false;
                }
                true
            }
            _ => false,
        });
        if changed {
            self.call_changed();
        }
    }

    /// Stops you hearing the call, and turns your microphone off while you
    /// can't hear. Undeafening puts the microphone back how it was.
    pub fn set_deafened(&self, on: bool) {
        let changed = self.slot(|s| match s.as_mut() {
            Some(s) if s.info.deafened != on => {
                let mic = if on {
                    s.mic_before_deaf = s.info.microphone;
                    false
                } else {
                    s.mic_before_deaf
                };
                s.deaf.store(on, Ordering::Relaxed);
                s.info.deafened = on;
                s.mic.store(mic, Ordering::Relaxed);
                s.info.microphone = mic;
                true
            }
            _ => false,
        });
        if changed {
            self.call_changed();
        }
    }

    /// A device answering your call, on the call protocol.
    pub(super) async fn serve_call(&self, conn: Connection) {
        let remote = device_of(&conn.remote_id());
        let answer = async {
            let (send, mut recv) = conn.accept_bi().await.ok()?;
            let answer: Answer = dm::decode_frame_body(&read_frame(&mut recv).await.ok()?).ok()?;
            Some((send, answer))
        };
        let Ok(Some((mut send, answer))) = tokio::time::timeout(Duration::from_secs(10), answer).await else {
            conn.close(HANG_UP.into(), b"no answer");
            return;
        };
        let real = answer.from.verify() && answer.from.device == remote;
        // Only a device that was rung answers, and only while its person is
        // still someone you'd take a call from (not blocked since).
        let chat = self.slot(|s| s.as_ref().map(|s| s.info.chat_id.clone()));
        let allowed = real && chat.is_some_and(|c| self.core.check_caller(&remote, &answer.from, &c).is_ok());
        let taken = self.slot(|s| match s.as_mut() {
            Some(s)
                if allowed
                    && s.is(&answer.call, true, CallState::Ringing)
                    && s.info.friend_id == answer.from.identity
                    && s.rung.contains(&remote) =>
            {
                s.info.state = CallState::Active;
                s.info.answered_at = Some(now_ms());
                s.device = Some(remote.clone());
                s.conn = Some(conn.clone());
                Some((s.rung.iter().filter(|d| **d != remote).cloned().collect::<Vec<_>>(), s.mic.clone()))
            }
            _ => None,
        });
        let reply = if taken.is_some() { Answered::Ok } else { Answered::Gone };
        if let Ok(frame) = dm::encode_frame(&reply) {
            let _ = send.write_all(&frame).await;
            let _ = send.finish();
        }
        let Some((others, mic)) = taken else {
            // Let the reply arrive; they close the connection when it does.
            let _ = tokio::time::timeout(Duration::from_secs(3), conn.closed()).await;
            return;
        };
        self.call_changed();
        self.send_call_end(&answer.call, others, CallEndReason::Answered);
        run_call(self.weak(), conn, answer.call, mic).await;
    }

    /// Notes whether the call is direct, and its round-trip time.
    fn update_path(&self, id: &str, conn: &Connection) {
        let paths = conn.paths();
        let Some(path) = paths.iter().find(|p| p.is_selected()) else { return };
        let direct = Some(path.is_ip());
        let rtt = u32::try_from(path.rtt().as_millis()).ok();
        let changed = self.slot(|s| match s.as_mut() {
            Some(s) if s.info.id == id => {
                // Round-trip times wobble; only tell the screen about real changes.
                let rtt_moved = match (s.info.rtt_ms, rtt) {
                    (Some(a), Some(b)) => a.abs_diff(b) > 20,
                    (a, b) => a != b,
                };
                let changed = s.info.direct != direct || rtt_moved;
                s.info.direct = direct;
                if rtt_moved {
                    s.info.rtt_ms = rtt;
                }
                changed
            }
            _ => false,
        });
        if changed {
            self.call_changed();
        }
    }

    fn set_call_problem(&self, id: &str, problem: String) {
        self.slot(|s| {
            if let Some(s) = s.as_mut().filter(|s| s.info.id == id) {
                s.info.problem = Some(problem);
            }
        });
        self.call_changed();
    }

    /// The call is over: forget it, and as the caller, leave it in the chat.
    /// `lost` when the connection dropped rather than someone hanging up.
    fn call_over(&self, id: &str, lost: bool) {
        let Some(slot) = self.slot(|s| s.take_if(|s| s.info.id == id)) else { return };
        if lost {
            self.core.emit(CoreEvent::CallTrouble { call_id: id.to_owned(), trouble: CallTrouble::Dropped });
        }
        self.call_changed();
        if slot.info.outgoing {
            let talked = slot.info.answered_at.map(|t| (now_ms() - t).max(0) as u64).unwrap_or(0);
            if let Err(e) = self.core.record_call(&slot.info.chat_id, CallOutcome::Answered, talked) {
                tracing::warn!(error = %e, "couldn't save the call in its chat");
            }
        }
    }
}

/// Runs a call's audio until the connection closes.
async fn run_call(net: Weak<Net>, conn: Connection, id: String, mic_on: Arc<AtomicBool>) {
    let Some(n) = net.upgrade() else { return };
    let device = n.audio.0.lock().unwrap_or_else(|p| p.into_inner()).clone();
    let ports = match device.open() {
        Ok(p) => p,
        Err(problem) => {
            n.set_call_problem(&id, problem);
            NullAudio.open().expect("silence always opens")
        }
    };
    let (encoder, decoder) = match (VoiceEncoder::new(), VoiceDecoder::new()) {
        (Ok(e), Ok(d)) => (e, d),
        _ => {
            n.set_call_problem(&id, "This device can't encode the call's audio.".into());
            conn.close(LOST.into(), b"no codec");
            n.call_over(&id, false);
            return;
        }
    };
    drop(n);
    let AudioPorts { mic, speaker, guard } = ports;
    let aec = Arc::new(Mutex::new(EchoCanceller::default()));
    let jitter = Arc::new(Mutex::new(JitterBuffer::default()));
    let heard = Arc::new(Mutex::new(Instant::now()));
    let meter = Arc::new(Mutex::new(Meter::default()));
    let levels = Arc::new(Levels::default());
    let tuning: Arc<Mutex<Option<Tuning>>> = Arc::new(Mutex::new(None));
    let deaf = net
        .upgrade()
        .and_then(|n| {
            n.slot(|s| {
                s.as_mut().filter(|s| s.info.id == id).map(|s| {
                    s.levels = Some(levels.clone());
                    s.deaf.clone()
                })
            })
        })
        .unwrap_or_default();
    let watched = Watched { jitter: jitter.clone(), heard: heard.clone(), meter: meter.clone(), speaker: speaker.clone(), tuning: tuning.clone() };

    // `watch_call` only returns after closing a call that went silent.
    let silent = tokio::select! {
        _ = conn.closed() => false,
        _ = send_audio(&conn, mic, encoder, aec.clone(), mic_on, meter.clone(), levels.clone(), tuning) => false,
        _ = receive_audio(&conn, jitter.clone(), heard, meter.clone()) => false,
        _ = play_audio(&speaker, decoder, aec, jitter, meter, levels, deaf) => false,
        _ = watch_call(&net, &conn, &id, watched) => true,
    };
    // Read before closing it here. Whichever task noticed first, the
    // connection says why.
    let lost = silent || connection_lost(conn.close_reason());
    conn.close(HANG_UP.into(), b"hang up");
    drop(guard);
    if let Some(n) = net.upgrade() {
        n.call_over(&id, lost);
    }
}

/// What the audio tasks count for Call details.
#[derive(Default)]
struct Meter {
    sent: u64,
    microphone: Level,
    speaker: Level,
    arrivals: JitterMeter,
}

/// Loudness over a stretch of audio.
#[derive(Default)]
struct Level {
    squares: f64,
    samples: u64,
}

impl Level {
    fn add(&mut self, audio: &[f32]) {
        self.squares += audio.iter().map(|s| f64::from(*s) * f64::from(*s)).sum::<f64>();
        self.samples += audio.len() as u64;
    }

    /// The loudness since last asked, in dB; `None` if nothing was added.
    fn take(&mut self) -> Option<f32> {
        let level = (self.samples > 0).then(|| level_db((self.squares / self.samples as f64).sqrt() as f32));
        *self = Self::default();
        level
    }
}

/// What the watcher reads from the audio tasks.
struct Watched {
    jitter: Arc<Mutex<JitterBuffer>>,
    heard: Arc<Mutex<Instant>>,
    meter: Arc<Mutex<Meter>>,
    speaker: Arc<Speaker>,
    /// The voice's settings for the connection now, for the sender to pick up.
    tuning: Arc<Mutex<Option<Tuning>>>,
}

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|p| p.into_inner())
}

/// Microphone to datagrams, every 20 ms. Sends silence while the microphone
/// is off, and while it's quiet so the other side knows the call is alive.
#[allow(clippy::too_many_arguments)] // each is one part of the call's audio
async fn send_audio(
    conn: &Connection,
    mut mic: tokio::sync::mpsc::Receiver<Vec<f32>>,
    mut encoder: VoiceEncoder,
    aec: Arc<Mutex<EchoCanceller>>,
    mic_on: Arc<AtomicBool>,
    meter: Arc<Mutex<Meter>>,
    levels: Arc<Levels>,
    tuning: Arc<Mutex<Option<Tuning>>>,
) {
    let mut tick = tokio::time::interval(Duration::from_millis(call::FRAME_MS as u64));
    tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    let mut pending: Vec<f32> = Vec::with_capacity(MIC_MAX);
    let mut last_frame = Instant::now();
    let mut seq: u32 = 0;
    loop {
        tick.tick().await;
        // The connection's quality changed: retune the voice.
        if let Some(t) = lock(&tuning).take() {
            encoder.tune(t);
        }
        while let Ok(mut frame) = mic.try_recv() {
            if frame.len() != FRAME_10MS {
                continue;
            }
            lock(&aec).capture(&mut frame);
            pending.extend_from_slice(&frame);
            last_frame = Instant::now();
        }
        let over = pending.len().saturating_sub(MIC_MAX);
        pending.drain(..over);
        let mut frames: Vec<Vec<f32>> = Vec::new();
        while pending.len() >= FRAME_SAMPLES && frames.len() < 2 {
            frames.push(pending.drain(..FRAME_SAMPLES).collect());
        }
        if frames.is_empty() && last_frame.elapsed() > MIC_QUIET {
            frames.push(vec![0.0; FRAME_SAMPLES]);
        }
        for mut frame in frames {
            let on = mic_on.load(Ordering::Relaxed);
            // The level shows even while muted, for the input meter.
            Levels::hold(&levels.mic, level_db(rms(&frame)));
            if !on {
                frame.fill(0.0);
            }
            if let Some(opus) = encoder.encode(&frame) {
                let _ = conn.send_datagram(AudioPacket { seq, opus: &opus }.encode().into());
                seq = seq.wrapping_add(1);
                let mut m = lock(&meter);
                m.sent += 1;
                if on {
                    m.microphone.add(&frame);
                }
            }
        }
    }
}

/// Datagrams into the jitter buffer.
async fn receive_audio(conn: &Connection, jitter: Arc<Mutex<JitterBuffer>>, heard: Arc<Mutex<Instant>>, meter: Arc<Mutex<Meter>>) {
    while let Ok(datagram) = conn.read_datagram().await {
        if let Some(p) = AudioPacket::decode(&datagram) {
            let now = Instant::now();
            lock(&jitter).push(p.seq, p.opus.to_vec());
            lock(&meter).arrivals.observe(p.seq, now);
            *lock(&heard) = now;
        }
    }
}

/// The jitter buffer to the speakers, every 20 ms.
async fn play_audio(
    speaker: &crate::audio::Speaker,
    mut decoder: VoiceDecoder,
    aec: Arc<Mutex<EchoCanceller>>,
    jitter: Arc<Mutex<JitterBuffer>>,
    meter: Arc<Mutex<Meter>>,
    levels: Arc<Levels>,
    deaf: Arc<AtomicBool>,
) {
    let mut tick = tokio::time::interval(Duration::from_millis(call::FRAME_MS as u64));
    tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    loop {
        tick.tick().await;
        if speaker.buffered() > SPEAKER_AHEAD {
            continue;
        }
        let next = lock(&jitter).pop();
        let mut pcm = match next {
            Next::Packet(p) => decoder.decode(Some(&p)),
            Next::Lost => decoder.decode(None),
            Next::Wait => continue,
        };
        // Who's talking still shows while you're deafened.
        Levels::hold(&levels.speaker, level_db(rms(&pcm)));
        // Deafened: keep decoding so the voice picks up cleanly, play silence.
        if deaf.load(Ordering::Relaxed) {
            pcm.fill(0.0);
        }
        {
            let mut aec = lock(&aec);
            for half in pcm.chunks(FRAME_10MS) {
                aec.render(half);
            }
        }
        lock(&meter).speaker.add(&pcm);
        speaker.push(&pcm);
    }
}

/// Keeps the path and Call details up to date, and ends a call that went
/// silent.
async fn watch_call(net: &Weak<Net>, conn: &Connection, id: &str, w: Watched) {
    let mut last = (Instant::now(), 0u64, 0u64);
    let mut control = QualityControl::default();
    let mut tuned = tuning_for(CallQuality::Good);
    tuned.bitrate = VOICE_BITRATE;
    // What the last second's loss is measured against: (network packets
    // lost, audio sent, audio missing, audio expected) so far.
    let mut before = (0u32, 0u32, 0u32, 0u32);
    loop {
        if let Some(n) = net.upgrade() {
            n.update_path(id, conn);
            let mut stats = call_stats(conn, &w, &mut last);
            // How well the connection did this second, both ways: our audio
            // getting through (the network's losses), and theirs reaching us.
            let missing = stats.audio_lost + stats.audio_late;
            let expected = missing + stats.audio_received;
            let pct = |part: u32, whole: u32| if whole == 0 { 0.0 } else { part as f32 * 100.0 / whole as f32 };
            let out_loss = pct(stats.network_lost.saturating_sub(before.0), stats.audio_sent.saturating_sub(before.1));
            let in_loss = pct(missing.saturating_sub(before.2), expected.saturating_sub(before.3));
            before = (stats.network_lost, stats.audio_sent, missing, expected);
            let quality = control.observe(quality_for(stats.rtt_ms, stats.jitter_ms, out_loss.max(in_loss)));
            // Through a relay the voice stays at Good's bitrate at most:
            // relays limit how fast each device may send.
            let relayed = !conn.paths().iter().find(|p| p.is_selected()).is_some_and(|p| p.is_ip());
            let want = tuning_for(relay_cap(quality, relayed));
            if want != tuned {
                tuned = want;
                *lock(&w.tuning) = Some(want);
            }
            stats.quality = Some(quality);
            stats.bitrate_kbps = tuned.bitrate / 1000;
            stats.codec = format!("Opus {} kbps, {} kHz mono, {} ms", tuned.bitrate / 1000, call::SAMPLE_RATE / 1000, call::FRAME_MS);
            let changed = n.slot(|s| match s.as_mut().filter(|s| s.info.id == id) {
                Some(s) => {
                    s.stats = Some(stats);
                    let changed = s.info.quality != Some(quality);
                    s.info.quality = Some(quality);
                    changed
                }
                None => false,
            });
            if changed {
                n.call_changed();
            }
        }
        tokio::time::sleep(PATH_EVERY).await;
        if lock(&w.heard).elapsed() > SILENT_FOR {
            conn.close(LOST.into(), b"lost");
            return;
        }
    }
}

/// The quality the voice is tuned for: Excellent drops to Good through a
/// relay, which limits how fast each device may send.
fn relay_cap(quality: CallQuality, relayed: bool) -> CallQuality {
    if relayed && quality == CallQuality::Excellent {
        CallQuality::Good
    } else {
        quality
    }
}

/// Works out Call details. `last` is when they were last worked out and the
/// bytes sent and received then, for the rates.
fn call_stats(conn: &Connection, w: &Watched, last: &mut (Instant, u64, u64)) -> CallStats {
    let now = Instant::now();
    let totals = conn.stats();
    let (sent_bytes, received_bytes) = (totals.udp_tx.bytes, totals.udp_rx.bytes);
    let secs = now.duration_since(last.0).as_secs_f32().max(0.001);
    let kbps = |now: u64, then: u64| (now.saturating_sub(then) as f32 * 8.0 / 1000.0 / secs * 10.0).round() / 10.0;
    let (send_kbps, receive_kbps) = (kbps(sent_bytes, last.1), kbps(received_bytes, last.2));
    *last = (now, sent_bytes, received_bytes);

    let paths = conn.paths();
    let path = paths.iter().find(|p| p.is_selected());
    let path_stats = path.as_ref().map(|p| p.stats());
    let remote = path.as_ref().and_then(|p| match p.remote_addr() {
        TransportAddr::Ip(a) => Some(a.to_string()),
        TransportAddr::Relay(url) => url.host_str().map(str::to_owned),
        _ => None,
    });

    let (counts, depth) = {
        let j = lock(&w.jitter);
        (j.counts(), j.depth())
    };
    let (sent, microphone_db, speaker_db, jitter_ms) = {
        let mut m = lock(&w.meter);
        (m.sent, m.microphone.take(), m.speaker.take(), m.arrivals.jitter_ms())
    };
    let expected = counts.received + counts.late + counts.lost;
    let to_u32 = |n: u64| u32::try_from(n).unwrap_or(u32::MAX);
    let frame_ms = call::FRAME_MS;
    CallStats {
        direct: path.as_ref().map(|p| p.is_ip()),
        remote,
        rtt_ms: path.as_ref().and_then(|p| u32::try_from(p.rtt().as_millis()).ok()),
        mtu: path_stats.as_ref().map(|p| u32::from(p.current_mtu)),
        congestion_window_kb: path_stats.as_ref().map(|p| to_u32(p.cwnd / 1024)),
        network_lost: to_u32(totals.lost_packets),
        send_kbps,
        receive_kbps,
        audio_sent: to_u32(sent),
        audio_received: to_u32(counts.received),
        audio_lost: to_u32(counts.lost),
        audio_late: to_u32(counts.late),
        loss_percent: if expected == 0 { 0.0 } else { ((counts.lost + counts.late) as f32 * 1000.0 / expected as f32).round() / 10.0 },
        jitter_ms: (jitter_ms * 10.0).round() / 10.0,
        buffer_ms: to_u32(depth as u64) * frame_ms,
        speaker_buffer_ms: to_u32(w.speaker.buffered() as u64 * 1000 / u64::from(call::SAMPLE_RATE)),
        concealed: to_u32(counts.concealed),
        microphone_db,
        speaker_db,
        codec: format!("Opus {} kbps, {} kHz mono, {frame_ms} ms", VOICE_BITRATE / 1000, call::SAMPLE_RATE / 1000),
        bitrate_kbps: VOICE_BITRATE / 1000,
        quality: None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_relay_caps_the_voice_at_good() {
        assert_eq!(relay_cap(CallQuality::Excellent, true), CallQuality::Good);
        assert_eq!(relay_cap(CallQuality::Excellent, false), CallQuality::Excellent);
        assert_eq!(relay_cap(CallQuality::Fair, true), CallQuality::Fair, "lower stays as it is");
    }
}
