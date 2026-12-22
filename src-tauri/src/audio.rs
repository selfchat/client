//! The computer's microphone and speakers, for calls.
//!
//! The microphone and speaker you picked (or the system's own), at whatever
//! rate and channels they like; `selfchat_core::audio` turns that into the
//! 48 kHz mono a call uses. The streams live on their own thread, because
//! on some systems they can't move between threads. Picking another device
//! during a call, a device going away, the one you picked being plugged back
//! in, or the system's own changing rebuilds them on that thread without the
//! call noticing. Dropping the guard stops them.
//!
//! What you picked, how you talk and how loud you play each person are kept
//! in a small file next to the app's data: they're about this computer and
//! its devices, so they aren't synced anywhere.
//!
//! On iPad and iPhone the audio session has to be set up for calls first,
//! and the microphone asked for: the audio library does neither, and the
//! system silently gives it no microphone otherwise. There, the devices
//! are the system's audio routes (see `ios`).

use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use cpal::{FromSample, SampleFormat, SizedSample, Stream};
use selfchat_core::audio::{AudioDevice, AudioPorts, MicChunker, Speaker, SpeakerFeed};
use selfchat_core::{VideoSettings, VoiceSettings};
use serde::{Deserialize, Serialize};

/// How long to wait for the devices to start, including the microphone
/// prompt on iPad and iPhone the first time.
const OPEN_WITHIN: Duration = if cfg!(target_os = "ios") { Duration::from_secs(90) } else { Duration::from_secs(5) };
/// After a device fails, wait this long before trying again.
const RETRY_AFTER: Duration = Duration::from_millis(500);
/// How often to look for a device plugged in, or a new system default.
const WATCH_EVERY: Duration = Duration::from_secs(2);
/// How often to log that a device skipped some audio, at most.
const GLITCH_LOG_EVERY: Duration = Duration::from_secs(30);

/// A device error that's only a moment's glitch, not a broken stream: it
/// skipped or ran short of audio (a busy computer, another app on the same
/// device), or the system wouldn't give it real-time priority. The stream
/// carries on by itself; restarting it would only cause more glitches.
fn passing(e: &cpal::Error) -> bool {
    matches!(e.kind(), cpal::ErrorKind::Xrun | cpal::ErrorKind::RealtimeDenied)
}

/// A microphone or speaker the call can use.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct CallDevice {
    /// Stable for as long as the device is connected.
    pub id: String,
    pub name: String,
}

/// The microphones and speakers there are, and which ones calls use.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct CallDevices {
    pub microphones: Vec<CallDevice>,
    pub speakers: Vec<CallDevice>,
    /// The microphone you picked; `None` follows the system's.
    pub microphone: Option<String>,
    /// The speaker you picked; `None` follows the system's.
    pub speaker: Option<String>,
    /// The system's own microphone and speaker right now, by name.
    pub system_microphone: Option<String>,
    pub system_speaker: Option<String>,
    /// How loud the microphone is sent, in percent: 100 as it comes, up to 200.
    pub microphone_volume: u16,
    /// How loud the call plays, in percent: 100 as it comes, up to 200.
    pub speaker_volume: u16,
}

/// The highest volume, in percent.
pub const MAX_VOLUME: u16 = 200;

/// Microphone or speaker.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum CallDeviceKind {
    Microphone,
    Speaker,
}

/// What you picked, as saved.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
struct Choice {
    microphone: Option<String>,
    speaker: Option<String>,
    microphone_volume: u16,
    speaker_volume: u16,
    /// How you talk, and what's done to your microphone's sound.
    voice: VoiceSettings,
    /// How loud to play each person you changed, by identity, in percent.
    person_volumes: BTreeMap<String, u16>,
    /// Your camera and how much video to send.
    video: VideoSettings,
}

impl Default for Choice {
    fn default() -> Self {
        Self {
            microphone: None,
            speaker: None,
            microphone_volume: 100,
            speaker_volume: 100,
            voice: VoiceSettings::default(),
            person_volumes: BTreeMap::new(),
            video: VideoSettings::default(),
        }
    }
}

impl Choice {
    /// The system's own devices, whatever the volumes.
    fn system_devices(&self) -> bool {
        self.microphone.is_none() && self.speaker.is_none()
    }
}

/// The volumes the streams apply, as gains, changed without restarting them.
struct Gains {
    microphone: AtomicU32,
    speaker: AtomicU32,
}

impl Gains {
    fn new(choice: &Choice) -> Self {
        let g = Self { microphone: AtomicU32::new(0), speaker: AtomicU32::new(0) };
        g.set(choice);
        g
    }

    fn set(&self, choice: &Choice) {
        let gain = |percent: u16| (f32::from(percent.min(MAX_VOLUME)) / 100.0).to_bits();
        self.microphone.store(gain(choice.microphone_volume), Ordering::Relaxed);
        self.speaker.store(gain(choice.speaker_volume), Ordering::Relaxed);
    }

    fn get(cell: &AtomicU32) -> f32 {
        f32::from_bits(cell.load(Ordering::Relaxed))
    }
}

/// Tells the audio thread to rebuild its streams, or to stop.
enum Control {
    Rebuild,
    Stop,
}

/// Stops the audio thread when the call's audio is dropped.
struct Guard(Sender<Control>);

impl Drop for Guard {
    fn drop(&mut self) {
        let _ = self.0.send(Control::Stop);
    }
}

/// The microphone and speaker calls use: the ones you picked, or the system's.
pub struct SystemAudio {
    path: PathBuf,
    choice: Arc<Mutex<Choice>>,
    gains: Arc<Gains>,
    /// The call's audio thread, while there is one.
    live: Mutex<Option<Sender<Control>>>,
}

impl SystemAudio {
    /// Reads what you picked from `path`, if anything.
    pub fn new(path: PathBuf) -> Self {
        let choice: Choice = std::fs::read(&path).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
        let gains = Arc::new(Gains::new(&choice));
        Self { path, choice: Arc::new(Mutex::new(choice)), gains, live: Mutex::new(None) }
    }

    fn choice(&self) -> Choice {
        self.choice.lock().unwrap_or_else(|p| p.into_inner()).clone()
    }

    /// The devices there are, and which ones calls use. Takes a moment.
    pub fn devices(&self) -> CallDevices {
        let choice = self.choice();
        #[cfg(target_os = "ios")]
        return ios::devices(&choice);
        #[cfg(not(target_os = "ios"))]
        self.computer_devices(choice)
    }

    #[cfg(not(target_os = "ios"))]
    fn computer_devices(&self, choice: Choice) -> CallDevices {
        let host = cpal::default_host();
        let list = |devices: Option<Vec<cpal::Device>>| -> Vec<CallDevice> {
            let mut out: Vec<CallDevice> = devices
                .unwrap_or_default()
                .iter()
                .filter_map(|d| Some(CallDevice { id: d.id().ok()?.to_string(), name: device_name(d)? }))
                .collect();
            out.dedup_by(|a, b| a.id == b.id);
            out
        };
        CallDevices {
            microphones: list(host.input_devices().ok().map(Iterator::collect)),
            speakers: list(host.output_devices().ok().map(Iterator::collect)),
            microphone: choice.microphone,
            speaker: choice.speaker,
            microphone_volume: choice.microphone_volume,
            speaker_volume: choice.speaker_volume,
            system_microphone: host.default_input_device().as_ref().and_then(device_name),
            system_speaker: host.default_output_device().as_ref().and_then(device_name),
        }
    }

    /// Picks the microphone or speaker calls use (`None` for the system's),
    /// saves it, and switches a call that's on to it straight away.
    pub fn choose(&self, kind: CallDeviceKind, id: Option<String>) -> Result<(), String> {
        let saved = {
            let mut choice = self.choice.lock().unwrap_or_else(|p| p.into_inner());
            match kind {
                CallDeviceKind::Microphone => choice.microphone = id,
                CallDeviceKind::Speaker => choice.speaker = id,
            }
            choice.clone()
        };
        self.save(&saved);
        if let Some(live) = self.live.lock().unwrap_or_else(|p| p.into_inner()).as_ref() {
            let _ = live.send(Control::Rebuild);
        }
        Ok(())
    }

    /// Sets how loud the microphone is sent or the call plays, in percent
    /// (100 as it comes, up to `MAX_VOLUME`), and saves it. A call that's
    /// on changes straight away.
    pub fn set_volume(&self, kind: CallDeviceKind, percent: u16) {
        let saved = {
            let mut choice = self.choice.lock().unwrap_or_else(|p| p.into_inner());
            let percent = percent.min(MAX_VOLUME);
            match kind {
                CallDeviceKind::Microphone => choice.microphone_volume = percent,
                CallDeviceKind::Speaker => choice.speaker_volume = percent,
            }
            choice.clone()
        };
        self.gains.set(&saved);
        self.save(&saved);
    }

    /// How you talk on calls.
    pub fn voice_settings(&self) -> VoiceSettings {
        self.choice().voice
    }

    /// Changes how you talk, and saves it. A call that's on follows at once.
    pub fn set_voice_settings(&self, mut voice: VoiceSettings) {
        voice.sensitivity_db = voice.sensitivity_db.clamp(-90, 0);
        let saved = {
            let mut choice = self.choice.lock().unwrap_or_else(|p| p.into_inner());
            choice.voice = voice;
            choice.clone()
        };
        self.save(&saved);
    }

    /// Your camera and how much video to send.
    pub fn video_settings(&self) -> VideoSettings {
        self.choice().video
    }

    /// Changes your camera or video limits, and saves them.
    pub fn set_video_settings(&self, video: VideoSettings) {
        let saved = {
            let mut choice = self.choice.lock().unwrap_or_else(|p| p.into_inner());
            choice.video = video.cleaned();
            choice.clone()
        };
        self.save(&saved);
    }

    /// The people you play louder or quieter, by identity, in percent.
    pub fn person_volumes(&self) -> BTreeMap<String, u16> {
        self.choice().person_volumes
    }

    /// Sets how loud one person plays in group calls, in percent (100 as
    /// they come, up to `MAX_VOLUME`), and saves it.
    pub fn set_person_volume(&self, identity: String, percent: u16) {
        let saved = {
            let mut choice = self.choice.lock().unwrap_or_else(|p| p.into_inner());
            match percent.min(MAX_VOLUME) {
                100 => choice.person_volumes.remove(&identity),
                v => choice.person_volumes.insert(identity, v),
            };
            choice.clone()
        };
        self.save(&saved);
    }

    fn save(&self, choice: &Choice) {
        if let Ok(json) = serde_json::to_vec_pretty(choice) {
            if let Err(e) = std::fs::write(&self.path, json) {
                tracing::warn!(error = %e, "couldn't save the call's devices");
            }
        }
    }
}

impl SystemAudio {
    fn open_streams(&self, stereo: bool) -> Result<AudioPorts, String> {
        let (tx, mic) = tokio::sync::mpsc::channel(32);
        let speaker = Arc::new(Speaker::default());
        let (ready_tx, ready_rx) = mpsc::channel();
        let (control_tx, control_rx) = mpsc::channel::<Control>();
        let out = speaker.clone();
        let choice = self.choice.clone();
        let gains = self.gains.clone();
        let rebuild = control_tx.clone();
        std::thread::Builder::new()
            .name("call-audio".into())
            .spawn(move || run((tx, stereo), out, choice, gains, rebuild, control_rx, ready_tx))
            .map_err(|_| "Couldn't start the call's audio.".to_string())?;
        ready_rx.recv_timeout(OPEN_WITHIN).map_err(|_| "The microphone or speakers didn't start.".to_string())??;
        *self.live.lock().unwrap_or_else(|p| p.into_inner()) = Some(control_tx.clone());
        Ok(AudioPorts { mic, speaker, guard: Box::new(Guard(control_tx)) })
    }

}

impl AudioDevice for SystemAudio {
    fn open(&self) -> Result<AudioPorts, String> { self.open_streams(false) }

    fn open_voice(&self) -> Result<AudioPorts, String> { self.open_streams(true) }

    // Asked for every 20 ms of a call: read in place, without a copy of
    // everything else.
    fn voice(&self) -> VoiceSettings {
        self.choice.lock().unwrap_or_else(|p| p.into_inner()).voice
    }

    fn volume_of(&self, identity: &str) -> f32 {
        let choice = self.choice.lock().unwrap_or_else(|p| p.into_inner());
        choice.person_volumes.get(identity).map_or(1.0, |v| f32::from(*v) / 100.0)
    }
}

/// What the system had when the streams started, to notice what changed.
#[derive(Debug, Clone, Default, PartialEq)]
struct Seen {
    /// The device you picked is there.
    picked: bool,
    /// The system's own device, by id.
    system: Option<String>,
}

/// Whether the streams should start again: the device you picked has been
/// plugged back in, or the system's own changed while it's the one in use.
/// A picked device going away stops its stream, which restarts them anyway.
fn moved(picked: bool, before: &Seen, now: &Seen) -> bool {
    if picked && !before.picked && now.picked {
        return true;
    }
    (!picked || !before.picked) && now.system.is_some() && now.system != before.system
}

/// Looks at the microphone and speaker there are. A picked device already
/// seen isn't searched for again: listing devices is slow on some systems.
fn look(choice: &Choice, before: Option<&(Seen, Seen)>) -> (Seen, Seen) {
    let host = cpal::default_host();
    let id = |d: Option<cpal::Device>| d.and_then(|d| d.id().ok()).map(|i| i.to_string());
    let had = |was: Option<&Seen>| was.is_some_and(|s| s.picked);
    (
        Seen {
            picked: choice
                .microphone
                .as_deref()
                .is_some_and(|m| had(before.map(|b| &b.0)) || find(host.input_devices(), m).is_some()),
            system: id(host.default_input_device()),
        },
        Seen {
            picked: choice
                .speaker
                .as_deref()
                .is_some_and(|s| had(before.map(|b| &b.1)) || find(host.output_devices(), s).is_some()),
            system: id(host.default_output_device()),
        },
    )
}

/// The audio thread: keeps streams on the chosen devices until told to stop.
fn run(
    mic: (tokio::sync::mpsc::Sender<Vec<f32>>, bool),
    speaker: Arc<Speaker>,
    choice: Arc<Mutex<Choice>>,
    gains: Arc<Gains>,
    rebuild: Sender<Control>,
    control: Receiver<Control>,
    ready: Sender<Result<(), String>>,
) {
    let mut first = true;
    loop {
        let picked = choice.lock().unwrap_or_else(|p| p.into_inner()).clone();
        let streams = start(&picked, mic.clone(), speaker.clone(), gains.clone(), rebuild.clone())
            // The device you picked is gone or won't start: use the system's.
            .or_else(|e| {
                if picked.system_devices() {
                    Err(e)
                } else {
                    start(&Choice::default(), mic.clone(), speaker.clone(), gains.clone(), rebuild.clone())
                }
            });
        if first {
            first = false;
            let ok = streams.as_ref().map(|_| ()).map_err(Clone::clone);
            let failed = ok.is_err();
            let _ = ready.send(ok);
            if failed {
                return;
            }
        } else if let Err(e) = &streams {
            tracing::warn!(error = %e, "couldn't switch the call's audio");
        }
        // Wait for the next change, looking now and then for a device
        // plugged in. A burst of rebuilds (say a device erroring over and
        // over) collapses into one.
        let seen = look(&picked, None);
        let next = loop {
            match control.recv_timeout(WATCH_EVERY) {
                Ok(c) => break Ok(c),
                Err(RecvTimeoutError::Disconnected) => break Err(()),
                Err(RecvTimeoutError::Timeout) => {
                    let now = look(&picked, Some(&seen));
                    if moved(picked.microphone.is_some(), &seen.0, &now.0) || moved(picked.speaker.is_some(), &seen.1, &now.1) {
                        break Ok(Control::Rebuild);
                    }
                }
            }
        };
        drop(streams);
        match next {
            Ok(Control::Rebuild) => {
                std::thread::sleep(RETRY_AFTER);
                if control.try_iter().any(|c| matches!(c, Control::Stop)) {
                    return;
                }
            }
            Ok(Control::Stop) | Err(_) => return,
        }
    }
}

/// Makes sure selfchat may use the microphone before a call starts, asking
/// the first time. Only phones and iPads ask; elsewhere it's always fine.
pub async fn ensure_microphone() -> Result<(), String> {
    #[cfg(target_os = "ios")]
    return tauri::async_runtime::spawn_blocking(ios::ask_for_microphone)
        .await
        .unwrap_or_else(|_| Err("Couldn't check the microphone.".into()));
    #[cfg(target_os = "android")]
    return tauri::async_runtime::spawn_blocking(crate::phone::ask_for_microphone)
        .await
        .unwrap_or_else(|_| Err("Couldn't check the microphone.".into()));
    #[cfg(not(any(target_os = "ios", target_os = "android")))]
    Ok(())
}

#[cfg_attr(target_os = "ios", allow(dead_code))]
fn device_name(d: &cpal::Device) -> Option<String> {
    d.description().ok().map(|d| d.name().to_owned()).filter(|n| !n.is_empty())
}

/// The device with this id, if it's still there.
fn find(devices: Result<impl Iterator<Item = cpal::Device>, cpal::Error>, id: &str) -> Option<cpal::Device> {
    devices.ok()?.find(|d| d.id().ok().is_some_and(|i| i.to_string() == id))
}

fn start(
    choice: &Choice,
    mic: (tokio::sync::mpsc::Sender<Vec<f32>>, bool),
    speaker: Arc<Speaker>,
    gains: Arc<Gains>,
    rebuild: Sender<Control>,
) -> Result<(Stream, Stream), String> {
    // iPad and iPhone: the session decides the devices; the library just
    // uses the system's.
    #[cfg(target_os = "ios")]
    ios::prepare_session(choice.microphone.as_deref(), choice.speaker.as_deref())?;
    let host = cpal::default_host();
    let input = match &choice.microphone {
        Some(id) => find(host.input_devices(), id),
        None => None,
    }
    .or_else(|| host.default_input_device())
    .ok_or("No microphone was found.")?;
    let output = match &choice.speaker {
        Some(id) => find(host.output_devices(), id),
        None => None,
    }
    .or_else(|| host.default_output_device())
    .ok_or("No speakers or headphones were found.")?;
    let in_cfg = input.default_input_config().map_err(|_| "The microphone can't be used. Check selfchat may use it.")?;
    let out_cfg = output.default_output_config().map_err(|_| "The speakers can't be used.")?;

    let on_error = |what: &'static str, rebuild: Sender<Control>| {
        let mut glitches = 0u32;
        let mut logged = std::time::Instant::now();
        move |e: cpal::Error| {
            if passing(&e) {
                // Counted, and mentioned now and then rather than every time.
                glitches += 1;
                if logged.elapsed() >= GLITCH_LOG_EVERY {
                    tracing::debug!(glitches, "{what} skipped some audio");
                    glitches = 0;
                    logged = std::time::Instant::now();
                }
                return;
            }
            // Unplugged, or taken by something else: start again, on the
            // system's device if this one's gone.
            tracing::warn!(error = %e, "{what} error");
            let _ = rebuild.send(Control::Rebuild);
        }
    };
    let input_stream = match in_cfg.sample_format() {
        SampleFormat::F32 => input_stream::<f32>(&input, in_cfg.config(), mic, gains.clone(), on_error("microphone", rebuild.clone())),
        SampleFormat::I16 => input_stream::<i16>(&input, in_cfg.config(), mic, gains.clone(), on_error("microphone", rebuild.clone())),
        SampleFormat::U16 => input_stream::<u16>(&input, in_cfg.config(), mic, gains.clone(), on_error("microphone", rebuild.clone())),
        SampleFormat::I32 => input_stream::<i32>(&input, in_cfg.config(), mic, gains.clone(), on_error("microphone", rebuild.clone())),
        _ => Err("The microphone uses an audio format selfchat doesn't support.".into()),
    }?;
    let output_stream = match out_cfg.sample_format() {
        SampleFormat::F32 => output_stream::<f32>(&output, out_cfg.config(), speaker.clone(), gains.clone(), on_error("speaker", rebuild.clone())),
        SampleFormat::I16 => output_stream::<i16>(&output, out_cfg.config(), speaker.clone(), gains.clone(), on_error("speaker", rebuild.clone())),
        SampleFormat::U16 => output_stream::<u16>(&output, out_cfg.config(), speaker.clone(), gains.clone(), on_error("speaker", rebuild.clone())),
        SampleFormat::I32 => output_stream::<i32>(&output, out_cfg.config(), speaker.clone(), gains.clone(), on_error("speaker", rebuild)),
        _ => Err("The speakers use an audio format selfchat doesn't support.".into()),
    }?;
    input_stream.play().map_err(|_| "The microphone can't be used. Check selfchat may use it.")?;
    output_stream.play().map_err(|_| "The speakers can't be used.")?;
    Ok((input_stream, output_stream))
}

fn input_stream<T>(
    device: &cpal::Device,
    config: cpal::StreamConfig,
    mic: (tokio::sync::mpsc::Sender<Vec<f32>>, bool),
    gains: Arc<Gains>,
    on_error: impl FnMut(cpal::Error) + Send + 'static,
) -> Result<Stream, String>
where
    T: SizedSample,
    f32: FromSample<T>,
{
    let (mic, stereo) = mic;
    let mut chunker = if stereo {
        MicChunker::for_voice(config.sample_rate, config.channels)
    } else {
        MicChunker::new(config.sample_rate, config.channels)
    };
    let mut samples = Vec::new();
    device
        .build_input_stream(
            config,
            move |data: &[T], _: &cpal::InputCallbackInfo| {
                let gain = Gains::get(&gains.microphone);
                samples.clear();
                samples.extend(data.iter().map(|s| (s.to_sample::<f32>() * gain).clamp(-1.0, 1.0)));
                // Never wait in the audio callback: drop a frame instead.
                chunker.push(&samples, |frame| {
                    let _ = mic.try_send(frame);
                });
            },
            on_error,
            None,
        )
        .map_err(|_| "The microphone can't be used. Check selfchat may use it.".into())
}

fn output_stream<T>(
    device: &cpal::Device,
    config: cpal::StreamConfig,
    speaker: Arc<Speaker>,
    gains: Arc<Gains>,
    on_error: impl FnMut(cpal::Error) + Send + 'static,
) -> Result<Stream, String>
where
    T: SizedSample + FromSample<f32>,
{
    let mut feed = SpeakerFeed::new(config.sample_rate, config.channels);
    let mut samples = Vec::new();
    device
        .build_output_stream(
            config,
            move |data: &mut [T], _: &cpal::OutputCallbackInfo| {
                samples.resize(data.len(), 0.0);
                feed.fill(&speaker, &mut samples);
                let gain = Gains::get(&gains.speaker);
                for (d, s) in data.iter_mut().zip(&samples) {
                    *d = T::from_sample((*s * gain).clamp(-1.0, 1.0));
                }
            },
            on_error,
            None,
        )
        .map_err(|_| "The speakers can't be used.".into())
}

#[cfg(target_os = "ios")]
mod ios {
    use std::sync::mpsc;
    use std::time::Duration;

    use objc2_avf_audio::{
        AVAudioSession, AVAudioSessionCategoryOptions, AVAudioSessionCategoryPlayAndRecord, AVAudioSessionModeDefault,
        AVAudioSessionPortBuiltInSpeaker, AVAudioSessionPortOverride, AVAudioSessionRecordPermission,
    };

    use super::{CallDevice, CallDevices, Choice};

    const DENIED: &str = "selfchat can't use the microphone. Turn it on in Settings → selfchat → Microphone.";
    /// The speaker id meaning "always the device's own speakers".
    const BUILT_IN_SPEAKER: &str = "built-in-speaker";

    /// Asks for the microphone the first time (the system's prompt), and
    /// says so if it was turned off.
    // The newer permission API needs iOS 17; the app supports iOS 15.
    #[allow(deprecated)]
    pub fn ask_for_microphone() -> Result<(), String> {
        // SAFETY: plain calls on the shared audio session.
        // nosemgrep: rust.lang.security.unsafe-usage.unsafe-usage
        unsafe {
            let session = AVAudioSession::sharedInstance();
            let permission = session.recordPermission();
            if permission == AVAudioSessionRecordPermission::Granted {
                return Ok(());
            }
            if permission == AVAudioSessionRecordPermission::Denied {
                return Err(DENIED.into());
            }
            // Shows the system's prompt; the answer comes on another thread.
            let (tx, rx) = mpsc::channel();
            let answer = block2::RcBlock::new(move |granted: objc2::runtime::Bool| {
                let _ = tx.send(granted.as_bool());
            });
            session.requestRecordPermission(&answer);
            if rx.recv_timeout(Duration::from_secs(85)).unwrap_or(false) {
                Ok(())
            } else {
                Err(DENIED.into())
            }
        }
    }

    /// Sets the audio session up for a call (playing and recording, out of
    /// the speaker unless headphones are in), makes sure selfchat may use
    /// the microphone, and routes it to the microphone and speaker picked.
    pub fn prepare_session(microphone: Option<&str>, speaker: Option<&str>) -> Result<(), String> {
        // SAFETY: plain calls on the shared audio session; the strings are
        // the system's own constants.
        // nosemgrep: rust.lang.security.unsafe-usage.unsafe-usage
        unsafe {
            let session = AVAudioSession::sharedInstance();
            let category = AVAudioSessionCategoryPlayAndRecord.ok_or("This device can't record audio.")?;
            // The default mode, not "voice chat": that one is tuned for a
            // phone held to the ear and plays quietly out of an iPad's
            // speakers. selfchat cancels echo itself.
            let mode = AVAudioSessionModeDefault.ok_or("This device can't record audio.")?;
            let options = AVAudioSessionCategoryOptions::DefaultToSpeaker | AVAudioSessionCategoryOptions::AllowBluetoothHFP;
            session
                .setCategory_mode_options_error(category, mode, options)
                .map_err(|_| "Couldn't set up the call's audio.".to_string())?;

            ask_for_microphone()?;
            session.setActive_error(true).map_err(|_| "Couldn't start the call's audio.".to_string())?;

            // The microphone picked, if it's still there; otherwise the system's.
            let input = microphone.and_then(|id| {
                session.availableInputs().and_then(|ports| ports.iter().find(|p| p.UID().to_string() == id))
            });
            if let Err(e) = session.setPreferredInput_error(input.as_deref()) {
                tracing::warn!(error = ?e, "couldn't pick the microphone");
            }
            // Only the speakers can be forced; anything else is the system's
            // route (headphones or Bluetooth when they're connected).
            let force = if speaker == Some(BUILT_IN_SPEAKER) { AVAudioSessionPortOverride::Speaker } else { AVAudioSessionPortOverride::None };
            if let Err(e) = session.overrideOutputAudioPort_error(force) {
                tracing::warn!(error = ?e, "couldn't pick the speaker");
            }
        }
        Ok(())
    }

    /// The system's audio routes as microphones and speakers.
    pub fn devices(choice: &Choice) -> CallDevices {
        // SAFETY: reading the shared audio session.
        // nosemgrep: rust.lang.security.unsafe-usage.unsafe-usage
        unsafe {
            let session = AVAudioSession::sharedInstance();
            let microphones = session
                .availableInputs()
                .map(|ports| ports.iter().map(|p| CallDevice { id: p.UID().to_string(), name: p.portName().to_string() }).collect())
                .unwrap_or_default();
            let route = session.currentRoute();
            let builtin = AVAudioSessionPortBuiltInSpeaker;
            // The device's own speakers, then whatever else is connected
            // (headphones, Bluetooth), which the system picks by itself.
            let mut speakers = vec![CallDevice { id: BUILT_IN_SPEAKER.into(), name: "This device's speakers".into() }];
            speakers.extend(
                route
                    .outputs()
                    .iter()
                    .filter(|p| builtin.is_none_or(|b| &*p.portType() != b))
                    .map(|p| CallDevice { id: p.UID().to_string(), name: p.portName().to_string() }),
            );
            CallDevices {
                microphones,
                speakers,
                microphone: choice.microphone.clone(),
                speaker: choice.speaker.clone(),
                microphone_volume: choice.microphone_volume,
                speaker_volume: choice.speaker_volume,
                system_microphone: route.inputs().iter().next().map(|p| p.portName().to_string()),
                system_speaker: route.outputs().iter().next().map(|p| p.portName().to_string()),
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn choices_are_saved_and_read_back() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("call-devices.json");
        let audio = SystemAudio::new(path.clone());
        assert_eq!(audio.choice(), Choice::default(), "nothing picked yet: the system's");
        audio.choose(CallDeviceKind::Microphone, Some("mic-1".into())).unwrap();
        audio.choose(CallDeviceKind::Speaker, Some("spk-2".into())).unwrap();
        let again = SystemAudio::new(path.clone());
        assert_eq!(again.choice(), Choice { microphone: Some("mic-1".into()), speaker: Some("spk-2".into()), ..Choice::default() });
        again.choose(CallDeviceKind::Microphone, None).unwrap();
        assert_eq!(SystemAudio::new(path).choice().microphone, None, "back to the system's");
    }

    #[test]
    fn volumes_are_saved_capped_and_default_to_full() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("call-devices.json");
        let audio = SystemAudio::new(path.clone());
        assert_eq!((audio.choice().microphone_volume, audio.choice().speaker_volume), (100, 100));
        audio.set_volume(CallDeviceKind::Microphone, 150);
        audio.set_volume(CallDeviceKind::Speaker, 999);
        assert_eq!(Gains::get(&audio.gains.microphone), 1.5);
        let again = SystemAudio::new(path.clone());
        assert_eq!((again.choice().microphone_volume, again.choice().speaker_volume), (150, MAX_VOLUME));
        // A file saved before volumes existed keeps them at 100.
        std::fs::write(&path, br#"{"microphone":"mic-1"}"#).unwrap();
        let old = SystemAudio::new(path).choice();
        assert_eq!((old.microphone.as_deref(), old.microphone_volume, old.speaker_volume), (Some("mic-1"), 100, 100));
    }

    #[test]
    fn how_you_talk_and_peoples_volumes_are_saved() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("call-devices.json");
        let audio = SystemAudio::new(path.clone());
        assert_eq!(audio.voice(), VoiceSettings::default());
        let mut voice = VoiceSettings { automatic_sensitivity: false, sensitivity_db: -128, ..Default::default() };
        voice.processing.noise_suppression = false;
        audio.set_voice_settings(voice);
        audio.set_person_volume("bob".into(), 40);
        audio.set_person_volume("carol".into(), 999);
        let again = SystemAudio::new(path.clone());
        assert_eq!(again.voice(), VoiceSettings { sensitivity_db: -90, ..voice });
        assert_eq!(again.stream_volume_of("bob"), 1.0, "a person's volume leaves their stream alone");
        audio.set_person_volume(selfchat_core::audio::stream_key("bob"), 0);
        let streams = SystemAudio::new(path.clone());
        assert_eq!((streams.stream_volume_of("bob"), streams.volume_of("bob")), (0.0, 0.4), "a muted stream is remembered");
        audio.set_person_volume(selfchat_core::audio::stream_key("bob"), 100);
        assert_eq!((again.volume_of("bob"), again.volume_of("carol"), again.volume_of("dave")), (0.4, 2.0, 1.0));
        again.set_person_volume("bob".into(), 100);
        assert_eq!(SystemAudio::new(path).person_volumes().into_keys().collect::<Vec<_>>(), vec!["carol".to_string()]);
    }

    #[test]
    fn devices_plugged_in_restart_the_streams() {
        let seen = |picked, system: &str| Seen { picked, system: Some(system.into()) };
        // Following the system: its default changing moves the call.
        assert!(moved(false, &seen(false, "a"), &seen(false, "b")));
        assert!(!moved(false, &seen(false, "a"), &seen(false, "a")));
        assert!(!moved(false, &seen(false, "a"), &Seen::default()), "nothing to move to");
        // A picked device in use stays, whatever the system does.
        assert!(!moved(true, &seen(true, "a"), &seen(true, "b")));
        // Missing, it follows the system; back, it takes over again.
        assert!(moved(true, &seen(false, "a"), &seen(false, "b")));
        assert!(moved(true, &seen(false, "a"), &seen(true, "a")));
    }

    #[test]
    fn glitches_dont_restart_the_devices() {
        assert!(passing(&cpal::ErrorKind::Xrun.into()));
        assert!(passing(&cpal::ErrorKind::RealtimeDenied.into()));
        assert!(!passing(&cpal::ErrorKind::DeviceNotAvailable.into()));
        assert!(!passing(&cpal::ErrorKind::StreamInvalidated.into()));
    }

    #[test]
    fn a_damaged_file_means_the_systems_devices() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("call-devices.json");
        std::fs::write(&path, b"not json").unwrap();
        assert_eq!(SystemAudio::new(path).choice(), Choice::default());
    }

    /// Lists the real devices; nothing is recorded or played.
    #[test]
    #[ignore = "uses this computer's audio devices"]
    fn lists_this_computers_devices() {
        let dir = tempfile::tempdir().unwrap();
        let d = SystemAudio::new(dir.path().join("call-devices.json")).devices();
        println!("{d:#?}");
        assert!(!d.speakers.is_empty(), "a computer with speakers lists them");
        assert!(d.speakers.iter().all(|s| !s.id.is_empty() && !s.name.is_empty()));
    }

}
