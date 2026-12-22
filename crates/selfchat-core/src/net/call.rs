//! Voice calls between devices: ringing, answering, the audio itself and
//! hanging up. See `selfchat_proto::call` for the protocol.
//!
//! - **Ringing.** The caller sends `Ring` to every device of the friend (or,
//!   in a group, of every member) at once. Each that answers `Ok` rings
//!   until the caller sends `CallEnd`, or for a while on its own if that
//!   never comes.
//! - **Answering.** The device that answers connects to the caller's device
//!   with the call protocol and says which call. In a direct call the first
//!   one gets it. In a group call each person's first device gets it, and
//!   is told who else is in the call, so it connects to them too.
//! - **Audio.** 20 ms Opus packets as datagrams on each connection, which
//!   iroh keeps direct when it can and sends through a relay when it can't.
//!   A call has one connection to every other device in it (one, in a direct
//!   call). Your voice is encoded once and sent on all of them; each
//!   incoming voice has its own jitter buffer and decoder, and they're
//!   mixed into your speaker.
//! - **The end.** Hanging up closes all of your connections: in a direct
//!   call that ends it, in a group call it goes on for the others. The last
//!   one to leave leaves a record of the call in the chat; nobody answering
//!   leaves a missed call.
//!
//! - **Reconnecting.** A connection that drops (not hung up) is dialled again
//!   for a short while, by the device whose id sorts first; the other waits
//!   for it. The call shows as reconnecting when nobody is left connected, and
//!   ends as dropped only if nobody comes back.
//!
//! One call at a time: a device in a call answers a ring with "busy".

use std::collections::{HashMap, HashSet};
use std::net::IpAddr;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, Weak};
use std::time::{Duration, Instant};

use iroh::endpoint::{Connection, ConnectionError, LocalTransportAddr};
use iroh::{EndpointAddr, TransportAddr};
use selfchat_proto::call::{
    self, Answer, Answered, AudioPacket, CallDevice, KeyframeRequest, NetworkPacket, SharedSound, StatusPacket, VideoCodec, VideoCodecsPacket, VideoFrame, VideoTrack,
    FRAME_SAMPLES, HANG_UP, LOST, MAX_GROUP_CALL,
};
use selfchat_proto::dm::{self, CallEndReason, Request, Response};
use selfchat_proto::identity::DeviceCert;
use tokio::sync::Notify;

use super::{device_of, endpoint_id, is_tailscale, net_err, read_frame, Net, CONNECT_TIMEOUT};
use crate::audio::{
    level_db, newest_frames, quality_for, rms, tuning_for, AudioDevice, AudioPorts, JitterBuffer, JitterCounts, JitterMeter, LinkSecond, LinkWindow, MicTest, Next, NullAudio, QualityControl,
    Speaker, Tuning, VoiceDecoder, VoiceEncoder, VoiceGate, VoiceProcessor, FRAME_10MS, VOICE_BITRATE,
};
use crate::calls::CallTarget;

// Voice channels on community servers, which take the call slot too.
#[path = "voice_channel.rs"]
mod voice_channel;
use crate::{
    now_ms, CallInfo, CallLevels, CallOutcome, CallPerson, CallQuality, CallState, CallStats, CallTrouble, ConnectionStats, CoreEvent, Error,
    IpVersion, VoiceNotice, MicTestLevels, NetworkKind, NetworkStatus, RelayReason, Result,
};

/// Calls one person may start to you in a few minutes.
const MAX_RINGS_PER_WINDOW: usize = 5;
const RING_WINDOW_MS: i64 = 5 * 60 * 1000;

/// Louder than this (dB below full scale) counts as talking.
const TALKING_DB: f32 = -45.0;
/// How fast a held level falls back, in dB a 20 ms frame: about a quarter
/// second from talking to quiet, so the ring doesn't flicker between words.
const LEVEL_FALL_DB: f32 = 2.0;

/// The loudness of this device's microphone and of what it plays, held a moment.
struct Levels {
    mic: AtomicU32,
    speaker: AtomicU32,
    /// With voice activity, how loud you need to be to be sent.
    threshold: AtomicU32,
    /// Your voice is being sent: talking, or holding your push to talk key.
    sending: AtomicBool,
}

impl Default for Levels {
    fn default() -> Self {
        Self {
            mic: AtomicU32::new(quiet()),
            speaker: AtomicU32::new(quiet()),
            threshold: AtomicU32::new(quiet()),
            sending: AtomicBool::new(false),
        }
    }
}

fn quiet() -> u32 {
    (-90.0f32).to_bits()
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
/// How long to try reaching a device already in a group call, and how long
/// to wait for its reply once connected.
const JOIN_CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
const REPLY_TIMEOUT: Duration = Duration::from_secs(10);
/// A ring stops on its own this long after the caller's limit, in case the
/// caller never says it's over.
const RING_GRACE: Duration = Duration::from_secs(15);
/// How often a call rings devices it couldn't reach yet, while they wake.
const RING_AGAIN: Duration = Duration::from_secs(3);
/// A connection that has sent nothing for this long may be replaced by a new
/// one from the same device: it dialled again because it lost us.
const STALE_AFTER: Duration = Duration::from_secs(2);
/// How long one try at getting a dropped connection back may take, and the
/// pause between tries.
const REDIAL_TIMEOUT: Duration = Duration::from_secs(5);
const REDIAL_PAUSE: Duration = Duration::from_millis(500);
/// No microphone frames for this long: send silence so the call keeps going.
const MIC_QUIET: Duration = Duration::from_millis(100);
/// Most microphone audio to hold before dropping the oldest.
const MIC_MAX: usize = FRAME_SAMPLES * 5;
/// Audio the speakers are kept topped up to. Playback fills up to this on
/// every tick rather than adding one packet per tick: timers can fire late
/// (every 15.6 ms at best on Windows, so a 20 ms tick often lands at 31 ms),
/// and one packet per late tick starves the speakers, which then play gaps
/// of silence between bits of voice and sound robotic.
const SPEAKER_TARGET: usize = FRAME_SAMPLES * 4;
/// Most packets to play in one tick, so a late tick catches up without a
/// burst after a long stall.
const PLAY_PER_TICK: usize = 4;
/// How often to look at the connections' paths.
const PATH_EVERY: Duration = Duration::from_secs(1);
/// Alone in a group call (everyone else left) for this long: the call is over
/// for you. Long enough for two devices that connected to each other at once
/// to settle on one connection.
const ALONE_GRACE: Duration = Duration::from_secs(3);
/// Who's in the call must stay the same this long before the group is told,
/// so people joining at once make one message.
const PEOPLE_SETTLE: Duration = Duration::from_millis(500);
/// People in a group call tell the group again this often, so the call
/// doesn't look over (the group treats a call nobody has mentioned for an
/// hour as over).
const PEOPLE_REFRESH: Duration = Duration::from_secs(20 * 60);
/// The most addresses taken from a device in a group call's list of devices.
const MAX_ADDRS: usize = 8;

/// How long a device hanging up a group call waits to hear who else is.
const LEAVE_SETTLE: Duration = Duration::from_millis(300);

/// One other device in the call: its connection, and the voice from it.
struct Peer {
    cert: DeviceCert,
    conn: Connection,
    /// The device that opened this connection.
    opener: String,
    jitter: Mutex<JitterBuffer>,
    decoder: Mutex<VoiceDecoder>,
    /// When audio last arrived.
    heard: Mutex<Instant>,
    arrivals: Mutex<JitterMeter>,
    /// How loud they are, held a moment.
    level: AtomicU32,
    /// What they last told us about their microphone and sound.
    /// Their microphone and sound, and whether they're hanging up
    /// ([`StatusPacket`]).
    status: Mutex<StatusPacket>,
    /// What they last told us about their network ([`NetworkPacket`]), to
    /// say why the connection is relayed. `None` from apps before 0.25.
    network: Mutex<Option<NetworkPacket>>,
    /// This connection was given up on for a lack of audio.
    lost: AtomicBool,
    /// They said they hung up, however the connection closes.
    hung_up: AtomicBool,
    /// How well the connection is doing, once known.
    quality: Mutex<Option<CallQuality>>,
    /// How your voice is sent to this device: the bitrate and protection
    /// its own connection can carry, so one weak connection in a group call
    /// doesn't lower the voice for everyone.
    tuning: Mutex<Tuning>,
    /// Where the device was last reached, to dial it again if it drops.
    addrs: Mutex<Vec<String>>,
    watch: Mutex<PeerWatch>,
    /// Your video on its way to this device, for each track.
    video_out: Mutex<[TrackOut; 2]>,
    /// The video codecs this device can decode, once it says.
    codecs: Mutex<Vec<VideoCodec>>,
    /// The sound of what they share, while it comes, apart from their voice.
    shared: Mutex<Option<Arc<voice_channel::Heard>>>,
}

/// Frames of one of your tracks on their way to one device.
struct TrackOut {
    /// Streams still being written.
    in_flight: Arc<AtomicUsize>,
    /// A frame was skipped (or none sent yet): the frames after it can't be
    /// decoded, so wait for a keyframe.
    need_key: bool,
    /// The device asked for a keyframe and hasn't been sent one since.
    asked: bool,
    /// When the last keyframe went.
    last_key: Option<Instant>,
    /// How often asking gets one, at most.
    answer_every: Duration,
}

/// What to do with the next frame of a track for one device.
#[derive(Debug, PartialEq, Eq)]
enum NextFrame {
    Send,
    /// It can't use this one: the window should make a keyframe.
    WantKey,
    /// Its connection can't keep up.
    Skip,
}

impl TrackOut {
    /// Decides about a frame, at `now`. A device that asked for a keyframe
    /// gets one at most every `answer_every`; until then frames go as usual.
    fn next(&mut self, keyframe: bool, now: Instant) -> NextFrame {
        if self.asked && self.last_key.is_none_or(|t| now.duration_since(t) >= self.answer_every) {
            self.need_key = true;
        }
        if self.need_key && !keyframe {
            return NextFrame::WantKey;
        }
        if self.in_flight.load(Ordering::Relaxed) >= VIDEO_IN_FLIGHT {
            self.need_key = true;
            return NextFrame::Skip;
        }
        self.need_key = false;
        if keyframe {
            self.asked = false;
            self.last_key = Some(now);
        }
        NextFrame::Send
    }
}

impl Default for TrackOut {
    fn default() -> Self {
        Self { in_flight: Arc::new(AtomicUsize::new(0)), need_key: true, asked: false, last_key: None, answer_every: ANSWER_KEYFRAME_EVERY }
    }
}

/// Frames of one track allowed on their way to one device at once. More
/// than this, and the connection can't keep up: frames are skipped until
/// the next keyframe, so the video gets choppy but never falls behind.
const VIDEO_IN_FLIGHT: usize = 6;
/// How often one device asking for keyframes gets one, at most: each is
/// large, and crowds out the rest.
const ANSWER_KEYFRAME_EVERY: Duration = Duration::from_secs(1);

fn track_index(t: VideoTrack) -> usize {
    match t {
        VideoTrack::Camera => 0,
        VideoTrack::Screen => 1,
    }
}

/// Your camera and screen in the current call: on or off, and the codecs
/// this device can decode, to tell the others.
#[derive(Default)]
pub(crate) struct VideoSwitches {
    camera: AtomicBool,
    screen: AtomicBool,
    decodes: Mutex<Vec<VideoCodec>>,
}

impl VideoSwitches {
    fn on(&self, t: VideoTrack) -> bool {
        match t {
            VideoTrack::Camera => self.camera.load(Ordering::Relaxed),
            VideoTrack::Screen => self.screen.load(Ordering::Relaxed),
        }
    }
}

/// Where video from the call goes: a function given each frame as bytes,
/// the sender's identity first (one length byte, then the identity), then
/// the whole [`VideoFrame`] stream as it arrived.
#[derive(Default)]
pub(crate) struct VideoSink(Mutex<Option<VideoSinkFn>>);

/// What [`VideoSink`] calls with each frame.
type VideoSinkFn = Arc<dyn Fn(Vec<u8>) + Send + Sync>;

/// A device whose connection dropped, while it's being got back.
struct Lost {
    cert: DeviceCert,
    addrs: Vec<String>,
    /// What they last said about their microphone and sound.
    status: StatusPacket,
    /// Told apart from an earlier drop of the same device.
    since: Instant,
}

/// What the watcher keeps for each connection between looks.
struct PeerWatch {
    /// When last looked at, and the bytes sent and received then.
    last: (Instant, u64, u64),
    control: QualityControl,
    /// (network packets lost, network packets sent, audio missing, audio
    /// expected) so far, to measure the last second's against.
    before: (u64, u64, u32, u32),
    /// The last few seconds, which the quality is judged on.
    window: LinkWindow,
    speaker: Level,
}

impl Peer {
    fn new(cert: DeviceCert, conn: Connection, opener: String, decoder: VoiceDecoder) -> Self {
        Self {
            cert,
            conn,
            opener,
            jitter: Mutex::new(JitterBuffer::default()),
            decoder: Mutex::new(decoder),
            heard: Mutex::new(Instant::now()),
            arrivals: Mutex::new(JitterMeter::default()),
            level: AtomicU32::new(quiet()),
            status: Mutex::new(StatusPacket::default()),
            network: Mutex::new(None),
            lost: AtomicBool::new(false),
            hung_up: AtomicBool::new(false),
            quality: Mutex::new(None),
            tuning: Mutex::new(starting_tuning()),
            addrs: Mutex::new(Vec::new()),
            video_out: Mutex::new([TrackOut::default(), TrackOut::default()]),
            codecs: Mutex::new(Vec::new()),
            shared: Mutex::new(None),
            watch: Mutex::new(PeerWatch {
                last: (Instant::now(), 0, 0),
                control: QualityControl::default(),
                before: (0, 0, 0, 0),
                window: LinkWindow::default(),
                speaker: Level::default(),
            }),
        }
    }

    /// Where this device was reached, for telling a new device how to connect.
    fn call_device(&self) -> CallDevice {
        let mut addrs: Vec<String> = Vec::new();
        for p in self.conn.paths().iter() {
            let a = match p.remote_addr() {
                TransportAddr::Ip(a) => a.to_string(),
                TransportAddr::Relay(url) => url.to_string(),
                _ => continue,
            };
            if !addrs.contains(&a) {
                addrs.push(a);
            }
        }
        addrs.truncate(MAX_ADDRS);
        CallDevice { cert: self.cert.clone(), addrs }
    }
}

/// The connections of the call on this device, and what it needs to run.
pub(crate) struct Session {
    id: String,
    group: bool,
    peers: Mutex<Vec<Arc<Peer>>>,
    /// Dropped connections being got back. Changed only while `peers` is
    /// locked, so the two always agree.
    dropped: Mutex<Vec<Lost>>,
    /// Someone joined or left, or told us their state.
    changed: Notify,
    /// You hung up.
    left: AtomicBool,
    left_notify: Notify,
    /// Whether the last connection to go was lost, not hung up.
    last_gone_lost: AtomicBool,
    levels: Arc<Levels>,
    mic: Arc<AtomicBool>,
    deaf: Arc<AtomicBool>,
    /// Your push to talk key is held.
    talk: Arc<AtomicBool>,
    /// Your camera and screen.
    video: Arc<VideoSwitches>,
}

impl Session {
    fn new(id: &str, group: bool, mic: Arc<AtomicBool>, deaf: Arc<AtomicBool>, talk: Arc<AtomicBool>, video: Arc<VideoSwitches>) -> Self {
        Self {
            video,
            dropped: Mutex::new(Vec::new()),
            talk,
            id: id.to_owned(),
            group,
            peers: Mutex::new(Vec::new()),
            changed: Notify::new(),
            left: AtomicBool::new(false),
            left_notify: Notify::new(),
            last_gone_lost: AtomicBool::new(false),
            levels: Arc::new(Levels::default()),
            mic,
            deaf,
        }
    }

    fn peers(&self) -> Vec<Arc<Peer>> {
        lock(&self.peers).clone()
    }

    /// The connections, and who is being got back, as they stand together.
    fn links(&self) -> (Vec<Arc<Peer>>, Vec<(DeviceCert, StatusPacket)>) {
        let peers = lock(&self.peers);
        let dropped = lock(&self.dropped).iter().map(|l| (l.cert.clone(), l.status)).collect();
        (peers.clone(), dropped)
    }

    /// Whether this device is connected, or was and is being got back.
    fn has_device(&self, device: &str) -> bool {
        let (peers, dropped) = self.links();
        peers.iter().any(|p| p.cert.device == device) || dropped.iter().any(|(c, _)| c.device == device)
    }

    /// Whether anyone of this identity is connected or being got back.
    fn has_identity(&self, identity: &str) -> bool {
        let (peers, dropped) = self.links();
        peers.iter().any(|p| p.cert.identity == identity) || dropped.iter().any(|(c, _)| c.identity == identity)
    }

    /// Where to dial a device that dropped, if that drop is still going.
    fn dropped_target(&self, device: &str, since: Instant) -> Option<Target> {
        lock(&self.dropped)
            .iter()
            .find(|l| l.cert.device == device && l.since == since)
            .map(|l| Target { cert: l.cert.clone(), addrs: l.addrs.clone() })
    }

    fn leave(&self) {
        self.left.store(true, Ordering::SeqCst);
        self.left_notify.notify_waiters();
    }

    async fn hung_up(&self) {
        loop {
            let notified = self.left_notify.notified();
            if self.left.load(Ordering::SeqCst) {
                return;
            }
            notified.await;
        }
    }
}

/// The identities of the people on a set of connections, each once.
fn identities(peers: &[Arc<Peer>]) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for p in peers {
        if !out.contains(&p.cert.identity) {
            out.push(p.cert.identity.clone());
        }
    }
    out
}

/// A device dialled for a call, and how it went.
type Dialed = (Target, Result<(Connection, Answered)>);

/// A device to connect to for a call.
#[derive(Clone)]
struct Target {
    cert: DeviceCert,
    addrs: Vec<String>,
}

/// The call on this device.
pub(crate) struct CallSlot {
    info: CallInfo,
    /// Your call: the devices that are ringing, and whose they are.
    rung: Vec<(String, String)>,
    /// Their device: the one ringing you.
    device: Option<String>,
    /// The certificate of the device ringing you, to connect back to it.
    caller: Option<DeviceCert>,
    /// The call's connections and audio, once the first is up.
    session: Option<Arc<Session>>,
    mic: Arc<AtomicBool>,
    /// You hear nothing from the call.
    deaf: Arc<AtomicBool>,
    /// Whether the microphone was on before you deafened, to put it back.
    mic_before_deaf: bool,
    /// Your push to talk key is held.
    talk: Arc<AtomicBool>,
    /// Your camera and screen, off at the start of every call.
    video: Arc<VideoSwitches>,
    /// Call details, once the call is on.
    stats: Option<CallStats>,
    /// Group calls: when the call started.
    started_at: Option<i64>,
    /// Group calls: the people this device has taken into the call, you
    /// not counted. Decides whether the call is full.
    admitted: HashSet<String>,
    /// A voice channel in a community, instead of a call.
    voice: Option<Arc<voice_channel::VoiceRoom>>,
}

/// Your microphone and sound switches, kept between calls so leaving a call
/// muted (or with sound off) doesn't turn them back on for the next one.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct Switches {
    microphone: bool,
    deafened: bool,
    mic_before_deaf: bool,
}

impl Default for Switches {
    fn default() -> Self {
        Self { microphone: true, deafened: false, mic_before_deaf: true }
    }
}

impl CallSlot {
    /// A new call, starting with your switches from the last one.
    fn new(mut info: CallInfo, switches: Switches) -> Self {
        info.microphone = switches.microphone;
        info.deafened = switches.deafened;
        Self {
            info,
            rung: Vec::new(),
            device: None,
            caller: None,
            session: None,
            mic: Arc::new(AtomicBool::new(switches.microphone)),
            deaf: Arc::new(AtomicBool::new(switches.deafened)),
            mic_before_deaf: switches.mic_before_deaf,
            talk: Arc::new(AtomicBool::new(false)),
            video: Arc::new(VideoSwitches::default()),
            stats: None,
            started_at: None,
            admitted: HashSet::new(),
            voice: None,
        }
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

/// How a device answering a call was taken (or not).
enum Admit {
    /// Not part of this call, or not allowed.
    Refused,
    /// A group call that already has the most people.
    Full,
    /// Taken: the reply to send, and the devices to tell to stop ringing.
    Taken(Answered, Vec<String>),
}

impl Net {
    fn slot<T>(&self, f: impl FnOnce(&mut Option<CallSlot>) -> T) -> T {
        f(&mut self.call.lock().unwrap_or_else(|p| p.into_inner()))
    }

    /// Turns your camera or your screen sharing on or off in the call. The
    /// others are told in your next status, and see your picture again
    /// when it's off. Off again at the start of every call.
    pub fn set_video_track(&self, track: VideoTrack, on: bool) {
        let changed = self.slot(|s| match s.as_mut() {
            // The community server doesn't pass it on.
            Some(s) if on && s.voice.is_some() && !(if track == VideoTrack::Camera { s.info.cameras } else { s.info.games.is_some() }) => false,
            Some(s) => {
                let (flag, shown) = match track {
                    VideoTrack::Camera => (&s.video.camera, &mut s.info.camera),
                    VideoTrack::Screen => (&s.video.screen, &mut s.info.screen),
                };
                let was = flag.swap(on, Ordering::Relaxed);
                *shown = on;
                if let Some(room) = &s.voice {
                    room.set_video(track, on);
                }
                if on && !was {
                    // A track starting again starts with a keyframe.
                    if let Some(session) = &s.session {
                        for p in session.peers() {
                            lock(&p.video_out)[track_index(track)].need_key = true;
                        }
                    }
                }
                was != on
            }
            None => false,
        });
        if changed {
            self.call_changed();
        }
    }

    /// One encoded frame of your camera or screen: a whole [`VideoFrame`]
    /// stream, made by the window. It goes on a stream of its own to every
    /// device in the call that can show video, behind the voice. Returns
    /// whether the window should make the next frame a keyframe: someone
    /// new needs one, someone asked for one, or a frame was skipped because a connection couldn't
    /// keep up.
    pub fn send_video(&self, stream: Vec<u8>) -> Result<crate::VideoSent> {
        let (frame, _) = VideoFrame::decode(&stream).ok_or_else(|| Error::Protocol("That isn't a video frame.".into()))?;
        if let Some(room) = self.slot(|s| s.as_ref().and_then(|s| s.voice.clone())) {
            return Ok(room.send_video(&frame, &stream));
        }
        let Some(session) = self.slot(|s| s.as_ref().and_then(|s| s.session.clone())) else { return Ok(crate::VideoSent::default()) };
        if !session.video.on(frame.track) {
            return Ok(crate::VideoSent::default());
        }
        let bytes = Arc::new(stream);
        let mut want_key = false;
        let mut skipped = false;
        for p in session.peers() {
            if !lock(&p.status).video {
                continue;
            }
            let in_flight = {
                let mut out = lock(&p.video_out);
                let t = &mut out[track_index(frame.track)];
                match t.next(frame.keyframe, Instant::now()) {
                    NextFrame::Send => t.in_flight.clone(),
                    NextFrame::WantKey => {
                        want_key = true;
                        continue;
                    }
                    NextFrame::Skip => {
                        want_key = true;
                        skipped = true;
                        continue;
                    }
                }
            };
            in_flight.fetch_add(1, Ordering::Relaxed);
            let conn = p.conn.clone();
            let bytes = bytes.clone();
            tokio::spawn(async move {
                let sent = async {
                    let mut s = conn.open_uni().await.ok()?;
                    // Behind the voice, which goes as datagrams, and any
                    // other stream.
                    let _ = s.set_priority(-1);
                    s.write_all(&bytes).await.ok()?;
                    s.finish().ok()
                };
                let _ = sent.await;
                in_flight.fetch_sub(1, Ordering::Relaxed);
            });
        }
        Ok(crate::VideoSent { keyframe: want_key, skipped })
    }

    /// Asks `identity` for a keyframe of their camera or screen: the window
    /// can't decode theirs any more without one. The request can get lost,
    /// so the window asks again while it still can't.
    pub fn ask_for_keyframe(&self, identity: &str, track: VideoTrack) {
        if let Some(room) = self.slot(|s| s.as_ref().and_then(|s| s.voice.clone())) {
            return room.ask_for_keyframe(identity, track);
        }
        let Some(session) = self.slot(|s| s.as_ref().and_then(|s| s.session.clone())) else { return };
        let request = KeyframeRequest { track }.encode();
        for p in session.peers().iter().filter(|p| p.cert.identity == identity) {
            let _ = p.conn.send_datagram(request.to_vec().into());
        }
    }

    /// The video codecs this device can decode, as the window found them,
    /// to tell the others in every call from now on.
    pub fn set_video_decodes(&self, codecs: Vec<VideoCodec>) {
        *lock(&self.video_decodes) = codecs.clone();
        self.slot(|s| {
            if let Some(s) = s.as_ref() {
                *lock(&s.video.decodes) = codecs;
            }
        });
    }

    /// Sends video from the call to `sink` from now on, replacing any
    /// before it; `None` stops it.
    pub fn set_video_sink(&self, sink: Option<Arc<dyn Fn(Vec<u8>) + Send + Sync>>) {
        *lock(&self.video_sink.0) = sink;
    }

    /// A frame came from `identity` in the call.
    fn video_arrived(&self, identity: &str, stream: Vec<u8>) {
        let sink = lock(&self.video_sink.0).clone();
        if let Some(sink) = sink {
            sink(video_message(identity, &stream));
        }
    }

    /// Your microphone and sound switches from the last call.
    fn switches(&self) -> Switches {
        *self.call_switches.lock().unwrap_or_else(|p| p.into_inner())
    }

    /// Remembers the call's switches for the next call.
    fn remember_switches(&self, s: &CallSlot) {
        *self.call_switches.lock().unwrap_or_else(|p| p.into_inner()) =
            Switches { microphone: s.info.microphone, deafened: s.info.deafened, mic_before_deaf: s.mic_before_deaf };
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
            if let Some(room) = &s.voice {
                return Some(room.levels());
            }
            let session = s.session.as_ref()?;
            let mic_on = s.mic.load(Ordering::Relaxed);
            let mic = Levels::get(&session.levels.mic);
            let mut talking: Vec<String> = Vec::new();
            for p in session.peers() {
                if Levels::get(&p.level) > TALKING_DB && !talking.contains(&p.cert.identity) {
                    talking.push(p.cert.identity.clone());
                }
            }
            let sending = session.levels.sending.load(Ordering::Relaxed);
            Some(CallLevels {
                me: mic_on && sending && mic > TALKING_DB,
                them: !talking.is_empty(),
                talking,
                microphone_db: mic,
                threshold_db: Levels::get(&session.levels.threshold),
            })
        })
    }

    /// Holds your push to talk key, or lets it go. Does nothing with voice
    /// activity, or outside a call.
    pub fn set_talking(&self, held: bool) {
        self.slot(|s| {
            if let Some(s) = s.as_ref() {
                s.talk.store(held, Ordering::Relaxed);
            }
        });
    }

    /// Starts testing the microphone: its level, and hearing yourself with
    /// `hear`. Stops by itself when nobody asks for the level, and when a
    /// call starts.
    pub fn start_mic_test(&self, hear: bool) -> Result<()> {
        // A call ringing this device can still be answered or declined.
        if self.slot(|s| s.as_ref().is_some_and(|s| s.info.outgoing || s.info.state != CallState::Ringing)) {
            return Err(Error::Protocol("You can test your microphone after the call.".into()));
        }
        self.stop_mic_test();
        let device = self.audio.0.lock().unwrap_or_else(|p| p.into_inner()).clone();
        let test = MicTest::start(device, hear).map_err(Error::Protocol)?;
        *lock(&self.mic_test) = Some(test);
        Ok(())
    }

    /// Plays your voice back during a microphone test, or stops.
    pub fn set_mic_test_hear(&self, hear: bool) {
        if let Some(t) = lock(&self.mic_test).as_ref() {
            t.set_hear(hear);
        }
    }

    /// The microphone test's level; `None` when no test is running.
    pub fn mic_test_levels(&self) -> Option<MicTestLevels> {
        lock(&self.mic_test).as_ref().and_then(MicTest::levels)
    }

    pub fn stop_mic_test(&self) {
        lock(&self.mic_test).take();
    }

    /// Calls a chat: the friend in a direct chat, or everyone in a group.
    /// Rings all their devices. Returns once each has rung or couldn't be
    /// reached; fails if none rang, which leaves a missed call in the chat.
    pub async fn start_call(&self, chat_id: &str) -> Result<CallInfo> {
        let cert = self.core.net_identity()?.cert;
        match self.core.call_target(chat_id)? {
            CallTarget::Friend(friend, name) => {
                let targets = self.core.typing_targets(chat_id)?.into_iter().map(|d| (d, friend.clone())).collect();
                self.ring(chat_id, cert, friend, name, false, targets).await
            }
            CallTarget::Group(title) => {
                let targets = self.core.group_call_devices(chat_id)?.into_iter().map(|c| (c.device, c.identity)).collect();
                self.ring(chat_id, cert.clone(), cert.identity, title, true, targets).await
            }
        }
    }

    async fn ring(
        &self,
        chat_id: &str,
        cert: DeviceCert,
        friend_id: String,
        name: String,
        group: bool,
        targets: Vec<(String, String)>,
    ) -> Result<CallInfo> {
        let id = uuid::Uuid::new_v4().simple().to_string();
        let switches = self.switches();
        let info = CallInfo {
            id: id.clone(),
            chat_id: chat_id.to_owned(),
            friend_id,
            friend_name: name.clone(),
            outgoing: true,
            state: CallState::Ringing,
            answered_at: None,
            microphone: switches.microphone,
            deafened: switches.deafened,
            direct: None,
            rtt_ms: None,
            problem: None,
            quality: None,
            reconnecting: false,
            group,
            people: Vec::new(),
            camera: false,
            screen: false,
            muted_by_moderator: false,
            games: None,
            cameras: true,
            sounds: true,
        };
        self.slot(|s| {
            if s.is_some() {
                return Err(Error::Protocol("You're already in a call.".into()));
            }
            *s = Some(CallSlot::new(info.clone(), switches));
            Ok(())
        })?;
        self.stop_mic_test();
        self.call_changed();

        let whose: HashMap<String, String> = targets.iter().cloned().collect();
        let req = Request::Ring { from: cert, chat: chat_id.to_owned(), call: id.clone() };
        let mut rings = tokio::task::JoinSet::new();
        for (d, _) in targets {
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
        // Devices that didn't answer at all (off, or a phone that's closed).
        let mut unreached = Vec::new();
        while let Some(done) = rings.join_next().await {
            if let Ok((_, _, true)) = done {
                busy_devices += 1;
            }
            if let Ok((d, false, false)) = &done {
                unreached.push(d.clone());
            }
            if let Ok((d, true, _)) = done {
                // Rang after the call moved on (answered elsewhere, or you
                // hung up): tell it straight away rather than let it ring.
                // In a group call that's answered, the others still ring.
                let identity = whose.get(&d).cloned().unwrap_or_default();
                let late = self.slot(|s| match s.as_mut() {
                    Some(s) if s.info.id == id && s.info.outgoing && (s.info.state == CallState::Ringing || s.info.group) => {
                        s.rung.push((d.clone(), identity));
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

        // A closed phone can still ring: its mailbox servers wake it, and it
        // answers one of the rings that follow.
        unreached.retain(|d| self.can_leave_mail_for(d));
        if !unreached.is_empty() {
            self.wake_to_ring(&id, req.clone(), unreached.clone(), whose.clone());
        }
        let nobody = self.slot(|s| s.as_ref().is_some_and(|s| s.is(&id, true, CallState::Ringing) && s.rung.is_empty()));
        if nobody && unreached.is_empty() {
            // Every device that answered at all was on another call: a busy tone.
            let trouble = (busy_devices > 0).then_some(CallTrouble::Busy);
            self.end_ringing(&id, CallOutcome::Missed, None, trouble);
            return Err(Error::Protocol(if group {
                format!("Nobody in {name} can take a call right now.")
            } else {
                format!("{name} can't take a call right now.")
            }));
        }
        let weak = self.weak();
        let ring_for = self.ring_for;
        let call_id = id.clone();
        tokio::spawn(async move {
            tokio::time::sleep(ring_for).await;
            if let Some(n) = weak.upgrade() {
                n.ring_timeout(&call_id);
            }
        });
        Ok(self.current_call().filter(|c| c.id == id).unwrap_or(info))
    }

    /// Leaves word on their mailboxes that `devices` are being called, so
    /// their mailbox servers wake them to ring, then rings them again every
    /// few seconds for as long as the call rings. Each one that answers
    /// joins the devices that rang.
    fn wake_to_ring(&self, id: &str, req: Request, devices: Vec<String>, whose: HashMap<String, String>) {
        let weak = self.weak();
        let id = id.to_owned();
        tokio::spawn(async move {
            {
                let Some(n) = weak.upgrade() else { return };
                for d in &devices {
                    if !n.deposit_with(d, &req, true).await {
                        tracing::debug!(device = %d, "no mailbox took word of the call");
                    }
                }
            }
            let mut left = devices;
            while !left.is_empty() {
                tokio::time::sleep(RING_AGAIN).await;
                let Some(n) = weak.upgrade() else { return };
                let ringing = n.slot(|s| s.as_ref().is_some_and(|s| s.info.id == id && s.info.outgoing && (s.info.state == CallState::Ringing || s.info.group)));
                if !ringing {
                    return;
                }
                let mut tries = tokio::task::JoinSet::new();
                for d in left.clone() {
                    let (n, req) = (n.clone(), req.clone());
                    tries.spawn(async move { (matches!(n.request_within(&d, &req, RING_AGAIN).await, Ok(Response::Ok)), d) });
                }
                while let Some(Ok((rang, d))) = tries.join_next().await {
                    if !rang {
                        continue;
                    }
                    left.retain(|x| *x != d);
                    let identity = whose.get(&d).cloned().unwrap_or_default();
                    let late = n.slot(|s| match s.as_mut() {
                        Some(s) if s.info.id == id && s.info.outgoing && (s.info.state == CallState::Ringing || s.info.group) => {
                            s.rung.push((d.clone(), identity));
                            false
                        }
                        _ => true,
                    });
                    if late {
                        n.send_call_end(&id, vec![d], CallEndReason::Answered);
                    }
                }
            }
        });
    }

    /// Your call has rung for as long as it will. Unanswered, it ends as a
    /// missed call. A group call someone joined carries on, and stops ringing
    /// the rest.
    fn ring_timeout(&self, id: &str) {
        let still = self.slot(|s| match s.as_mut() {
            Some(s) if s.info.id == id && s.info.outgoing && s.info.group && s.info.state != CallState::Ringing => {
                Some(std::mem::take(&mut s.rung).into_iter().map(|(d, _)| d).collect::<Vec<_>>())
            }
            _ => None,
        });
        match still {
            Some(devices) => self.send_call_end(id, devices, CallEndReason::Cancelled),
            None => self.end_ringing(id, CallOutcome::Missed, None, None),
        }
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
        let others: Vec<String> = slot.rung.into_iter().map(|(d, _)| d).filter(|d| Some(d.as_str()) != except).collect();
        self.send_call_end(id, others, CallEndReason::Cancelled);
        let group_call = slot.info.group.then_some(id);
        if let Err(e) = self.core.record_call(&slot.info.chat_id, outcome, 0, group_call) {
            tracing::warn!(error = %e, "couldn't save the call in its chat");
        }
    }

    /// Tells devices a call is over, or that you left it. Best effort.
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
        let group = self.core.is_group_chat(chat);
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
                    reconnecting: false,
                    group,
                    people: Vec::new(),
                    camera: false,
                    screen: false,
                    muted_by_moderator: false,
                    games: None,
                    cameras: true,
                    sounds: true,
                }, self.switches());
                slot.device = Some(remote.to_owned());
                slot.caller = Some(from.clone());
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
    /// Or, once it has started, they hung up.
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
        match reason {
            CallEndReason::Declined => self.handle_decline(remote, from, id),
            CallEndReason::Cancelled => {
                if let Some(session) = self.slot(|s| s.as_ref().filter(|s| s.info.id == id).and_then(|s| s.session.clone())) {
                    self.other_side_left(&session, remote);
                }
            }
            CallEndReason::Answered => {}
        }
        Response::Ok
    }

    /// One of the devices you rang declined. A friend declining ends your
    /// call. In a group, that person stops ringing; the call is declined
    /// once nobody is left ringing and nobody has answered.
    fn handle_decline(&self, remote: &str, from: &DeviceCert, id: &str) {
        let group = self.slot(|s| match s.as_mut() {
            Some(s) if s.info.id == id && s.info.outgoing && s.info.group => {
                if !s.rung.iter().any(|(d, i)| d == remote && *i == from.identity) {
                    return Some(None);
                }
                let others: Vec<String> = s.rung.iter().filter(|(d, i)| *i == from.identity && d != remote).map(|(d, _)| d.clone()).collect();
                s.rung.retain(|(_, i)| *i != from.identity);
                Some(Some((others, s.rung.is_empty() && s.info.state == CallState::Ringing)))
            }
            _ => None,
        });
        match group {
            Some(Some((others, all_declined))) => {
                self.send_call_end(id, others, CallEndReason::Cancelled);
                if all_declined {
                    self.end_ringing(id, CallOutcome::Declined, Some(remote), Some(CallTrouble::Declined));
                }
            }
            Some(None) => {}
            None => {
                let declined =
                    self.slot(|s| s.as_ref().is_some_and(|s| s.is(id, true, CallState::Ringing) && s.info.friend_id == from.identity));
                if declined {
                    self.end_ringing(id, CallOutcome::Declined, Some(remote), Some(CallTrouble::Declined));
                }
            }
        }
    }

    /// Answers the call ringing this device.
    pub async fn answer_call(&self) -> Result<()> {
        let (id, caller) = self.slot(|s| match s.as_mut() {
            Some(s) if !s.info.outgoing && s.info.state == CallState::Ringing => {
                s.info.state = CallState::Connecting;
                Ok((s.info.id.clone(), s.caller.clone()))
            }
            _ => Err(Error::Protocol("There's no call to answer.".into())),
        })?;
        self.stop_mic_test();
        self.call_changed();
        let Some(caller) = caller else {
            self.forget_call(&id);
            return Err(Error::Protocol("Couldn't reach their device to answer.".into()));
        };
        self.join_mesh(&id, vec![Target { cert: caller, addrs: Vec::new() }]).await
    }

    /// Joins the group call going on in a group: connects to the devices of
    /// the people in it. Anyone in the group can, whether or not they were
    /// rung.
    pub async fn join_call(&self, chat_id: &str) -> Result<CallInfo> {
        let CallTarget::Group(title) = self.core.call_target(chat_id)? else {
            return Err(Error::Protocol("Only a group has a call to join.".into()));
        };
        let cert = self.core.net_identity()?.cert;
        let Some(going) = self.core.group_call_in(chat_id) else {
            return Err(Error::Protocol("This call has ended.".into()));
        };
        if going.people.len() >= MAX_GROUP_CALL && !going.people.contains(&cert.identity) {
            return Err(Error::Protocol("This call is full.".into()));
        }
        let targets: Vec<Target> = self
            .core
            .group_call_devices(chat_id)?
            .into_iter()
            .filter(|c| going.people.contains(&c.identity))
            .map(|cert| Target { cert, addrs: Vec::new() })
            .collect();
        if targets.is_empty() {
            return Err(Error::Protocol("Couldn't reach anyone in the call.".into()));
        }
        let id = going.call.clone();
        let mut slot = CallSlot::new(CallInfo {
            id: id.clone(),
            chat_id: chat_id.to_owned(),
            friend_id: String::new(),
            friend_name: title,
            outgoing: false,
            state: CallState::Connecting,
            answered_at: None,
            microphone: true,
            deafened: false,
            direct: None,
            rtt_ms: None,
            problem: None,
            quality: None,
            reconnecting: false,
            group: true,
            people: Vec::new(),
            camera: false,
            screen: false,
            muted_by_moderator: false,
            games: None,
            cameras: true,
            sounds: true,
        }, self.switches());
        slot.started_at = Some(going.started_at);
        self.slot(|s| {
            if s.is_some() {
                return Err(Error::Protocol("You're already in a call.".into()));
            }
            *s = Some(slot);
            Ok(())
        })?;
        self.stop_mic_test();
        self.call_changed();
        self.join_mesh(&id, targets).await?;
        self.current_call().filter(|c| c.id == id).ok_or_else(|| Error::Protocol("The call has ended.".into()))
    }

    /// Connects this device to the call: to `first`, and to everyone they say
    /// is in it. Returns once the first connection is up, or none could be.
    async fn join_mesh(&self, id: &str, first: Vec<Target>) -> Result<()> {
        let (tx, rx) = tokio::sync::oneshot::channel::<Result<()>>();
        let weak = self.weak();
        let call = id.to_owned();
        tokio::spawn(async move {
            if let Some(n) = weak.upgrade() {
                n.mesh_worker(&call, first, tx).await;
            }
        });
        // Hanging up while it connects forgets the call: stop waiting then.
        let gone = async {
            loop {
                tokio::time::sleep(Duration::from_millis(200)).await;
                if !self.slot(|s| s.as_ref().is_some_and(|s| s.info.id == id)) {
                    return;
                }
            }
        };
        let result = tokio::select! {
            r = rx => r.unwrap_or_else(|_| Err(Error::Protocol("Couldn't reach their device to answer.".into()))),
            _ = gone => Ok(()),
        };
        if result.is_err() {
            self.forget_call(id);
        }
        result
    }

    /// Does the connecting for [`Self::join_mesh`]: dials each device, takes
    /// each connection into the call and dials the devices each one lists.
    async fn mesh_worker(&self, id: &str, first: Vec<Target>, tx: tokio::sync::oneshot::Sender<Result<()>>) {
        let Ok(me) = self.core.net_identity().map(|i| i.cert) else {
            let _ = tx.send(Err(Error::Protocol("Couldn't reach their device to answer.".into())));
            return;
        };
        let chat = self.slot(|s| s.as_ref().filter(|s| s.info.id == id).map(|s| (s.info.chat_id.clone(), s.info.group)));
        let mut tx = Some(tx);
        let mut tried: HashSet<String> = HashSet::from([me.device.clone()]);
        let mut dials: tokio::task::JoinSet<Dialed> = tokio::task::JoinSet::new();
        let spawn = |dials: &mut tokio::task::JoinSet<Dialed>, t: Target, timeout: Duration| {
            let (weak, me, call) = (self.weak(), me.clone(), id.to_owned());
            dials.spawn(async move {
                let result = match weak.upgrade() {
                    Some(n) => n.dial(&call, &me, &t, timeout).await,
                    None => Err(Error::Protocol("Stopped.".into())),
                };
                (t, result)
            });
        };
        for t in first {
            tried.insert(t.cert.device.clone());
            spawn(&mut dials, t, CONNECT_TIMEOUT);
        }
        let (mut full, mut gone, mut joined) = (false, false, false);
        while let Some(done) = dials.join_next().await {
            let Ok((target, result)) = done else { continue };
            let (conn, listed) = match result {
                Ok((conn, Answered::Ok)) => (conn, Vec::new()),
                Ok((conn, Answered::Joined { devices })) => (conn, devices),
                Ok((conn, Answered::Full)) => {
                    conn.close(HANG_UP.into(), b"full");
                    full = true;
                    continue;
                }
                Ok((conn, Answered::Gone)) => {
                    conn.close(HANG_UP.into(), b"gone");
                    gone = true;
                    continue;
                }
                Err(e) => {
                    tracing::debug!(error = %e, "couldn't connect to a device in the call");
                    continue;
                }
            };
            if !self.add_peer(id, conn, target.cert.clone(), true) {
                continue;
            }
            joined = true;
            if let Some((chat, true)) = &chat {
                for d in listed {
                    // Only members of the group, and no one twice.
                    if d.cert.verify() && self.core.group_member_may_join(&d.cert.device, &d.cert, chat) && tried.insert(d.cert.device.clone()) {
                        spawn(&mut dials, Target { cert: d.cert, addrs: d.addrs }, JOIN_CONNECT_TIMEOUT);
                    }
                }
            }
            if let Some(tx) = tx.take() {
                let _ = tx.send(Ok(()));
            }
        }
        if let Some(tx) = tx.take() {
            let _ = tx.send(Err(Error::Protocol(
                if joined {
                    "Couldn't reach their device to answer."
                } else if full {
                    "This call is full."
                } else if gone {
                    "The call has already ended."
                } else {
                    "Couldn't reach their device to answer."
                }
                .into(),
            )));
        }
    }

    /// Connects to a device with the call protocol and says you're answering
    /// this call. Returns the connection and the device's reply.
    async fn dial(&self, id: &str, me: &DeviceCert, target: &Target, timeout: Duration) -> Result<(Connection, Answered)> {
        self.learn_call_addrs(target);
        let eid = endpoint_id(&target.cert.device)?;
        let conn = tokio::time::timeout(timeout, self.endpoint.connect(eid, call::ALPN))
            .await
            .map_err(|_| Error::Protocol("Their device didn't answer.".into()))?
            .map_err(net_err)?;
        let reply = async {
            let (mut send, mut recv) = conn.open_bi().await.map_err(net_err)?;
            send.write_all(&dm::encode_frame(&Answer { from: me.clone(), call: id.to_owned() })?).await.map_err(net_err)?;
            let _ = send.finish();
            let reply: Answered = dm::decode_frame_body(&read_frame(&mut recv).await?)?;
            Ok::<_, Error>(reply)
        };
        let reply = tokio::time::timeout(REPLY_TIMEOUT, reply)
            .await
            .map_err(|_| Error::Protocol("Their device didn't answer.".into()))??;
        Ok((conn, reply))
    }

    /// Tells the network where a device in a group call was reached, so
    /// connecting to it doesn't wait for a lookup.
    fn learn_call_addrs(&self, t: &Target) {
        if t.addrs.is_empty() {
            return;
        }
        let Ok(id) = endpoint_id(&t.cert.device) else { return };
        let mut addr = EndpointAddr::new(id);
        for a in t.addrs.iter().take(MAX_ADDRS) {
            if let Ok(ip) = a.parse::<std::net::SocketAddr>() {
                addr = addr.with_ip_addr(ip);
            } else if let Ok(url) = a.parse::<iroh::RelayUrl>() {
                addr = addr.with_relay_url(url);
            }
        }
        self.hints.add_endpoint_info(addr);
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

    /// Hangs up: leaves the call, stops your call ringing, or declines one
    /// ringing you. A group call goes on for the others.
    pub fn hang_up(&self) {
        // A voice channel: its task leaves and gives the slot back.
        if let Some(room) = self.slot(|s| s.as_ref().and_then(|s| s.voice.clone())) {
            room.leave();
            return;
        }
        let Some((id, outgoing, state, session)) =
            self.slot(|s| s.as_ref().map(|s| (s.info.id.clone(), s.info.outgoing, s.info.state, s.session.clone())))
        else {
            return;
        };
        match (outgoing, state, session) {
            (true, CallState::Ringing, _) => self.end_ringing(&id, CallOutcome::Missed, None, None),
            (false, CallState::Ringing, _) => self.decline_call(),
            // The call's task notices, tidies up and leaves the record.
            (_, _, Some(session)) => session.leave(),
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
                self.remember_switches(s);
                true
            }
            Some(_) => false,
            None => self.change_switches(|w| {
                w.microphone = on;
                if on {
                    w.deafened = false;
                }
            }),
        });
        if changed {
            self.voice_switches_changed();
            self.call_changed();
        }
    }

    /// Your microphone and sound for calls: the call's, or the next call's.
    pub fn call_switches(&self) -> crate::CallSwitches {
        let w = self.switches();
        crate::CallSwitches { microphone: w.microphone, deafened: w.deafened }
    }

    /// Changes the switches the next call starts with. Whether they changed.
    fn change_switches(&self, f: impl FnOnce(&mut Switches)) -> bool {
        let mut w = self.call_switches.lock().unwrap_or_else(|p| p.into_inner());
        let before = *w;
        f(&mut w);
        *w != before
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
                self.remember_switches(s);
                true
            }
            Some(_) => false,
            None => self.change_switches(|w| {
                if w.deafened == on {
                    return;
                }
                if on {
                    w.mic_before_deaf = w.microphone;
                    w.microphone = false;
                } else {
                    w.microphone = w.mic_before_deaf;
                }
                w.deafened = on;
            }),
        });
        if changed {
            self.voice_switches_changed();
            self.call_changed();
        }
    }

    /// A device answering your call, or joining the group call you're in,
    /// on the call protocol.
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
        let admit = self.admit(&remote, &answer).await;
        let reply = match &admit {
            Admit::Taken(reply, _) => reply.clone(),
            Admit::Full => Answered::Full,
            Admit::Refused => Answered::Gone,
        };
        if let Ok(frame) = dm::encode_frame(&reply) {
            let _ = send.write_all(&frame).await;
            let _ = send.finish();
        }
        let Admit::Taken(_, stop) = admit else {
            // Let the reply arrive; they close the connection when it does.
            let _ = tokio::time::timeout(Duration::from_secs(3), conn.closed()).await;
            return;
        };
        if !self.add_peer(&answer.call, conn.clone(), answer.from.clone(), false) {
            conn.close(HANG_UP.into(), b"gone");
            return;
        }
        self.call_changed();
        self.send_call_end(&answer.call, stop, CallEndReason::Answered);
    }

    /// Decides whether a device that connected may take part in the call.
    async fn admit(&self, remote: &str, answer: &Answer) -> Admit {
        if !(answer.from.verify() && answer.from.device == remote) {
            return Admit::Refused;
        }
        // A device that's still connecting its own join isn't in the call
        // yet: give it a moment, so people joining at once find each other.
        for _ in 0..100 {
            let connecting = self.slot(|s| s.as_ref().is_some_and(|s| s.info.id == answer.call && s.info.group && s.info.state == CallState::Connecting));
            if !connecting {
                break;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        let Some((chat, group)) = self.slot(|s| s.as_ref().filter(|s| s.info.id == answer.call).map(|s| (s.info.chat_id.clone(), s.info.group))) else {
            return Admit::Refused;
        };
        // Only someone you'd take a call from, and still: not blocked since.
        let allowed = if group {
            self.core.group_member_may_join(remote, &answer.from, &chat)
        } else {
            self.core.check_caller(remote, &answer.from, &chat).is_ok()
        };
        if !allowed {
            return Admit::Refused;
        }
        let identity = answer.from.identity.clone();
        self.slot(|s| {
            let Some(s) = s.as_mut().filter(|s| s.info.id == answer.call) else { return Admit::Refused };
            if group {
                // In the call (or yours, and this is the first to answer).
                match (s.info.outgoing, s.info.state) {
                    (true, CallState::Ringing) => {
                        let now = now_ms();
                        s.info.state = CallState::Active;
                        s.info.answered_at = Some(now);
                        s.started_at = Some(now);
                    }
                    (_, CallState::Active) => {}
                    _ => return Admit::Refused,
                }
                if !s.admitted.contains(&identity) {
                    if s.admitted.len() + 1 >= MAX_GROUP_CALL {
                        return Admit::Full;
                    }
                    s.admitted.insert(identity.clone());
                }
                // Each person's first device to answer takes the call: their
                // other devices stop ringing.
                let stop: Vec<String> = s.rung.iter().filter(|(d, i)| *i == identity && d != remote).map(|(d, _)| d.clone()).collect();
                s.rung.retain(|(_, i)| *i != identity);
                let devices = s
                    .session
                    .as_ref()
                    .map(|session| session.peers().iter().filter(|p| p.cert.device != remote).map(|p| p.call_device()).collect())
                    .unwrap_or_default();
                Admit::Taken(Answered::Joined { devices }, stop)
            } else if s.is(&answer.call, true, CallState::Ringing) && s.info.friend_id == identity && s.rung.iter().any(|(d, _)| d == remote) {
                s.info.state = CallState::Active;
                s.info.answered_at = Some(now_ms());
                s.device = Some(remote.to_owned());
                let stop = s.rung.iter().filter(|(d, _)| d != remote).map(|(d, _)| d.clone()).collect();
                s.rung.clear();
                Admit::Taken(Answered::Ok, stop)
            } else if s.info.state == CallState::Active
                && s.info.friend_id == identity
                && s.session.as_ref().is_some_and(|x| x.has_device(remote))
            {
                // Their device, back after the connection dropped.
                Admit::Taken(Answered::Ok, Vec::new())
            } else {
                Admit::Refused
            }
        })
    }

    /// Takes a connection into the call. The first one starts the call's
    /// audio. Two devices that connect to each other at once keep the
    /// connection the device whose id sorts first opened. False if the call
    /// is gone (the connection is closed then).
    fn add_peer(&self, id: &str, conn: Connection, cert: DeviceCert, opened_by_me: bool) -> bool {
        let Ok(me) = self.core.net_identity().map(|i| i.cert.device) else { return false };
        let decoder = match VoiceDecoder::new() {
            Ok(d) => d,
            Err(_) => {
                self.set_call_problem(id, "This device can't decode the call's audio.".into());
                conn.close(LOST.into(), b"no codec");
                return false;
            }
        };
        let opener = if opened_by_me { me } else { cert.device.clone() };
        let peer = Arc::new(Peer::new(cert, conn.clone(), opener, decoder));
        let group_started = self.slot(|s| s.as_ref().filter(|s| s.info.id == id).map(|s| s.info.chat_id.clone())).and_then(|c| self.core.group_call_in(&c)).map(|g| g.started_at);
        let outcome = self.slot(|s| {
            let s = s.as_mut().filter(|s| s.info.id == id)?;
            let first = s.session.is_none();
            let session = match &s.session {
                Some(x) => x.clone(),
                None => {
                    *lock(&s.video.decodes) = lock(&self.video_decodes).clone();
                    let x = Arc::new(Session::new(id, s.info.group, s.mic.clone(), s.deaf.clone(), s.talk.clone(), s.video.clone()));
                    s.session = Some(x.clone());
                    s.info.state = CallState::Active;
                    let now = now_ms();
                    let started = if s.info.group { s.started_at.or(group_started).unwrap_or(now) } else { now };
                    s.started_at.get_or_insert(started);
                    s.info.answered_at.get_or_insert(started);
                    x
                }
            };
            if s.info.group {
                s.admitted.insert(peer.cert.identity.clone());
            }
            let added = {
                let mut peers = lock(&session.peers);
                let added = match peers.iter().position(|p| p.cert.device == peer.cert.device) {
                    // Group calls: two devices that connected to each other
                    // at once keep one connection. The other one stays,
                    // unless it has gone quiet: the new one is that device
                    // coming back. In a direct call only one side ever
                    // connects, so a new one always replaces the old.
                    Some(i)
                        if session.group
                            && peer.opener >= peers[i].opener
                            && peers[i].conn.close_reason().is_none()
                            && lock(&peers[i].heard).elapsed() < STALE_AFTER =>
                    {
                        None
                    }
                    found => {
                        let old = found.map(|i| peers.remove(i));
                        peers.push(peer.clone());
                        Some(old)
                    }
                };
                if added.is_some() {
                    lock(&session.dropped).retain(|l| l.cert.device != peer.cert.device);
                }
                added
            };
            Some((session, first, added))
        });
        let Some((session, first, added)) = outcome else {
            conn.close(HANG_UP.into(), b"gone");
            return false;
        };
        let Some(old) = added else {
            conn.close(HANG_UP.into(), b"duplicate");
            return true;
        };
        if let Some(old) = old {
            old.conn.close(HANG_UP.into(), b"duplicate");
        }
        tokio::spawn(run_video(self.weak(), peer.clone()));
        tokio::spawn(run_peer(self.weak(), session.clone(), peer));
        if first {
            tokio::spawn(run_call(self.weak(), session.clone()));
        }
        session.changed.notify_one();
        self.call_changed();
        true
    }

    /// A connection of the call closed. One that was lost, not hung up, is
    /// got back for a while.
    fn peer_gone(&self, session: &Arc<Session>, peer: &Arc<Peer>, lost: bool) {
        let retry = lost && !self.reconnect_for.is_zero() && !session.left.load(Ordering::SeqCst);
        let since = Instant::now();
        let removed = {
            let mut peers = lock(&session.peers);
            match peers.iter().position(|p| Arc::ptr_eq(p, peer)) {
                Some(i) => {
                    if retry {
                        let mut addrs = peer.call_device().addrs;
                        if addrs.is_empty() {
                            addrs = lock(&peer.addrs).clone();
                        }
                        let mut dropped = lock(&session.dropped);
                        dropped.retain(|l| l.cert.device != peer.cert.device);
                        dropped.push(Lost { cert: peer.cert.clone(), addrs, status: *lock(&peer.status), since });
                    }
                    peers.remove(i);
                    // While `peers` is locked: whoever sees nobody left also
                    // sees why.
                    session.last_gone_lost.store(lost, Ordering::SeqCst);
                    true
                }
                None => false,
            }
        };
        // Closed because another connection replaced it: nothing changed.
        if !removed {
            return;
        }
        if retry {
            tokio::spawn(reconnect(self.weak(), session.clone(), peer.cert.device.clone(), since));
        } else {
            self.release_place(session, &peer.cert.identity);
            if lost && session.left.load(Ordering::SeqCst) {
                // It broke just as you hung up: they can't tell you did.
                self.send_call_end(&session.id, vec![peer.cert.device.clone()], CallEndReason::Cancelled);
            }
        }
        session.changed.notify_one();
    }

    /// Someone no longer connected, nor coming back, gives up their place in
    /// a full group call.
    fn release_place(&self, session: &Session, identity: &str) {
        if session.has_identity(identity) {
            return;
        }
        self.slot(|s| {
            if let Some(s) = s.as_mut().filter(|s| s.info.id == session.id) {
                s.admitted.remove(identity);
            }
        });
    }

    /// Stops trying to get a dropped device back: it can't be reached
    /// (`lost`), or it hung up meanwhile. `since` picks one drop of it.
    /// False if that device isn't being got back.
    fn give_up(&self, session: &Session, device: &str, since: Option<Instant>, lost: bool) -> bool {
        let gone = {
            let _peers = lock(&session.peers);
            let mut dropped = lock(&session.dropped);
            let i = dropped.iter().position(|l| l.cert.device == device && since.is_none_or(|s| l.since == s));
            i.map(|i| {
                session.last_gone_lost.store(lost, Ordering::SeqCst);
                dropped.remove(i)
            })
        };
        let Some(gone) = gone else { return false };
        self.release_place(session, &gone.cert.identity);
        session.changed.notify_one();
        true
    }

    /// A device in your call says it hung up. Its connection closing says so
    /// too, but that can get lost on the way, and then looks like a call
    /// that dropped.
    fn other_side_left(&self, session: &Session, device: &str) {
        // In a group they may have joined again since, on a new connection.
        if self.give_up(session, device, None, false) || session.group {
            return;
        }
        if let Some(p) = session.peers().into_iter().find(|p| p.cert.device == device) {
            p.hung_up.store(true, Ordering::Relaxed);
            p.conn.close(HANG_UP.into(), b"hang up");
        }
    }

    /// Closes every connection of the call as lost, as when the network goes.
    /// For tests.
    #[doc(hidden)]
    pub fn drop_call_connections(&self) {
        if let Some(session) = self.slot(|s| s.as_ref().and_then(|s| s.session.clone())) {
            for p in session.peers() {
                p.lost.store(true, Ordering::Relaxed);
                p.conn.close(LOST.into(), b"lost");
            }
        }
    }

    /// Notes whether the call is direct, and its round-trip time.
    fn update_path(&self, id: &str, direct: Option<bool>, rtt: Option<u32>) {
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

    /// The call is over for this device. A direct call: forget it, and as the
    /// caller, leave it in the chat. A group call goes on for the others;
    /// whoever leaves last says it's over and leaves the record. `others`
    /// are the people still in it. `lost` when the connection dropped rather
    /// than someone hanging up.
    fn call_over(&self, id: &str, lost: bool, others: Vec<String>) {
        let Some(slot) = self.slot(|s| s.take_if(|s| s.info.id == id)) else { return };
        if lost && others.is_empty() {
            self.core.emit(CoreEvent::CallTrouble { call_id: id.to_owned(), trouble: CallTrouble::Dropped });
        }
        self.call_changed();
        // Anyone still ringing in a call that's now over for you.
        if !slot.rung.is_empty() {
            self.send_call_end(id, slot.rung.iter().map(|(d, _)| d.clone()).collect(), CallEndReason::Cancelled);
        }
        let now = now_ms();
        if slot.info.group {
            let started = slot.started_at.or(slot.info.answered_at).unwrap_or(now);
            let last = others.is_empty();
            if let Err(e) = self.core.send_group_call(&slot.info.chat_id, id, started, others) {
                tracing::warn!(error = %e, "couldn't tell the group about its call");
            }
            if last {
                let talked = (now - started).max(0) as u64;
                if let Err(e) = self.core.record_call(&slot.info.chat_id, CallOutcome::Answered, talked, Some(id)) {
                    tracing::warn!(error = %e, "couldn't save the call in its chat");
                }
            }
        } else if slot.info.outgoing {
            let talked = slot.info.answered_at.map(|t| (now - t).max(0) as u64).unwrap_or(0);
            if let Err(e) = self.core.record_call(&slot.info.chat_id, CallOutcome::Answered, talked, None) {
                tracing::warn!(error = %e, "couldn't save the call in its chat");
            }
        }
    }
}

/// Runs a call's audio until you leave it, or until nobody else is in it.
async fn run_call(net: Weak<Net>, session: Arc<Session>) {
    let Some(n) = net.upgrade() else { return };
    let device = n.audio.0.lock().unwrap_or_else(|p| p.into_inner()).clone();
    let ports = match device.open() {
        Ok(p) => p,
        Err(problem) => {
            n.set_call_problem(&session.id, problem);
            NullAudio.open().expect("silence always opens")
        }
    };
    let encoder = match VoiceEncoder::new() {
        Ok(e) => e,
        Err(_) => {
            n.set_call_problem(&session.id, "This device can't encode the call's audio.".into());
            session.leave();
            for p in session.peers() {
                p.conn.close(LOST.into(), b"no codec");
            }
            n.call_over(&session.id, false, Vec::new());
            return;
        }
    };
    drop(n);
    let AudioPorts { mic, speaker, guard } = ports;
    let aec = Arc::new(Mutex::new(VoiceProcessor::new(device.voice().processing)));
    let meter = Arc::new(Mutex::new(Meter::default()));

    // `watch_call` returns when nobody else is left in the call.
    let hung_up = tokio::select! {
        _ = session.hung_up() => true,
        _ = send_audio(&session, device.as_ref(), mic, encoder, aec.clone(), meter.clone()) => true,
        _ = play_audio(&session, device.as_ref(), &speaker, aec, meter.clone()) => true,
        _ = watch_call(&net, &session, &speaker, meter) => false,
    };
    // The last connection can go just as you hang up: that's still you
    // hanging up, not a call that dropped.
    let hung_up = hung_up || session.left.load(Ordering::SeqCst);
    // Whoever is still in the call, as you leave: they stay. Others hanging
    // up at the same moment don't count.
    let (peers, dropped) = session.links();
    let others = if !hung_up {
        Vec::new()
    } else if session.group && !peers.is_empty() {
        // "I'm hanging up", so people who hang up at the same moment each
        // see whether they're the last.
        let bye = StatusPacket { leaving: true, ..status_packet(false, false, &VideoSwitches::default()) }.encode();
        for _ in 0..3 {
            for p in &peers {
                let _ = p.conn.send_datagram(bye.to_vec().into());
            }
            tokio::time::sleep(LEAVE_SETTLE / 3).await;
        }
        let staying: Vec<Arc<Peer>> = session.peers().into_iter().filter(|p| !lock(&p.status).leaving).collect();
        with_dropped(identities(&staying), &dropped)
    } else if session.group {
        // Someone whose connection dropped is likely still in it.
        with_dropped(identities(&peers), &dropped)
    } else {
        identities(&peers)
    };
    // No more getting anyone back.
    session.left.store(true, Ordering::SeqCst);
    let lost = !hung_up && session.last_gone_lost.load(Ordering::SeqCst);
    for p in &peers {
        p.conn.close(HANG_UP.into(), b"hang up");
    }
    drop(guard);
    if let Some(n) = net.upgrade() {
        if hung_up {
            // A closed connection isn't sent again if it gets lost, so say it
            // in a message too, and to whoever was being got back.
            let devices = peers.iter().map(|p| p.cert.device.clone()).chain(dropped.iter().map(|(c, _)| c.device.clone()));
            n.send_call_end(&session.id, devices.collect(), CallEndReason::Cancelled);
        }
        n.call_over(&session.id, lost, others);
    }
}

/// Identities, with those of dropped devices added, each once.
fn with_dropped(mut identities: Vec<String>, dropped: &[(DeviceCert, StatusPacket)]) -> Vec<String> {
    for (c, _) in dropped {
        if !identities.contains(&c.identity) {
            identities.push(c.identity.clone());
        }
    }
    identities
}

/// Gets a dropped connection back. The device whose id sorts first dials
/// again, over and over; the other waits for it, a little longer. Gives up
/// after a while, or when told the call is over.
async fn reconnect(net: Weak<Net>, session: Arc<Session>, device: String, since: Instant) {
    let Some(n) = net.upgrade() else { return };
    let Ok(me) = n.core.net_identity().map(|i| i.cert) else { return };
    let dials = me.device < device;
    let wait = if dials { n.reconnect_for } else { n.reconnect_for + n.reconnect_for / 4 };
    let until = since + wait;
    drop(n);
    if dials && session.group {
        // They may not know yet: let the old connection go quiet on their
        // side first, so they take the new one in its place.
        tokio::select! {
            _ = session.hung_up() => return,
            _ = tokio::time::sleep(STALE_AFTER + REDIAL_PAUSE) => {}
        }
    }
    loop {
        if session.left.load(Ordering::SeqCst) {
            return;
        }
        let Some(target) = session.dropped_target(&device, since) else { return };
        let Some(n) = net.upgrade() else { return };
        // The call ended some other way.
        if !n.slot(|s| s.as_ref().is_some_and(|s| s.info.id == session.id)) {
            return;
        }
        let left = until.saturating_duration_since(Instant::now());
        if left.is_zero() {
            n.give_up(&session, &device, Some(since), true);
            return;
        }
        if dials {
            let timeout = left.min(REDIAL_TIMEOUT);
            // Hanging up while it dials stops it at once.
            let dialled = tokio::select! {
                _ = session.hung_up() => return,
                r = tokio::time::timeout(timeout, n.dial(&session.id, &me, &target, timeout)) => r,
            };
            match dialled {
                Ok(Ok((conn, Answered::Ok | Answered::Joined { .. }))) => {
                    n.add_peer(&session.id, conn, target.cert, true);
                    return;
                }
                // They're no longer in the call. They'd wait longer than
                // this device tries, so they hung up.
                Ok(Ok((conn, Answered::Gone | Answered::Full))) => {
                    conn.close(HANG_UP.into(), b"gone");
                    n.give_up(&session, &device, Some(since), false);
                    return;
                }
                _ => {}
            }
        }
        drop(n);
        tokio::time::sleep(REDIAL_PAUSE.min(until.saturating_duration_since(Instant::now()))).await;
    }
}

/// One connection of the call: datagrams into its jitter buffer, until it
/// closes.
async fn run_peer(net: Weak<Net>, session: Arc<Session>, peer: Arc<Peer>) {
    while let Ok(datagram) = peer.conn.read_datagram().await {
        if let Some(p) = AudioPacket::decode(&datagram) {
            let now = Instant::now();
            lock(&peer.jitter).push(p.seq, p.opus.to_vec());
            lock(&peer.arrivals).observe(p.seq, now);
            *lock(&peer.heard) = now;
        } else if let Some(status) = StatusPacket::decode(&datagram) {
            // Their microphone and sound, for the badge on their picture.
            if std::mem::replace(&mut *lock(&peer.status), status) != status {
                session.changed.notify_one();
            }
            if !status.screen {
                *lock(&peer.shared) = None;
            }
        } else if let Some(sound) = SharedSound::decode(&datagram) {
            // The sound of their screen, only while they share it.
            if lock(&peer.status).screen {
                let mut shared = lock(&peer.shared);
                if shared.is_none() {
                    *shared = voice_channel::Heard::new(peer.cert.identity.clone()).map(Arc::new);
                }
                if let Some(heard) = &*shared {
                    heard.push(sound.seq, sound.opus);
                }
            }
        } else if let Some(list) = VideoCodecsPacket::decode(&datagram) {
            // What they can decode, for choosing what to send them.
            if std::mem::replace(&mut *lock(&peer.codecs), list.codecs.clone()) != list.codecs {
                session.changed.notify_one();
            }
        } else if let Some(request) = KeyframeRequest::decode(&datagram) {
            // Answered with the next frame that goes to them.
            lock(&peer.video_out)[track_index(request.track)].asked = true;
        } else if let Some(network) = NetworkPacket::decode(&datagram) {
            // Their network, for why the call is relayed.
            *lock(&peer.network) = Some(network);
        }
    }
    let reason = peer.conn.close_reason();
    let lost = !peer.hung_up.load(Ordering::Relaxed) && (peer.lost.load(Ordering::Relaxed) || connection_lost(reason.clone()));
    tracing::debug!(?reason, lost, "a call's connection closed");
    peer.conn.close(HANG_UP.into(), b"hang up");
    if let Some(n) = net.upgrade() {
        n.peer_gone(&session, &peer, lost);
    }
}

/// One connection's video: each unidirectional stream is one frame, read
/// whole, checked, and handed to the window with who sent it. Streams that
/// aren't a frame are dropped. Ends with the connection.
async fn run_video(net: Weak<Net>, peer: Arc<Peer>) {
    while let Ok(mut recv) = peer.conn.accept_uni().await {
        let net = net.clone();
        let identity = peer.cert.identity.clone();
        tokio::spawn(async move {
            let Ok(stream) = recv.read_to_end(VideoFrame::MAX_STREAM).await else { return };
            if VideoFrame::decode(&stream).is_none() {
                return;
            }
            if let Some(n) = net.upgrade() {
                n.video_arrived(&identity, stream);
            }
        });
    }
}

/// A frame as the window gets it: the sender's identity (one length byte,
/// then the identity), then the frame's stream as it arrived.
fn video_message(identity: &str, stream: &[u8]) -> Vec<u8> {
    let id = &identity.as_bytes()[..identity.len().min(255)];
    let mut out = Vec::with_capacity(1 + id.len() + stream.len());
    out.push(id.len() as u8);
    out.extend_from_slice(id);
    out.extend_from_slice(stream);
    out
}

/// What the audio tasks count for Call details.
#[derive(Default)]
struct Meter {
    sent: u64,
    microphone: Level,
    speaker: Level,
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

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|p| p.into_inner())
}

/// What the microphone, sound, camera and screen switches say, as a status
/// datagram. This app can show video, so it always says so.
fn status_packet(mic_on: bool, deaf: bool, video: &VideoSwitches) -> StatusPacket {
    StatusPacket {
        muted: !mic_on,
        sound_off: deaf,
        leaving: false,
        video: true,
        camera: video.on(VideoTrack::Camera),
        screen: video.on(VideoTrack::Screen),
    }
}

/// Microphone to datagrams, every 20 ms: encoded once for each way your
/// voice is being sent (each connection's own quality), and sent on every
/// connection. Sends silence while the microphone is off, and while it's
/// quiet so the other side knows the call is alive.
async fn send_audio(
    session: &Session,
    device: &dyn AudioDevice,
    mut mic: tokio::sync::mpsc::Receiver<Vec<f32>>,
    encoder: VoiceEncoder,
    aec: Arc<Mutex<VoiceProcessor>>,
    meter: Arc<Mutex<Meter>>,
) {
    let mut tick = tokio::time::interval(Duration::from_millis(call::FRAME_MS as u64));
    tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    let mut pending: Vec<f32> = Vec::with_capacity(MIC_MAX);
    let mut last_frame = Instant::now();
    let mut seq: u32 = 0;
    // One encoder for each way your voice is being sent right now.
    let mut encoders: Vec<(Tuning, VoiceEncoder)> = vec![(starting_tuning(), encoder)];
    if let Some((t, e)) = encoders.first_mut() {
        e.tune(*t);
    }
    let mut told = (Instant::now() - Duration::from_secs(10), StatusPacket::default());
    let mut gate = VoiceGate::default();
    loop {
        tick.tick().await;
        // How you talk, as it's set right now.
        let voice = device.voice();
        lock(&aec).set(voice.processing);
        for mut frame in newest_frames(&mut mic, MIC_MAX / FRAME_10MS) {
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
        // Everything that's ready: a late tick must not leave audio behind,
        // or it piles up and the oldest is dropped.
        while pending.len() >= FRAME_SAMPLES {
            frames.push(pending.drain(..FRAME_SAMPLES).collect());
        }
        if frames.is_empty() && last_frame.elapsed() > MIC_QUIET {
            frames.push(vec![0.0; FRAME_SAMPLES]);
        }
        let peers = session.peers();
        for mut frame in frames {
            let on = session.mic.load(Ordering::Relaxed);
            // The level shows even while muted, for the input meter.
            let level = level_db(rms(&frame));
            Levels::hold(&session.levels.mic, level);
            // Sent while you talk, or hold your push to talk key.
            let sending = gate.open(&voice, level, session.talk.load(Ordering::Relaxed));
            session.levels.sending.store(sending, Ordering::Relaxed);
            session.levels.threshold.store(gate.threshold_db(&voice).to_bits(), Ordering::Relaxed);
            if !on || !sending {
                frame.fill(0.0);
            }
            // Each connection gets the voice it can carry: the frame is
            // encoded once for each tuning in use. Every encoding shares the
            // sequence number, so a device moved between them hears no gap.
            let wanted: Vec<Tuning> = peers.iter().map(|p| *lock(&p.tuning)).fold(Vec::new(), |mut v, t| {
                if !v.contains(&t) {
                    v.push(t);
                }
                v
            });
            encoders.retain(|(t, _)| wanted.contains(t));
            for t in &wanted {
                if !encoders.iter().any(|(x, _)| x == t) {
                    if let Ok(mut e) = VoiceEncoder::new() {
                        e.tune(*t);
                        encoders.push((*t, e));
                    }
                }
            }
            for (t, enc) in encoders.iter_mut() {
                let Some(opus) = enc.encode(&frame) else { continue };
                let packet = AudioPacket { seq, opus: &opus }.encode();
                for p in peers.iter().filter(|p| *lock(&p.tuning) == *t) {
                    let _ = p.conn.send_datagram(packet.clone().into());
                }
            }
            seq = seq.wrapping_add(1);
            let mut m = lock(&meter);
            m.sent += 1;
            if on {
                m.microphone.add(&frame);
            }
        }
        // Tell the others how your microphone and sound are, when they change
        // and now and then for anyone who just joined.
        let status = status_packet(session.mic.load(Ordering::Relaxed), session.deaf.load(Ordering::Relaxed), &session.video);
        if status != told.1 || told.0.elapsed() > Duration::from_secs(2) {
            told = (Instant::now(), status);
            let codecs = VideoCodecsPacket { codecs: lock(&session.video.decodes).clone() }.encode();
            for p in &peers {
                let _ = p.conn.send_datagram(status.encode().to_vec().into());
                let _ = p.conn.send_datagram(codecs.to_vec().into());
            }
        }
    }
}

/// The jitter buffers to the speakers: every 10 ms, the speakers are topped up
/// to [`SPEAKER_TARGET`], each voice decoded on its own, then mixed. The echo
/// canceller hears what the speakers played since.
async fn play_audio(
    session: &Session,
    device: &dyn AudioDevice,
    speaker: &Speaker,
    aec: Arc<Mutex<VoiceProcessor>>,
    meter: Arc<Mutex<Meter>>,
) {
    let mut tick = tokio::time::interval(Duration::from_millis(call::FRAME_MS as u64 / 2));
    tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    loop {
        tick.tick().await;
        lock(&aec).hear_played(speaker);
        for _ in 0..PLAY_PER_TICK {
            if speaker.buffered() >= SPEAKER_TARGET || !play_one(session, device, speaker, &meter) {
                break;
            }
        }
    }
}

/// Mixes the next 20 ms from everyone and plays it. False when nobody had
/// anything yet.
fn play_one(session: &Session, device: &dyn AudioDevice, speaker: &Speaker, meter: &Mutex<Meter>) -> bool {
    // Less than one packet left to play: fill in for anyone whose next
    // packet hasn't come. Otherwise wait for it, so topping up never runs
    // ahead of the network and turns packets on their way into late ones.
    let starving = speaker.buffered() < FRAME_SAMPLES;
    let mut mix: Option<Vec<f32>> = None;
    for p in session.peers() {
        let next = {
            let mut jitter = lock(&p.jitter);
            if !starving && jitter.depth() == 0 {
                continue;
            }
            jitter.pop()
        };
        let pcm = match next {
            Next::Packet(packet) => lock(&p.decoder).decode(Some(&packet)),
            Next::Lost => lock(&p.decoder).decode(None),
            Next::Wait => {
                Levels::hold(&p.level, -90.0);
                continue;
            }
        };
        Levels::hold(&p.level, level_db(rms(&pcm)));
        lock(&p.watch).speaker.add(&pcm);
        // As loud as you set this person.
        let mut pcm = pcm;
        let volume = device.volume_of(&p.cert.identity);
        if volume != 1.0 {
            pcm.iter_mut().for_each(|x| *x *= volume);
        }
        match &mut mix {
            None => mix = Some(pcm),
            Some(m) => m.iter_mut().zip(&pcm).for_each(|(a, b)| *a += *b),
        }
    }
    // What people share, in stereo, in two halves of 10 ms as it's decoded.
    let mut shared: Option<Vec<f32>> = None;
    for p in session.peers() {
        let Some(heard) = lock(&p.shared).clone() else { continue };
        let volume = device.stream_volume_of(&p.cert.identity);
        let Some(first) = heard.next(starving) else { continue };
        let second = heard.next(starving).unwrap_or_default();
        let sound = shared.get_or_insert_with(|| vec![0.0; FRAME_SAMPLES * 2]);
        sound.iter_mut().zip(first.iter().chain(&second)).for_each(|(a, b)| *a += b * volume);
    }
    if mix.is_none() && shared.is_none() {
        return false;
    }
    let mut pcm = mix.unwrap_or_else(|| vec![0.0; FRAME_SAMPLES]);
    // Several people talking at once can add up past full scale.
    pcm.iter_mut().for_each(|x| *x = x.clamp(-1.0, 1.0));
    // Who's talking still shows while you're deafened.
    Levels::hold(&session.levels.speaker, level_db(rms(&pcm)));
    // Deafened: keep decoding so the voices pick up cleanly, play silence.
    if session.deaf.load(Ordering::Relaxed) {
        pcm.fill(0.0);
        shared = None;
    }
    match shared {
        Some(mut sound) => {
            sound.as_chunks_mut::<2>().0.iter_mut().zip(&pcm).for_each(|(both, voice)| both.iter_mut().for_each(|x| *x = (*x + voice).clamp(-1.0, 1.0)));
            lock(meter).speaker.add(&sound);
            speaker.push_stereo(&sound);
        }
        None => {
            lock(meter).speaker.add(&pcm);
            speaker.push(&pcm);
        }
    }
    true
}

/// Keeps Call details, the path and who's in the call up to date, closes
/// connections that went silent, and tells the group who's in a group call.
/// Returns when nobody else is left in the call (after a moment, in a group
/// call, unless someone is still ringing).
async fn watch_call(net: &Weak<Net>, session: &Arc<Session>, speaker: &Arc<Speaker>, meter: Arc<Mutex<Meter>>) {
    let id = session.id.as_str();
    let mut tuned = starting_tuning();
    let mut last_stats = Instant::now() - PATH_EVERY;
    let mut alone_since: Option<Instant> = None;
    // Who the group was last told is in the call, and a change not yet told.
    let mut told: Option<(Vec<String>, Instant)> = None;
    let mut waiting: Option<(Vec<String>, Instant)> = None;
    loop {
        let Some(n) = net.upgrade() else { return };
        let (peers, dropped) = session.links();

        // Connections that went quiet are given up on.
        for p in &peers {
            if lock(&p.heard).elapsed() > n.silent_for {
                p.lost.store(true, Ordering::Relaxed);
                p.conn.close(LOST.into(), b"lost");
            }
        }

        // Nobody connected: the call is trying to get them back.
        let reconnecting = peers.is_empty() && !dropped.is_empty();
        let reconnect_changed = n.slot(|s| match s.as_mut().filter(|s| s.info.id == id) {
            Some(s) if s.info.reconnecting != reconnecting => {
                s.info.reconnecting = reconnecting;
                if reconnecting {
                    s.info.quality = None;
                }
                true
            }
            _ => false,
        });
        if reconnect_changed {
            n.call_changed();
        }

        // Nobody else in the call, nor coming back.
        if reconnecting {
            alone_since = None;
        } else if peers.is_empty() {
            let waiting_to_join = n.slot(|s| s.as_ref().filter(|s| s.info.id == id).is_some_and(|s| !s.rung.is_empty()));
            if !session.group {
                return;
            }
            if !waiting_to_join && alone_since.get_or_insert_with(Instant::now).elapsed() >= ALONE_GRACE {
                return;
            }
        } else {
            alone_since = None;
        }

        // Who's in the call, and how they've set their microphone and sound.
        let mut people: Vec<CallPerson> = Vec::new();
        for p in &peers {
            if people.iter().all(|x| x.identity != p.cert.identity) {
                let status = *lock(&p.status);
                people.push(CallPerson {
                    identity: p.cert.identity.clone(),
                    muted: status.muted,
                    deafened: status.sound_off,
                    quality: *lock(&p.quality),
                    reconnecting: false,
                    camera: status.camera,
                    screen: status.screen,
                    video_codecs: lock(&p.codecs).iter().map(|c| crate::codec_name(*c).to_owned()).collect(),
                });
            }
        }
        for (cert, status) in &dropped {
            if people.iter().all(|x| x.identity != cert.identity) {
                people.push(CallPerson {
                    identity: cert.identity.clone(),
                    muted: status.muted,
                    deafened: status.sound_off,
                    quality: None,
                    reconnecting: true,
                    camera: false,
                    screen: false,
                    video_codecs: Vec::new(),
                });
            }
        }
        let people_changed = n.slot(|s| match s.as_mut().filter(|s| s.info.id == id) {
            Some(s) if s.info.people != people => {
                s.info.people = people;
                true
            }
            _ => false,
        });
        if people_changed {
            n.call_changed();
        }

        if session.group && !peers.is_empty() {
            let mut now_in = with_dropped(identities(&peers), &dropped);
            if let Ok(me) = n.core.net_identity() {
                now_in.push(me.cert.identity);
            }
            now_in.sort();
            if told.as_ref().map(|t| &t.0) != Some(&now_in) || told.as_ref().is_some_and(|t| t.1.elapsed() > PEOPLE_REFRESH) {
                match &waiting {
                    Some((w, since)) if *w == now_in => {
                        if since.elapsed() >= PEOPLE_SETTLE {
                            let (chat, started) = n
                                .slot(|s| s.as_ref().filter(|s| s.info.id == id).map(|s| (s.info.chat_id.clone(), s.started_at.unwrap_or_else(now_ms))))
                                .unzip();
                            if let (Some(chat), Some(started)) = (chat, started) {
                                if let Err(e) = n.core.send_group_call(&chat, id, started, now_in.clone()) {
                                    tracing::warn!(error = %e, "couldn't tell the group about its call");
                                }
                            }
                            told = Some((now_in, Instant::now()));
                            waiting = None;
                        }
                    }
                    _ => waiting = Some((now_in, Instant::now())),
                }
            } else {
                waiting = None;
            }
        }

        // Once a second: Call details, the path, and the voice's tuning.
        if last_stats.elapsed() >= PATH_EVERY && !peers.is_empty() {
            last_stats = Instant::now();
            let mut rows: Vec<ConnectionStats> = Vec::new();
            let mut worst: Option<CallQuality> = None;
            let mut best: Option<Tuning> = None;
            // What this device knows about its network, for the others to
            // say why their connection to it is relayed. Sent every second:
            // two bytes, and datagrams can be lost.
            let mine = network_packet(&n.core.network_status());
            for p in &peers {
                let _ = p.conn.send_datagram(mine.encode().to_vec().into());
                let mut w = lock(&p.watch);
                let mut stats = connection_stats(p, &mut w);
                stats.relay_reason = relay_reason(stats.direct, mine, *lock(&p.network));
                // How well the connection did this second, both ways: our audio
                // getting through (the network's losses), and theirs reaching us.
                // The network's loss is all the connection's packets lost
                // (video's too) against all it sent; measuring it against
                // the voice's packets alone made one lost video packet look
                // like a lot.
                let missing = stats.audio_lost + stats.audio_late;
                let expected = missing + stats.audio_received;
                let totals = p.conn.stats();
                let (net_lost, net_sent) = (totals.lost_packets, totals.udp_tx.datagrams);
                let second = LinkSecond {
                    network_lost: u32::try_from(net_lost.saturating_sub(w.before.0)).unwrap_or(u32::MAX),
                    network_sent: u32::try_from(net_sent.saturating_sub(w.before.1)).unwrap_or(u32::MAX),
                    voice_missing: missing.saturating_sub(w.before.2),
                    voice_expected: expected.saturating_sub(w.before.3),
                };
                w.window.push(second);
                w.before = (net_lost, net_sent, missing, expected);
                let loss = w.window.loss_percent();
                let quality = w.control.observe(quality_for(stats.rtt_ms, stats.jitter_ms, loss));
                stats.quality = Some(quality);
                *lock(&p.quality) = Some(quality);
                worst = Some(worst.map_or(quality, |q| q.min(quality)));
                // Each connection's own quality sets how your voice is sent
                // to it. Through a shared public relay it stays at Good's
                // bitrate at most: those limit how fast each device may
                // send. A mailbox server's own relay doesn't (#159).
                let throttled = stats.direct != Some(true) && public_relay(stats.relay.as_deref());
                let want = tuning_for(relay_cap(quality, throttled));
                *lock(&p.tuning) = want;
                best = Some(best.map_or(want, |b: Tuning| if want.bitrate > b.bitrate { want } else { b }));
                rows.push(stats);
            }
            // Call details show the best voice you're sending; each
            // person's line shows their own connection.
            if let Some(t) = best {
                tuned = t;
            }
            let mut stats = fold_stats(rows, &mut lock(&meter), speaker);
            stats.codec = format!("Opus {} kbps, {} kHz mono, {} ms", tuned.bitrate / 1000, call::SAMPLE_RATE / 1000, call::FRAME_MS);
            stats.bitrate_kbps = tuned.bitrate / 1000;
            stats.quality = worst;
            n.update_path(id, stats.direct, stats.rtt_ms);
            let changed = n.slot(|s| match s.as_mut().filter(|s| s.info.id == id) {
                Some(s) => {
                    let changed = s.info.quality != worst;
                    s.info.quality = worst;
                    s.stats = Some(stats);
                    changed
                }
                None => false,
            });
            if changed {
                n.call_changed();
            }
        }
        drop(n);
        let wait = if waiting.is_some() || alone_since.is_some() { Duration::from_millis(250) } else { PATH_EVERY };
        tokio::select! {
            _ = tokio::time::sleep(wait) => {}
            _ = session.changed.notified() => {}
        }
    }
}

/// How the voice is sent before a connection's quality is known.
fn starting_tuning() -> Tuning {
    Tuning { bitrate: VOICE_BITRATE, ..tuning_for(CallQuality::Good) }
}

/// Whether a connection through `relay` (its host; None: not known) goes
/// through one of the shared public relays, which limit each device.
fn public_relay(relay: Option<&str>) -> bool {
    let Some(host) = relay.map(|h| h.trim_end_matches('.').to_ascii_lowercase()) else { return true };
    host.ends_with(".iroh.link")
        || iroh::endpoint::default_relay_mode()
            .relay_map()
            .urls::<Vec<iroh::RelayUrl>>()
            .iter()
            .any(|u| u.host_str().is_some_and(|h| h.trim_end_matches('.').eq_ignore_ascii_case(&host)))
}

/// The quality the voice is tuned for: Excellent drops to Good through a
/// relay that limits how fast each device may send.
fn relay_cap(quality: CallQuality, relayed: bool) -> CallQuality {
    if relayed && quality == CallQuality::Excellent {
        CallQuality::Good
    } else {
        quality
    }
}

/// Works out Call details for one connection.
fn connection_stats(p: &Peer, w: &mut PeerWatch) -> ConnectionStats {
    let addrs = p.call_device().addrs;
    if !addrs.is_empty() {
        *lock(&p.addrs) = addrs;
    }
    let (counts, depth) = {
        let j = lock(&p.jitter);
        (j.counts(), j.depth())
    };
    let jitter_ms = lock(&p.arrivals).jitter_ms();
    let mut stats = link_stats(&p.conn, &mut w.last);
    stats.identity = p.cert.identity.clone();
    stats.speaker_db = w.speaker.take();
    with_audio(stats, counts, depth, jitter_ms)
}

/// A connection's own numbers: its path, round trip, packets and speed
/// since `last` (when last looked at, and the bytes sent and received then).
/// The audio's numbers are left at nothing.
fn link_stats(conn: &Connection, last: &mut (Instant, u64, u64)) -> ConnectionStats {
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

    let route = path.as_ref().map(|path| {
        let local = match path.local_addr() {
            LocalTransportAddr::Ip(ip) => *ip,
            _ => None,
        };
        match path.remote_addr() {
            TransportAddr::Ip(a) => (None, Some(ip_version(a.ip())), local.map(network_kind), Some(network_kind(a.ip()))),
            TransportAddr::Relay(url) => (url.host_str().map(str::to_owned), None, None, None),
            _ => (None, None, None, None),
        }
    });
    let (relay, ip_version, local_network, remote_network) = route.unwrap_or_default();
    let to_u32 = |n: u64| u32::try_from(n).unwrap_or(u32::MAX);
    ConnectionStats {
        identity: String::new(),
        direct: path.as_ref().map(|p| p.is_ip()),
        remote,
        rtt_ms: path.as_ref().and_then(|p| u32::try_from(p.rtt().as_millis()).ok()),
        mtu: path_stats.as_ref().map(|p| u32::from(p.current_mtu)),
        congestion_window_kb: path_stats.as_ref().map(|p| to_u32(p.cwnd / 1024)),
        network_lost: to_u32(totals.lost_packets),
        send_kbps,
        receive_kbps,
        audio_received: 0,
        audio_lost: 0,
        audio_late: 0,
        loss_percent: 0.0,
        jitter_ms: 0.0,
        buffer_ms: 0,
        concealed: 0,
        speaker_db: None,
        quality: None,
        relay,
        ip_version,
        local_network,
        remote_network,
        relay_reason: None,
    }
}

/// A connection's numbers with the audio heard on it: `counts` and `depth`
/// from the jitter buffer(s), `jitter_ms` how unevenly the audio arrived.
fn with_audio(mut stats: ConnectionStats, counts: JitterCounts, depth: usize, jitter_ms: f32) -> ConnectionStats {
    let to_u32 = |n: u64| u32::try_from(n).unwrap_or(u32::MAX);
    let expected = counts.received + counts.late + counts.lost;
    stats.audio_received = to_u32(counts.received);
    stats.audio_lost = to_u32(counts.lost);
    stats.audio_late = to_u32(counts.late);
    stats.loss_percent = if expected == 0 { 0.0 } else { ((counts.lost + counts.late) as f32 * 1000.0 / expected as f32).round() / 10.0 };
    stats.jitter_ms = (jitter_ms * 10.0).round() / 10.0;
    stats.buffer_ms = to_u32(depth as u64) * call::FRAME_MS;
    stats.concealed = to_u32(counts.concealed);
    stats
}

/// What this device tells the others in a call about its network.
fn network_packet(net: &NetworkStatus) -> NetworkPacket {
    NetworkPacket { udp: net.udp, strict_nat: net.strict_nat, tailscale: net.tailscale }
}

/// Why a connection goes through a relay, from both sides' networks. `None`
/// while it's direct or still connecting.
fn relay_reason(direct: Option<bool>, mine: NetworkPacket, theirs: Option<NetworkPacket>) -> Option<RelayReason> {
    if direct != Some(false) {
        return None;
    }
    // Your side first: it's the one you can do something about.
    if mine.udp == Some(false) {
        return Some(RelayReason::YourNetworkBlocksUdp);
    }
    let Some(theirs) = theirs else { return Some(RelayReason::Unknown) };
    if theirs.udp == Some(false) {
        return Some(RelayReason::TheirNetworkBlocksUdp);
    }
    Some(match (mine.strict_nat, theirs.strict_nat) {
        (Some(true), Some(true)) => RelayReason::BothStrictNat,
        (Some(true), _) => RelayReason::YourStrictNat,
        (_, Some(true)) => RelayReason::TheirStrictNat,
        (Some(false), Some(false)) if mine.udp == Some(true) && theirs.udp == Some(true) => RelayReason::StillTrying,
        _ => RelayReason::Unknown,
    })
}

/// Which kind of internet address this is (an IPv4 address written as IPv6
/// counts as IPv4).
fn ip_version(ip: IpAddr) -> IpVersion {
    if ip.to_canonical().is_ipv4() {
        IpVersion::V4
    } else {
        IpVersion::V6
    }
}

/// What kind of network an address belongs to.
fn network_kind(ip: IpAddr) -> NetworkKind {
    let ip = ip.to_canonical();
    if ip.is_loopback() {
        return NetworkKind::ThisDevice;
    }
    if is_tailscale(&ip) {
        return NetworkKind::Shared;
    }
    let local = match ip {
        IpAddr::V4(v4) => v4.is_private() || v4.is_link_local(),
        // Unique local (fc00::/7) and link-local (fe80::/10).
        IpAddr::V6(v6) => (v6.segments()[0] & 0xfe00) == 0xfc00 || (v6.segments()[0] & 0xffc0) == 0xfe80,
    };
    if local {
        NetworkKind::Local
    } else {
        NetworkKind::Internet
    }
}

/// The call's Call details from its connections': for one connection,
/// that connection's numbers; for several, the totals and the weakest.
fn fold_stats(rows: Vec<ConnectionStats>, meter: &mut Meter, speaker: &Speaker) -> CallStats {
    let sum = |f: fn(&ConnectionStats) -> u32| rows.iter().map(f).sum::<u32>();
    let sumf = |f: fn(&ConnectionStats) -> f32| (rows.iter().map(f).sum::<f32>() * 10.0).round() / 10.0;
    let (received, lost, late) = (sum(|r| r.audio_received), sum(|r| r.audio_lost), sum(|r| r.audio_late));
    let expected = received + lost + late;
    let direct = if rows.iter().any(|r| r.direct.is_none()) {
        None
    } else if rows.iter().all(|r| r.direct == Some(true)) {
        Some(true)
    } else {
        Some(false)
    };
    let only = if rows.len() == 1 { rows.first() } else { None };
    CallStats {
        direct: if rows.is_empty() { None } else { direct },
        remote: only.and_then(|r| r.remote.clone()),
        relay: only.and_then(|r| r.relay.clone()),
        ip_version: only.and_then(|r| r.ip_version),
        local_network: only.and_then(|r| r.local_network),
        remote_network: only.and_then(|r| r.remote_network),
        relay_reason: only.and_then(|r| r.relay_reason),
        rtt_ms: rows.iter().filter_map(|r| r.rtt_ms).max(),
        mtu: rows.iter().filter_map(|r| r.mtu).min(),
        congestion_window_kb: rows.iter().filter_map(|r| r.congestion_window_kb).min(),
        network_lost: sum(|r| r.network_lost),
        send_kbps: sumf(|r| r.send_kbps),
        receive_kbps: sumf(|r| r.receive_kbps),
        audio_sent: u32::try_from(meter.sent).unwrap_or(u32::MAX),
        audio_received: received,
        audio_lost: lost,
        audio_late: late,
        loss_percent: if expected == 0 { 0.0 } else { ((lost + late) as f32 * 1000.0 / expected as f32).round() / 10.0 },
        jitter_ms: rows.iter().map(|r| r.jitter_ms).fold(0.0, f32::max),
        buffer_ms: rows.iter().map(|r| r.buffer_ms).max().unwrap_or(0),
        speaker_buffer_ms: u32::try_from(speaker.buffered() as u64 * 1000 / u64::from(call::SAMPLE_RATE)).unwrap_or(u32::MAX),
        concealed: sum(|r| r.concealed),
        microphone_db: meter.microphone.take(),
        speaker_db: meter.speaker.take(),
        codec: String::new(),
        bitrate_kbps: VOICE_BITRATE / 1000,
        quality: None,
        connections: rows,
    }
}

#[cfg(test)]
mod tests {

    #[test]
    fn why_a_connection_is_relayed() {
        use RelayReason::*;
        let net = |udp: Option<bool>, strict: Option<bool>| NetworkPacket { udp, strict_nat: strict, tailscale: false };
        let open = net(Some(true), Some(false));
        // Direct, or still connecting: no reason.
        assert_eq!(relay_reason(Some(true), open, Some(open)), None);
        assert_eq!(relay_reason(None, open, Some(open)), None);
        // Your side first.
        assert_eq!(relay_reason(Some(false), net(Some(false), None), None), Some(YourNetworkBlocksUdp));
        assert_eq!(relay_reason(Some(false), open, Some(net(Some(false), None))), Some(TheirNetworkBlocksUdp));
        assert_eq!(relay_reason(Some(false), net(Some(true), Some(true)), Some(net(Some(true), Some(true)))), Some(BothStrictNat));
        assert_eq!(relay_reason(Some(false), net(Some(true), Some(true)), Some(open)), Some(YourStrictNat));
        assert_eq!(relay_reason(Some(false), open, Some(net(Some(true), Some(true)))), Some(TheirStrictNat));
        assert_eq!(relay_reason(Some(false), open, Some(open)), Some(StillTrying));
        // An older app says nothing; a network not checked yet isn't guessed.
        assert_eq!(relay_reason(Some(false), open, None), Some(Unknown));
        assert_eq!(relay_reason(Some(false), open, Some(NetworkPacket::default())), Some(Unknown));
    }
    use super::*;

    #[test]
    fn only_the_shared_public_relays_cap_calls() {
        assert!(public_relay(Some("euc1-1.relay.n0.iroh.link.")));
        assert!(public_relay(None), "an unknown relay is treated as limited");
        assert!(!public_relay(Some("relay.example.com")), "a mailbox server's own relay");
    }

    #[test]
    fn a_relay_caps_the_voice_at_good() {
        assert_eq!(relay_cap(CallQuality::Excellent, true), CallQuality::Good);
        assert_eq!(relay_cap(CallQuality::Excellent, false), CallQuality::Excellent);
        assert_eq!(relay_cap(CallQuality::Fair, true), CallQuality::Fair, "lower stays as it is");
    }

    #[test]
    fn addresses_are_told_apart() {
        let kind = |ip: &str| network_kind(ip.parse().unwrap());
        assert_eq!(kind("127.0.0.1"), NetworkKind::ThisDevice);
        assert_eq!(kind("192.168.1.24"), NetworkKind::Local);
        assert_eq!(kind("10.0.0.8"), NetworkKind::Local);
        assert_eq!(kind("fe80::1"), NetworkKind::Local);
        assert_eq!(kind("fd00::1"), NetworkKind::Local);
        assert_eq!(kind("100.101.102.103"), NetworkKind::Shared);
        assert_eq!(kind("203.0.113.9"), NetworkKind::Internet);
        assert_eq!(kind("2001:db8::1"), NetworkKind::Internet);
        assert_eq!(ip_version("::ffff:192.168.1.24".parse().unwrap()), IpVersion::V4);
        assert_eq!(kind("::ffff:192.168.1.24"), NetworkKind::Local);
        assert_eq!(ip_version("2001:db8::1".parse().unwrap()), IpVersion::V6);
    }

    #[test]
    fn a_device_that_asks_gets_a_keyframe_at_most_once_a_second() {
        let start = Instant::now();
        let at = |ms: u64| start + Duration::from_millis(ms);
        let mut t = TrackOut::default();
        assert_eq!(t.next(false, at(0)), NextFrame::WantKey, "the first has to be one");
        assert_eq!(t.next(true, at(33)), NextFrame::Send);
        assert_eq!(t.next(false, at(66)), NextFrame::Send);
        // Asked too soon after the last: frames go on until a second is up.
        t.asked = true;
        assert_eq!(t.next(false, at(500)), NextFrame::Send);
        assert_eq!(t.next(false, at(1033)), NextFrame::WantKey, "not forgotten");
        assert_eq!(t.next(true, at(1066)), NextFrame::Send);
        assert_eq!(t.next(false, at(5000)), NextFrame::Send, "once is enough");
        // Asking with every frame for ten seconds makes ten at most.
        let mut keys = 0;
        let mut key = false;
        for ms in (5000..15_000).step_by(33) {
            t.asked = true;
            let next = t.next(key, at(ms));
            keys += u32::from(key && next == NextFrame::Send);
            key = next == NextFrame::WantKey;
        }
        assert!((8..=10).contains(&keys), "{keys}");
    }

    #[test]
    fn the_status_says_what_is_off() {
        let off = VideoSwitches::default();
        let can = StatusPacket { video: true, ..Default::default() };
        assert_eq!(status_packet(true, false, &off), can);
        assert_eq!(status_packet(false, false, &off), StatusPacket { muted: true, ..can });
        assert_eq!(status_packet(false, true, &off), StatusPacket { muted: true, sound_off: true, ..can });
        let camera = VideoSwitches::default();
        camera.camera.store(true, Ordering::Relaxed);
        assert_eq!(status_packet(true, false, &camera), StatusPacket { camera: true, ..can });
    }
}
