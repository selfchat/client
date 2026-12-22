//! Voice calls over real iroh connections on localhost, with a fake
//! microphone (a tone) and fake speakers (a recording). No relays, DHT or
//! mDNS, and no real audio devices.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use iroh::address_lookup::MemoryLookup;
use selfchat_core::audio::{rms, AudioDevice, AudioPorts, Speaker, FRAME_10MS};
use selfchat_core::net::{DeviceCodeBoard, DeviceCodeListener, Net, NetConfig};
use selfchat_core::secrets::MemorySecrets;
use selfchat_core::{CallOutcome, CallState, CallSwitches, CallTrouble, Core, CoreEvent, InputMode, MessageStatus, VoiceSettings};

/// Calls run in real time, two devices each: run together, the tests slow
/// each other down and timing checks (like the voice never running dry)
/// fail for that reason alone. So they take turns.
static ONE_AT_A_TIME: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

/// A microphone that hums a tone that comes and goes, like speech, and
/// speakers that record what they play. Both run in real time.
#[derive(Clone, Default)]
struct FakeAudio {
    heard: Arc<Mutex<Vec<f32>>>,
    /// The speakers of the call that's open.
    speaker: Arc<Mutex<Option<Arc<Speaker>>>>,
    /// How this device talks.
    voice: Arc<Mutex<VoiceSettings>>,
    /// How loud it plays everyone; as they come while unset.
    volume: Arc<Mutex<Option<f32>>>,
    /// Whether it leaves out the sound of what people share.
    no_streams: Arc<AtomicBool>,
}

struct Stop(Arc<AtomicBool>);

impl Drop for Stop {
    fn drop(&mut self) {
        self.0.store(true, Ordering::Relaxed);
    }
}

impl AudioDevice for FakeAudio {
    fn open(&self) -> Result<AudioPorts, String> {
        let (tx, mic) = tokio::sync::mpsc::channel(64);
        let speaker = Arc::new(Speaker::default());
        *self.speaker.lock().unwrap() = Some(speaker.clone());
        let stop = Arc::new(AtomicBool::new(false));
        let (heard, out, done) = (self.heard.clone(), speaker.clone(), stop.clone());
        std::thread::spawn(move || {
            let mut n = 0usize;
            let start = std::time::Instant::now();
            for tick in 1u32.. {
                if done.load(Ordering::Relaxed) {
                    return;
                }
                let frame: Vec<f32> = (0..FRAME_10MS)
                    .map(|_| {
                        n += 1;
                        let t = n as f32 / 48_000.0;
                        // 150 ms on, 100 ms off, gliding between 300 and 500 Hz.
                        let on = (n / 7200) % 5 < 3;
                        let f = 400.0 + 100.0 * (t * 3.0).sin();
                        if on { 0.5 * (2.0 * std::f32::consts::PI * f * t).sin() } else { 0.0 }
                    })
                    .collect();
                let _ = tx.try_send(frame);
                let mut played = vec![0.0; FRAME_10MS];
                out.pull(&mut played);
                heard.lock().unwrap().extend(played);
                let next = start + Duration::from_millis(10 * tick as u64);
                std::thread::sleep(next.saturating_duration_since(std::time::Instant::now()));
            }
        });
        Ok(AudioPorts { mic, speaker, guard: Box::new(Stop(stop)) })
    }

    fn voice(&self) -> VoiceSettings {
        *self.voice.lock().unwrap()
    }

    fn volume_of(&self, _identity: &str) -> f32 {
        self.volume.lock().unwrap().unwrap_or(1.0)
    }

    fn stream_volume_of(&self, _identity: &str) -> f32 {
        if self.no_streams.load(Ordering::Relaxed) { 0.0 } else { 1.0 }
    }
}

impl FakeAudio {
    /// Times the speakers ran dry so far.
    fn starved(&self) -> u64 {
        self.speaker.lock().unwrap().as_ref().map_or(0, |s| s.starved())
    }

    /// Loudness of the last `ms` the speakers played.
    fn loudness(&self, ms: usize) -> f32 {
        let heard = self.heard.lock().unwrap();
        let n = (48 * ms).min(heard.len());
        rms(&heard[heard.len() - n..])
    }
}

struct Device {
    core: Arc<Core>,
    net: Option<Arc<Net>>,
    audio: FakeAudio,
    _dir: tempfile::TempDir,
}

fn cfg(lookup: &MemoryLookup, board: &DeviceCodeBoard) -> NetConfig {
    NetConfig {
        link_board: Some(board.clone()),
        ring_for: Duration::from_secs(3),
        silent_for: Duration::from_secs(4),
        reconnect_for: Duration::from_secs(6),
        ..NetConfig::local(lookup.clone())
    }
}

impl Device {
    fn blank() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let core = Arc::new(Core::open(dir.path(), Box::<MemorySecrets>::default()).unwrap());
        Self { core, net: None, audio: FakeAudio::default(), _dir: dir }
    }

    fn new(name: &str) -> Self {
        let d = Self::blank();
        d.core.create_account(name, "#c8f542").unwrap();
        d
    }

    async fn go_online(&mut self, lookup: &MemoryLookup, board: &DeviceCodeBoard) {
        let net = Net::start(self.core.clone(), cfg(lookup, board)).await.unwrap();
        net.set_audio_device(Arc::new(self.audio.clone()));
        lookup.set_endpoint_info(net.addr());
        self.net = Some(net);
    }

    fn net(&self) -> &Arc<Net> {
        self.net.as_ref().unwrap()
    }

    fn state(&self) -> Option<CallState> {
        self.net().current_call().map(|c| c.state)
    }

    /// Call records in a chat, oldest first: (summary, outcome, mine).
    fn calls(&self, chat: &str) -> Vec<(String, CallOutcome, bool)> {
        let mut ms = self.core.messages(chat, None, 100).unwrap_or_default();
        ms.sort_by_key(|m| m.sent_at);
        ms.into_iter().filter_map(|m| m.call.map(|c| (m.body, c.outcome, m.mine))).collect()
    }
}

async fn eventually(what: &str, mut f: impl FnMut() -> bool) {
    for _ in 0..300 {
        if f() {
            return;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    panic!("timed out waiting for: {what}");
}

fn logs() {
    let _ = tracing_subscriber::fmt()
        .with_env_filter(std::env::var("RUST_LOG").unwrap_or_else(|_| "warn".into()))
        .with_test_writer()
        .try_init();
}

/// Alice and Bob, friends with a working direct chat.
async fn friends(lookup: &MemoryLookup, board: &DeviceCodeBoard) -> (Device, Device, String) {
    let mut alice = Device::new("Alice");
    let mut bob = Device::new("Bob");
    alice.go_online(lookup, board).await;
    bob.go_online(lookup, board).await;
    let chat = alice.core.add_friend(&bob.core.friend_link().unwrap().full).unwrap().id;
    alice.core.send_message(&chat, "hi").unwrap();
    eventually("Bob gets Alice's message", || bob.core.messages(&chat, None, 10).unwrap_or_default().len() == 1).await;
    // A link adds a friend request; only friends can call.
    bob.core.approve_request(&alice.core.state().unwrap().profile.unwrap().identity_id).unwrap();
    bob.core.send_message(&chat, "hello").unwrap();
    eventually("Alice gets Bob's reply", || alice.core.messages(&chat, None, 10).unwrap_or_default().len() == 2).await;
    (alice, bob, chat)
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn call_answer_talk_and_hang_up() {
    let _one_at_a_time = ONE_AT_A_TIME.lock().await;
    logs();
    let (lookup, board) = (MemoryLookup::new(), DeviceCodeBoard::default());
    let (alice, bob, chat) = friends(&lookup, &board).await;
    let troubles = Arc::new(Mutex::new(Vec::new()));
    for device in [&alice, &bob] {
        let troubles = troubles.clone();
        device.core.set_event_sink(move |e| {
            if let CoreEvent::CallTrouble { trouble, .. } = e {
                troubles.lock().unwrap().push(trouble);
            }
        });
    }

    let call = alice.net().start_call(&chat).await.unwrap();
    assert!(call.outgoing);
    assert_eq!(call.friend_name, "Bob");
    assert_eq!(alice.state(), Some(CallState::Ringing));
    eventually("Bob's device rings", || bob.state() == Some(CallState::Ringing)).await;
    let ringing = bob.net().current_call().unwrap();
    assert!(!ringing.outgoing);
    assert_eq!((ringing.friend_name.as_str(), ringing.chat_id.as_str()), ("Alice", chat.as_str()));
    assert!(alice.net().start_call(&chat).await.is_err(), "one call at a time");

    bob.net().answer_call().await.unwrap();
    assert_eq!(bob.state(), Some(CallState::Active));
    eventually("Alice sees it answered", || alice.state() == Some(CallState::Active)).await;
    assert!(alice.net().current_call().unwrap().answered_at.is_some());
    eventually("the call shows direct", || {
        alice.net().current_call().and_then(|c| c.direct) == Some(true) && bob.net().current_call().and_then(|c| c.direct) == Some(true)
    })
    .await;

    // They hear each other.
    eventually("Bob hears Alice", || bob.audio.loudness(1000) > 0.05).await;
    eventually("Alice hears Bob", || alice.audio.loudness(1000) > 0.05).await;

    // The voice plays without gaps: once it flows, the speakers don't keep
    // running dry, however late the timers fire. Playback that adds a packet
    // per tick ran dry about 70 times in 2 s here (a robotic voice); a busy
    // test machine causes a few.
    let before = (alice.audio.starved(), bob.audio.starved());
    tokio::time::sleep(Duration::from_secs(2)).await;
    let gaps = (alice.audio.starved() - before.0, bob.audio.starved() - before.1);
    assert!(gaps.0 <= 20 && gaps.1 <= 20, "the speakers ran dry {gaps:?} times in 2 s");

    // Call details add up on both sides.
    eventually("Call details fill in", || {
        bob.net().call_stats().is_some_and(|s| s.audio_received > 50 && s.audio_sent > 50)
            && alice.net().call_stats().is_some_and(|s| s.audio_received > 50)
    })
    .await;
    let stats = bob.net().call_stats().unwrap();
    assert_eq!(stats.direct, Some(true));
    assert!(stats.remote.as_deref().is_some_and(|r| r.starts_with("127.0.0.1:")), "{:?}", stats.remote);
    assert!(stats.rtt_ms.is_some() && stats.mtu.is_some_and(|m| m >= 1200), "{stats:?}");
    assert!(stats.loss_percent < 5.0, "localhost loses nothing much: {stats:?}");
    assert!(stats.send_kbps > 10.0 && stats.receive_kbps > 10.0, "{stats:?}");
    // The bitrate follows the connection, so only its shape is fixed.
    assert!(stats.codec.starts_with("Opus ") && stats.codec.ends_with(" kbps, 48 kHz mono, 20 ms"), "{}", stats.codec);
    assert!(stats.bitrate_kbps >= 16 && stats.bitrate_kbps <= 128, "{stats:?}");
    assert!(stats.microphone_db.is_some_and(|db| db > -60.0), "Bob's microphone hums: {stats:?}");
    assert!(stats.speaker_db.is_some_and(|db| db > -60.0), "and he hears Alice: {stats:?}");

    // Alice turns off her microphone: Bob hears silence.
    alice.net().set_microphone(false);
    assert!(!alice.net().current_call().unwrap().microphone);
    eventually("Bob hears nothing from Alice", || bob.audio.loudness(500) < 0.002).await;
    eventually("Alice's details show her microphone off", || {
        alice.net().call_stats().is_some_and(|s| s.microphone_db.is_none())
    })
    .await;
    alice.net().set_microphone(true);
    eventually("Bob hears Alice again", || bob.audio.loudness(1000) > 0.05).await;

    tokio::time::sleep(Duration::from_millis(1200)).await;
    alice.net().hang_up();
    eventually("the call ends for both", || alice.state().is_none() && bob.state().is_none()).await;
    assert_eq!(*troubles.lock().unwrap(), [], "hanging up isn't a dropped call");

    eventually("both chats show the call", || alice.calls(&chat).len() == 1 && bob.calls(&chat).len() == 1).await;
    let (body, outcome, mine) = alice.calls(&chat).remove(0);
    assert_eq!((outcome, mine), (CallOutcome::Answered, true));
    assert!(body.starts_with("Call, 0:"), "{body}");
    assert_eq!(bob.calls(&chat)[0].1, CallOutcome::Answered);
    assert!(!bob.calls(&chat)[0].2);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn video_goes_to_the_other_side_with_who_sent_it() {
    use selfchat_proto::call::{VideoFrame, VideoTrack};
    let _one_at_a_time = ONE_AT_A_TIME.lock().await;
    logs();
    let (lookup, board) = (MemoryLookup::new(), DeviceCodeBoard::default());
    let (alice, bob, chat) = friends(&lookup, &board).await;
    let got: Arc<Mutex<Vec<Vec<u8>>>> = Arc::default();
    let sink = got.clone();
    bob.net().set_video_sink(Some(Arc::new(move |m| sink.lock().unwrap().push(m))));
    // Bob's window found it can decode AV1 and H.264.
    bob.net().set_video_decodes(vec![selfchat_proto::call::VideoCodec::Av1, selfchat_proto::call::VideoCodec::H264]);

    alice.net().start_call(&chat).await.unwrap();
    eventually("Bob's device rings", || bob.state() == Some(CallState::Ringing)).await;
    bob.net().answer_call().await.unwrap();
    eventually("Alice sees it answered", || alice.state() == Some(CallState::Active)).await;

    let frame = |keyframe: bool, seq: u32| {
        VideoFrame { track: VideoTrack::Camera, keyframe, seq, timestamp_us: u64::from(seq) * 33_000, width: 640, height: 360, codec: "vp8".into() }
            .encode(&[seq as u8; 2000])
            .unwrap()
    };
    // Nothing goes while the camera is off, or isn't a frame.
    assert!(!alice.net().send_video(frame(true, 0)).unwrap().keyframe);
    assert!(alice.net().send_video(vec![1, 2, 3]).is_err());

    alice.net().set_video_track(VideoTrack::Camera, true);
    assert!(alice.net().current_call().unwrap().camera);
    let me = alice.core.state().unwrap().profile.unwrap().identity_id;
    eventually("Alice learns what Bob can decode", || {
        alice.net().current_call().is_some_and(|c| c.people.iter().any(|p| p.video_codecs == ["h264", "av1"]))
    })
    .await;
    eventually("Bob sees Alice's camera is on", || {
        bob.net().current_call().is_some_and(|c| c.people.iter().any(|p| p.identity == me && p.camera))
    })
    .await;
    // Bob's app said it can show video, so Alice's frames go. As the window
    // does, she makes a keyframe whenever she's asked for one: the first
    // frame to anyone has to be one.
    assert!(alice.net().send_video(frame(false, 1)).unwrap().keyframe || got.lock().unwrap().is_empty());
    let (mut seq, mut key) = (2, true);
    eventually("Bob gets Alice's frames", || {
        key = alice.net().send_video(frame(key, seq)).unwrap().keyframe;
        seq += 1;
        got.lock().unwrap().len() >= 3
    })
    .await;
    let first_message = got.lock().unwrap()[0].clone();
    let first = VideoFrame::decode(&first_message[1 + first_message[0] as usize..]).unwrap().0;
    assert!(first.keyframe, "a keyframe first");
    let first = got.lock().unwrap()[0].clone();
    let id_len = first[0] as usize;
    assert_eq!(std::str::from_utf8(&first[1..1 + id_len]).unwrap(), me, "with who sent it");
    let (f, data) = VideoFrame::decode(&first[1 + id_len..]).unwrap();
    assert_eq!((f.track, f.width, f.height, f.codec.as_str(), data.len()), (VideoTrack::Camera, 640, 360, "vp8", 2000));

    // Bob can't decode it any more and asks for a keyframe: Alice's window
    // is told to make one within about a second, though nothing was skipped.
    let keyframes = || {
        let got = got.lock().unwrap();
        got.iter().filter(|m| VideoFrame::decode(&m[1 + m[0] as usize..]).unwrap().0.keyframe).count()
    };
    key = false;
    let before = keyframes();
    let asked = std::time::Instant::now();
    bob.net().ask_for_keyframe(&me, VideoTrack::Camera);
    eventually("Bob gets a new keyframe", || {
        key = alice.net().send_video(frame(key, seq)).unwrap().keyframe;
        seq += 1;
        keyframes() > before
    })
    .await;
    assert!(asked.elapsed() < Duration::from_secs(3), "took {:?}", asked.elapsed());

    // Off again: Bob sees her picture again, and nothing more is sent.
    alice.net().set_video_track(VideoTrack::Camera, false);
    eventually("Bob sees Alice's camera is off", || {
        bob.net().current_call().is_some_and(|c| c.people.iter().any(|p| p.identity == me && !p.camera))
    })
    .await;
    assert!(!alice.net().send_video(frame(true, 999)).unwrap().keyframe);
    alice.net().hang_up();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn muted_stays_muted_after_you_leave() {
    logs();
    let (lookup, board) = (MemoryLookup::new(), DeviceCodeBoard::default());
    let (alice, bob, chat) = friends(&lookup, &board).await;

    alice.net().start_call(&chat).await.unwrap();
    eventually("Bob's phone rings", || bob.state() == Some(CallState::Ringing)).await;
    bob.net().answer_call().await.unwrap();
    eventually("Alice sees it answered", || alice.state() == Some(CallState::Active)).await;
    alice.net().set_microphone(false);
    alice.net().hang_up();
    eventually("the call ends for both", || alice.state().is_none() && bob.state().is_none()).await;

    // The next call starts muted, both ways round, and Bob hears nothing.
    bob.net().start_call(&chat).await.unwrap();
    eventually("Alice's phone rings", || alice.state() == Some(CallState::Ringing)).await;
    assert!(!alice.net().current_call().unwrap().microphone, "ringing shows the microphone still off");
    alice.net().answer_call().await.unwrap();
    eventually("Bob sees it answered", || bob.state() == Some(CallState::Active)).await;
    assert!(!alice.net().current_call().unwrap().microphone);
    eventually("Alice hears Bob", || alice.audio.loudness(1000) > 0.05).await;
    assert!(bob.audio.loudness(1000) < 0.002, "Bob hears nothing from Alice");

    // Unmuting is remembered too.
    alice.net().set_microphone(true);
    eventually("Bob hears Alice", || bob.audio.loudness(1000) > 0.05).await;
    alice.net().hang_up();
    eventually("the call ends for both", || alice.state().is_none() && bob.state().is_none()).await;
    alice.net().start_call(&chat).await.unwrap();
    assert!(alice.net().current_call().unwrap().microphone);
    alice.net().hang_up();
    eventually("the call ends", || alice.state().is_none() && bob.state().is_none()).await;

    // Between calls: muting and turning off sound wait for the next call.
    alice.net().set_deafened(true);
    assert_eq!(alice.net().call_switches(), CallSwitches { microphone: false, deafened: true });
    alice.net().set_deafened(false);
    assert_eq!(alice.net().call_switches(), CallSwitches { microphone: true, deafened: false }, "sound back puts the microphone back");
    alice.net().set_microphone(false);
    alice.net().start_call(&chat).await.unwrap();
    assert!(!alice.net().current_call().unwrap().microphone, "muted before the call starts muted");
    alice.net().hang_up();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn every_device_rings_and_the_first_to_answer_takes_it() {
    let _one_at_a_time = ONE_AT_A_TIME.lock().await;
    logs();
    let (lookup, board) = (MemoryLookup::new(), DeviceCodeBoard::default());
    let (alice, bob, chat) = friends(&lookup, &board).await;

    // Bob adds his laptop.
    let mut laptop = Device::blank();
    let listener = DeviceCodeListener::start(laptop.core.clone(), cfg(&lookup, &board)).await.unwrap();
    lookup.set_endpoint_info(listener.addr());
    bob.net().add_device(&listener.code).await.unwrap();
    listener.finished().await;
    listener.stop().await;
    laptop.go_online(&lookup, &board).await;
    eventually("the laptop joins the chat", || laptop.core.chats().unwrap().iter().any(|c| c.id == chat && c.ready)).await;
    // Alice's side learns about the laptop when it's in the chat.
    alice.core.send_message(&chat, "both of you?").unwrap();
    eventually("the laptop gets Alice's message", || {
        laptop.core.messages(&chat, None, 10).unwrap_or_default().iter().any(|m| m.body == "both of you?")
    })
    .await;

    alice.net().start_call(&chat).await.unwrap();
    eventually("both of Bob's devices ring", || bob.state() == Some(CallState::Ringing) && laptop.state() == Some(CallState::Ringing)).await;

    laptop.net().answer_call().await.unwrap();
    eventually("Alice is talking to the laptop", || alice.state() == Some(CallState::Active)).await;
    eventually("Bob's other device stops ringing", || bob.state().is_none()).await;
    assert!(bob.net().answer_call().await.is_err(), "nothing left to answer");
    eventually("Alice hears the laptop", || alice.audio.loudness(1000) > 0.05).await;

    // The laptop hangs up this time; the record still comes from Alice.
    laptop.net().hang_up();
    eventually("the call ends", || alice.state().is_none() && laptop.state().is_none()).await;
    eventually("all three show the call", || {
        [&alice, &bob, &laptop].iter().all(|d| d.calls(&chat).iter().any(|c| c.1 == CallOutcome::Answered))
    })
    .await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn missed_declined_and_cancelled_calls() {
    let _one_at_a_time = ONE_AT_A_TIME.lock().await;
    logs();
    let (lookup, board) = (MemoryLookup::new(), DeviceCodeBoard::default());
    let (alice, bob, chat) = friends(&lookup, &board).await;
    let notes = Arc::new(Mutex::new(Vec::new()));
    {
        let notes = notes.clone();
        bob.core.set_event_sink(move |e| {
            if let selfchat_core::CoreEvent::Incoming { body, .. } = e {
                notes.lock().unwrap().push(body);
            }
        });
    }

    // Nobody answers: it rings out (3 s in tests) and both see a missed call.
    alice.net().start_call(&chat).await.unwrap();
    eventually("Bob's device rings", || bob.state() == Some(CallState::Ringing)).await;
    eventually("it rings out for Alice", || alice.state().is_none()).await;
    eventually("Bob's stops ringing", || bob.state().is_none()).await;
    eventually("both see it", || alice.calls(&chat).len() == 1 && bob.calls(&chat).len() == 1).await;
    assert_eq!(alice.calls(&chat)[0].0, "Call, no answer");
    assert_eq!(bob.calls(&chat)[0].0, "Missed call");
    eventually("Bob is told he missed it", || notes.lock().unwrap().iter().any(|b| b == "Missed call")).await;

    // Bob declines: Alice hears a declined call.
    let troubles = Arc::new(Mutex::new(Vec::new()));
    {
        let troubles = troubles.clone();
        alice.core.set_event_sink(move |e| {
            if let CoreEvent::CallTrouble { trouble, .. } = e {
                troubles.lock().unwrap().push(trouble);
            }
        });
    }
    alice.net().start_call(&chat).await.unwrap();
    eventually("Bob's device rings", || bob.state() == Some(CallState::Ringing)).await;
    bob.net().decline_call();
    assert!(bob.state().is_none());
    eventually("Alice hears it was declined", || alice.state().is_none()).await;
    eventually("both see it", || alice.calls(&chat).len() == 2 && bob.calls(&chat).len() == 2).await;
    assert_eq!(alice.calls(&chat)[1].0, "Call declined");
    assert_eq!(bob.calls(&chat)[1].0, "Declined call");
    assert_eq!(*troubles.lock().unwrap(), vec![CallTrouble::Declined]);

    // Alice hangs up while it rings: a missed call for Bob.
    alice.net().start_call(&chat).await.unwrap();
    eventually("Bob's device rings", || bob.state() == Some(CallState::Ringing)).await;
    alice.net().hang_up();
    assert!(alice.state().is_none());
    eventually("Bob's stops ringing", || bob.state().is_none()).await;
    eventually("both see it", || alice.calls(&chat).len() == 3 && bob.calls(&chat).len() == 3).await;
    assert_eq!(bob.calls(&chat)[2].1, CallOutcome::Missed);

    // Bob is busy on another call: Carol's call can't ring him.
    let mut carol = Device::new("Carol");
    carol.go_online(&lookup, &board).await;
    let carol_chat = carol.core.add_friend(&bob.core.friend_link().unwrap().full).unwrap().id;
    carol.core.send_message(&carol_chat, "hey Bob").unwrap();
    eventually("Bob gets Carol's message", || bob.core.messages(&carol_chat, None, 10).unwrap_or_default().len() == 1).await;
    // Carol has to be Bob's friend for her call to ring him at all.
    bob.core.approve_request(&carol.core.state().unwrap().profile.unwrap().identity_id).unwrap();
    bob.core.send_message(&carol_chat, "hello Carol").unwrap();
    eventually("Carol gets Bob's reply", || carol.core.messages(&carol_chat, None, 10).unwrap_or_default().len() == 2).await;
    alice.net().start_call(&chat).await.unwrap();
    eventually("Bob's device rings", || bob.state() == Some(CallState::Ringing)).await;
    let busy_tones = Arc::new(Mutex::new(Vec::new()));
    {
        let busy_tones = busy_tones.clone();
        carol.core.set_event_sink(move |e| {
            if let CoreEvent::CallTrouble { trouble, .. } = e {
                busy_tones.lock().unwrap().push(trouble);
            }
        });
    }
    let busy = carol.net().start_call(&carol_chat).await.unwrap_err().to_string();
    assert_eq!(*busy_tones.lock().unwrap(), vec![CallTrouble::Busy]);
    assert!(busy.contains("Bob can't take a call"), "{busy}");
    assert!(carol.net().current_call().is_none());
    assert_eq!(bob.net().current_call().unwrap().friend_name, "Alice", "Alice's call keeps ringing");
    alice.net().hang_up();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn calling_someone_offline_leaves_a_missed_call() {
    let _one_at_a_time = ONE_AT_A_TIME.lock().await;
    logs();
    let (lookup, board) = (MemoryLookup::new(), DeviceCodeBoard::default());
    let (alice, mut bob, chat) = friends(&lookup, &board).await;
    bob.net.take().unwrap().shutdown().await;

    let err = alice.net().start_call(&chat).await.unwrap_err().to_string();
    assert!(err.contains("Bob can't take a call"), "{err}");
    assert!(alice.state().is_none());
    assert_eq!(alice.calls(&chat)[0].1, CallOutcome::Missed);

    bob.go_online(&lookup, &board).await;
    eventually("Bob sees the missed call when he's back", || bob.calls(&chat).first().map(|c| c.0.as_str()) == Some("Missed call")).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_closed_phone_with_a_mailbox_server_rings_when_it_wakes() {
    use selfchat_mailbox::iroh_api::{id_string, IrohConfig, NodeEndpoint};
    use selfchat_mailbox::{Node, NodeConfig};
    use selfchat_proto::pairing::PairingLink;
    let _one_at_a_time = ONE_AT_A_TIME.lock().await;
    logs();
    let (lookup, board) = (MemoryLookup::new(), DeviceCodeBoard::default());
    let (mut alice, mut bob, chat) = friends(&lookup, &board).await;

    // Bob's mailbox server, paired, and known to Alice.
    let node_dir = tempfile::tempdir().unwrap();
    let node = Node::open(NodeConfig::new(node_dir.path())).await.unwrap();
    let endpoint = NodeEndpoint::start(node.clone(), IrohConfig { relays: false, own_relay: None, dht: false, mdns: false, localhost_only: true })
        .await
        .unwrap();
    lookup.set_endpoint_info(endpoint.addr());
    let node_id = id_string(&endpoint.id());
    let link = PairingLink { v: 1, code: node.new_pairing_code().await.unwrap(), node: Some(node_id.clone()), relay: None, url: None };
    bob.net().pair_mailbox_server(&link.encode()).await.unwrap();
    let bob_id = bob.core.state().unwrap().profile.unwrap().identity_id;
    alice.core.set_contact_nodes(&bob_id, std::slice::from_ref(&node_id)).unwrap();

    // Alice's calls ring long enough for a phone to wake.
    alice.net.take().unwrap().shutdown().await;
    let net = Net::start(alice.core.clone(), NetConfig { ring_for: Duration::from_secs(20), ..cfg(&lookup, &board) }).await.unwrap();
    net.set_audio_device(Arc::new(alice.audio.clone()));
    lookup.set_endpoint_info(net.addr());
    alice.net = Some(net);

    // Bob's phone is closed: the call doesn't give up, it keeps ringing.
    bob.net.take().unwrap().shutdown().await;
    alice.net().start_call(&chat).await.expect("rings while Bob's phone wakes");
    assert_eq!(alice.state(), Some(CallState::Ringing));
    tokio::time::sleep(Duration::from_secs(2)).await;
    assert_eq!(alice.state(), Some(CallState::Ringing), "still ringing while nothing answers");

    // His phone wakes, and the call rings there.
    bob.go_online(&lookup, &board).await;
    eventually("Bob's phone rings", || bob.state() == Some(CallState::Ringing)).await;
    bob.net().answer_call().await.unwrap();
    eventually("they're talking", || alice.state() == Some(CallState::Active) && bob.state() == Some(CallState::Active)).await;
    alice.net().hang_up();
    endpoint.shutdown().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn only_friends_ring() {
    let _one_at_a_time = ONE_AT_A_TIME.lock().await;
    logs();
    let (lookup, board) = (MemoryLookup::new(), DeviceCodeBoard::default());
    let (alice, bob, chat) = friends(&lookup, &board).await;

    // Bob blocks Alice: her call can't ring him, and he can't call her.
    bob.core.block(&alice.core.state().unwrap().profile.unwrap().identity_id).unwrap();
    assert!(alice.net().start_call(&chat).await.is_err());
    assert!(bob.state().is_none());
    assert!(bob.net().start_call(&chat).await.is_err());
}

/// Not about calls, but it needs this file's second-device setup: a message
/// is delivered once the friend has it, even while one of their devices is
/// off. That device catches up later without holding the message at
/// "waiting" (and "Waiting for Bob to come online") meanwhile.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn delivered_while_another_device_is_off() {
    let _one_at_a_time = ONE_AT_A_TIME.lock().await;
    logs();
    let (lookup, board) = (MemoryLookup::new(), DeviceCodeBoard::default());
    let (alice, bob, chat) = friends(&lookup, &board).await;

    // Bob adds his laptop, which then goes off.
    let mut laptop = Device::blank();
    let listener = DeviceCodeListener::start(laptop.core.clone(), cfg(&lookup, &board)).await.unwrap();
    lookup.set_endpoint_info(listener.addr());
    bob.net().add_device(&listener.code).await.unwrap();
    listener.finished().await;
    listener.stop().await;
    laptop.go_online(&lookup, &board).await;
    eventually("the laptop joins the chat", || laptop.core.chats().unwrap().iter().any(|c| c.id == chat && c.ready)).await;
    alice.core.send_message(&chat, "both of you?").unwrap();
    eventually("the laptop gets it", || laptop.core.messages(&chat, None, 10).unwrap_or_default().iter().any(|m| m.body == "both of you?")).await;
    laptop.net.take().unwrap().shutdown().await;

    let sent = alice.core.send_message(&chat, "just you now").unwrap();
    eventually("Bob gets it", || bob.core.messages(&chat, None, 10).unwrap_or_default().iter().any(|m| m.body == "just you now")).await;
    eventually("Alice sees it delivered, not waiting for the laptop", || {
        alice.core.messages(&chat, None, 10).unwrap_or_default().iter().any(|m| m.id == sent.id && m.status == MessageStatus::Delivered)
    })
    .await;
}

/// Alice calls Bob and they're talking.
async fn talking(alice: &Device, bob: &Device, chat: &str) {
    alice.net().start_call(chat).await.unwrap();
    eventually("Bob's device rings", || bob.state() == Some(CallState::Ringing)).await;
    bob.net().answer_call().await.unwrap();
    eventually("they're talking", || alice.state() == Some(CallState::Active)).await;
    eventually("they hear each other", || alice.audio.loudness(1000) > 0.05 && bob.audio.loudness(1000) > 0.05).await;
}

fn troubles_of(device: &Device) -> Arc<Mutex<Vec<CallTrouble>>> {
    let troubles = Arc::new(Mutex::new(Vec::new()));
    let seen = troubles.clone();
    device.core.set_event_sink(move |e| {
        if let CoreEvent::CallTrouble { trouble, .. } = e {
            seen.lock().unwrap().push(trouble);
        }
    });
    troubles
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_dropped_call_reconnects() {
    let _one_at_a_time = ONE_AT_A_TIME.lock().await;
    logs();
    let (lookup, board) = (MemoryLookup::new(), DeviceCodeBoard::default());
    let (alice, bob, chat) = friends(&lookup, &board).await;
    talking(&alice, &bob, &chat).await;
    let (a, b) = (troubles_of(&alice), troubles_of(&bob));
    let call = alice.net().current_call().unwrap().id;

    // Either side losing the connection, it comes back by itself.
    for dropper in [&alice, &bob] {
        // Whether it showed as reconnecting, watched as it happens: on
        // localhost it's back within a moment.
        let seen = Arc::new(AtomicBool::new(false));
        let watch = {
            let (seen, net) = (seen.clone(), alice.net().clone());
            tokio::spawn(async move {
                for _ in 0..2000 {
                    if net.current_call().is_some_and(|c| c.reconnecting) {
                        seen.store(true, Ordering::Relaxed);
                    }
                    tokio::time::sleep(Duration::from_millis(2)).await;
                }
            })
        };
        dropper.net().drop_call_connections();
        eventually("it showed as reconnecting", || seen.load(Ordering::Relaxed)).await;
        eventually("it's back", || {
            [&alice, &bob].iter().all(|d| {
                d.net().current_call().is_some_and(|c| !c.reconnecting && c.people.iter().all(|p| !p.reconnecting) && c.people.len() == 1)
            })
        })
        .await;
        watch.abort();
        tokio::time::sleep(Duration::from_millis(1200)).await;
        eventually("they hear each other again", || alice.audio.loudness(1000) > 0.05 && bob.audio.loudness(1000) > 0.05).await;
        assert_eq!(alice.net().current_call().unwrap().id, call, "it's the same call");
    }
    assert!(a.lock().unwrap().is_empty() && b.lock().unwrap().is_empty(), "nothing was dropped for good");

    alice.net().hang_up();
    eventually("the call ends for both", || alice.state().is_none() && bob.state().is_none()).await;
    eventually("both chats show one call", || alice.calls(&chat).len() == 1 && bob.calls(&chat).len() == 1).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_call_that_cant_reconnect_ends_as_dropped() {
    let _one_at_a_time = ONE_AT_A_TIME.lock().await;
    logs();
    let (lookup, board) = (MemoryLookup::new(), DeviceCodeBoard::default());
    let (alice, mut bob, chat) = friends(&lookup, &board).await;
    talking(&alice, &bob, &chat).await;
    let troubles = troubles_of(&alice);

    // Bob's connection drops and his device goes away for good.
    let gone = bob.net.take().unwrap();
    gone.drop_call_connections();
    gone.shutdown().await;
    eventually("Alice's call is reconnecting", || alice.net().current_call().is_some_and(|c| c.reconnecting)).await;
    let info = alice.net().current_call().unwrap();
    assert_eq!(info.state, CallState::Active, "still on the call while it tries");
    assert!(info.people.iter().all(|p| p.reconnecting) && info.quality.is_none(), "{info:?}");
    assert!(troubles.lock().unwrap().is_empty(), "quiet while it tries");

    eventually("it gives up", || alice.state().is_none()).await;
    assert_eq!(*troubles.lock().unwrap(), vec![CallTrouble::Dropped]);
    eventually("the chat shows the call", || alice.calls(&chat).len() == 1).await;
    assert_eq!(alice.calls(&chat)[0].1, CallOutcome::Answered);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn hanging_up_while_reconnecting_ends_the_call_at_once() {
    let _one_at_a_time = ONE_AT_A_TIME.lock().await;
    logs();
    let (lookup, board) = (MemoryLookup::new(), DeviceCodeBoard::default());
    let (alice, mut bob, chat) = friends(&lookup, &board).await;
    talking(&alice, &bob, &chat).await;
    let troubles = troubles_of(&alice);
    let gone = bob.net.take().unwrap();
    gone.drop_call_connections();
    gone.shutdown().await;
    eventually("Alice's call is reconnecting", || alice.net().current_call().is_some_and(|c| c.reconnecting)).await;
    alice.net().hang_up();
    eventually("it ends", || alice.state().is_none()).await;
    assert_eq!(*troubles.lock().unwrap(), [], "hanging up isn't a dropped call");
}

/// Hanging up closes the connection, and that can get lost on the way: the
/// other side then sees it break. It must still end at once, and not as
/// dropped, whichever of the two hangs up (only one of them dials again).
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_hang_up_that_gets_lost_isnt_a_dropped_call() {
    let _one_at_a_time = ONE_AT_A_TIME.lock().await;
    logs();
    let (lookup, board) = (MemoryLookup::new(), DeviceCodeBoard::default());
    let (alice, bob, chat) = friends(&lookup, &board).await;
    for (leaves, stays) in [(&alice, &bob), (&bob, &alice)] {
        talking(&alice, &bob, &chat).await;
        let troubles = troubles_of(stays);
        stays.net().drop_call_connections();
        leaves.net().hang_up();
        let started = std::time::Instant::now();
        eventually("it ends for both", || alice.state().is_none() && bob.state().is_none()).await;
        assert_eq!(*troubles.lock().unwrap(), [], "they hung up");
        assert!(started.elapsed() < Duration::from_secs(5), "without waiting for them to come back: {:?}", started.elapsed());
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn the_sound_of_what_you_share_comes_through() {
    use selfchat_proto::call::VideoTrack;
    let _one_at_a_time = ONE_AT_A_TIME.lock().await;
    logs();
    let (lookup, board) = (MemoryLookup::new(), DeviceCodeBoard::default());
    let (alice, bob, chat) = friends(&lookup, &board).await;
    talking(&alice, &bob, &chat).await;
    assert!(alice.net().current_call().is_some_and(|c| c.cameras && c.sounds));
    assert!(alice.net().game_audio(&chat).is_err(), "nothing shared yet");

    // Alice's microphone is off, and Bob still hears what she shares.
    alice.net().set_microphone(false);
    alice.net().set_video_track(VideoTrack::Screen, true);
    let me = alice.core.state().unwrap().profile.unwrap().identity_id;
    eventually("Bob sees Alice's screen", || {
        bob.net().current_call().is_some_and(|c| c.people.iter().any(|p| p.identity == me && p.screen && p.muted))
    })
    .await;
    tokio::time::sleep(Duration::from_millis(600)).await;
    assert!(bob.audio.loudness(400) < 0.001, "nothing yet");
    let mut sound = alice.net().game_audio(&chat).unwrap();
    let tone: Vec<f32> = (0..960).flat_map(|i| [0.25 * (i as f32 * std::f32::consts::TAU / 48.0).sin(); 2]).collect();
    let mut play = async |times: usize| {
        let mut tick = tokio::time::interval(Duration::from_millis(20));
        for _ in 0..times {
            tick.tick().await;
            assert!(sound(&tone));
        }
    };
    play(50).await;
    assert!(bob.audio.loudness(400) > 0.05, "the sound of her screen: {}", bob.audio.loudness(400));
    assert!(!bob.net().call_levels().is_some_and(|l| l.talking.contains(&me)), "it isn't her voice");

    // Bob mutes her stream, then turns off all sound.
    bob.audio.no_streams.store(true, Ordering::Relaxed);
    play(40).await;
    assert!(bob.audio.loudness(300) < 0.001, "a muted stream");
    bob.audio.no_streams.store(false, Ordering::Relaxed);
    bob.net().set_deafened(true);
    play(40).await;
    assert!(bob.audio.loudness(300) < 0.001, "deafened");
    bob.net().set_deafened(false);

    // It ends with the screen.
    alice.net().set_video_track(VideoTrack::Screen, false);
    assert!(!sound(&tone));
    alice.net().hang_up();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn push_to_talk_and_volume() {
    let _one_at_a_time = ONE_AT_A_TIME.lock().await;
    logs();
    let (lookup, board) = (MemoryLookup::new(), DeviceCodeBoard::default());
    let (alice, bob, chat) = friends(&lookup, &board).await;
    talking(&alice, &bob, &chat).await;

    // Push to talk: Bob hears nothing until Alice holds the key.
    alice.audio.voice.lock().unwrap().input_mode = InputMode::PushToTalk;
    eventually("Bob hears nothing from Alice", || bob.audio.loudness(500) < 0.002).await;
    assert!(!alice.net().call_levels().unwrap().me);
    alice.net().set_talking(true);
    eventually("Bob hears Alice while she holds the key", || bob.audio.loudness(1000) > 0.05).await;
    eventually("Alice's own ring shows it", || alice.net().call_levels().unwrap().me).await;
    alice.net().set_talking(false);
    eventually("and nothing once she lets go", || bob.audio.loudness(500) < 0.002).await;
    // Muted wins over the key.
    alice.net().set_microphone(false);
    alice.net().set_talking(true);
    tokio::time::sleep(Duration::from_millis(1000)).await;
    assert!(bob.audio.loudness(500) < 0.002);
    alice.net().set_talking(false);
    alice.net().set_microphone(true);

    // A sensitivity louder than her voice keeps it in.
    {
        let mut voice = alice.audio.voice.lock().unwrap();
        *voice = VoiceSettings { automatic_sensitivity: false, sensitivity_db: 0, ..Default::default() };
    }
    eventually("nothing gets over the sensitivity", || bob.audio.loudness(500) < 0.002).await;
    *alice.audio.voice.lock().unwrap() = VoiceSettings::default();
    eventually("Bob hears Alice again", || bob.audio.loudness(1000) > 0.05).await;

    // Bob turns Alice down to nothing, and back.
    *bob.audio.volume.lock().unwrap() = Some(0.0);
    eventually("Bob hears nothing", || bob.audio.loudness(500) < 0.002).await;
    // Her ring still shows while she's talking.
    eventually("Bob still sees Alice talking", || bob.net().call_levels().unwrap().them).await;
    *bob.audio.volume.lock().unwrap() = None;
    eventually("and hears her again", || bob.audio.loudness(1000) > 0.05).await;

    let path = alice.net().call_stats().unwrap();
    assert_eq!(path.ip_version, Some(selfchat_core::IpVersion::V4), "{path:?}");
    assert_eq!(path.remote_network, Some(selfchat_core::NetworkKind::ThisDevice), "{path:?}");
    assert_eq!(path.relay, None);
    alice.net().hang_up();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn the_microphone_test_shows_a_level_and_plays_you_back() {
    let _one_at_a_time = ONE_AT_A_TIME.lock().await;
    logs();
    let (lookup, board) = (MemoryLookup::new(), DeviceCodeBoard::default());
    let mut alice = Device::new("Alice");
    alice.go_online(&lookup, &board).await;
    assert!(alice.net().mic_test_levels().is_none(), "nothing running");

    alice.net().start_mic_test(false).unwrap();
    eventually("the level moves", || alice.net().mic_test_levels().is_some_and(|l| l.microphone_db > -40.0 && l.sending)).await;
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert!(alice.audio.loudness(500) < 0.002, "not played back unless asked");
    alice.net().set_mic_test_hear(true);
    eventually("Alice hears herself", || {
        alice.net().mic_test_levels();
        alice.audio.loudness(1000) > 0.05
    })
    .await;
    alice.net().stop_mic_test();
    assert!(alice.net().mic_test_levels().is_none());
}
