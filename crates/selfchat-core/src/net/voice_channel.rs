//! Voice channels on a community server, as this device's call.
//!
//! Joining a voice channel takes the call slot, like a call: the call bar,
//! the microphone and sound switches, push to talk and who's talking all
//! work the same. Underneath it's simpler than a call. There's one
//! connection, the one this device already has to the community server:
//! your voice goes to the server once, as [`AudioPacket`] datagrams, and
//! the server sends everyone else's back as [`VoiceAudio`], each tagged with
//! its speaker's number in the channel. Who's in the channel comes from the
//! server's answer to joining, then from its live events.
//!
//! Call details show that one connection (yours to the server) and the
//! voices heard on it: there's no connection to each person to show.
//!
//! Each packet says how loud it is ([`VoiceSend`]), so the server can pass
//! on only the loudest few people talking: a voice channel can hold any
//! number of people. A moderator can turn your microphone off, move you to
//! another voice channel (you keep your seat, so this follows) or take you
//! out of voice; each shows as a [`VoiceNotice`]. If the connection to the
//! server drops, this joins the same channel again for a while before
//! giving up.
//!
//! This is a child of [`super`] (the call module), so it shares the call's
//! audio pieces and its slot.

use std::sync::atomic::AtomicU64;

use selfchat_proto::community::{CommunityRequest, CommunityResponse, VoiceAudio, VoiceMember, VoiceSend, SILENT};

use super::*;
use selfchat_proto::community_screen::{ChannelKeyframe, ChannelVideo, GameAudio, Presence, Screen, MAX_SCREEN};
use crate::GameActivity;

/// Takes the sound of what you share, 20 ms at a time. False once it's over.
pub type SoundSink = Box<dyn FnMut(&[f32]) -> bool + Send>;

/// What people do in the channel besides talking.
struct Activity {
    mine: Option<GameActivity>,
    screen: bool,
    camera: bool,
    seen: HashMap<u32, (Instant, Presence)>,
    /// Each seat's camera, and the video codecs it can play, once it says:
    /// kept as long as its presence. Older apps never say; your own comes
    /// back only from a server that passes on cameras.
    video: HashMap<u32, SeatVideo>,
    /// Your camera and screen on their way to the server.
    out: [TrackOut; 2],
}

#[derive(Clone, PartialEq)]
struct SeatVideo {
    codecs: Vec<VideoCodec>,
    camera: bool,
}

/// How often viewers asking for a full picture get one, at most: it goes to
/// everyone in the channel, so it's less often than in a call.
const ANSWER_CHANNEL_EVERY: Duration = Duration::from_secs(2);

impl Default for Activity {
    fn default() -> Self {
        let out = || TrackOut { answer_every: ANSWER_CHANNEL_EVERY, ..TrackOut::default() };
        Self { mine: None, screen: false, camera: false, seen: HashMap::new(), video: HashMap::new(), out: [out(), out()] }
    }
}

/// A voice channel this device is in.
pub(crate) struct VoiceRoom {
    pub(super) community: String,
    /// The channel you're in; a moderator can move you.
    channel: Mutex<String>,
    requested_kbps: AtomicU32,
    tuning: Mutex<(Tuning, bool)>,
    server: String,
    /// The connection to the server; a new one after a drop.
    conn: Mutex<Connection>,
    /// Your identity.
    me: String,
    /// Your seat's number in the channel ([`VoiceMember::id`]).
    seat: AtomicU32,
    activity: Mutex<Activity>,
    /// A moderator turned your microphone off.
    silenced: AtomicBool,
    /// Everyone in the channel, you included, as the server last said.
    members: Mutex<Vec<VoiceMember>>,
    /// The voice from each speaker, by their number.
    voices: Mutex<HashMap<u32, Arc<Heard>>>,
    // Independent jitter buffers keep game sound out of voice activity and push to talk.
    games: Mutex<HashMap<u32, Arc<Heard>>>,
    game_seq: AtomicU32,
    levels: Levels,
    /// Voice packets sent, for Call details.
    sent: AtomicU64,
    /// How loud your microphone and what you hear are, for Call details.
    meter: Mutex<Meter>,
    mic: Arc<AtomicBool>,
    deaf: Arc<AtomicBool>,
    talk: Arc<AtomicBool>,
    /// You left, or were moved out.
    left: AtomicBool,
    left_notify: Notify,
    /// Your camera, screen or game changed: tell the others now.
    changed: Notify,
}

/// Someone's voice or the sound of what they share, as it arrives.
pub(super) struct Heard {
    identity: Mutex<String>,
    jitter: Mutex<JitterBuffer>,
    arrivals: Mutex<JitterMeter>,
    decoder: Mutex<ChannelDecoder>,
    level: AtomicU32,
}

impl Heard {
    /// `None` if this device can't decode audio.
    pub(super) fn new(identity: String) -> Option<Self> {
        Some(Self {
            identity: Mutex::new(identity),
            jitter: Mutex::new(JitterBuffer::with_pauses()),
            arrivals: Mutex::new(JitterMeter::default()),
            decoder: Mutex::new(ChannelDecoder::new().ok()?),
            level: AtomicU32::new(quiet()),
        })
    }

    /// One packet of 10 or 20 ms; anything else is dropped.
    pub(super) fn push(&self, seq: u32, opus: &[u8]) {
        let ms = match opus::packet::get_nb_samples(opus, call::SAMPLE_RATE) {
            Ok(FRAME_10MS) => 10,
            Ok(FRAME_SAMPLES) => 20,
            _ => return,
        };
        lock(&self.arrivals).observe_duration(seq, std::time::Instant::now(), ms);
        lock(&self.jitter).push(seq, opus.to_vec());
    }

    /// The next 10 ms, in stereo. `None` while there's nothing to play;
    /// `starving` fills in for a packet that hasn't come.
    pub(super) fn next(&self, starving: bool) -> Option<Vec<f32>> {
        let mut decoder = lock(&self.decoder);
        let pcm = if let Some(tail) = decoder.remaining.take() {
            tail
        } else {
            let mut jitter = lock(&self.jitter);
            if !starving && jitter.depth() == 0 {
                return None;
            }
            let next = jitter.pop();
            drop(jitter);
            match next {
                Next::Packet(packet) => {
                    let pcm = decoder.decode(&packet);
                    let whole: Vec<f32> = pcm.iter().chain(decoder.remaining.iter().flatten()).copied().collect();
                    lock(&self.jitter).played(JitterBuffer::is_silence(&whole));
                    pcm
                }
                Next::Lost => decoder.decode(&[]),
                Next::Wait => {
                    Levels::hold(&self.level, -90.0);
                    return None;
                }
            }
        };
        drop(decoder);
        Levels::hold(&self.level, level_db(rms(&pcm)));
        Some(pcm)
    }
}

// Mix in 10 ms steps. Keep the second half of a 20 ms packet for the next step.
struct ChannelDecoder {
    opus: opus::Decoder,
    remaining: Option<Vec<f32>>,
    samples: usize,
}

impl ChannelDecoder {
    fn new() -> std::result::Result<Self, opus::Error> {
        Ok(Self {
            opus: opus::Decoder::new(call::SAMPLE_RATE, opus::Channels::Stereo)?,
            remaining: None,
            samples: FRAME_SAMPLES,
        })
    }

    fn decode(&mut self, packet: &[u8]) -> Vec<f32> {
        let size = if packet.is_empty() { self.samples } else { FRAME_SAMPLES };
        let mut pcm = vec![0.0; size * 2];
        let n = self.opus.decode_float(packet, &mut pcm, false).unwrap_or(0);
        if n != FRAME_10MS && n != FRAME_SAMPLES {
            return vec![0.0; FRAME_10MS * 2];
        }
        self.samples = n;
        pcm.truncate(n * 2);
        if n == FRAME_SAMPLES {
            self.remaining = Some(pcm.split_off(FRAME_10MS * 2));
        }
        pcm
    }
}

impl VoiceRoom {
    pub(super) fn channel(&self) -> String {
        lock(&self.channel).clone()
    }

    fn conn(&self) -> Connection {
        lock(&self.conn).clone()
    }

    fn has_left(&self) -> bool {
        self.left.load(Ordering::SeqCst)
    }

    pub(super) fn leave(&self) {
        self.left.store(true, Ordering::SeqCst);
        self.left_notify.notify_waiters();
    }

    async fn gone(&self) {
        while !self.left.load(Ordering::SeqCst) {
            let notified = self.left_notify.notified();
            if self.left.load(Ordering::SeqCst) {
                break;
            }
            notified.await;
        }
    }

    fn identity_of(&self, id: u32) -> Option<String> {
        lock(&self.members).iter().find(|m| m.id == id).map(|m| m.identity.clone())
    }

    /// Everyone else in the channel, for the call's people.
    fn people(&self) -> Vec<CallPerson> {
        let members = lock(&self.members).clone();
        let activity = lock(&self.activity);
        members
            .iter()
            .filter(|m| m.identity != self.me)
            .map(|m| CallPerson {
                identity: m.identity.clone(),
                muted: m.muted,
                deafened: m.sound_off,
                quality: None,
                reconnecting: false,
                camera: activity.video.get(&m.id).is_some_and(|v| v.camera),
                screen: activity.seen.get(&m.id).is_some_and(|(_, p)| p.screen),
                video_codecs: activity.video.get(&m.id).into_iter().flat_map(|v| &v.codecs).map(|c| crate::codec_name(*c).to_owned()).collect(),
            })
            .collect()
    }

    fn announce(&self, decodes: Vec<VideoCodec>) {
        let channel = self.channel();
        let seat = self.seat.load(Ordering::SeqCst);
        let state = lock(&self.activity);
        let video = ChannelVideo { seat, channel: &channel, codecs: decodes, camera: state.camera }.encode();
        let p = Presence { seat, channel: channel.clone(), screen: state.screen, game: state.mine.clone() };
        // The presence first: the server takes the rest only from someone who sent one.
        for bytes in [p.encode(), video].into_iter().flatten() {
            let _ = self.conn().send_datagram(bytes.into());
        }
    }

    /// Asks whoever `identity` is here for a full picture of their track.
    pub(super) fn ask_for_keyframe(&self, identity: &str, track: VideoTrack) {
        let Some(of) = lock(&self.members).iter().find(|m| m.identity == identity).map(|m| m.id) else { return };
        let request = ChannelKeyframe { seat: self.seat.load(Ordering::SeqCst), channel: &self.channel(), of, track };
        if let Some(bytes) = request.encode() {
            let _ = self.conn().send_datagram(bytes.into());
        }
    }

    pub(super) fn set_video(&self, track: VideoTrack, on: bool) {
        let mut state = lock(&self.activity);
        let shown = match track {
            VideoTrack::Camera => &mut state.camera,
            VideoTrack::Screen => &mut state.screen,
        };
        let was = std::mem::replace(shown, on);
        if on && !was {
            // A track starting again starts with a keyframe.
            state.out[track_index(track)].need_key = true;
        }
        drop(state);
        self.changed.notify_one();
    }

    pub(super) fn send_video(&self, frame: &VideoFrame, stream: &[u8]) -> crate::VideoSent {
        let channel = self.channel();
        let mut state = lock(&self.activity);
        let on = match frame.track {
            VideoTrack::Camera => state.camera,
            VideoTrack::Screen => state.screen,
        };
        if !on || self.has_left() {
            return crate::VideoSent::default();
        }
        // Newer apps ask for a full picture when they need one. Someone on an
        // older one, or a server that won't pass that on, gets them regularly.
        let can_ask = state.seen.keys().all(|seat| state.video.contains_key(seat)) && state.video.contains_key(&self.seat.load(Ordering::SeqCst));
        let out = &mut state.out[track_index(frame.track)];
        if !can_ask && out.last_key.is_some_and(|at| at.elapsed() >= ANSWER_CHANNEL_EVERY) {
            out.asked = true;
        }
        let next = out.next(frame.keyframe, Instant::now());
        if next != NextFrame::Send {
            return crate::VideoSent { keyframe: true, skipped: next == NextFrame::Skip };
        }
        let packet = Screen { seat: self.seat.load(Ordering::SeqCst), channel: &channel, frame: stream };
        let Some(bytes) = packet.encode() else { return crate::VideoSent::default() };
        let in_flight = out.in_flight.clone();
        in_flight.fetch_add(1, Ordering::Relaxed);
        let conn = self.conn();
        tokio::spawn(async move {
            let send = async {
                let mut s = conn.open_uni().await.ok()?;
                let _ = s.set_priority(-1);
                s.write_all(&bytes).await.ok()?;
                s.finish().ok()
            };
            let _ = tokio::time::timeout(Duration::from_millis(500), send).await;
            in_flight.fetch_sub(1, Ordering::Relaxed);
        });
        crate::VideoSent::default()
    }

    pub(super) fn levels(&self) -> CallLevels {
        let mic_on = self.mic.load(Ordering::Relaxed);
        let mic = Levels::get(&self.levels.mic);
        let mut talking: Vec<String> = Vec::new();
        for h in lock(&self.voices).values() {
            let who = lock(&h.identity).clone();
            if Levels::get(&h.level) > TALKING_DB && !who.is_empty() && !talking.contains(&who) {
                talking.push(who);
            }
        }
        let sending = self.levels.sending.load(Ordering::Relaxed);
        CallLevels {
            me: mic_on && sending && mic > TALKING_DB,
            them: !talking.is_empty(),
            talking,
            microphone_db: mic,
            threshold_db: Levels::get(&self.levels.threshold),
        }
    }
}

/// The call id a voice channel shows as.
fn call_id(channel: &str) -> String {
    format!("voice:{channel}")
}

impl Net {
    /// A sink for 20 ms of 48 kHz stereo from what you share in this chat's
    /// call or voice channel. A move, stop or reconnect invalidates it, even
    /// if another call starts.
    pub fn game_audio(&self, chat: &str) -> Result<SoundSink> {
        let (room, session) = self
            .slot(|s| s.as_ref().filter(|s| s.info.chat_id == chat && s.info.screen).map(|s| (s.voice.clone(), s.session.clone())))
            .ok_or_else(|| Error::Protocol("Share a window or a screen here first.".into()))?;
        let mut encoder = opus::Encoder::new(call::SAMPLE_RATE, opus::Channels::Stereo, opus::Application::Audio)
            .map_err(|e| Error::Protocol(e.to_string()))?;
        let _ = encoder.set_bitrate(opus::Bitrate::Bits(96000));
        // How loud everyone hears it: the volume of your own stream.
        let device = self.audio.0.lock().unwrap_or_else(|p| p.into_inner()).clone();
        let mut packet = move |pcm: &[f32], me: &str| {
            let mut bytes = [0; 880];
            let volume = device.stream_volume_of(me);
            let louder: Vec<f32> = pcm.iter().map(|s| (s * volume).clamp(-1.0, 1.0)).collect();
            encoder.encode_float(&louder, &mut bytes).ok().map(|n| bytes[..n].to_vec())
        };
        if let Some(room) = room {
            let seat = room.seat.load(Ordering::SeqCst);
            let channel = chat.to_owned();
            return Ok(Box::new(move |pcm| {
                if room.has_left() || room.channel() != channel || seat != room.seat.load(Ordering::SeqCst)
                    || !lock(&room.activity).screen { return false; }
                if room.silenced.load(Ordering::Relaxed) || pcm.len() != FRAME_SAMPLES * 2 { return true; }
                let Some(opus) = packet(pcm, &room.me) else { return false };
                let seq = room.game_seq.fetch_add(1, Ordering::Relaxed);
                let Some(bytes) = (GameAudio { seat, channel: &channel, seq, opus: &opus }).encode() else { return false };
                let _ = room.conn().send_datagram(bytes.into());
                true
            }));
        }
        let session = session.ok_or_else(|| Error::Protocol("The call hasn't started yet.".into()))?;
        let me = self.core.state()?.profile.map(|p| p.identity_id).unwrap_or_default();
        let mut seq = 0u32;
        Ok(Box::new(move |pcm| {
            if session.left.load(Ordering::SeqCst) || !session.video.on(VideoTrack::Screen) { return false; }
            if pcm.len() != FRAME_SAMPLES * 2 { return true; }
            let Some(opus) = packet(pcm, &me) else { return false };
            seq = seq.wrapping_add(1);
            let Some(bytes) = (SharedSound { seq, opus: &opus }).encode() else { return false };
            // Straight to everyone in the call, encrypted like the voice.
            for p in session.peers() {
                let _ = p.conn.send_datagram(bytes.clone().into());
            }
            true
        }))
    }

    pub fn set_game_activity(&self, channel: &str, game: Option<GameActivity>) -> Result<()> {
        let room = self.slot(|s| s.as_ref().filter(|s| s.info.chat_id == channel && s.info.games.is_some()).and_then(|s| s.voice.clone()))
            .ok_or_else(|| Error::Protocol("Join a voice channel that supports game activity.".into()))?;
        let p = Presence { channel: channel.into(), seat: room.seat.load(Ordering::SeqCst), screen: false, game };
        if p.encode().is_none() {
            return Err(Error::Protocol("Shorten your game details and check the join link.".into()));
        }
        {
            let current = lock(&room.channel);
            if *current != channel { return Err(Error::Protocol("You changed voice channels.".into())); }
            lock(&room.activity).mine = p.game;
        }
        room.changed.notify_one();
        self.voice_people_changed(&room);
        Ok(())
    }

    /// Joins a voice channel in a community, as this device's call. Leaves a
    /// voice channel you're already in; a call has to be hung up first.
    pub async fn join_voice_channel(&self, community: &str, channel: &str, name: &str) -> Result<CallInfo> {
        // Already here, or in another voice channel (leave it), or in a call.
        let current = self.slot(|s| s.as_ref().map(|s| (s.voice.clone(), s.info.clone())));
        match current {
            Some((Some(room), info)) if room.channel() == channel => return Ok(info),
            Some((Some(room), _)) => {
                room.leave();
                // Its task clears the slot as it goes.
                for _ in 0..50 {
                    if self.slot(|s| s.is_none()) {
                        break;
                    }
                    tokio::time::sleep(Duration::from_millis(20)).await;
                }
            }
            // A call: wait a moment in case it's just been hung up.
            Some((None, _)) => {
                for _ in 0..75 {
                    tokio::time::sleep(Duration::from_millis(20)).await;
                    if self.slot(|s| s.is_none()) {
                        break;
                    }
                }
                if self.slot(|s| s.is_some()) {
                    return Err(Error::Protocol("You're in a call. Hang up first.".into()));
                }
            }
            None => {}
        }
        let stored = self.stored(community)?;
        let conn = self.community_conn(&stored.server).await?;
        let switches = self.switches();
        let req = CommunityRequest::JoinVoice {
            channel: channel.into(),
            muted: !switches.microphone,
            sound_off: switches.deafened,
        };
        let (you, members) = match self.community_call(&stored.server, &req).await? {
            CommunityResponse::Voice { you, members, .. } => (you, members),
            _ => return Err(Error::Protocol("The community server gave an unexpected answer.".into())),
        };
        let info = CallInfo {
            id: call_id(channel),
            chat_id: channel.into(),
            friend_id: community.into(),
            friend_name: name.into(),
            outgoing: true,
            state: CallState::Active,
            answered_at: Some(now_ms()),
            microphone: switches.microphone,
            deafened: switches.deafened,
            direct: None,
            rtt_ms: None,
            problem: None,
            quality: None,
            reconnecting: false,
            group: true,
            people: Vec::new(),
            camera: false,
            screen: false,
            muted_by_moderator: you.muted_by_moderator,
            games: None,
            cameras: false,
            sounds: false,
        };
        let mut slot = CallSlot::new(info, switches);
        let room = Arc::new(VoiceRoom {
            community: community.into(),
            channel: Mutex::new(channel.into()),
            requested_kbps: AtomicU32::new(0),
            tuning: Mutex::new((starting_tuning(), false)),
            server: stored.server.clone(),
            conn: Mutex::new(conn),
            me: you.identity.clone(),
            seat: AtomicU32::new(you.id),
            activity: Mutex::default(),
            silenced: AtomicBool::new(you.muted_by_moderator),
            members: Mutex::new(members),
            voices: Mutex::new(HashMap::new()),
            games: Mutex::default(),
            game_seq: AtomicU32::new(0),
            levels: Levels::default(),
            sent: AtomicU64::new(0),
            meter: Mutex::default(),
            mic: slot.mic.clone(),
            deaf: slot.deaf.clone(),
            talk: slot.talk.clone(),
            left: AtomicBool::new(false),
            left_notify: Notify::new(),
            changed: Notify::new(),
        });
        slot.info.people = room.people();
        slot.voice = Some(room.clone());
        let info = slot.info.clone();
        // Something else took the slot while joining: give the seat back.
        let taken = self.slot(|s| {
            if s.is_some() {
                return false;
            }
            *s = Some(slot);
            true
        });
        if !taken {
            let _ = self.community_call(&stored.server, &CommunityRequest::LeaveVoice).await;
            return Err(Error::Protocol("You're in a call. Hang up first.".into()));
        }
        let weak = self.weak();
        let current = room.clone();
        tokio::spawn(async move {
            let Some(n) = weak.upgrade() else { return };
            let req = CommunityRequest::Community { community: current.community.clone() };
            if let Ok(CommunityResponse::Community { community }) = n.community_call(&current.server, &req).await {
                let id = current.channel();
                let kbps = community.channels.iter().find(|c| c.id == id).and_then(|c| c.voice_kbps);
                current.requested_kbps.store(kbps.unwrap_or(0), Ordering::Relaxed);
            }
        });
        tokio::spawn(run_voice(self.weak(), room));
        self.call_changed();
        Ok(info)
    }

    /// Tells the voice channel you're in that your microphone or sound changed.
    pub(super) fn voice_switches_changed(&self) {
        let Some((room, mic, deaf)) = self.slot(|s| {
            let s = s.as_ref()?;
            Some((s.voice.clone()?, s.info.microphone, s.info.deafened))
        }) else {
            return;
        };
        let weak = self.weak();
        tokio::spawn(async move {
            let Some(n) = weak.upgrade() else { return };
            let req = CommunityRequest::VoiceState { muted: !mic, sound_off: deaf };
            if let Err(e) = n.community_call(&room.server, &req).await {
                tracing::debug!(error = %e, "couldn't tell the voice channel about your microphone");
            }
        });
    }

    pub(in crate::net) fn refresh_voice_tuning(&self, community: &str, channels: &[selfchat_proto::community::Channel]) {
        let Some(room) = self.slot(|s| s.as_ref().and_then(|s| s.voice.clone())) else { return };
        if room.community == community {
            let id = room.channel();
            let kbps = channels.iter().find(|c| c.id == id).and_then(|c| c.voice_kbps);
            room.requested_kbps.store(kbps.unwrap_or(0), Ordering::Relaxed);
        }
    }

    /// Someone joined, changed or left a voice channel in a community; `by`
    /// is the moderator who did it, if one did.
    pub(in crate::net) fn voice_changed(&self, community: &str, joined_or_changed: Option<&VoiceMember>, left: Option<(&str, &str)>, by: Option<&str>) {
        let Some(room) = self.slot(|s| s.as_ref().and_then(|s| s.voice.clone())) else { return };
        if room.community != community {
            return;
        }
        let mut notice = None;
        let mut moved = false;
        {
            let mut members = lock(&room.members);
            if let Some(m) = joined_or_changed {
                let mine = m.identity == room.me && m.id == room.seat.load(Ordering::SeqCst);
                if mine && m.channel != room.channel() {
                    // A moderator moved you: the same seat, somewhere else.
                    {
                        let mut channel = lock(&room.channel);
                        *lock(&room.activity) = Activity::default();
                        *channel = m.channel.clone();
                    }
                    room.requested_kbps.store(0, Ordering::Relaxed);
                    *lock(&room.tuning) = (starting_tuning(), false);
                    members.clear();
                    lock(&room.voices).clear();
                    moved = true;
                    if let Some(by) = by {
                        notice = Some(VoiceNotice::Moved { channel: m.channel.clone(), by: by.into() });
                    }
                }
                if mine && room.silenced.swap(m.muted_by_moderator, Ordering::SeqCst) != m.muted_by_moderator {
                    if let Some(by) = by {
                        notice = Some(if m.muted_by_moderator { VoiceNotice::MicOff { by: by.into() } } else { VoiceNotice::MicOn { by: by.into() } });
                    }
                }
                members.retain(|x| x.identity != m.identity);
                if m.channel == room.channel() {
                    members.push(m.clone());
                }
                // You joined a voice channel on another device: this one's seat is gone.
                if m.identity == room.me && !mine {
                    room.leave();
                }
            }
            if let Some((channel, identity)) = left {
                if channel == room.channel() {
                    members.retain(|x| x.identity != identity);
                }
            }
            // Numbers can change when someone joins again: who each voice is.
            let voices = lock(&room.voices);
            for (id, h) in voices.iter() {
                if let Some(m) = members.iter().find(|m| m.id == *id) {
                    *lock(&h.identity) = m.identity.clone();
                }
            }
        }
        if let Some((channel, _)) = left.filter(|(c, who)| *c == room.channel() && *who == room.me) {
            match by {
                // A moderator took you out, or is moving you: if no move
                // follows in a moment, you're out.
                Some(by) => {
                    let (weak, room, channel, by) = (self.weak(), room.clone(), channel.to_string(), by.to_string());
                    tokio::spawn(async move {
                        tokio::time::sleep(MOVE_GRACE).await;
                        if room.channel() == channel && !room.has_left() {
                            room.leave();
                            if let Some(n) = weak.upgrade() {
                                n.core.emit(CoreEvent::VoiceNotice { community: room.community.clone(), notice: VoiceNotice::Removed { by } });
                            }
                        }
                    });
                }
                // Your seat went: moved to another device, or removed.
                None => room.leave(),
            }
        }
        if moved {
            // Who's in the channel you were moved to.
            let (weak, room) = (self.weak(), room.clone());
            tokio::spawn(async move {
                let Some(n) = weak.upgrade() else { return };
                let req = CommunityRequest::Community { community: room.community.clone() };
                if let Ok(CommunityResponse::Community { community }) = n.community_call(&room.server, &req).await {
                    n.refresh_voice_tuning(&room.community, &community.channels);
                    let channel = room.channel();
                    let mut members = lock(&room.members);
                    for m in community.voice.into_iter().filter(|m| m.channel == channel) {
                        if !members.iter().any(|x| x.identity == m.identity) {
                            members.push(m);
                        }
                    }
                }
                n.voice_people_changed(&room);
            });
        }
        if let Some(notice) = notice {
            self.core.emit(CoreEvent::VoiceNotice { community: community.into(), notice });
        }
        self.voice_people_changed(&room);
    }

    /// The call's people, channel and microphone lock, as the room has them now.
    fn voice_people_changed(&self, room: &Arc<VoiceRoom>) {
        let people = room.people();
        let (games, screen, camera, cameras) = {
            let live: Vec<_> = lock(&room.activity).seen.iter().filter_map(|(&id, (_, p))| p.screen.then_some(id)).collect();
            lock(&room.games).retain(|id, _| live.contains(id));
            let members = lock(&room.members);
            let state = lock(&room.activity);
            let mut games = HashMap::new();
            for m in members.iter().filter(|m| m.identity != room.me) {
                if let Some(game) = state.seen.get(&m.id).and_then(|(_, p)| p.game.clone()) {
                    games.insert(m.identity.clone(), game);
                }
            }
            if let Some(game) = state.mine.clone() { games.insert(room.me.clone(), game); }
            let seat = room.seat.load(Ordering::SeqCst);
            (state.seen.contains_key(&seat).then_some(games), state.screen, state.camera, state.video.contains_key(&seat))
        };
        let channel = room.channel();
        let silenced = room.silenced.load(Ordering::SeqCst);
        self.slot(|s| {
            if let Some(s) = s.as_mut().filter(|s| s.voice.as_ref().is_some_and(|r| Arc::ptr_eq(r, room))) {
                s.info.people = people;
                s.info.sounds = games.is_some();
                s.info.games = games;
                s.info.screen = screen;
                s.info.camera = camera;
                s.info.cameras = cameras;
                s.video.screen.store(screen, Ordering::Relaxed);
                s.video.camera.store(camera, Ordering::Relaxed);
                s.info.chat_id = channel;
                s.info.muted_by_moderator = silenced;
            }
        });
        self.call_changed();
    }
}

/// How long a moderator's move has to follow their taking you out.
const MOVE_GRACE: Duration = Duration::from_millis(1500);
/// How long to keep trying to get back into a voice channel after the
/// connection to its server drops.
const REJOIN_FOR: Duration = Duration::from_secs(30);

/// A voice channel's audio, until you leave, or the connection goes and
/// joining again doesn't work.
async fn run_voice(net: Weak<Net>, room: Arc<VoiceRoom>) {
    let Some(n) = net.upgrade() else { return };
    let id = call_id(&room.channel());
    let device = n.audio.0.lock().unwrap_or_else(|p| p.into_inner()).clone();
    let ports = match device.open_voice() {
        Ok(p) => p,
        Err(problem) => {
            n.set_call_problem(&id, problem);
            NullAudio.open().expect("silence always opens")
        }
    };
    let encoder = VoiceEncoder::new();
    drop(n);
    let AudioPorts { mut mic, speaker, guard } = ports;
    let aec = Arc::new(Mutex::new(VoiceProcessor::new(device.voice().processing)));
    let lost = match encoder {
        Ok(mut encoder) => loop {
            let conn = room.conn();
            let lost = tokio::select! {
                _ = room.gone() => false,
                _ = conn.closed() => true,
                _ = hear(&net, &room, &conn) => true,
                _ = screens(&net, &room, &conn) => true,
                _ = announce(&net, &room) => false,
                _ = speak(&room, device.as_ref(), &mut mic, &mut encoder, aec.clone()) => false,
                _ = play(&room, device.as_ref(), &speaker, aec.clone()) => false,
                _ = watch(&net, &room, &id, &speaker) => false,
            };
            if !lost || room.has_left() || !rejoin(&net, &room, &id).await {
                break lost;
            }
        },
        Err(_) => {
            if let Some(n) = net.upgrade() {
                n.set_call_problem(&id, "This device can't encode the call's audio.".into());
            }
            false
        }
    };
    drop(guard);
    room.leave();
    let Some(n) = net.upgrade() else { return };
    // Give the seat back (it's gone already if the connection closed).
    if !lost {
        let _ = tokio::time::timeout(Duration::from_secs(3), n.community_call(&room.server, &CommunityRequest::LeaveVoice)).await;
    }
    let cleared = n.slot(|s| s.take_if(|s| s.voice.as_ref().is_some_and(|r| Arc::ptr_eq(r, &room))));
    if let Some(slot) = cleared {
        n.remember_switches(&slot);
        if lost {
            n.core.emit(CoreEvent::CallTrouble { call_id: id, trouble: CallTrouble::Dropped });
        }
        n.call_changed();
    }
}

/// The connection to the server dropped: joins the same voice channel again,
/// trying for a while. `false` if that didn't work, or you left meanwhile.
async fn rejoin(net: &Weak<Net>, room: &Arc<VoiceRoom>, id: &str) -> bool {
    let reconnecting = |on: bool| {
        if let Some(n) = net.upgrade() {
            n.slot(|s| {
                if let Some(s) = s.as_mut().filter(|s| s.info.id == id) {
                    s.info.reconnecting = on;
                }
            });
            n.call_changed();
        }
    };
    reconnecting(true);
    let until = Instant::now() + REJOIN_FOR;
    let mut wait = Duration::from_millis(500);
    while Instant::now() < until {
        tokio::select! {
            _ = room.gone() => return false,
            _ = tokio::time::sleep(wait) => {}
        }
        wait = (wait * 2).min(Duration::from_secs(4));
        let Some(n) = net.upgrade() else { return false };
        let req = CommunityRequest::JoinVoice {
            channel: room.channel(),
            muted: !room.mic.load(Ordering::Relaxed),
            sound_off: room.deaf.load(Ordering::Relaxed),
        };
        match n.community_call(&room.server, &req).await {
            Ok(CommunityResponse::Voice { you, members, .. }) => {
                let Ok(conn) = n.community_conn(&room.server).await else { continue };
                *lock(&room.conn) = conn;
                *lock(&room.activity) = Activity::default();
                room.seat.store(you.id, Ordering::SeqCst);
                room.silenced.store(you.muted_by_moderator, Ordering::SeqCst);
                *lock(&room.members) = members;
                lock(&room.voices).clear();
                reconnecting(false);
                n.voice_people_changed(room);
                return true;
            }
            // Refused: the channel went, it's full, or you may no longer join.
            Ok(_) | Err(Error::Protocol(_)) => return false,
            // Not reachable yet.
            Err(_) => {}
        }
    }
    false
}

/// Repeat activity so a lost datagram or a late join heals on its own.
async fn announce(net: &Weak<Net>, room: &Arc<VoiceRoom>) {
    loop {
        let changed = {
            let mut state = lock(&room.activity);
            let n = state.seen.len();
            let Activity { seen, video, .. } = &mut *state;
            seen.retain(|_, (at, _)| at.elapsed() < Duration::from_secs(6));
            video.retain(|seat, _| seen.contains_key(seat));
            if !state.seen.contains_key(&room.seat.load(Ordering::SeqCst)) {
                state.screen = false;
                state.camera = false;
                state.mine = None;
            }
            state.seen.len() != n
        };
        if changed {
            if let Some(n) = net.upgrade() { n.voice_people_changed(room); }
        }
        room.announce(net.upgrade().map(|n| lock(&n.video_decodes).clone()).unwrap_or_default());
        // The server takes one at most every 100 ms.
        tokio::time::sleep(Duration::from_millis(120)).await;
        let _ = tokio::time::timeout(Duration::from_secs(2), room.changed.notified()).await;
    }
}

async fn screens(net: &Weak<Net>, room: &VoiceRoom, conn: &Connection) {
    while let Ok(mut recv) = conn.accept_uni().await {
        let Ok(Ok(bytes)) = tokio::time::timeout(Duration::from_millis(750), recv.read_to_end(MAX_SCREEN)).await else { continue };
        let Some(screen) = Screen::decode(&bytes) else { continue };
        if screen.channel != room.channel() || room.has_left() { continue; }
        let on = {
            let state = lock(&room.activity);
            match screen.track() {
                VideoTrack::Camera => state.video.get(&screen.seat).is_some_and(|v| v.camera),
                VideoTrack::Screen => state.seen.get(&screen.seat).is_some_and(|(_, p)| p.screen),
            }
        };
        if !on { continue; }
        if let (Some(n), Some(id)) = (net.upgrade(), room.identity_of(screen.seat)) {
            n.video_arrived(&id, screen.frame.to_vec());
        }
    }
}

/// Everyone's voice from the server, into their jitter buffers.
async fn hear(net: &Weak<Net>, room: &Arc<VoiceRoom>, conn: &Connection) {
    while let Ok(datagram) = conn.read_datagram().await {
        if let Some(p) = Presence::decode(&datagram) {
            if p.channel != room.channel() || (p.seat != room.seat.load(Ordering::SeqCst) && room.identity_of(p.seat).is_none()) { continue; }
            let changed = {
                let mut state = lock(&room.activity);
                let changed = state.seen.get(&p.seat).is_none_or(|(_, old)| old != &p);
                state.seen.insert(p.seat, (Instant::now(), p));
                changed
            };
            if changed {
                if let Some(n) = net.upgrade() { n.voice_people_changed(room); }
            }
            continue;
        }
        if let Some(p) = ChannelVideo::decode(&datagram) {
            let mine = p.seat == room.seat.load(Ordering::SeqCst);
            if p.channel != room.channel() || (!mine && room.identity_of(p.seat).is_none()) { continue; }
            let said = SeatVideo { codecs: p.codecs, camera: p.camera };
            let changed = {
                let mut state = lock(&room.activity);
                // Kept only with the seat's presence, which comes first.
                if !state.seen.contains_key(&p.seat) { continue; }
                let before = state.video.insert(p.seat, said.clone());
                if before.is_none() && !mine {
                    // Someone new needs a full picture to start with.
                    state.out.iter_mut().for_each(|t| t.asked = true);
                }
                before != Some(said)
            };
            if changed {
                if let Some(n) = net.upgrade() { n.voice_people_changed(room); }
            }
            continue;
        }
        if let Some(p) = ChannelKeyframe::decode(&datagram) {
            if p.channel == room.channel() && p.of == room.seat.load(Ordering::SeqCst) {
                lock(&room.activity).out[track_index(p.track)].asked = true;
            }
            continue;
        }
        let (voice, streams) = if let Some(sound) = GameAudio::decode(&datagram) {
            if sound.channel != room.channel() || room.deaf.load(Ordering::Relaxed)
                || !lock(&room.activity).seen.get(&sound.seat).is_some_and(|(_, p)| p.screen) { continue; }
            (VoiceAudio { from: sound.seat, seq: sound.seq, opus: sound.opus }, &room.games)
        } else if let Some(voice) = VoiceAudio::decode(&datagram) {
            (voice, &room.voices)
        } else { continue };
        // Resolve the seat before taking the stream lock. Moves lock members first.
        let identity = room.identity_of(voice.from);
        let heard = {
            let mut voices = lock(streams);
            if let Some(h) = voices.get(&voice.from) {
                h.clone()
            } else {
                let Some(h) = Heard::new(identity.unwrap_or_default()) else { continue };
                let h = Arc::new(h);
                voices.insert(voice.from, h.clone());
                h
            }
        };
        heard.push(voice.seq, voice.opus);
    }
}

/// Your microphone to the server, every 20 ms, while it's on, each packet
/// saying how loud it is. Quiet stretches go as silence, so voices start
/// cleanly; nothing goes while it's off, by you or a moderator (the server
/// wouldn't pass it on).
async fn speak(
    room: &VoiceRoom,
    device: &dyn AudioDevice,
    mic: &mut tokio::sync::mpsc::Receiver<Vec<f32>>,
    encoder: &mut VoiceEncoder,
    aec: Arc<Mutex<VoiceProcessor>>,
) {
    let mut tick = tokio::time::interval(Duration::from_millis(10));
    tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    let mut pending: Vec<f32> = Vec::with_capacity(MIC_MAX);
    let mut last_frame = Instant::now();
    let mut seq: u32 = 0;
    let mut music = VoiceEncoder::music().ok();
    let mut previous = None;
    let mut gate = VoiceGate::default();
    loop {
        tick.tick().await;
        let voice = device.voice();
        let (tuning, stereo) = *lock(&room.tuning);
        let stereo = stereo && music.is_some();
        if previous != Some((tuning, stereo)) {
            pending.clear();
            encoder.tune(tuning);
            if let Some(music) = music.as_mut() { music.tune(tuning); }
            previous = Some((tuning, stereo));
        }
        let width = if stereo { 2 } else { 1 };
        if !stereo { lock(&aec).set(voice.processing); }
        for mut frame in crate::audio::newest_frames(mic, MIC_MAX / FRAME_10MS) {
            if frame.len() == FRAME_10MS * 2 {
                if !stereo {
                    for i in 0..FRAME_10MS { frame[i] = (frame[2 * i] + frame[2 * i + 1]) * 0.5; }
                    frame.truncate(FRAME_10MS);
                }
            } else if frame.len() == FRAME_10MS {
                if stereo { frame = frame.into_iter().flat_map(|x| [x, x]).collect(); }
            } else { continue; }
            if !stereo { lock(&aec).capture(&mut frame); }
            pending.extend_from_slice(&frame);
            last_frame = Instant::now();
        }
        let over = pending.len().saturating_sub(MIC_MAX * width);
        pending.drain(..over);
        let mut frames: Vec<Vec<f32>> = Vec::new();
        let samples = if short_frame(tuning) { FRAME_10MS } else { FRAME_SAMPLES };
        while pending.len() >= samples * width {
            frames.push(pending.drain(..samples * width).collect());
        }
        if frames.is_empty() && last_frame.elapsed() > MIC_QUIET {
            frames.push(vec![0.0; samples * width]);
        }
        for mut frame in frames {
            let on = room.mic.load(Ordering::Relaxed);
            let level = level_db(rms(&frame));
            Levels::hold(&room.levels.mic, level);
            let sending = gate.open(&voice, level, room.talk.load(Ordering::Relaxed));
            room.levels.sending.store(sending, Ordering::Relaxed);
            room.levels.threshold.store(gate.threshold_db(&voice).to_bits(), Ordering::Relaxed);
            seq = seq.wrapping_add(1);
            if !on || room.silenced.load(Ordering::Relaxed) {
                continue;
            }
            if !sending {
                frame.fill(0.0);
            }
            lock(&room.meter).microphone.add(&frame);
            let active = if stereo { music.as_mut().unwrap() } else { &mut *encoder };
            if let Some(opus) = active.encode(&frame) {
                let loudness = if sending { VoiceSend::level_of(level) } else { SILENT };
                let packet = VoiceSend { seq, level: loudness, opus: &opus }.encode();
                if room.conn().send_datagram(packet.into()).is_ok() {
                    room.sent.fetch_add(1, Ordering::Relaxed);
                }
            }
        }
    }
}

// At 510 kbps, 10 ms fits in one datagram but 20 ms does not.
fn short_frame(tuning: Tuning) -> bool {
    tuning.bitrate * call::FRAME_MS as u32 > call::MAX_PAYLOAD as u32 * 8_000
}

fn channel_tuning(kbps: u32, direct: Option<bool>, quality: CallQuality) -> (Tuning, bool) {
    if kbps == 0 || direct != Some(true) || quality != CallQuality::Excellent {
        return (tuning_for(relay_cap(quality, direct != Some(true))), false);
    }
    let bitrate = kbps.clamp(6, 510).saturating_mul(1000);
    (Tuning { bitrate, ..tuning_for(quality) }, bitrate > 128_000)
}

#[test]
fn voice_music_reaches_stereo_output_in_small_packets() {
    let mut encoder = VoiceEncoder::music().unwrap();
    let mut decoder = ChannelDecoder::new().unwrap();
    let tuning = channel_tuning(510, Some(true), CallQuality::Excellent).0;
    assert_eq!(tuning.bitrate, 510_000);
    assert!(short_frame(tuning));
    encoder.tune(tuning);
    let speaker = Speaker::default();
    for step in 0..10 {
        let pcm: Vec<_> = (0..FRAME_10MS).flat_map(|i| {
            [((step * FRAME_10MS + i) as f32 * 0.1).sin() * 0.5, 0.0]
        }).collect();
        let packet = encoder.encode(&pcm).unwrap();
        assert!(packet.len() <= call::MAX_PAYLOAD);
        let decoded = decoder.decode(&packet);
        assert!(decoder.remaining.is_none());
        speaker.push_stereo(&decoded);
    }
    let mut feed = crate::audio::SpeakerFeed::new(48_000, 2);
    let mut output = vec![0.0; FRAME_10MS * 16];
    feed.fill(&speaker, &mut output);
    let left: Vec<_> = output.iter().step_by(2).copied().collect();
    let right: Vec<_> = output.iter().skip(1).step_by(2).copied().collect();
    assert!(rms(&left) > 0.2 && rms(&right) < 0.05);
    assert_eq!(decoder.decode(&[]).len(), FRAME_10MS * 2);
    let mono = VoiceEncoder::new().unwrap().encode(&vec![0.0; FRAME_SAMPLES]).unwrap();
    decoder.decode(&mono);
    assert_eq!(decoder.remaining.unwrap().len(), FRAME_10MS * 2);
}

#[test]
fn only_excellent_direct_voice_uses_music() {
    let excellent = CallQuality::Excellent;
    assert_eq!(channel_tuning(256, Some(true), excellent).0.bitrate, 256_000);
    assert!(channel_tuning(256, Some(true), excellent).1);
    assert!(!channel_tuning(256, Some(false), excellent).1);
    assert!(!channel_tuning(256, Some(true), CallQuality::Good).1);
    assert!(!channel_tuning(0, Some(true), excellent).1);
}

/// Once a second, Call details and the signal bars: your own connection to
/// the server, which also sets how your voice is sent. How well each other
/// person's voice arrives is theirs alone ([`voice_rows`]): someone with a
/// bad connection never lowers your bars or your bitrate.
async fn watch(net: &Weak<Net>, room: &VoiceRoom, id: &str, speaker: &Speaker) {
    let mut last = (Instant::now(), 0, 0);
    let mut control = QualityControl::default();
    let mut window = LinkWindow::default();
    let mut before = (0u64, 0u64);
    loop {
        tokio::time::sleep(PATH_EVERY).await;
        let Some(n) = net.upgrade() else { return };
        let (mut counts, mut depth) = (JitterCounts::default(), 0);
        for h in lock(&room.voices).values() {
            let j = lock(&h.jitter);
            let c = j.counts();
            counts.received += c.received;
            counts.late += c.late;
            counts.lost += c.lost;
            counts.concealed += c.concealed;
            depth = depth.max(j.depth());
        }
        let mut stats = with_audio(link_stats(&room.conn(), &mut last), counts, depth, 0.0);
        let totals = room.conn().stats();
        let (net_lost, net_sent) = (totals.lost_packets, totals.udp_tx.datagrams);
        window.push(LinkSecond {
            network_lost: u32::try_from(net_lost.saturating_sub(before.0)).unwrap_or(u32::MAX),
            network_sent: u32::try_from(net_sent.saturating_sub(before.1)).unwrap_or(u32::MAX),
            ..LinkSecond::default()
        });
        before = (net_lost, net_sent);
        stats.loss_percent = (window.loss_percent() * 10.0).round() / 10.0;
        let quality = control.observe(quality_for(stats.rtt_ms, stats.jitter_ms, stats.loss_percent));
        stats.quality = Some(quality);
        let mut meter = Meter { sent: room.sent.load(Ordering::Relaxed), ..std::mem::take(&mut *lock(&room.meter)) };
        let loss = stats.loss_percent;
        let mut all = fold_stats(vec![stats], &mut meter, speaker);
        all.loss_percent = loss;
        // One connection, to the server; a row per person for their voice
        // as it arrives through it.
        all.connections = voice_rows(room, all.rtt_ms);
        let target = channel_tuning(room.requested_kbps.load(Ordering::Relaxed), all.direct, quality);
        *lock(&room.tuning) = target;
        all.bitrate_kbps = target.0.bitrate / 1000;
        let mode = if target.1 { "stereo" } else { "mono" };
        all.codec = format!("Opus {} kbps, {} kHz {mode}, {} ms", all.bitrate_kbps, call::SAMPLE_RATE / 1000, if short_frame(target.0) { 10 } else { 20 });
        all.quality = Some(quality);
        n.update_path(id, all.direct, all.rtt_ms);
        let changed = n.slot(|s| match s.as_mut().filter(|s| s.info.id == id) {
            Some(s) => {
                let changed = s.info.quality != Some(quality);
                s.info.quality = Some(quality);
                s.stats = Some(all);
                changed
            }
            None => false,
        });
        if changed {
            n.call_changed();
        }
    }
}

/// A row for each other person in the channel: how much of their voice
/// arrived, late or not at all, and how loud it is. Their route is always
/// the server, so there's no connection of theirs to show.
fn voice_rows(room: &VoiceRoom, rtt_ms: Option<u32>) -> Vec<ConnectionStats> {
    let members = lock(&room.members).clone();
    let voices = lock(&room.voices);
    members
        .iter()
        .filter(|m| m.identity != room.me)
        .map(|m| {
            let row = ConnectionStats { identity: m.identity.clone(), rtt_ms, ..ConnectionStats::default() };
            let Some(h) = voices.get(&m.id) else { return row };
            let (counts, depth) = {
                let j = lock(&h.jitter);
                (j.counts(), j.depth())
            };
            let mut row = with_audio(row, counts, depth, lock(&h.arrivals).jitter_ms());
            if row.audio_received > 0 {
                row.speaker_db = Some(Levels::get(&h.level));
                row.quality = Some(quality_for(rtt_ms, row.jitter_ms, row.loss_percent));
            }
            row
        })
        .collect()
}

/// Everyone's voice, mixed, to the speakers: the same as a call's.
async fn play(room: &VoiceRoom, device: &dyn AudioDevice, speaker: &Speaker, aec: Arc<Mutex<VoiceProcessor>>) {
    let mut tick = tokio::time::interval(Duration::from_millis(call::FRAME_MS as u64 / 2));
    tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    loop {
        tick.tick().await;
        lock(&aec).hear_played(speaker);
        for _ in 0..PLAY_PER_TICK {
            if speaker.buffered() >= SPEAKER_TARGET || !play_next(room, device, speaker) {
                break;
            }
        }
    }
}

fn play_next(room: &VoiceRoom, device: &dyn AudioDevice, speaker: &Speaker) -> bool {
    let starving = speaker.buffered() < FRAME_SAMPLES;
    let mut voices: Vec<(Arc<Heard>, bool)> = lock(&room.voices).values().map(|h| (h.clone(), false)).collect();
    voices.extend(lock(&room.games).values().map(|h| (h.clone(), true)));
    let mut mix: Option<Vec<f32>> = None;
    for (h, shared) in voices {
        let Some(pcm) = h.next(starving) else { continue };
        let mut pcm = pcm;
        let volume = {
            let identity = lock(&h.identity);
            if shared { device.stream_volume_of(&identity) } else { device.volume_of(&identity) }
        };
        if volume != 1.0 {
            pcm.iter_mut().for_each(|x| *x *= volume);
        }
        match &mut mix {
            None => mix = Some(pcm),
            Some(m) => m.iter_mut().zip(&pcm).for_each(|(a, b)| *a += *b),
        }
    }
    let Some(mut pcm) = mix else { return false };
    pcm.iter_mut().for_each(|x| *x = x.clamp(-1.0, 1.0));
    Levels::hold(&room.levels.speaker, level_db(rms(&pcm)));
    if room.deaf.load(Ordering::Relaxed) {
        pcm.fill(0.0);
    }
    lock(&room.meter).speaker.add(&pcm);
    speaker.push_stereo(&pcm);
    true
}
