//! Call audio: everything between a microphone and a datagram, and between
//! a datagram and a speaker.
//!
//! - The device (microphone and speakers) sits behind [`AudioDevice`], so
//!   the app plugs in the computer's own and tests plug in a fake one. A
//!   device hands over 10 ms frames of 48 kHz mono audio ([`FRAME_10MS`]
//!   samples) and plays whatever is pushed to its [`Speaker`].
//! - [`VoiceProcessor`] cleans up your microphone, as you chose: it takes
//!   what your speakers play out of it, so others don't hear themselves when
//!   you're not wearing headphones, evens out levels and takes out
//!   background noise (with **Voice only**, everything that isn't a voice).
//! - [`VoiceGate`] decides when your voice is sent: while you're talking, or
//!   while you hold your push to talk key.
//! - [`MicTest`] runs the microphone on its own, for a level meter and for
//!   hearing yourself.
//! - [`VoiceEncoder`] and [`VoiceDecoder`] turn 20 ms of audio into an Opus
//!   packet of about 60 to 100 bytes and back; a lost packet is filled in by
//!   Opus itself.
//! - [`JitterBuffer`] puts packets back in order and keeps a little audio in
//!   hand, so a packet arriving late doesn't make a gap.
//! - [`Resampler`], [`MicChunker`] and [`SpeakerFeed`] adapt whatever rate
//!   and channels a device has to the 48 kHz mono the call uses.

use std::collections::{BTreeMap, VecDeque};
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use selfchat_proto::call::{FRAME_MS, FRAME_SAMPLES, MAX_PAYLOAD, SAMPLE_RATE};

use crate::{InputMode, MicTestLevels, NoiseStrength, Processing, VoiceSettings};

/// Samples in 10 ms: what devices hand over and the echo canceller takes.
pub const FRAME_10MS: usize = FRAME_SAMPLES / 2;

/// The newest `most` frames the microphone has ready, oldest first. Older
/// ones are too late to send, so they're let go before any work is done on
/// them: a busy device that worked through them all would fall further
/// behind with each one, and send nothing meanwhile.
pub(crate) fn newest_frames(mic: &mut tokio::sync::mpsc::Receiver<Vec<f32>>, most: usize) -> std::collections::VecDeque<Vec<f32>> {
    let mut frames = std::collections::VecDeque::with_capacity(most + 1);
    while let Ok(frame) = mic.try_recv() {
        frames.push_back(frame);
        if frames.len() > most {
            frames.pop_front();
        }
    }
    frames
}

/// The most audio a [`Speaker`] holds before dropping the oldest: more than
/// this is delay nobody wants.
const SPEAKER_MAX: usize = SAMPLE_RATE as usize * 300 / 1000;
/// The most of what was played that waits for the echo canceller, if
/// nothing takes it (no call): half a second.
const PLAYED_MAX: usize = SAMPLE_RATE as usize / 2;

/// What the volume of someone's shared sound is kept under, apart from
/// their voice's (the app uses the same: `streamKey` in voice.ts).
pub fn stream_key(identity: &str) -> String {
    format!("stream:{identity}")
}

/// A microphone and speakers for a call.
pub trait AudioDevice: Send + Sync + 'static {
    /// Starts both. Fails with a sentence to show, like "No microphone was
    /// found."
    fn open(&self) -> Result<AudioPorts, String>;

    /// Voice channels can also accept interleaved stereo microphone frames.
    fn open_voice(&self) -> Result<AudioPorts, String> { self.open() }

    /// How you talk and what's done to your microphone's sound. Asked for
    /// every 20 ms, so a change applies to a call that's on.
    fn voice(&self) -> VoiceSettings {
        VoiceSettings::default()
    }

    /// How loud to play one person, by identity, as a gain: 1 as they come.
    fn volume_of(&self, _identity: &str) -> f32 {
        1.0
    }

    /// How loud to play the sound of what one person shares, as a gain. Kept
    /// with people's own volumes, under `stream_key`.
    fn stream_volume_of(&self, identity: &str) -> f32 {
        self.volume_of(&stream_key(identity))
    }
}

/// An open [`AudioDevice`].
pub struct AudioPorts {
    /// 10 ms frames from the microphone ([`FRAME_10MS`] samples, 48 kHz
    /// mono, -1 to 1). The device drops frames rather than wait if nobody
    /// takes them.
    pub mic: tokio::sync::mpsc::Receiver<Vec<f32>>,
    /// Where audio to play goes, 48 kHz mono.
    pub speaker: std::sync::Arc<Speaker>,
    /// Keeps the device running; dropping it stops it.
    pub guard: Box<dyn Send>,
}

/// Audio waiting to be played, 48 kHz mono. The call pushes; the device
/// pulls when it needs more.
#[derive(Default)]
pub struct Speaker {
    buf: Mutex<VecDeque<[f32; 2]>>,
    /// What the speakers took to play, as mono, until the echo canceller
    /// hears it ([`VoiceProcessor::hear_played`]). Taken when it's played
    /// rather than when it was decoded, so the time between it and its echo
    /// in the microphone stays the same however full the speaker is.
    played: Mutex<VecDeque<f32>>,
    /// Whether any audio has come yet.
    started: std::sync::atomic::AtomicBool,
    /// Pulls since then that ran short and played silence instead.
    starved: std::sync::atomic::AtomicU64,
}

impl Speaker {
    pub fn push(&self, samples: &[f32]) {
        self.push_frames(samples.iter().map(|&s| [s, s]));
    }

    pub fn push_stereo(&self, samples: &[f32]) {
        self.push_frames(samples.chunks_exact(2).map(|p| [p[0], p[1]]));
    }

    fn push_frames(&self, frames: impl Iterator<Item = [f32; 2]>) {
        let mut buf = self.buf.lock().unwrap_or_else(|p| p.into_inner());
        self.started.store(true, std::sync::atomic::Ordering::Relaxed);
        buf.extend(frames);
        let over = buf.len().saturating_sub(SPEAKER_MAX);
        buf.drain(..over);
    }

    /// Fills `out`, with silence once there's nothing left.
    pub fn pull(&self, out: &mut [f32]) {
        let mut frames = vec![[0.0; 2]; out.len()];
        self.pull_stereo(&mut frames);
        for (sample, [l, r]) in out.iter_mut().zip(frames) {
            *sample = (l + r) * 0.5;
        }
    }

    fn pull_stereo(&self, out: &mut [[f32; 2]]) {
        let mut buf = self.buf.lock().unwrap_or_else(|p| p.into_inner());
        if buf.len() < out.len() && self.started.load(std::sync::atomic::Ordering::Relaxed) {
            self.starved.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        }
        for s in out.iter_mut() {
            *s = buf.pop_front().unwrap_or_default();
        }
        drop(buf);
        let mut played = self.played.lock().unwrap_or_else(|p| p.into_inner());
        played.extend(out.iter().map(|[l, r]| (l + r) * 0.5));
        let over = played.len().saturating_sub(PLAYED_MAX);
        played.drain(..over);
    }

    /// What was played since last asked, in whole 10 ms frames.
    pub fn take_played(&self) -> Vec<Vec<f32>> {
        let mut played = self.played.lock().unwrap_or_else(|p| p.into_inner());
        let frames = played.len() / FRAME_10MS;
        (0..frames).map(|_| played.drain(..FRAME_10MS).collect()).collect()
    }

    /// Times the speakers ran out once audio had started and played a gap of
    /// silence. In a call audio never stops (silence is sent too), so a
    /// voice that keeps doing this sounds robotic.
    pub fn starved(&self) -> u64 {
        self.starved.load(std::sync::atomic::Ordering::Relaxed)
    }

    /// Samples waiting to be played.
    pub fn buffered(&self) -> usize {
        self.buf.lock().unwrap_or_else(|p| p.into_inner()).len()
    }
}

/// No microphone and no speakers: sends silence and plays nothing. For a
/// device without audio, and for tests that don't listen.
pub struct NullAudio;

impl AudioDevice for NullAudio {
    fn open(&self) -> Result<AudioPorts, String> {
        let (_tx, mic) = tokio::sync::mpsc::channel(1);
        Ok(AudioPorts { mic, speaker: Default::default(), guard: Box::new(_tx) })
    }
}

/// Echo cancellation, noise suppression and level control, for 10 ms
/// frames of 48 kHz mono, each on or off ([`Processing`]).
pub struct VoiceProcessor {
    processing: Processing,
    /// Nothing while everything is off: the sound goes through untouched.
    apm: Option<sonora::AudioProcessing>,
    /// **Voice only**: a small network trained on speech, which keeps
    /// voices and takes out the rest (typing, clicks, fans), after the echo
    /// canceller.
    voice_only: Option<Box<nnnoiseless::DenoiseState<'static>>>,
    gain: Option<AutomaticGain>,
}

impl Default for VoiceProcessor {
    fn default() -> Self {
        Self::new(Processing::default())
    }
}

/// Whether **Voice only** takes out the noise, rather than the audio library.
fn voice_only(p: Processing) -> bool {
    p.noise_suppression && p.noise_strength == NoiseStrength::Voice
}

/// The processing settings in the audio library's words, or `None` when
/// it has nothing to do. Level control runs separately after noise suppression.
fn apm_config(p: Processing) -> Option<sonora::Config> {
    use sonora::config::{EchoCanceller, HighPassFilter, NoiseSuppression, NoiseSuppressionLevel};
    // Voice only runs the library's strongest suppression first, then its own.
    let suppress = p.noise_suppression;
    if !(suppress || p.echo_cancellation || p.automatic_gain) {
        return None;
    }
    let level = match p.noise_strength {
        NoiseStrength::Low => NoiseSuppressionLevel::Low,
        NoiseStrength::Moderate => NoiseSuppressionLevel::Moderate,
        NoiseStrength::High => NoiseSuppressionLevel::High,
        NoiseStrength::VeryHigh | NoiseStrength::Voice => NoiseSuppressionLevel::VeryHigh,
    };
    Some(sonora::Config {
        echo_canceller: p.echo_cancellation.then(EchoCanceller::default),
        noise_suppression: suppress.then(|| NoiseSuppression { level, ..Default::default() }),
        high_pass_filter: Some(HighPassFilter::default()),
        ..Default::default()
    })
}

/// The library estimates noise from the quietest 10 ms. Between keystrokes
/// that can be silence. Bound its boost by the quietest 100 ms in the last
/// two seconds, long enough to include the clicks as well as their tails.
struct AutomaticGain {
    apm: sonora::AudioProcessing,
    levels: [f32; 20],
    frames: usize,
    energy: f32,
    limit: f32,
    scale: f32,
}

impl AutomaticGain {
    fn new() -> Self {
        use sonora::config::{AdaptiveDigital, GainController2};
        // Start at unity so echo alone gets no boost. Once speech is
        // detected, allow a 12 dB correction in half a second.
        let adaptive = AdaptiveDigital { initial_gain_db: 0.0, max_gain_change_db_per_second: 24.0, ..Default::default() };
        let gain = GainController2 { adaptive_digital: Some(adaptive), ..Default::default() };
        let apm = new_apm(sonora::Config { gain_controller2: Some(gain), ..Default::default() });
        Self { apm, levels: [1.0; 20], frames: 0, energy: 0.0, limit: 1.0, scale: 1.0 }
    }

    fn apply(&mut self, frame: &mut [f32]) {
        let input = rms(frame);
        self.energy += input * input;
        self.frames += 1;
        if self.frames == 10 {
            self.levels.rotate_right(1);
            self.levels[0] = (self.energy / 10.0).sqrt();
            self.energy = 0.0;
            self.frames = 0;
        }
        // Keep the estimated background below -50 dBFS, or leave it alone
        // if already louder. Ease changes in the ceiling to avoid jumps.
        let floor = self.levels.iter().copied().fold(1.0, f32::min);
        // Even in silence the controller can add at most 50 dB.
        let target = (0.00316 / floor.max(0.00001)).max(1.0);
        self.limit = target.clamp(self.limit * 0.90, self.limit * 1.03);
        let mut out = [0.0; FRAME_10MS];
        if self.apm.process_capture_f32(&[frame], &mut [&mut out]).is_ok() {
            let output = rms(&out);
            let scale = if output > 0.0 { (input * self.limit / output).min(1.0) } else { self.scale };
            // Ramp to the new gain across the frame to avoid clicks.
            let step = (scale - self.scale) / FRAME_10MS as f32;
            for (i, (x, y)) in frame.iter_mut().zip(out).enumerate() {
                *x = y * (self.scale + step * (i + 1) as f32);
            }
            self.scale = scale;
        }
    }
}

/// RNNoise works on 16-bit sized samples.
const RNNOISE_SCALE: f32 = 32_768.0;

fn new_apm(config: sonora::Config) -> sonora::AudioProcessing {
    let stream = sonora::StreamConfig::new(SAMPLE_RATE, 1);
    // A consonant can be over before the usual 12 blocks (48 ms) have
    // confirmed our voice. Switch after two, and allow the first block
    // recovering from full suppression to pass up to half power.
    let mut echo = sonora::config::EchoCanceller3Config::default();
    let suppressor = &mut echo.suppressor;
    suppressor.dominant_nearend_detection.trigger_threshold = 2;
    suppressor.floor_first_increase = 0.5;
    // Soft consonants have most of their energy in the higher bands.
    // Tolerate more estimated echo there even before detecting speech.
    for tuning in [&mut suppressor.normal_tuning, &mut suppressor.nearend_tuning] {
        tuning.mask_hf.enr_transparent *= 5.0;
        tuning.mask_hf.enr_suppress *= 5.0;
    }
    sonora::AudioProcessing::builder().config(config).echo_canceller3_config(echo).capture_config(stream).render_config(stream).build()
}

impl VoiceProcessor {
    pub fn new(processing: Processing) -> Self {
        Self {
            processing,
            apm: apm_config(processing).map(new_apm),
            voice_only: voice_only(processing).then(nnnoiseless::DenoiseState::new),
            gain: processing.automatic_gain.then(AutomaticGain::new),
        }
    }

    /// Changes what's done, keeping what it has learnt about the room.
    pub fn set(&mut self, processing: Processing) {
        if processing == self.processing {
            return;
        }
        self.processing = processing;
        match (apm_config(processing), self.apm.as_mut()) {
            (Some(config), Some(apm)) => apm.apply_config(config),
            (config, _) => self.apm = config.map(new_apm),
        }
        if voice_only(processing) != self.voice_only.is_some() {
            self.voice_only = voice_only(processing).then(nnnoiseless::DenoiseState::new);
        }
        if processing.automatic_gain != self.gain.is_some() {
            self.gain = processing.automatic_gain.then(AutomaticGain::new);
        }
    }

    /// 10 ms from the microphone, cleaned up in place.
    pub fn capture(&mut self, frame: &mut [f32]) {
        debug_assert_eq!(frame.len(), FRAME_10MS);
        if let Some(apm) = self.apm.as_mut() {
            let src = frame.to_vec();
            if apm.process_capture_f32(&[&src], &mut [&mut *frame]).is_err() {
                frame.copy_from_slice(&src);
            }
        }
        if let Some(denoise) = self.voice_only.as_mut() {
            let input: Vec<f32> = frame.iter().map(|x| x * RNNOISE_SCALE).collect();
            denoise.process_frame(frame, &input);
            frame.iter_mut().for_each(|x| *x = (*x / RNNOISE_SCALE).clamp(-1.0, 1.0));
        }
        if let Some(gain) = self.gain.as_mut() {
            gain.apply(frame);
        }
    }

    /// Hears what the speakers played since last time
    /// ([`Speaker::take_played`]), so its echo can be taken out of the
    /// microphone. Call it often, before the microphone's frames.
    pub fn hear_played(&mut self, speaker: &Speaker) {
        for frame in speaker.take_played() {
            self.render(&frame);
        }
    }

    /// 10 ms about to be played, so it can be recognised in the microphone.
    pub fn render(&mut self, frame: &[f32]) {
        debug_assert_eq!(frame.len(), FRAME_10MS);
        let Some(apm) = self.apm.as_mut() else { return };
        let mut out = vec![0.0; frame.len()];
        let _ = apm.process_render_f32(&[frame], &mut [&mut out]);
    }
}

/// Decides, 20 ms at a time, whether your voice is sent.
///
/// With voice activity it's sent while it's louder than the sensitivity, and
/// a moment longer so word endings aren't cut. When the sensitivity is
/// automatic, it sits a little above the room's background noise. With push
/// to talk it's sent while the key is held, and a moment after.
#[derive(Debug)]
pub struct VoiceGate {
    /// The background noise, in dB: follows quiet sound down quickly and
    /// creeps back up slowly.
    floor_db: f32,
    /// Frames still to send after the voice stopped, or the key was let go.
    hang: u32,
    release: u32,
}

impl Default for VoiceGate {
    fn default() -> Self {
        Self { floor_db: -60.0, hang: 0, release: 0 }
    }
}

impl VoiceGate {
    /// Voice activity stays open this many frames after the last loud one.
    pub const HANG: u32 = 15;
    /// Push to talk stays open this many frames after the key is let go.
    pub const RELEASE: u32 = 12;
    /// How far above the background noise the automatic sensitivity sits.
    const ABOVE_FLOOR_DB: f32 = 10.0;
    /// The quietest and loudest the automatic sensitivity gets.
    const QUIETEST_DB: f32 = -60.0;
    const LOUDEST_DB: f32 = -35.0;

    /// How loud you need to be, in dB.
    pub fn threshold_db(&self, settings: &VoiceSettings) -> f32 {
        if settings.automatic_sensitivity {
            (self.floor_db + Self::ABOVE_FLOOR_DB).clamp(Self::QUIETEST_DB, Self::LOUDEST_DB)
        } else {
            f32::from(settings.sensitivity_db)
        }
    }

    /// Takes one 20 ms frame's loudness and whether the push to talk key is
    /// held; says whether to send the frame.
    pub fn open(&mut self, settings: &VoiceSettings, level_db: f32, held: bool) -> bool {
        // Down quickly to a quieter background, up by 1 dB a second.
        if level_db < self.floor_db {
            self.floor_db += (level_db - self.floor_db) * 0.2;
        } else {
            self.floor_db = (self.floor_db + 0.02).min(level_db);
        }
        match settings.input_mode {
            InputMode::PushToTalk => {
                self.hang = 0;
                if held {
                    self.release = Self::RELEASE;
                    true
                } else if self.release > 0 {
                    self.release -= 1;
                    true
                } else {
                    false
                }
            }
            InputMode::VoiceActivity => {
                self.release = 0;
                if level_db >= self.threshold_db(settings) {
                    self.hang = Self::HANG;
                    true
                } else if self.hang > 0 {
                    self.hang -= 1;
                    true
                } else {
                    false
                }
            }
        }
    }
}

/// A microphone test nobody has looked at for this long stops by itself, so
/// the microphone is never left on.
const MIC_TEST_UNSEEN: Duration = Duration::from_secs(5);

struct MicTestShared {
    level: AtomicU32,
    threshold: AtomicU32,
    sending: AtomicBool,
    hear: AtomicBool,
    /// The microphone stopped, or nobody was watching.
    over: AtomicBool,
    seen: Mutex<Instant>,
}

/// The microphone on its own, outside a call: processed and gated as on a
/// call, with its level, and played back to you if you want. Dropping it
/// stops the microphone.
pub struct MicTest {
    shared: Arc<MicTestShared>,
    task: tokio::task::JoinHandle<()>,
}

impl Drop for MicTest {
    fn drop(&mut self) {
        self.task.abort();
    }
}

impl MicTest {
    /// Opens the device and starts. `hear` plays your voice back to you.
    pub fn start(device: Arc<dyn AudioDevice>, hear: bool) -> Result<Self, String> {
        let ports = device.open()?;
        let shared = Arc::new(MicTestShared {
            level: AtomicU32::new((-90.0f32).to_bits()),
            threshold: AtomicU32::new((-90.0f32).to_bits()),
            sending: AtomicBool::new(false),
            hear: AtomicBool::new(hear),
            over: AtomicBool::new(false),
            seen: Mutex::new(Instant::now()),
        });
        let task = tokio::spawn(run_mic_test(device, ports, shared.clone()));
        Ok(Self { shared, task })
    }

    /// Plays your voice back to you, or stops.
    pub fn set_hear(&self, hear: bool) {
        self.shared.hear.store(hear, Ordering::Relaxed);
    }

    /// The level now; `None` once the test has stopped. Asking keeps it going.
    pub fn levels(&self) -> Option<MicTestLevels> {
        if self.shared.over.load(Ordering::Relaxed) {
            return None;
        }
        *self.shared.seen.lock().unwrap_or_else(|p| p.into_inner()) = Instant::now();
        Some(MicTestLevels {
            microphone_db: f32::from_bits(self.shared.level.load(Ordering::Relaxed)),
            threshold_db: f32::from_bits(self.shared.threshold.load(Ordering::Relaxed)),
            sending: self.shared.sending.load(Ordering::Relaxed),
        })
    }
}

async fn run_mic_test(device: Arc<dyn AudioDevice>, ports: AudioPorts, shared: Arc<MicTestShared>) {
    let AudioPorts { mut mic, speaker, guard } = ports;
    let mut processor = VoiceProcessor::new(device.voice().processing);
    let mut gate = VoiceGate::default();
    let mut pending: Vec<f32> = Vec::with_capacity(FRAME_SAMPLES);
    let mut held = -90.0f32;
    loop {
        if shared.seen.lock().unwrap_or_else(|p| p.into_inner()).elapsed() > MIC_TEST_UNSEEN {
            break;
        }
        let mut frame = match tokio::time::timeout(Duration::from_secs(1), mic.recv()).await {
            Ok(Some(frame)) => frame,
            Ok(None) => break,
            Err(_) => continue,
        };
        if frame.len() != FRAME_10MS {
            continue;
        }
        let voice = device.voice();
        // Nothing is given to the echo canceller as played: it would take
        // your own voice, played back to you, out of the microphone.
        processor.set(voice.processing);
        processor.capture(&mut frame);
        pending.extend_from_slice(&frame);
        if pending.len() < FRAME_SAMPLES {
            continue;
        }
        let level = level_db(rms(&pending));
        // There's no key to hold while testing: push to talk lets everything by.
        let sending = gate.open(&voice, level, true);
        held = level.max(held - 2.0);
        shared.level.store(held.to_bits(), Ordering::Relaxed);
        shared.threshold.store(gate.threshold_db(&voice).to_bits(), Ordering::Relaxed);
        shared.sending.store(sending, Ordering::Relaxed);
        if sending && shared.hear.load(Ordering::Relaxed) {
            speaker.push(&pending);
        }
        pending.clear();
    }
    shared.over.store(true, Ordering::Relaxed);
    drop(guard);
}

/// The voice's bitrate when a call starts, in bits a second, before the
/// connection is known.
pub const VOICE_BITRATE: u32 = 32_000;

/// How the voice is sent for a connection of some quality: its bitrate, how
/// much loss Opus prepares for (in-band FEC), and whether it keeps the full
/// audio band.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Tuning {
    pub bitrate: u32,
    pub loss_percent: i32,
    pub fullband: bool,
}

/// The voice for each quality: a fast, clean connection gets near-studio
/// voice; a lossy or slow one fewer bits and more protection, so it stays
/// clear rather than breaking up.
pub fn tuning_for(q: crate::CallQuality) -> Tuning {
    use crate::CallQuality::*;
    match q {
        Excellent => Tuning { bitrate: 128_000, loss_percent: 2, fullband: true },
        Good => Tuning { bitrate: 64_000, loss_percent: 5, fullband: true },
        // Still a full, clear voice: Opus does well at 40 kbps with
        // protection for the odd lost packet.
        Fair => Tuning { bitrate: 40_000, loss_percent: 10, fullband: true },
        Poor => Tuning { bitrate: 24_000, loss_percent: 20, fullband: false },
    }
}

/// How well a connection is doing, from the last few seconds of it (see
/// [`LinkWindow`]): the round trip, how unevenly packets arrive, and the
/// worse of the loss either way. Opus with in-band protection carries a
/// voice through a couple of percent of loss unharmed, so that much still
/// counts as excellent.
pub fn quality_for(rtt_ms: Option<u32>, jitter_ms: f32, loss_percent: f32) -> crate::CallQuality {
    use crate::CallQuality::*;
    let rtt = rtt_ms.unwrap_or(150);
    if loss_percent >= 10.0 || rtt > 400 || jitter_ms > 80.0 {
        Poor
    } else if loss_percent >= 5.0 || rtt > 250 || jitter_ms > 40.0 {
        Fair
    } else if loss_percent >= 2.0 || rtt > 150 || jitter_ms > 20.0 {
        Good
    } else {
        Excellent
    }
}

/// One second of a connection's packets: all of them (the network's loss),
/// and the voice's (what the jitter buffer missed).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct LinkSecond {
    pub network_lost: u32,
    pub network_sent: u32,
    pub voice_missing: u32,
    pub voice_expected: u32,
}

/// The last few seconds of a connection, so its loss is judged on hundreds
/// of packets rather than one second's fifty, where a single lost packet
/// looks like two percent.
#[derive(Debug, Default)]
pub struct LinkWindow {
    seconds: std::collections::VecDeque<LinkSecond>,
}

impl LinkWindow {
    pub const SECONDS: usize = 5;
    /// The fewest packets loss is judged on; with fewer, it counts as none.
    pub const ENOUGH: u32 = 100;

    pub fn push(&mut self, s: LinkSecond) {
        if self.seconds.len() == Self::SECONDS {
            self.seconds.pop_front();
        }
        self.seconds.push_back(s);
    }

    /// The worse of the network's loss and the voice's, over the window, in percent.
    pub fn loss_percent(&self) -> f32 {
        let sum = |f: fn(&LinkSecond) -> u32| self.seconds.iter().map(f).fold(0u32, u32::saturating_add);
        let pct = |part: u32, whole: u32| if whole < Self::ENOUGH { 0.0 } else { part.min(whole) as f32 * 100.0 / whole as f32 };
        let network = pct(sum(|s| s.network_lost), sum(|s| s.network_sent));
        let voice = pct(sum(|s| s.voice_missing), sum(|s| s.voice_expected));
        network.max(voice)
    }
}

/// Settles on a quality: down after [`Self::DOWN_AFTER`] worse readings in a
/// row (to the better of them), up one step at a time after
/// [`Self::UP_AFTER`] good ones, so the voice and video don't flap between
/// rates over a moment's hiccup.
#[derive(Debug, Default)]
pub struct QualityControl {
    now: Option<crate::CallQuality>,
    better_for: u32,
    /// Worse readings in a row, and the best of them.
    worse: Option<(u32, crate::CallQuality)>,
}

impl QualityControl {
    pub const UP_AFTER: u32 = 8;
    pub const DOWN_AFTER: u32 = 2;

    /// One second's reading in; the quality to use out.
    pub fn observe(&mut self, seen: crate::CallQuality) -> crate::CallQuality {
        use crate::CallQuality::*;
        let now = match self.now {
            // Start a notch below what the first second showed.
            None => match seen {
                Excellent => Good,
                q => q,
            },
            Some(cur) if seen < cur => {
                self.better_for = 0;
                let (n, best) = match self.worse {
                    Some((n, best)) => (n + 1, best.max(seen)),
                    None => (1, seen),
                };
                if n >= Self::DOWN_AFTER {
                    self.worse = None;
                    best
                } else {
                    self.worse = Some((n, best));
                    cur
                }
            }
            Some(cur) if seen > cur => {
                self.worse = None;
                self.better_for += 1;
                if self.better_for >= Self::UP_AFTER {
                    self.better_for = 0;
                    match cur {
                        Poor => Fair,
                        Fair => Good,
                        _ => Excellent,
                    }
                } else {
                    cur
                }
            }
            Some(cur) => {
                self.better_for = 0;
                self.worse = None;
                cur
            }
        };
        self.now = Some(now);
        now
    }
}

/// 20 ms of 48 kHz mono in, an Opus packet out.
pub struct VoiceEncoder {
    stereo: bool,
    enc: opus::Encoder,
}

impl VoiceEncoder {
    pub fn new() -> Result<Self, String> {
        let mut enc =
            opus::Encoder::new(SAMPLE_RATE, opus::Channels::Mono, opus::Application::Voip).map_err(|e| e.to_string())?;
        // Clear voice for little data; ready for a few lost packets.
        let _ = enc.set_bitrate(opus::Bitrate::Bits(VOICE_BITRATE as i32));
        let _ = enc.set_inband_fec(true);
        let _ = enc.set_packet_loss_perc(10);
        Ok(Self { enc, stereo: false })
    }

    pub fn music() -> Result<Self, String> {
        let enc = opus::Encoder::new(SAMPLE_RATE, opus::Channels::Stereo, opus::Application::Audio).map_err(|e| e.to_string())?;
        Ok(Self { enc, stereo: true })
    }

    /// Sets the bitrate, loss protection and band for the connection now.
    pub fn tune(&mut self, t: Tuning) {
        let _ = self.enc.set_bitrate(opus::Bitrate::Bits(t.bitrate as i32));
        let _ = self.enc.set_packet_loss_perc(t.loss_percent);
        let _ = self.enc.set_bandwidth(if t.fullband { opus::Bandwidth::Fullband } else { opus::Bandwidth::Wideband });
    }

    pub fn encode(&mut self, frame: &[f32]) -> Option<Vec<u8>> {
        debug_assert!(frame.len() == FRAME_SAMPLES || (self.stereo && frame.len() == FRAME_SAMPLES * 2));
        let mut out = vec![0u8; MAX_PAYLOAD];
        let n = self.enc.encode_float(frame, &mut out).ok()?;
        out.truncate(n);
        Some(out)
    }
}

/// Opus packets in, 20 ms of 48 kHz mono out.
pub struct VoiceDecoder {
    dec: opus::Decoder,
}

impl VoiceDecoder {
    pub fn new() -> Result<Self, String> {
        Ok(Self { dec: opus::Decoder::new(SAMPLE_RATE, opus::Channels::Mono).map_err(|e| e.to_string())? })
    }

    /// One packet, or `None` to fill in for one that was lost.
    pub fn decode(&mut self, packet: Option<&[u8]>) -> Vec<f32> {
        let mut out = vec![0.0f32; FRAME_SAMPLES];
        let n = self.dec.decode_float(packet.unwrap_or(&[]), &mut out, false).unwrap_or(0);
        out.truncate(n.min(FRAME_SAMPLES));
        out.resize(FRAME_SAMPLES, 0.0);
        out
    }
}

/// What to play next, from a [`JitterBuffer`].
#[derive(Debug, PartialEq, Eq)]
pub enum Next {
    /// The next packet.
    Packet(Vec<u8>),
    /// It was lost or is late: fill in for it.
    Lost,
    /// Nothing to play yet; play nothing.
    Wait,
}

/// Packets back in order, with a little audio held in hand.
pub struct JitterBuffer {
    packets: BTreeMap<u32, Vec<u8>>,
    /// The packet to play next, once playing.
    next: Option<u32>,
    /// Packets to hold before starting, and again after running dry.
    target: usize,
    /// Packets lost in a row.
    lost: u32,
    counts: JitterCounts,
    /// The lowest and highest sequence numbers seen, for working out how
    /// many were sent.
    first: Option<u32>,
    highest: Option<u32>,
    /// Whether the sender's silence doesn't arrive (see [`Self::with_pauses`]),
    /// and how many packets of it there were.
    pauses: bool,
    quiet: u64,
    /// The newest stretch counted as silence, from its first packet to the
    /// one after it: some of it may still arrive, out of order.
    pause: std::ops::Range<u32>,
    /// The last packet played, if it was silence (see [`Self::played`]).
    silent_at: Option<u32>,
}

/// What a [`JitterBuffer`] has seen, for Call details.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct JitterCounts {
    /// Packets that arrived in time.
    pub received: u64,
    /// Packets that arrived after their turn, and were dropped.
    pub late: u64,
    /// Frames Opus filled in for packets that were lost or late.
    pub concealed: u64,
    /// Packets that never arrived, going by sequence numbers.
    pub lost: u64,
}

impl Default for JitterBuffer {
    fn default() -> Self {
        Self::new(3)
    }
}

impl JitterBuffer {
    /// Lost in a row before starting over, holding `target` packets again.
    const GIVE_UP: u32 = 5;
    /// Held at most, as a multiple of `target`, before skipping ahead.
    const TOO_DEEP: usize = 4;
    /// More packets than this missing in a row are a pause (200 ms).
    const PAUSE: u32 = 10;

    pub fn new(target: usize) -> Self {
        Self {
            packets: BTreeMap::new(),
            next: None,
            target: target.max(1),
            lost: 0,
            counts: JitterCounts::default(),
            first: None,
            highest: None,
            pauses: false,
            quiet: 0,
            pause: 0..0,
            silent_at: None,
        }
    }

    /// For voice channels: the community server passes on only people who
    /// are talking (and for half a second after), so a gap in the numbers
    /// after silence, or a long one, is a pause, not loss. A short one in
    /// the middle of talking still counts as lost.
    pub fn with_pauses() -> Self {
        Self { pauses: true, ..Self::default() }
    }

    /// What the packet [`Self::pop`] just gave sounded like, once decoded.
    /// A gap after silence is the server waiting for someone to talk again.
    pub fn played(&mut self, silent: bool) {
        self.silent_at = self.next.filter(|_| silent).map(|n| n - 1);
    }

    /// Whether decoded audio is silence, for [`Self::played`].
    pub fn is_silence(pcm: &[f32]) -> bool {
        level_db(rms(pcm)) < -60.0
    }

    /// Packets held right now.
    pub fn depth(&self) -> usize {
        self.packets.len()
    }

    /// What it has seen so far.
    pub fn counts(&self) -> JitterCounts {
        let expected = match (self.first, self.highest) {
            (Some(a), Some(b)) => (u64::from(b - a) + 1).saturating_sub(self.quiet),
            _ => 0,
        };
        JitterCounts { lost: expected.saturating_sub(self.counts.received + self.counts.late), ..self.counts }
    }

    pub fn push(&mut self, seq: u32, packet: Vec<u8>) {
        if self.pause.contains(&seq) {
            // It was sent on after all, and only came late.
            self.quiet = self.quiet.saturating_sub(1);
        }
        if self.next.is_some_and(|n| seq < n) {
            self.counts.late += 1;
            return; // Too late: already played past it.
        }
        if self.packets.insert(seq, packet).is_none() {
            self.counts.received += 1;
            let missing = self.highest.map_or(0, |h| seq.saturating_sub(h).saturating_sub(1));
            if self.pauses && missing > 0 && (self.silent_at == self.highest || missing > Self::PAUSE) {
                self.quiet += u64::from(missing);
                self.pause = seq - missing..seq;
            }
            self.first = Some(self.first.map_or(seq, |f| f.min(seq)));
            self.highest = Some(self.highest.map_or(seq, |h| h.max(seq)));
        }
        if self.packets.len() > self.target * Self::TOO_DEEP * 4 {
            self.packets.pop_first();
        }
    }

    pub fn pop(&mut self) -> Next {
        let next = match self.next {
            Some(n) => n,
            None => {
                if self.packets.len() < self.target {
                    return Next::Wait;
                }
                *self.packets.keys().next().expect("not empty")
            }
        };
        // Falling behind (say after the network stalled): skip ahead rather
        // than keep the delay.
        let next = if self.packets.len() > self.target * Self::TOO_DEEP {
            while self.packets.len() > self.target {
                self.packets.pop_first();
            }
            *self.packets.keys().next().expect("not empty")
        } else {
            next
        };
        if let Some(p) = self.packets.remove(&next) {
            self.next = Some(next + 1);
            self.lost = 0;
            return Next::Packet(p);
        }
        self.lost += 1;
        if self.lost > Self::GIVE_UP && self.packets.is_empty() {
            // Ran dry: wait to hold `target` packets again.
            self.next = None;
            self.lost = 0;
            return Next::Wait;
        }
        self.next = Some(next + 1);
        self.counts.concealed += 1;
        Next::Lost
    }
}

/// How unevenly packets arrive, in milliseconds: the interarrival jitter of
/// RFC 3550 (a running average of how far each packet's spacing strays from
/// the 20 ms it was sent at).
#[derive(Debug, Default)]
pub struct JitterMeter {
    last: Option<(u32, std::time::Instant)>,
    jitter_ms: f64,
}

impl JitterMeter {
    pub fn observe(&mut self, seq: u32, at: std::time::Instant) {
        self.observe_duration(seq, at, FRAME_MS as u32);
    }

    pub fn observe_duration(&mut self, seq: u32, at: std::time::Instant, ms: u32) {
        match self.last {
            Some((last_seq, last_at)) if seq > last_seq => {
                let spacing = at.duration_since(last_at).as_secs_f64() * 1000.0;
                let sent = f64::from(seq - last_seq) * f64::from(ms);
                self.jitter_ms += ((spacing - sent).abs() - self.jitter_ms) / 16.0;
                self.last = Some((seq, at));
            }
            Some(_) => {} // Out of order: leave it out.
            None => self.last = Some((seq, at)),
        }
    }

    pub fn jitter_ms(&self) -> f32 {
        self.jitter_ms as f32
    }
}

/// Loudness in decibels below full scale, from [`rms`]: 0 is the loudest
/// possible, a normal voice is around -30, and silence is -90.
pub fn level_db(rms: f32) -> f32 {
    (20.0 * rms.max(1e-9).log10()).clamp(-90.0, 0.0)
}

/// Linear resampling, one channel. Plenty for a voice.
pub struct Resampler {
    /// Input samples per output sample.
    step: f64,
    /// Where the next output sample falls, from the last input sample kept.
    pos: f64,
    last: f32,
}

impl Resampler {
    pub fn new(from_hz: u32, to_hz: u32) -> Self {
        Self { step: from_hz as f64 / to_hz.max(1) as f64, pos: 1.0, last: 0.0 }
    }

    pub fn is_passthrough(&self) -> bool {
        self.step == 1.0
    }

    pub fn process(&mut self, input: &[f32], out: &mut Vec<f32>) {
        if self.is_passthrough() {
            out.extend_from_slice(input);
            return;
        }
        // Positions are measured with `last` at 0 and `input[i]` at i + 1.
        let len = input.len() as f64;
        while self.pos <= len {
            let i = self.pos.floor() as usize;
            let frac = (self.pos - i as f64) as f32;
            let a = if i == 0 { self.last } else { input[i - 1] };
            let b = if i < input.len() { input[i] } else { a };
            out.push(a + (b - a) * frac);
            self.pos += self.step;
        }
        self.pos -= len;
        if let Some(&l) = input.last() {
            self.last = l;
        }
    }
}

/// Turns a microphone's samples, at its own rate and channels, into the 10
/// ms frames of 48 kHz mono a call takes.
pub struct MicChunker {
    channels: usize,
    resampler: Resampler,
    mono: Vec<f32>,
    right: Option<(Resampler, Vec<f32>)>,
    pending: Vec<f32>,
}

impl MicChunker {
    pub fn new(rate: u32, channels: u16) -> Self {
        Self { channels: channels.max(1) as usize, resampler: Resampler::new(rate, SAMPLE_RATE), mono: Vec::new(), right: None, pending: Vec::new() }
    }

    pub fn for_voice(rate: u32, channels: u16) -> Self {
        let mut chunker = Self::new(rate, channels);
        if channels >= 2 {
            chunker.right = Some((Resampler::new(rate, SAMPLE_RATE), Vec::new()));
        }
        chunker
    }

    /// Interleaved samples in; whole 10 ms frames out through `emit`.
    pub fn push(&mut self, interleaved: &[f32], mut emit: impl FnMut(Vec<f32>)) {
        self.mono.clear();
        if let Some((resampler, right)) = &mut self.right {
            self.mono.extend(interleaved.chunks_exact(self.channels).map(|c| c[0]));
            self.resampler.process(&self.mono, &mut self.pending);
            self.mono.clear();
            self.mono.extend(interleaved.chunks_exact(self.channels).map(|c| c[1]));
            resampler.process(&self.mono, right);
            while self.pending.len() >= FRAME_10MS && right.len() >= FRAME_10MS {
                emit(self.pending.drain(..FRAME_10MS).zip(right.drain(..FRAME_10MS)).flat_map(|(l, r)| [l, r]).collect());
            }
            return;
        }
        self.mono.extend(interleaved.chunks(self.channels).map(|c| c.iter().sum::<f32>() / c.len() as f32));
        self.resampler.process(&self.mono, &mut self.pending);
        while self.pending.len() >= FRAME_10MS {
            emit(self.pending.drain(..FRAME_10MS).collect());
        }
    }
}

/// Feeds speakers at their own rate and channels from a [`Speaker`].
pub struct SpeakerFeed {
    channels: usize,
    rate: u32,
    resamplers: [Resampler; 2],
    ready: VecDeque<[f32; 2]>,
    scratch: Vec<[f32; 2]>,
}

impl SpeakerFeed {
    pub fn new(rate: u32, channels: u16) -> Self {
        Self {
            channels: channels.max(1) as usize,
            rate,
            resamplers: std::array::from_fn(|_| Resampler::new(SAMPLE_RATE, rate)),
            ready: VecDeque::new(),
            scratch: Vec::new(),
        }
    }

    /// Fills interleaved `out`, downmixing only for mono outputs.
    pub fn fill(&mut self, speaker: &Speaker, out: &mut [f32]) {
        let frames = out.len() / self.channels;
        while self.ready.len() < frames {
            // Pull about what's missing, at 48 kHz, plus a little.
            let want = ((frames - self.ready.len()) as u64 * SAMPLE_RATE as u64 / self.rate.max(1) as u64) as usize + 2;
            self.scratch.resize(want, [0.0; 2]);
            speaker.pull_stereo(&mut self.scratch);
            let [left, right] = std::array::from_fn(|i| {
                let input: Vec<_> = self.scratch.iter().map(|pair| pair[i]).collect();
                let mut output = Vec::with_capacity(frames);
                self.resamplers[i].process(&input, &mut output);
                output
            });
            self.ready.extend(left.into_iter().zip(right).map(|(l, r)| [l, r]));
        }
        for frame in out.chunks_mut(self.channels) {
            let [left, right] = self.ready.pop_front().unwrap_or_default();
            frame.fill((left + right) * 0.5);
            if frame.len() >= 2 {
                frame[0] = left;
                frame[1] = right;
            }
        }
    }
}

/// Loudness of some audio (root mean square), 0 for silence.
pub fn rms(samples: &[f32]) -> f32 {
    if samples.is_empty() {
        return 0.0;
    }
    (samples.iter().map(|s| s * s).sum::<f32>() / samples.len() as f32).sqrt()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tone(n: usize, offset: usize) -> Vec<f32> {
        (0..n).map(|i| 0.4 * (2.0 * std::f32::consts::PI * 440.0 * (i + offset) as f32 / SAMPLE_RATE as f32).sin()).collect()
    }

    /// A busy device must not work through audio that's too late to send.
    #[test]
    fn only_the_newest_microphone_audio_is_kept() {
        let (tx, mut mic) = tokio::sync::mpsc::channel(300);
        for i in 0..258 {
            tx.try_send(vec![i as f32]).unwrap();
        }
        assert_eq!(newest_frames(&mut mic, 10).into_iter().flatten().collect::<Vec<_>>(), (248..258).map(|i| i as f32).collect::<Vec<_>>());
        assert!(newest_frames(&mut mic, 10).is_empty(), "all of it was taken");
        tx.try_send(vec![1.0]).unwrap();
        assert_eq!(newest_frames(&mut mic, 10), [vec![1.0]]);
    }

    #[test]
    fn silence_a_server_doesnt_pass_on_isnt_loss() {
        let talk = |jb: &mut JitterBuffer| {
            for seq in (1..=50).chain(400..=450).filter(|s| *s != 20) {
                jb.push(seq, vec![seq as u8; 40]);
                jb.pop();
            }
            jb.counts()
        };
        // Seven seconds of quiet between two sentences, and one packet lost.
        let heard = talk(&mut JitterBuffer::with_pauses());
        assert_eq!((heard.received, heard.lost), (100, 1));
        // In a call silence is sent, so a gap that long is all loss.
        assert_eq!(talk(&mut JitterBuffer::default()).lost, 350);
    }

    /// A voice as the community server passes it on: each packet while
    /// they talk and for half a second after, and none of the rest.
    #[test]
    fn a_short_pause_in_a_voice_channel_isnt_loss() {
        for (ms, kbps) in [(20, 24_000), (20, 64_000), (10, 96_000)] {
            let samples = SAMPLE_RATE as usize * ms / 1000;
            let mut enc = VoiceEncoder::new().unwrap();
            enc.tune(Tuning { bitrate: kbps, loss_percent: 10, fullband: true });
            let mut dec = VoiceDecoder::new().unwrap();
            let mut jb = JitterBuffer::with_pauses();
            let (second, hold) = (1000 / ms, 500 / ms);
            let pause = 600 / ms;
            let mut sent = 0;
            let mut quiet_for = 0;
            for i in 0..(second + pause) * 10 {
                let talking = i % (second + pause) < second;
                quiet_for = if talking { 0 } else { quiet_for + 1 };
                let frame = if talking { tone(samples, i * samples) } else { vec![0.0; samples] };
                let mut out = vec![0u8; MAX_PAYLOAD];
                let n = enc.enc.encode_float(&frame, &mut out).unwrap();
                out.truncate(n);
                // One packet lost while they talk is still loss.
                if quiet_for <= hold && i != second / 2 {
                    jb.push(i as u32, out);
                    sent += 1;
                }
                // Playing goes on every frame, decoding what comes.
                if let Next::Packet(p) = jb.pop() {
                    let silent = JitterBuffer::is_silence(&dec.decode(Some(&p)));
                    jb.played(silent);
                }
            }
            let heard = jb.counts();
            assert_eq!((heard.received, heard.late, heard.lost), (sent, 0, 1), "{ms} ms at {kbps}");
        }
    }

    #[test]
    fn packets_late_after_a_pause_dont_hide_loss() {
        let mut jb = JitterBuffer::with_pauses();
        // 30 comes just before 29, after a long pause; then 32 and 33 are lost.
        for seq in [1, 2, 3, 30, 29, 31, 34] {
            jb.push(seq, vec![seq as u8; 60]);
        }
        let heard = jb.counts();
        assert_eq!((heard.received, heard.lost), (7, 2));
    }

    #[test]
    fn opus_round_trips_a_voice_sized_tone() {
        let mut enc = VoiceEncoder::new().unwrap();
        let mut dec = VoiceDecoder::new().unwrap();
        let mut heard = Vec::new();
        for f in 0..20 {
            let packet = enc.encode(&tone(FRAME_SAMPLES, f * FRAME_SAMPLES)).unwrap();
            assert!(packet.len() < 200, "a packet is small: {}", packet.len());
            heard.extend(dec.decode(Some(&packet)));
        }
        // Past the codec's start-up, it sounds like the tone.
        assert!(rms(&heard[FRAME_SAMPLES * 5..]) > 0.2);
        // A lost packet is filled in rather than left silent.
        assert_eq!(dec.decode(None).len(), FRAME_SAMPLES);
    }

    #[test]
    fn jitter_buffer_reorders_and_fills_gaps() {
        let mut jb = JitterBuffer::new(3);
        jb.push(1, vec![1]);
        assert_eq!(jb.pop(), Next::Wait, "holds a few before starting");
        jb.push(0, vec![0]);
        jb.push(3, vec![3]);
        assert_eq!(jb.pop(), Next::Packet(vec![0]));
        assert_eq!(jb.pop(), Next::Packet(vec![1]));
        assert_eq!(jb.pop(), Next::Lost, "2 never came");
        jb.push(2, vec![2]);
        assert_eq!(jb.pop(), Next::Packet(vec![3]), "2 came too late");
        for _ in 0..JitterBuffer::GIVE_UP {
            assert_eq!(jb.pop(), Next::Lost);
        }
        assert_eq!(jb.pop(), Next::Wait, "ran dry: waits to fill again");
    }

    #[test]
    fn jitter_buffer_counts_what_it_sees() {
        let mut jb = JitterBuffer::new(1);
        for s in [0, 1, 3, 4] {
            jb.push(s, vec![s as u8]);
        }
        jb.push(1, vec![1]); // a duplicate doesn't count twice
        while jb.pop() != Next::Wait && jb.depth() > 0 {}
        let before = jb.counts();
        assert_eq!((before.received, before.late, before.lost), (4, 0, 1), "{before:?}: 2 is missing");
        jb.push(2, vec![2]); // turns up after its turn: late, not lost
        let c = jb.counts();
        assert_eq!((c.received, c.late, c.lost), (4, 1, 0), "{c:?}");
        assert_eq!(c.concealed, 1, "2 was filled in");
        let mut jb = JitterBuffer::new(1);
        jb.push(0, vec![]);
        jb.push(5, vec![]);
        assert_eq!(jb.counts().lost, 4, "1 to 4 never came");
    }

    #[test]
    fn jitter_meter_follows_uneven_arrivals() {
        let start = std::time::Instant::now();
        let mut even = JitterMeter::default();
        let mut uneven = JitterMeter::default();
        for seq in 0..100u32 {
            even.observe(seq, start + std::time::Duration::from_millis(u64::from(seq) * 20));
            let wobble = if seq % 2 == 0 { 0 } else { 15 };
            uneven.observe(seq, start + std::time::Duration::from_millis(u64::from(seq) * 20 + wobble));
        }
        assert!(even.jitter_ms() < 0.5, "{}", even.jitter_ms());
        assert!(uneven.jitter_ms() > 10.0, "{}", uneven.jitter_ms());
    }

    #[test]
    fn levels_are_in_decibels() {
        assert_eq!(level_db(1.0), 0.0);
        assert!((level_db(0.1) + 20.0).abs() < 0.01);
        assert_eq!(level_db(0.0), -90.0);
    }

    #[test]
    fn jitter_buffer_skips_ahead_when_far_behind() {
        let mut jb = JitterBuffer::new(2);
        for s in 0..20 {
            jb.push(s, vec![s as u8]);
        }
        assert_eq!(jb.pop(), Next::Packet(vec![18]));
        assert_eq!(jb.pop(), Next::Packet(vec![19]));
    }

    #[test]
    fn resampler_keeps_the_length_and_shape() {
        let input = tone(44_100 / 10, 0);
        let mut r = Resampler::new(44_100, 48_000);
        let mut out = Vec::new();
        for chunk in input.chunks(441) {
            r.process(chunk, &mut out);
        }
        assert!((out.len() as i64 - 4800).abs() <= 2, "{}", out.len());
        assert!((rms(&out) - rms(&input)).abs() < 0.02);
    }

    #[test]
    fn voice_capture_keeps_left_and_right_separate() {
        let mut capture = MicChunker::for_voice(48_000, 2);
        let samples = [0.2, -0.4].repeat(FRAME_SAMPLES);
        let mut frames = Vec::new();
        capture.push(&samples, |f| frames.extend(f));
        assert_eq!(frames, samples);
        let packet = VoiceEncoder::music().unwrap().encode(&frames).unwrap();
        assert!(!packet.is_empty() && packet.len() <= MAX_PAYLOAD);
    }

    #[test]
    fn mic_chunker_makes_10ms_mono_frames() {
        let mut c = MicChunker::new(48_000, 2);
        let mut frames = Vec::new();
        let stereo: Vec<f32> = tone(1000, 0).into_iter().flat_map(|s| [s, s]).collect();
        c.push(&stereo, |f| frames.push(f));
        assert_eq!(frames.len(), 2);
        assert!(frames.iter().all(|f| f.len() == FRAME_10MS));
    }

    #[test]
    fn speaker_feed_fills_every_channel_and_pads_with_silence() {
        let speaker = Speaker::default();
        speaker.push(&[0.5; 10]);
        let mut feed = SpeakerFeed::new(48_000, 2);
        let mut out = vec![1.0; 40];
        feed.fill(&speaker, &mut out);
        assert_eq!(&out[..20], &[0.5; 20]);
        assert_eq!(&out[20..], &[0.0; 20]);
    }

    #[test]
    fn speaker_drops_the_oldest_past_its_limit() {
        let speaker = Speaker::default();
        speaker.push(&vec![0.1; SPEAKER_MAX + 100]);
        assert_eq!(speaker.buffered(), SPEAKER_MAX);
    }

    #[test]
    fn a_quiet_voice_comes_out_louder() {
        let mut aec = VoiceProcessor::default();
        // A soft voice-like sound, well below a normal speaking level: a
        // gliding tone that comes and goes like syllables.
        let quiet: Vec<f32> = (0..FRAME_10MS * 300)
            .map(|n| {
                let t = n as f32 / SAMPLE_RATE as f32;
                let on = (n / 7200) % 5 < 3;
                let f = 180.0 + 60.0 * (t * 3.0).sin();
                let voice = (1..6).map(|h| (2.0 * std::f32::consts::PI * f * h as f32 * t).sin() / h as f32).sum::<f32>();
                if on { 0.03 * voice } else { 0.0 }
            })
            .collect();
        let mut out = Vec::new();
        for chunk in quiet.chunks(FRAME_10MS) {
            let mut frame = chunk.to_vec();
            aec.capture(&mut frame);
            out.extend(frame);
        }
        // After a second to settle, it's clearly louder than what went in.
        let n = FRAME_10MS * 100;
        assert!(rms(&out[n..]) > 2.0 * rms(&quiet[n..]), "in {} out {}", rms(&quiet[n..]), rms(&out[n..]));
    }

    /// A sound like noise, the same every run.
    fn noise(n: usize, seed: u32) -> Vec<f32> {
        let mut x = seed.max(1);
        (0..n)
            .map(|_| {
                x ^= x << 13;
                x ^= x >> 17;
                x ^= x << 5;
                (x as f32 / u32::MAX as f32 - 0.5) * 0.4
            })
            .collect()
    }

    /// A gliding buzz with overtones, like a voiced syllable.
    fn vowel(t: f32, pitch: f32) -> f32 {
        let phase = std::f32::consts::TAU * (pitch * t + 3.0 * (t * 6.0).sin());
        (1..=8).map(|h| (phase * h as f32).sin() / h as f32).sum::<f32>()
    }

    #[test]
    fn automatic_gain_keeps_typing_and_music_quieter_between_words() {
        use NoiseStrength::*;
        let rate = SAMPLE_RATE as usize;
        let n = 4 * rate;
        let mut typing = noise(n, 78);
        let mut music = vec![0.0; n];
        let mut speech = vec![0.0; n];
        for i in 0..n {
            let t = i as f32 / rate as f32;
            // A key going down and coming back up, and a plucked melody.
            let key = t % 0.15;
            let click = if key < 0.057 { key } else { key - 0.057 };
            typing[i] = (typing[i] + 0.2 * (click * 13_000.0).sin()) * (-click / 0.009).exp();
            let note = t % 0.25;
            let phase = std::f32::consts::TAU * note * [220., 277., 330., 415., 370., 330., 294., 247.][i / (rate / 4) % 8];
            music[i] = (-7.0 * note).exp() * (phase.sin() + 0.6 * (2.0 * phase).sin() + 0.4 * (3.0 * phase).sin());
            if i % rate < rate / 2 {
                speech[i] = vowel(t, 170.0);
            }
        }
        // Match the noise to 5 dB below speech during the words.
        let level = |x: &[f32], window: std::ops::Range<usize>| {
            let energy = x.chunks_exact(rate).map(|s| rms(&s[window.clone()]).powi(2)).sum::<f32>();
            (energy / (n / rate) as f32).sqrt()
        };
        let voice_scale = 0.032 / level(&speech, 0..rate / 2);
        for (name, sound) in [("typing", typing), ("music", music)] {
            let scale = 0.032 * 10f32.powf(-5.0 / 20.0) / level(&sound, 0..rate / 2);
            let mix: Vec<_> = sound.iter().zip(&speech).map(|(x, v)| x * scale + v * voice_scale).collect();
            for noise_strength in [Low, Moderate, High, VeryHigh, Voice] {
                let mut p = VoiceProcessor::new(Processing { noise_strength, ..Processing::default() });
                let mut out = mix.clone();
                for frame in out.as_chunks_mut::<FRAME_10MS>().0 {
                    p.render(&[0.0; FRAME_10MS]);
                    p.capture(frame);
                }
                // Leave room for processing delay and the tail of each word.
                let gap = rate * 7 / 10..rate;
                let change = 20.0 * (level(&out, gap.clone()) / level(&mix, gap)).log10();
                assert!(change < 0.0, "{noise_strength:?} raised {name} by {change:.2} dB");
            }
        }
    }

    #[test]
    fn echo_cancellation_keeps_word_starts_when_both_people_talk() {
        let rate = SAMPLE_RATE as usize;
        let n = 8 * rate;
        let settings = Processing { noise_suppression: false, automatic_gain: false, ..Processing::default() };
        let mut far = noise(n, 6);
        let mut near = noise(n, 13);
        for i in 0..n {
            let t = i as f32 / rate as f32;
            // A second voice playing continuously, with syllables and breath.
            let syllable = (t + 0.15) % 0.25;
            let pitch = [125., 140., 115., 150.][i / (rate / 4) % 4];
            far[i] = if syllable < 0.08 {
                0.16 * far[i]
            } else {
                0.15 * vowel(t, pitch) * ((syllable - 0.08) * std::f32::consts::PI / 0.17).sin()
            };
            // Six words each beginning with a soft, unvoiced consonant.
            let part = i % (rate / 2);
            near[i] = if i < 5 * rate {
                0.0
            } else if part < rate / 10 {
                near[i] * 0.06
            } else if part < rate * 3 / 10 {
                0.04 * vowel(t, 210.0)
            } else {
                0.0
            };
        }
        // Pass the same words through without echo to match the filter's
        // delay and phase. Only sound correlated with them counts as speech.
        let mut reference = near.clone();
        let mut clean = VoiceProcessor::new(settings);
        for frame in reference.as_chunks_mut::<FRAME_10MS>().0 {
            clean.render(&[0.0; FRAME_10MS]);
            clean.capture(frame);
        }
        let first = reference[5 * rate..].iter().position(|x| x.abs() > 0.0001).unwrap() + 5 * rate;
        let mut cut = 0;
        for delay in [3, 9, 15] {
            let mut p = VoiceProcessor::new(settings);
            let mut out = near.clone();
            for (i, frame) in out.as_chunks_mut::<FRAME_10MS>().0.iter_mut().enumerate() {
                let start = i * FRAME_10MS;
                p.render(&far[start..start + FRAME_10MS]);
                if i >= delay {
                    let echo = &far[start - delay * FRAME_10MS..];
                    for (x, y) in frame.iter_mut().zip(echo) {
                        *x += 0.35 * y;
                    }
                }
                p.capture(frame);
            }
            // Echo alone after two seconds to learn the room.
            let offset = delay * FRAME_10MS;
            let before = 0.35 * rms(&far[2 * rate - offset..5 * rate - offset]);
            let removed = 20.0 * (before / rms(&out[2 * rate..5 * rate])).log10();
            assert!(removed > 30.0, "{delay} frames: only {removed:.1} dB of echo removed");
            // Compare how much of the first 100 ms came through with
            // how much of the entire 300 ms word came through.
            for word in 0..6 {
                let start = first + word * rate / 2;
                let gain = |len| {
                    let x = &reference[start..start + len];
                    let y = &out[start..start + len];
                    x.iter().zip(y).map(|(a, b)| a * b).sum::<f32>() / x.iter().map(|a| a * a).sum::<f32>()
                };
                let whole = gain(3 * rate / 10);
                assert!(whole > 0.25, "word {word} barely audible after {delay} frames of delay");
                let change = 20.0 * (gain(rate / 10) / whole).abs().log10();
                if !change.is_finite() || change < -12.0 {
                    cut += 1;
                }
            }
        }
        assert!(cut < 2, "{cut} of 18 word starts lost more than 12 dB");
    }

    #[test]
    fn echo_is_taken_out_however_full_the_speaker_is() {
        // Someone's voice (here, noise in bursts) reaches the speaker in
        // uneven lumps, as packets do, so how much waits to be played keeps
        // changing. The speakers play 10 ms at a time, and the microphone
        // hears it back 30 ms later, half as loud.
        let speaker = Speaker::default();
        let only_echo = Processing { noise_suppression: false, automatic_gain: false, ..Processing::default() };
        let mut aec = VoiceProcessor::new(only_echo);
        let far = noise(SAMPLE_RATE as usize * 8, 7);
        let mut fed = 0;
        let mut out_of_speaker: Vec<f32> = Vec::new();
        let (mut before, mut after) = (0.0f32, 0.0f32);
        for frame in 0..800 {
            // 20 to 80 ms at a time, now and then.
            if frame % 6 == 0 && fed < far.len() {
                let lump = FRAME_10MS * (2 + frame % 7);
                let end = (fed + lump).min(far.len());
                speaker.push(&far[fed..end]);
                fed = end;
            }
            let mut played = vec![0.0; FRAME_10MS];
            speaker.pull(&mut played);
            out_of_speaker.extend_from_slice(&played);
            aec.hear_played(&speaker);
            let start = out_of_speaker.len() - FRAME_10MS;
            let mut mic: Vec<f32> = (start..start + FRAME_10MS).map(|i| i.checked_sub(FRAME_10MS * 3).map_or(0.0, |j| out_of_speaker[j] * 0.5)).collect();
            let heard = rms(&mic);
            aec.capture(&mut mic);
            // After four seconds to learn the room.
            if frame >= 400 {
                before += heard * heard;
                after += rms(&mic) * rms(&mic);
            }
        }
        let taken_out = 10.0 * (before / after.max(1e-12)).log10();
        assert!(taken_out > 15.0, "the echo only came down by {taken_out:.1} dB");
    }

    /// How many dB of `sound` the processing takes out, after a second to settle.
    fn taken_out(strength: NoiseStrength, sound: &[f32]) -> f32 {
        let mut p = VoiceProcessor::new(Processing { echo_cancellation: false, automatic_gain: false, noise_strength: strength, noise_suppression: true });
        let (mut before, mut after) = (0.0f32, 0.0f32);
        for (i, chunk) in sound.chunks_exact(FRAME_10MS).enumerate() {
            let mut frame = chunk.to_vec();
            p.capture(&mut frame);
            if i >= 100 {
                before += rms(chunk).powi(2);
                after += rms(&frame).powi(2);
            }
        }
        10.0 * (before / after.max(1e-12)).log10()
    }

    #[test]
    fn voice_only_takes_out_more_noise_and_keeps_a_voice_as_well() {
        let seconds = SAMPLE_RATE as usize * 3;
        let hiss: Vec<f32> = noise(seconds, 3).iter().map(|x| x * 0.1).collect();
        // Sharp clicks, like a keyboard's.
        let clicks: Vec<f32> =
            (0..seconds).map(|i| if i % 9000 < 300 { noise(1, i as u32 + 1)[0] * 2.0 * (1.0 - (i % 9000) as f32 / 300.0) } else { 0.0 }).collect();
        // Something like a voice: a buzz with overtones, gliding, in syllables.
        let voice: Vec<f32> = (0..seconds)
            .map(|n| {
                let t = n as f32 / SAMPLE_RATE as f32;
                let f0 = 140.0 + 40.0 * (t * 3.0).sin();
                let on = (n / 7200) % 5 < 3;
                if on { (1..12).map(|k| (2.0 * std::f32::consts::PI * f0 * k as f32 * t).sin() / k as f32).sum::<f32>() * 0.1 } else { 0.0 }
            })
            .collect();
        let (strongest, voice_only) = (NoiseStrength::VeryHigh, NoiseStrength::Voice);
        assert!(taken_out(voice_only, &hiss) > taken_out(strongest, &hiss) + 5.0, "more of a steady hiss");
        assert!(taken_out(voice_only, &clicks) > taken_out(strongest, &clicks) + 1.5, "more of the clicks");
        assert!(taken_out(voice_only, &voice) < taken_out(strongest, &voice) + 1.0, "no more of the voice");
    }

    #[test]
    fn voice_only_is_saved_and_can_be_switched_while_running() {
        let saved: Processing = serde_json::from_str(r#"{"noiseSuppression":true,"noiseStrength":"voice"}"#).unwrap();
        assert_eq!(saved.noise_strength, NoiseStrength::Voice);
        assert_eq!(Processing::default().noise_strength, NoiseStrength::Moderate, "new installs start where they did");
        // Voice only and back while it runs, in place.
        let mut p = VoiceProcessor::new(Processing::default());
        p.set(saved);
        let mut frame = tone(FRAME_10MS, 0);
        p.capture(&mut frame);
        p.set(Processing::default());
        p.capture(&mut frame);
    }

    #[test]
    fn echo_canceller_takes_frames() {
        let mut aec = VoiceProcessor::default();
        let far = tone(FRAME_10MS, 0);
        let mut near = far.clone();
        aec.render(&far);
        aec.capture(&mut near);
        assert_eq!(near.len(), FRAME_10MS);
    }

    #[test]
    fn with_everything_off_the_sound_goes_through_untouched() {
        let off = Processing { noise_suppression: false, echo_cancellation: false, automatic_gain: false, ..Default::default() };
        let mut p = VoiceProcessor::new(off);
        let mut frame = tone(FRAME_10MS, 0);
        p.render(&frame);
        p.capture(&mut frame);
        assert_eq!(frame, tone(FRAME_10MS, 0));
        // Turning one on, and everything off again, while it runs.
        p.set(Processing { automatic_gain: true, ..off });
        p.capture(&mut frame);
        p.set(off);
        let mut again = tone(FRAME_10MS, 7);
        p.capture(&mut again);
        assert_eq!(again, tone(FRAME_10MS, 7));
    }

    #[test]
    fn voice_activity_sends_speech_and_a_moment_after() {
        let settings = VoiceSettings { automatic_sensitivity: false, sensitivity_db: -45, ..Default::default() };
        let mut gate = VoiceGate::default();
        assert!(!gate.open(&settings, -70.0, false), "background noise isn't sent");
        assert!(gate.open(&settings, -20.0, false), "a voice is, at once");
        for _ in 0..VoiceGate::HANG {
            assert!(gate.open(&settings, -70.0, false), "word endings aren't cut");
        }
        assert!(!gate.open(&settings, -70.0, false));
        assert!(!gate.open(&settings, -70.0, true), "the key does nothing here");
    }

    #[test]
    fn automatic_sensitivity_sits_above_the_background_noise() {
        let settings = VoiceSettings::default();
        let mut gate = VoiceGate::default();
        for _ in 0..500 {
            gate.open(&settings, -52.0, false);
        }
        let threshold = gate.threshold_db(&settings);
        assert!((threshold + 42.0).abs() < 1.0, "{threshold}");
        assert!(!gate.open(&settings, -50.0, false), "the noise stays out");
        assert!(gate.open(&settings, -25.0, false), "a voice gets in");
        // Silence takes it down, but never so far that a breath gets in.
        for _ in 0..500 {
            gate.open(&settings, -90.0, false);
        }
        assert_eq!(gate.threshold_db(&settings), -60.0);
        // A loud steady sound can't push it past where voices are.
        for _ in 0..5000 {
            gate.open(&settings, -10.0, false);
        }
        assert_eq!(gate.threshold_db(&settings), -35.0);
    }

    #[test]
    fn push_to_talk_sends_while_held_and_a_moment_after() {
        let settings = VoiceSettings { input_mode: InputMode::PushToTalk, ..Default::default() };
        let mut gate = VoiceGate::default();
        assert!(!gate.open(&settings, -10.0, false), "loud, but the key is up");
        assert!(gate.open(&settings, -90.0, true), "held, even in silence");
        for _ in 0..VoiceGate::RELEASE {
            assert!(gate.open(&settings, -10.0, false));
        }
        assert!(!gate.open(&settings, -10.0, false));
    }

    #[test]
    fn a_clean_fast_connection_gets_the_best_voice() {
        use crate::CallQuality::*;
        // Two people in one city on fibre: a few ms, no loss.
        assert_eq!(quality_for(Some(8), 1.0, 0.0), Excellent);
        assert_eq!(quality_for(Some(8), 12.0, 1.5), Excellent, "a little jitter and a lost packet or two are normal");
        assert_eq!(tuning_for(Excellent).bitrate, 128_000);
        assert_eq!(quality_for(Some(180), 5.0, 0.5), Good);
        assert_eq!(quality_for(Some(90), 50.0, 0.0), Fair);
        assert_eq!(quality_for(Some(90), 5.0, 12.0), Poor);
        assert!(tuning_for(Fair).fullband, "a fair connection still gets a full voice");
        assert!(tuning_for(Poor).loss_percent > tuning_for(Excellent).loss_percent);
    }

    #[test]
    fn loss_is_judged_on_enough_packets() {
        let mut w = LinkWindow::default();
        // One quiet second with a lost packet isn't 50% loss.
        w.push(LinkSecond { network_lost: 1, network_sent: 2, voice_missing: 0, voice_expected: 0 });
        assert_eq!(w.loss_percent(), 0.0);
        // A steady call: 50 voice packets and ~120 network packets a second, one lost now and then.
        for i in 0..LinkWindow::SECONDS {
            w.push(LinkSecond { network_lost: u32::from(i == 2), network_sent: 120, voice_missing: u32::from(i == 3), voice_expected: 50 });
        }
        assert!(w.loss_percent() < 1.0, "{}", w.loss_percent());
        // Real trouble shows: 10 of 50 voice packets missing every second.
        for _ in 0..LinkWindow::SECONDS {
            w.push(LinkSecond { network_lost: 0, network_sent: 120, voice_missing: 10, voice_expected: 50 });
        }
        assert_eq!(w.loss_percent(), 20.0);
    }

    #[test]
    fn quality_drops_at_once_and_climbs_slowly() {
        use crate::CallQuality::*;
        let mut c = QualityControl::default();
        assert_eq!(c.observe(Excellent), Good, "starts a notch down");
        for _ in 0..QualityControl::UP_AFTER - 1 {
            assert_eq!(c.observe(Excellent), Good);
        }
        assert_eq!(c.observe(Excellent), Excellent);
        assert_eq!(c.observe(Poor), Excellent, "one bad reading is a hiccup");
        assert_eq!(c.observe(Excellent), Excellent, "and it passed");
        assert_eq!(c.observe(Poor), Excellent);
        assert_eq!(c.observe(Fair), Fair, "two in a row drop it, to the better of them");
        for _ in 0..QualityControl::UP_AFTER - 1 {
            assert_eq!(c.observe(Excellent), Fair);
        }
        assert_eq!(c.observe(Excellent), Good, "back up one step at a time");
    }

}
