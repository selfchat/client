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
//! This is a child of [`super`] (the call module), so it shares the call's
//! audio pieces and its slot.

use std::sync::atomic::AtomicU64;

use selfchat_proto::community::{CommunityRequest, CommunityResponse, VoiceAudio, VoiceMember};

use super::*;

/// A voice channel this device is in.
pub(crate) struct VoiceRoom {
    pub(super) community: String,
    pub(super) channel: String,
    server: String,
    conn: Connection,
    /// Your identity.
    me: String,
    /// Everyone in the channel, you included, as the server last said.
    members: Mutex<Vec<VoiceMember>>,
    /// The voice from each speaker, by their number.
    voices: Mutex<HashMap<u32, Arc<Heard>>>,
    levels: Levels,
    /// Voice packets sent, for Call details.
    sent: AtomicU64,
    mic: Arc<AtomicBool>,
    deaf: Arc<AtomicBool>,
    talk: Arc<AtomicBool>,
    /// You left, or were moved out.
    left: AtomicBool,
    left_notify: Notify,
}

/// Someone's voice, as it arrives.
struct Heard {
    identity: Mutex<String>,
    jitter: Mutex<JitterBuffer>,
    decoder: Mutex<VoiceDecoder>,
    level: AtomicU32,
}

impl VoiceRoom {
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
        lock(&self.members)
            .iter()
            .filter(|m| m.identity != self.me)
            .map(|m| CallPerson {
                identity: m.identity.clone(),
                muted: m.muted,
                deafened: m.sound_off,
                quality: None,
                reconnecting: false,
                // Voice channels carry voice only.
                camera: false,
                screen: false,
                video_codecs: Vec::new(),
            })
            .collect()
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
    /// Joins a voice channel in a community, as this device's call. Leaves a
    /// voice channel you're already in; a call has to be hung up first.
    pub async fn join_voice_channel(&self, community: &str, channel: &str, name: &str) -> Result<CallInfo> {
        // Already here, or in another voice channel (leave it), or in a call.
        let current = self.slot(|s| s.as_ref().map(|s| (s.voice.clone(), s.info.clone())));
        match current {
            Some((Some(room), info)) if room.channel == channel => return Ok(info),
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
        };
        let mut slot = CallSlot::new(info, switches);
        let room = Arc::new(VoiceRoom {
            community: community.into(),
            channel: channel.into(),
            server: stored.server.clone(),
            conn,
            me: you.identity.clone(),
            members: Mutex::new(members),
            voices: Mutex::new(HashMap::new()),
            levels: Levels::default(),
            sent: AtomicU64::new(0),
            mic: slot.mic.clone(),
            deaf: slot.deaf.clone(),
            talk: slot.talk.clone(),
            left: AtomicBool::new(false),
            left_notify: Notify::new(),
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

    /// Someone joined, changed or left a voice channel in a community.
    pub(in crate::net) fn voice_changed(&self, community: &str, joined_or_changed: Option<&VoiceMember>, left: Option<(&str, &str)>) {
        let Some(room) = self.slot(|s| s.as_ref().and_then(|s| s.voice.clone())) else { return };
        if room.community != community {
            return;
        }
        {
            let mut members = lock(&room.members);
            if let Some(m) = joined_or_changed {
                members.retain(|x| x.identity != m.identity);
                if m.channel == room.channel {
                    members.push(m.clone());
                }
                // Moved to this channel from your other device, or there: this
                // device's seat is gone.
                if m.identity == room.me && !members.iter().any(|x| x.identity == room.me && x.channel == room.channel) {
                    room.leave();
                }
            }
            if let Some((channel, identity)) = left {
                if channel == room.channel {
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
        if left.is_some_and(|(c, who)| c == room.channel && who == room.me) {
            // Your seat went: moved to another device, or removed.
            room.leave();
        }
        let people = room.people();
        self.slot(|s| {
            if let Some(s) = s.as_mut().filter(|s| s.voice.as_ref().is_some_and(|r| Arc::ptr_eq(r, &room))) {
                s.info.people = people;
            }
        });
        self.call_changed();
    }
}

/// A voice channel's audio, until you leave or the connection goes.
async fn run_voice(net: Weak<Net>, room: Arc<VoiceRoom>) {
    let Some(n) = net.upgrade() else { return };
    let id = call_id(&room.channel);
    let device = n.audio.0.lock().unwrap_or_else(|p| p.into_inner()).clone();
    let ports = match device.open() {
        Ok(p) => p,
        Err(problem) => {
            n.set_call_problem(&id, problem);
            NullAudio.open().expect("silence always opens")
        }
    };
    let encoder = VoiceEncoder::new();
    drop(n);
    let AudioPorts { mic, speaker, guard } = ports;
    let aec = Arc::new(Mutex::new(VoiceProcessor::new(device.voice().processing)));
    let lost = match encoder {
        Ok(encoder) => {
            tokio::select! {
                _ = room.gone() => false,
                _ = room.conn.closed() => true,
                _ = hear(&room) => true,
                _ = speak(&room, device.as_ref(), mic, encoder, aec.clone()) => false,
                _ = play(&room, device.as_ref(), &speaker, aec) => false,
                _ = watch(&net, &room, &id, &speaker) => false,
            }
        }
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

/// Everyone's voice from the server, into their jitter buffers.
async fn hear(room: &VoiceRoom) {
    while let Ok(datagram) = room.conn.read_datagram().await {
        let Some(voice) = VoiceAudio::decode(&datagram) else { continue };
        let heard = {
            let mut voices = lock(&room.voices);
            if let Some(h) = voices.get(&voice.from) {
                h.clone()
            } else {
                let Ok(decoder) = VoiceDecoder::new() else { continue };
                let h = Arc::new(Heard {
                    identity: Mutex::new(room.identity_of(voice.from).unwrap_or_default()),
                    jitter: Mutex::new(JitterBuffer::default()),
                    decoder: Mutex::new(decoder),
                    level: AtomicU32::new(quiet()),
                });
                voices.insert(voice.from, h.clone());
                h
            }
        };
        lock(&heard.jitter).push(voice.seq, voice.opus.to_vec());
    }
}

/// Your microphone to the server, every 20 ms, while it's on. Quiet stretches
/// go as silence, so voices start cleanly; nothing goes while it's off (the
/// server wouldn't pass it on).
async fn speak(
    room: &VoiceRoom,
    device: &dyn AudioDevice,
    mut mic: tokio::sync::mpsc::Receiver<Vec<f32>>,
    mut encoder: VoiceEncoder,
    aec: Arc<Mutex<VoiceProcessor>>,
) {
    let mut tick = tokio::time::interval(Duration::from_millis(call::FRAME_MS as u64));
    tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    let mut pending: Vec<f32> = Vec::with_capacity(MIC_MAX);
    let mut last_frame = Instant::now();
    let mut seq: u32 = 0;
    encoder.tune(starting_tuning());
    let mut gate = VoiceGate::default();
    loop {
        tick.tick().await;
        let voice = device.voice();
        lock(&aec).set(voice.processing);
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
        while pending.len() >= FRAME_SAMPLES {
            frames.push(pending.drain(..FRAME_SAMPLES).collect());
        }
        if frames.is_empty() && last_frame.elapsed() > MIC_QUIET {
            frames.push(vec![0.0; FRAME_SAMPLES]);
        }
        for mut frame in frames {
            let on = room.mic.load(Ordering::Relaxed);
            let level = level_db(rms(&frame));
            Levels::hold(&room.levels.mic, level);
            let sending = gate.open(&voice, level, room.talk.load(Ordering::Relaxed));
            room.levels.sending.store(sending, Ordering::Relaxed);
            room.levels.threshold.store(gate.threshold_db(&voice).to_bits(), Ordering::Relaxed);
            seq = seq.wrapping_add(1);
            if !on {
                continue;
            }
            if !sending {
                frame.fill(0.0);
            }
            if let Some(opus) = encoder.encode(&frame) {
                let packet = AudioPacket { seq, opus: &opus }.encode();
                if room.conn.send_datagram(packet.into()).is_ok() {
                    room.sent.fetch_add(1, Ordering::Relaxed);
                }
            }
        }
    }
}

/// Once a second, Call details and the signal bars: the connection to the
/// server, and the voices heard on it, judged as a call's are.
async fn watch(net: &Weak<Net>, room: &VoiceRoom, id: &str, speaker: &Speaker) {
    let mut last = (Instant::now(), 0, 0);
    let mut control = QualityControl::default();
    let mut window = LinkWindow::default();
    let mut before = (0u64, 0u64, 0u32, 0u32);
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
        let mut stats = with_audio(link_stats(&room.conn, &mut last), counts, depth, 0.0);
        // The last second, both ways, as a call judges it.
        let missing = stats.audio_lost + stats.audio_late;
        let expected = missing + stats.audio_received;
        let totals = room.conn.stats();
        let (net_lost, net_sent) = (totals.lost_packets, totals.udp_tx.datagrams);
        window.push(LinkSecond {
            network_lost: u32::try_from(net_lost.saturating_sub(before.0)).unwrap_or(u32::MAX),
            network_sent: u32::try_from(net_sent.saturating_sub(before.1)).unwrap_or(u32::MAX),
            voice_missing: missing.saturating_sub(before.2),
            voice_expected: expected.saturating_sub(before.3),
        });
        before = (net_lost, net_sent, missing, expected);
        let quality = control.observe(quality_for(stats.rtt_ms, stats.jitter_ms, window.loss_percent()));
        stats.quality = Some(quality);
        let mut meter = Meter { sent: room.sent.load(Ordering::Relaxed), ..Meter::default() };
        let mut all = fold_stats(vec![stats], &mut meter, speaker);
        // One connection, to the server: no list of people's connections.
        all.connections.clear();
        all.codec = format!("Opus {} kbps, {} kHz mono, {} ms", VOICE_BITRATE / 1000, call::SAMPLE_RATE / 1000, call::FRAME_MS);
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

/// Everyone's voice, mixed, to the speakers: the same as a call's.
async fn play(room: &VoiceRoom, device: &dyn AudioDevice, speaker: &Speaker, aec: Arc<Mutex<VoiceProcessor>>) {
    let mut tick = tokio::time::interval(Duration::from_millis(call::FRAME_MS as u64 / 2));
    tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    loop {
        tick.tick().await;
        for _ in 0..PLAY_PER_TICK {
            if speaker.buffered() >= SPEAKER_TARGET || !play_next(room, device, speaker, &aec) {
                break;
            }
        }
    }
}

fn play_next(room: &VoiceRoom, device: &dyn AudioDevice, speaker: &Speaker, aec: &Mutex<VoiceProcessor>) -> bool {
    let starving = speaker.buffered() < FRAME_SAMPLES;
    let voices: Vec<Arc<Heard>> = lock(&room.voices).values().cloned().collect();
    let mut mix: Option<Vec<f32>> = None;
    for h in voices {
        let next = {
            let mut jitter = lock(&h.jitter);
            if !starving && jitter.depth() == 0 {
                continue;
            }
            jitter.pop()
        };
        let pcm = match next {
            Next::Packet(packet) => lock(&h.decoder).decode(Some(&packet)),
            Next::Lost => lock(&h.decoder).decode(None),
            Next::Wait => {
                Levels::hold(&h.level, -90.0);
                continue;
            }
        };
        Levels::hold(&h.level, level_db(rms(&pcm)));
        let mut pcm = pcm;
        let volume = device.volume_of(&lock(&h.identity));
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
    {
        let mut aec = lock(aec);
        for half in pcm.chunks(FRAME_10MS) {
            aec.render(half);
        }
    }
    speaker.push(&pcm);
    true
}
