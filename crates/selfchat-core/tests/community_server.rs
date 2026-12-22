//! Two people on a real community server (selfchat/community-server): Alice creates
//! a community with its owner link, invites Bob, and they talk in a channel
//! with live updates. Needs a running server, so it's ignored by default:
//!
//!     selfchat-community run   # prints an owner link on first start
//!     SELFCHAT_TEST_OWNER_LINK='selfchat://community-owner/…' \
//!       cargo test -p selfchat-core --test community_server -- --ignored --nocapture
//!
//! `messages_wait_for_the_server` starts the server itself.
//!
//! Each run uses up one owner link (`selfchat-community owner-link` makes another).

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use selfchat_core::net::{Net, NetConfig};
use selfchat_core::secrets::MemorySecrets;
use selfchat_core::audio::{rms, AudioDevice, AudioPorts, Speaker, FRAME_10MS};
use selfchat_core::{CallState, Core, CoreEvent};

/// A microphone that hums a tone that comes and goes, like speech, and
/// speakers that record what they play. Both run in real time.
#[derive(Clone, Default)]
struct FakeAudio {
    heard: Arc<Mutex<Vec<f32>>>,
    /// Other people's shared sound is muted here.
    no_streams: Arc<AtomicBool>,
}

struct Stop(Arc<AtomicBool>);

impl Drop for Stop {
    fn drop(&mut self) {
        self.0.store(true, Ordering::Relaxed);
    }
}

impl AudioDevice for FakeAudio {
    fn stream_volume_of(&self, _identity: &str) -> f32 {
        if self.no_streams.load(Ordering::Relaxed) { 0.0 } else { 1.0 }
    }

    fn open(&self) -> Result<AudioPorts, String> {
        let (tx, mic) = tokio::sync::mpsc::channel(64);
        let speaker = Arc::new(Speaker::default());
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
                        if on { 0.3 * (2.0 * std::f32::consts::PI * f * t).sin() } else { 0.0 }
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
}

impl FakeAudio {
    /// Loudness of the last `ms` the speakers played.
    fn loudness(&self, ms: usize) -> f32 {
        let heard = self.heard.lock().unwrap();
        let n = (48 * ms).min(heard.len());
        rms(&heard[heard.len() - n..])
    }
}



fn device(name: &str) -> (Arc<Core>, tempfile::TempDir, Arc<Mutex<Vec<CoreEvent>>>) {
    let dir = tempfile::tempdir().unwrap();
    let core = Arc::new(Core::open(dir.path(), Box::<MemorySecrets>::default()).unwrap());
    core.create_account(name, "#c8f542").unwrap();
    let events = Arc::new(Mutex::new(Vec::new()));
    let sink = events.clone();
    core.set_event_sink(move |e| sink.lock().unwrap().push(e));
    (core, dir, events)
}

/// Waits until `f` finds what it wants among the events so far.
async fn wait_for(events: &Mutex<Vec<CoreEvent>>, what: &str, f: impl Fn(&CoreEvent) -> bool) {
    let started = Instant::now();
    while !events.lock().unwrap().iter().any(&f) {
        assert!(started.elapsed() < Duration::from_secs(30), "no event within 30 s: {what}");
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "needs a running community server: set SELFCHAT_TEST_OWNER_LINK"]
async fn create_invite_join_and_talk() {
    let _ = tracing_subscriber::fmt().with_env_filter("selfchat_core=debug").with_test_writer().try_init();
    let owner_link = std::env::var("SELFCHAT_TEST_OWNER_LINK").expect("SELFCHAT_TEST_OWNER_LINK");
    let cfg = NetConfig { mdns: false, ..NetConfig::default() };
    let (alice, _a, alice_events) = device("Alice");
    let (bob, _b, bob_events) = device("Bob");
    let na = Net::start(alice.clone(), cfg.clone()).await.unwrap();
    let nb = Net::start(bob.clone(), cfg).await.unwrap();

    // Alice creates it, and is its owner with a first channel.
    let made = na.create_community(&owner_link, "Book club").await.unwrap();
    assert_eq!((made.name.as_str(), made.role.as_str(), made.offline), ("Book club", "owner", false));
    let general = made.channels.iter().find(|c| c.kind == "text").expect("a first channel").id.clone();
    assert_eq!(na.communities().await.unwrap().len(), 1);
    assert!(na.create_community(&owner_link, "Again").await.is_err(), "an owner link works once");

    // Bob sees where an invite leads, then joins.
    let invite = na.create_community_invite(&made.id, None, None).await.unwrap();
    let preview = nb.preview_community_invite(&invite.link).await.unwrap();
    assert_eq!((preview.name.as_str(), preview.members, preview.joined), ("Book club", 1, false));
    let joined = nb.join_community(&invite.link).await.unwrap();
    assert_eq!((joined.id.as_str(), joined.role.as_str(), joined.members.len()), (made.id.as_str(), "member", 2));
    assert!(nb.preview_community_invite(&invite.link).await.unwrap().joined);

    // Bob types and writes; Alice hears both live.
    nb.community_typing(&made.id, &general).await.unwrap();
    wait_for(&alice_events, "Bob typing", |e| matches!(e, CoreEvent::CommunityTyping { channel, .. } if *channel == general)).await;
    let sent = nb.send_community_message(&made.id, &general, " Hi Alice ", "n1", None, vec![], vec![]).await.unwrap();
    assert!(sent.mine);
    assert_eq!(sent.body, "Hi Alice");
    let again = nb.send_community_message(&made.id, &general, "Hi Alice", "n1", None, vec![], vec![]).await.unwrap();
    assert_eq!(again.id, sent.id, "the same nonce doesn't post twice");
    wait_for(&alice_events, "Bob's message", |e| matches!(e, CoreEvent::Community { channel: Some(c), .. } if *c == general)).await;
    let page = na.community_messages(&made.id, &general, None).await.unwrap();
    let got = page.messages.iter().find(|m| m.id == sent.id).expect("Alice reads Bob's message");
    assert!(!got.mine);
    assert_eq!(got.author_id, bob.state().unwrap().profile.unwrap().identity_id);

    // Alice replies; reactions, an edit and a delete reach Bob.
    let reply = na.send_community_message(&made.id, &general, "Welcome", "n2", Some(sent.id.clone()), vec![], vec![]).await.unwrap();
    bob_events.lock().unwrap().clear();
    na.react_community_message(&made.id, &sent.id, "👋", true).await.unwrap();
    wait_for(&bob_events, "Alice's reaction", |e| matches!(e, CoreEvent::Community { channel: Some(c), .. } if *c == general)).await;
    nb.edit_community_message(&made.id, &sent.id, "Hi Alice!").await.unwrap();
    let page = nb.community_messages(&made.id, &general, None).await.unwrap();
    let mine = page.messages.iter().find(|m| m.id == sent.id).unwrap();
    assert_eq!((mine.body.as_str(), mine.edited_at.is_some()), ("Hi Alice!", true));
    assert_eq!((mine.reactions.len(), mine.reactions[0].mine), (1, false));
    let theirs = page.messages.iter().find(|m| m.id == reply.id).unwrap();
    assert_eq!(theirs.reply_to.as_ref().map(|r| r.snippet.as_str()), Some("Hi Alice!"));
    na.delete_community_message(&made.id, &sent.id).await.unwrap();
    let page = nb.community_messages(&made.id, &general, None).await.unwrap();
    assert!(page.messages.iter().all(|m| m.id != sent.id), "a moderator's delete removes it");

    // Bob sends a picture mentioning Alice: she's told she's mentioned,
    // and fetches the picture from the server.
    let picture: Vec<u8> = (0..1_500_000u32).map(|i| (i % 253) as u8).collect();
    let file = selfchat_core::OutgoingFile {
        path: None,
        data: Some(base64::Engine::encode(&base64::engine::general_purpose::STANDARD, &picture)),
        name: Some("shelf.png".into()),
        mime: Some("image/png".into()),
        width: Some(4),
        height: Some(3),
        thumb: None,
    };
    let alice_id = alice.state().unwrap().profile.unwrap().identity_id;
    alice_events.lock().unwrap().clear();
    let with_file = nb.send_community_message(&made.id, &general, "@Alice look", "n3", None, vec![file], vec![alice_id.clone()]).await.unwrap();
    assert_eq!((with_file.attachments.len(), with_file.mentions.clone()), (1, vec![alice_id.clone()]));
    wait_for(&alice_events, "the mention", |e| matches!(e, CoreEvent::CommunityMessage { mentions_me: true, .. })).await;
    let page = na.community_messages(&made.id, &general, None).await.unwrap();
    let got = page.messages.iter().find(|m| m.id == with_file.id).unwrap();
    let a = &got.attachments[0];
    assert_eq!((a.name.as_str(), a.size, a.width), ("shelf.png", picture.len() as u64, Some(4)));
    let (_, mime, size, bytes) = na.community_file_range(&a.id, 0, u64::MAX).await.unwrap();
    assert_eq!((mime.as_str(), size), ("image/png", picture.len() as u64));
    assert!(bytes == picture, "the picture arrives whole");
    let (_, _, _, middle) = na.community_file_range(&a.id, 1_048_570, 1_048_580).await.unwrap();
    assert_eq!(middle, picture[1_048_570..=1_048_580], "a range across two pieces");

    // Alice pins it; Bob sees it pinned but can't pin himself.
    na.pin_community_message(&made.id, &with_file.id, true).await.unwrap();
    let pins = nb.community_pins(&made.id, &general).await.unwrap();
    assert_eq!((pins.len(), pins[0].message.id.as_str(), pins[0].pinned_by.as_str()), (1, with_file.id.as_str(), alice_id.as_str()));
    assert!(pins[0].message.pinned);
    assert!(nb.pin_community_message(&made.id, &reply.id, true).await.is_err(), "only owners and moderators pin");

    // A new category, and a channel in it, reach Bob as changes to the community.
    bob_events.lock().unwrap().clear();
    let shelf = na.create_community_category(&made.id, " Shelf ").await.unwrap();
    let books = na.create_community_channel(&made.id, "books", false, Some(shelf.clone())).await.unwrap();
    wait_for(&bob_events, "the new channel", |e| matches!(e, CoreEvent::Community { channel: None, .. })).await;
    let seen = nb.community(&made.id).await.unwrap();
    assert!(seen.channels.iter().any(|c| c.id == books));
    let category = seen.categories.iter().find(|k| k.id == shelf).expect("Bob sees the category");
    assert_eq!((category.name.as_str(), category.channels.as_slice()), ("Shelf", [books.clone()].as_slice()));
    assert!(nb.create_community_category(&made.id, "Mine").await.is_err(), "members can't add categories");

    // Voice: Alice and Bob join a voice channel, and Bob hears Alice.
    let (alice_audio, bob_audio) = (FakeAudio::default(), FakeAudio::default());
    na.set_audio_device(Arc::new(alice_audio.clone()));
    nb.set_audio_device(Arc::new(bob_audio.clone()));
    assert!(na.join_voice_channel(&made.id, &general, "general").await.is_err(), "a text channel");
    let lounge = na.create_community_channel(&made.id, "Lounge", true, None).await.unwrap();
    // A new channel must be private before the first event reaches members.
    let readers = na.create_community_role(&made.id, "Readers", None, vec![]).await.unwrap();
    let shelf = na.create_community_category(&made.id, "Private shelf").await.unwrap();
    let private = na.create_channel_with_access(&made.id, "reviews", false, Some(shelf.clone()), Some(vec![readers.clone()])).await.unwrap();
    assert!(!nb.community(&made.id).await.unwrap().channels.iter().any(|c| c.id == private));
    let bob_id = bob.state().unwrap().profile.unwrap().identity_id;
    na.set_community_member_roles(&made.id, &bob_id, vec![readers]).await.unwrap();
    na.set_channel_limit(&made.id, private.clone(), 30, false).await.unwrap();
    let refreshed = nb.community(&made.id).await.unwrap();
    assert_eq!(refreshed.channels.iter().find(|c| c.id == private).unwrap().slow_mode_seconds, Some(30));
    nb.send_community_message(&made.id, &private, "First", "slow1", None, vec![], vec![]).await.unwrap();
    assert!(nb.send_community_message(&made.id, &private, "Second", "slow2", None, vec![], vec![]).await.is_err());
    assert!(na.delete_category_with_channels(&made.id, shelf.clone(), vec![]).await.is_err());
    na.delete_category_with_channels(&made.id, shelf, vec![private.clone()]).await.unwrap();
    assert!(!na.community(&made.id).await.unwrap().channels.iter().any(|c| c.id == private));
    assert!(nb.set_channel_limit(&made.id, lounge.clone(), 256, true).await.is_err());
    na.set_channel_limit(&made.id, lounge.clone(), 256, true).await.unwrap();
    assert_eq!(nb.community(&made.id).await.unwrap().channels.iter().find(|c| c.id == lounge).unwrap().voice_kbps, Some(256));
    let call = na.join_voice_channel(&made.id, &lounge, "Lounge").await.unwrap();
    assert_eq!((call.chat_id.as_str(), call.state, call.group), (lounge.as_str(), CallState::Active, true));
    // Bob sees Alice talking before he joins.
    let who = alice.state().unwrap().profile.unwrap().identity_id;
    wait_for(&bob_events, "Alice talking, from outside", |e| {
        matches!(e, CoreEvent::CommunityTalking { channel, talking, .. } if *channel == lounge && *talking == [who.clone()])
    })
    .await;
    let call = nb.join_voice_channel(&made.id, &lounge, "Lounge").await.unwrap();
    let alice_id = alice.state().unwrap().profile.unwrap().identity_id;
    let bob_id = bob.state().unwrap().profile.unwrap().identity_id;
    assert_eq!(call.people.iter().map(|p| p.identity.as_str()).collect::<Vec<_>>(), [alice_id.as_str()]);
    let until = |what: &'static str, f: Box<dyn Fn() -> bool + Send>| async move {
        let started = Instant::now();
        while !f() {
            assert!(started.elapsed() < Duration::from_secs(20), "not within 20 s: {what}");
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    };
    let (na2, bob2) = (na.clone(), bob_id.clone());
    until("Alice sees Bob in the channel", Box::new(move || na2.current_call().is_some_and(|c| c.people.iter().any(|p| p.identity == bob2)))).await;
    let heard = bob_audio.clone();
    until("Bob hears Alice", Box::new(move || heard.loudness(500) > 0.02)).await;
    let (nb2, alice2) = (nb.clone(), alice_id.clone());
    until("Bob sees Alice talking", Box::new(move || nb2.call_levels().is_some_and(|l| l.talking.contains(&alice2)))).await;
    assert!(nb.community(&made.id).await.unwrap().voice.iter().any(|v| v.channel == lounge && v.identity == alice_id));

    // Call details measure both ends of the voice: Alice's microphone, Bob's speaker.
    let (na2, nb2) = (na.clone(), nb.clone());
    until("the levels in call details", Box::new(move || {
        na2.call_stats().and_then(|s| s.microphone_db).is_some_and(|db| db > -60.0) && nb2.call_stats().and_then(|s| s.speaker_db).is_some_and(|db| db > -60.0)
    })).await;

    // Each learns which video codecs the other can play, as in a call.
    use selfchat_proto::call::VideoCodec;
    na.set_video_decodes(vec![VideoCodec::H264, VideoCodec::Av1]);
    nb.set_video_decodes(vec![VideoCodec::H264]);
    let (na2, nb2) = (na.clone(), nb.clone());
    until("each other's codecs", Box::new(move || {
        let theirs = |n: &Net| n.current_call().and_then(|c| c.people.first().map(|p| p.video_codecs.clone())).unwrap_or_default();
        theirs(&na2) == ["h264"] && theirs(&nb2) == ["h264", "av1"]
    })).await;

    // Both apps get an acknowledgement before offering screen sharing.
    let (a, b) = (na.clone(), nb.clone());
    until("screen support", Box::new(move || [a.clone(), b.clone()].iter().all(|n| n.current_call().is_some_and(|c| c.games.is_some())))).await;
    use selfchat_proto::call::{VideoFrame, VideoTrack};
    nb.set_game_activity(&lounge, Some(selfchat_core::GameActivity {
        title: "Chess".into(), details: "Round 1".into(), join: "https://example.org/game".into(), started: 100,
    })).unwrap();
    nb.set_video_track(VideoTrack::Screen, true);
    let (a, id) = (na.clone(), bob_id.clone());
    until("Alice sees Bob playing and live", Box::new(move || a.current_call().is_some_and(|c|
        c.people.iter().any(|p| p.identity == id && p.screen)
            && c.games.as_ref().and_then(|games| games.get(&id)).is_some_and(|game| game.title == "Chess")
    ))).await;
    let got = Arc::new(Mutex::new(Vec::new()));
    let sink = got.clone();
    na.set_video_sink(Some(Arc::new(move |bytes| *sink.lock().unwrap() = bytes)));
    let frame = VideoFrame {
        track: VideoTrack::Screen, keyframe: true, seq: 1, timestamp_us: 1, width: 640, height: 360, codec: "vp8".into(),
    }.encode(&[1, 2, 3]).unwrap();
    nb.send_video(frame.clone()).unwrap();
    let received = got.clone();
    until("Alice receives a screen frame", Box::new(move || !received.lock().unwrap().is_empty())).await;
    assert_eq!(*got.lock().unwrap(), [&[bob_id.len() as u8][..], bob_id.as_bytes(), &frame].concat());

    // Cameras, as in a call: Alice's reaches Bob, beside his own screen.
    let (a, b) = (na.clone(), nb.clone());
    until("the server passes on cameras", Box::new(move || [a.clone(), b.clone()].iter().all(|n| n.current_call().is_some_and(|c| c.cameras && c.sounds)))).await;
    let camera = |keyframe: bool, seq: u32| {
        VideoFrame { track: VideoTrack::Camera, keyframe, seq, timestamp_us: u64::from(seq) * 33_000, width: 640, height: 360, codec: "vp8".into() }
            .encode(&[seq as u8; 2000])
            .unwrap()
    };
    let seen: Arc<Mutex<Vec<Vec<u8>>>> = Arc::default();
    let sink = seen.clone();
    nb.set_video_sink(Some(Arc::new(move |m| sink.lock().unwrap().push(m))));
    na.set_video_track(VideoTrack::Camera, true);
    assert!(na.current_call().unwrap().camera);
    let (b, id) = (nb.clone(), alice_id.clone());
    until("Bob sees Alice's camera is on", Box::new(move || b.current_call().is_some_and(|c| c.people.iter().any(|p| p.identity == id && p.camera && !p.screen)))).await;
    let (mut seq, mut key) = (1, true);
    let keyframes = || seen.lock().unwrap().iter().filter(|m| VideoFrame::decode(&m[1 + m[0] as usize..]).unwrap().0.keyframe).count();
    let start = std::time::Instant::now();
    while seen.lock().unwrap().len() < 3 {
        assert!(start.elapsed() < Duration::from_secs(10), "Bob gets Alice's camera");
        key = na.send_video(camera(key, seq)).unwrap().keyframe;
        seq += 1;
        tokio::time::sleep(Duration::from_millis(30)).await;
    }
    {
        let first = seen.lock().unwrap()[0].clone();
        let (f, data) = VideoFrame::decode(&first[1 + alice_id.len()..]).unwrap();
        assert!(first[1..].starts_with(alice_id.as_bytes()) && f.keyframe && f.track == VideoTrack::Camera && data.len() == 2000);
    }
    // Everyone here can ask for a full picture, so none is made unasked…
    tokio::time::sleep(Duration::from_millis(2500)).await;
    for _ in 0..5 {
        assert!(!na.send_video(camera(false, seq)).unwrap().keyframe, "nobody asked for one");
        seq += 1;
    }
    // …and one comes soon once Bob asks.
    let before = keyframes();
    let asked = std::time::Instant::now();
    nb.ask_for_keyframe(&alice_id, VideoTrack::Camera);
    key = false;
    while keyframes() == before {
        assert!(asked.elapsed() < Duration::from_secs(4), "Bob gets a full picture");
        key = na.send_video(camera(key, seq)).unwrap().keyframe;
        seq += 1;
        tokio::time::sleep(Duration::from_millis(30)).await;
    }
    na.set_video_track(VideoTrack::Camera, false);
    let (b, id) = (nb.clone(), alice_id.clone());
    until("Bob sees Alice's camera is off", Box::new(move || b.current_call().is_some_and(|c| c.people.iter().any(|p| p.identity == id && !p.camera)))).await;

    // A game has a separate sound stream. It must stop on a moderator move.
    let mut game = nb.game_audio(&lounge).unwrap();
    assert!(na.game_audio(&lounge).is_err());
    // Call details: Bob sees the numbers for his link to the community
    // server, what he hears and how it's going, not "Gathering call details…".
    let nb5 = nb.clone();
    until(
        "Bob's Call details fill in",
        Box::new(move || {
            nb5.call_stats().is_some_and(|s| s.audio_received > 20 && s.audio_sent > 0 && s.rtt_ms.is_some() && s.quality.is_some())
                && nb5.current_call().is_some_and(|c| c.quality.is_some())
        }),
    )
    .await;

    // Bob mutes: Alice sees it, and hears nothing from him.
    nb.set_microphone(false);
    let (na3, bob3) = (na.clone(), bob_id.clone());
    until("Alice sees Bob muted", Box::new(move || na3.current_call().is_some_and(|c| c.people.iter().any(|p| p.identity == bob3 && p.muted)))).await;
    tokio::time::sleep(Duration::from_millis(600)).await;
    assert!(alice_audio.loudness(400) < 0.001, "nothing from a muted Bob");
    let tone: Vec<f32> = (0..960).flat_map(|i| [0.25 * (i as f32 * std::f32::consts::TAU / 48.0).sin(); 2]).collect();
    for _ in 0..30 {
        assert!(game(&tone));
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert!(alice_audio.loudness(400) > 0.02, "game sound with the microphone off");
    // Alice mutes Bob's stream for herself.
    alice_audio.no_streams.store(true, Ordering::Relaxed);
    for _ in 0..40 {
        assert!(game(&tone));
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert!(alice_audio.loudness(300) < 0.001, "nothing from a muted stream");
    alice_audio.no_streams.store(false, Ordering::Relaxed);
    nb.set_microphone(true);

    // Alice, the owner, turns Bob's microphone off: his call shows it.
    na.mute_in_voice(&made.id, &bob_id, true).await.unwrap();
    let nb5 = nb.clone();
    until("Bob's microphone is locked", Box::new(move || nb5.current_call().is_some_and(|c| c.muted_by_moderator))).await;
    na.mute_in_voice(&made.id, &bob_id, false).await.unwrap();
    let nb6 = nb.clone();
    until("Bob's microphone is allowed again", Box::new(move || nb6.current_call().is_some_and(|c| !c.muted_by_moderator))).await;

    // She moves him to the den: his call follows, and stays on.
    let den = na.create_community_channel(&made.id, "Den", true, None).await.unwrap();
    na.move_in_voice(&made.id, &bob_id, &den).await.unwrap();
    let (nb7, den7) = (nb.clone(), den.clone());
    until("Bob's call moves to the den", Box::new(move || nb7.current_call().is_some_and(|c| c.chat_id == den7))).await;
    assert!(!game(&[0.1; 1920]));
    let moved = nb.current_call().unwrap();
    assert!(!moved.screen && moved.games.is_none_or(|games| games.is_empty()));
    assert!(nb.set_game_activity(&lounge, None).is_err());
    let na7 = na.clone();
    until("Alice sees Bob go", Box::new(move || na7.current_call().is_some_and(|c| c.people.is_empty()))).await;
    tokio::time::sleep(Duration::from_secs(2)).await;
    assert!(nb.current_call().is_some_and(|c| c.chat_id == den), "a move isn't taken for being taken out");

    // A voice channel can have a limit: the den takes one, and it's full.
    na.update_community_channel(&made.id, &den, None, None, Some(1)).await.unwrap();
    let den_seen = nb.community(&made.id).await.unwrap();
    assert_eq!(den_seen.channels.iter().find(|c| c.id == den).and_then(|c| c.voice_limit), Some(1));

    // Taken out of voice: Bob's call ends.
    na.disconnect_from_voice(&made.id, &bob_id).await.unwrap();
    let nb8 = nb.clone();
    until("Bob is taken out", Box::new(move || nb8.current_call().is_none())).await;

    // Bob joins the lounge again, then leaves; Alice sees him come and go.
    nb.join_voice_channel(&made.id, &lounge, "Lounge").await.unwrap();
    let (na9, bob9) = (na.clone(), bob_id.clone());
    until("Alice sees Bob back", Box::new(move || na9.current_call().is_some_and(|c| c.people.iter().any(|p| p.identity == bob9)))).await;
    nb.hang_up();
    let nb4 = nb.clone();
    until("Bob's call ends", Box::new(move || nb4.current_call().is_none())).await;
    let na4 = na.clone();
    until("Alice sees Bob leave", Box::new(move || na4.current_call().is_some_and(|c| c.people.is_empty()))).await;
    na.hang_up();
    let na5 = na.clone();
    until("Alice's call ends", Box::new(move || na5.current_call().is_none())).await;

    // Alice gives the community a picture and a banner; Bob fetches them.
    assert!(made.server_can.pictures && made.server_can.bans && made.server_can.moderator_log && made.server_can.delete_community);
    let png: Vec<u8> = [&b"\x89PNG\r\n\x1a\n"[..], &[7; 4000]].concat();
    let png_file = selfchat_core::OutgoingFile {
        path: None,
        data: Some(base64::Engine::encode(&base64::engine::general_purpose::STANDARD, &png)),
        name: Some("picture.png".into()),
        mime: Some("image/png".into()),
        width: None,
        height: None,
        thumb: None,
    };
    use selfchat_proto::community::{ModeratorAction, Permission, PictureKind};
    na.set_community_picture(&made.id, PictureKind::Picture, &png_file).await.unwrap();
    na.set_community_picture(&made.id, PictureKind::Banner, &png_file).await.unwrap();
    assert!(nb.set_community_picture(&made.id, PictureKind::Picture, &png_file).await.is_err(), "members can't");
    let seen = nb.community(&made.id).await.unwrap();
    let (picture, banner) = (seen.picture.unwrap(), seen.banner.unwrap());
    assert_ne!(picture, banner);
    let (_, mime, size, bytes) = nb.community_file_range(&picture, 0, u64::MAX).await.unwrap();
    assert_eq!((mime.as_str(), size), ("image/png", png.len() as u64));
    assert!(bytes == png, "the picture arrives whole");
    na.remove_community_picture(&made.id, PictureKind::Banner).await.unwrap();
    let seen = nb.community(&made.id).await.unwrap();
    assert_eq!((seen.picture, seen.banner), (Some(picture), None));

    // The server's version: Alice sees it, Bob once a role lets him, with
    // the same sign-in.
    assert!(na.community_server_status(&made.id).await.unwrap().version.is_some());
    assert_eq!(nb.community_server_status(&made.id).await.unwrap().version, None);
    let hosts = na.create_community_role(&made.id, "Hosts", Some("#8a5cff".into()), vec![Permission::SeeServerVersion]).await.unwrap();
    na.set_community_member_roles(&made.id, &bob_id, vec![hosts]).await.unwrap();
    assert!(nb.community_server_status(&made.id).await.unwrap().version.is_some());
    let seen = na.community(&made.id).await.unwrap();
    assert_eq!(seen.members.iter().find(|m| m.identity == bob_id).unwrap().role_color.as_deref(), Some("#8a5cff"));

    // Banned, Bob can't come back until Alice lifts it; the log has it all.
    na.remove_community_member(&made.id, &bob_id, true).await.unwrap();
    let nb10 = nb.clone();
    eventually_empty(&nb10).await;
    assert!(nb.join_community(&invite.link).await.is_err(), "banned");
    let bans = na.community_bans(&made.id).await.unwrap();
    assert_eq!((bans.len(), bans[0].identity.as_str(), bans[0].by.as_deref()), (1, bob_id.as_str(), Some(alice_id.as_str())));
    na.lift_community_ban(&made.id, &bob_id).await.unwrap();
    assert!(na.community_bans(&made.id).await.unwrap().is_empty());
    let log = na.community_moderator_log(&made.id, None).await.unwrap();
    assert!(matches!(&log.entries[0].action, ModeratorAction::MemberUnbanned { identity, .. } if *identity == bob_id), "{log:?}");
    assert!(matches!(&log.entries[1].action, ModeratorAction::MemberBanned { .. }), "{log:?}");
    let older = na.community_moderator_log(&made.id, Some(log.entries[1].id)).await.unwrap();
    assert!(older.entries.iter().all(|e| e.id < log.entries[1].id));

    // Bob joins again and leaves; the owner can't leave.
    nb.join_community(&invite.link).await.unwrap();
    nb.leave_community(&made.id).await.unwrap();
    assert!(nb.communities().await.unwrap().is_empty());
    assert!(na.leave_community(&made.id).await.is_err());
    assert_eq!(na.community(&made.id).await.unwrap().members.len(), 1);

    // Alice deletes it: it's gone for Bob too.
    nb.join_community(&invite.link).await.unwrap();
    assert!(nb.delete_community(&made.id).await.is_err(), "the owner only");
    na.delete_community(&made.id).await.unwrap();
    assert!(na.communities().await.unwrap().is_empty());
    eventually_empty(&nb).await;
}

/// Until this device is in no community.
async fn eventually_empty(net: &Net) {
    let started = Instant::now();
    while !net.communities().await.unwrap().is_empty() {
        assert!(started.elapsed() < Duration::from_secs(20), "still in a community after 20 s");
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
}

/// Another owner link, from a server that's running.
fn owner_link(dir: &std::path::Path) -> String {
    let bin = std::env::var("SELFCHAT_TEST_COMMUNITY_SERVER").expect("SELFCHAT_TEST_COMMUNITY_SERVER");
    let out = std::process::Command::new(bin).arg("--data-dir").arg(dir).arg("owner-link").output().unwrap();
    let out = String::from_utf8_lossy(&out.stdout).into_owned();
    out.split_whitespace().find(|w| w.starts_with("selfchat://community-owner/")).expect("an owner link").to_owned()
}

/// The community server, started by this test and stopped with it.
struct Server(std::process::Child);

impl Server {
    /// Starts it on `dir`; returns its owner link the first time.
    fn start(dir: &std::path::Path) -> (Self, Option<String>) {
        Self::start_with(dir, &[])
    }

    fn start_with(dir: &std::path::Path, args: &[&str]) -> (Self, Option<String>) {
        let first = !dir.join("server.key").exists();
        let bin = std::env::var("SELFCHAT_TEST_COMMUNITY_SERVER").expect("SELFCHAT_TEST_COMMUNITY_SERVER");
        let log = std::fs::File::create(dir.join("log.txt")).unwrap();
        let errors = log.try_clone().unwrap();
        let child = std::process::Command::new(bin).arg("--data-dir").arg(dir).arg("run").args(args).stdout(log).stderr(errors).spawn().unwrap();
        let server = Self(child);
        // Its link is printed once it's up; only the first time, so a later
        // start waits for the line saying it can be reached.
        let started = Instant::now();
        loop {
            let out = std::fs::read_to_string(dir.join("log.txt")).unwrap_or_default();
            let link = out.split_whitespace().find(|w| w.starts_with("selfchat://community-owner/")).map(String::from);
            if link.is_some() || (!first && out.contains("community server reachable")) {
                return (server, link);
            }
            assert!(started.elapsed() < Duration::from_secs(30), "the server didn't start: {out}");
            std::thread::sleep(Duration::from_millis(100));
        }
    }
}

impl Server {
    /// Stops it answering, as a phone sees a server it can't hear for a
    /// while, or lets it go on. Its connections stay open.
    fn pause(&self, on: bool) {
        let pid = self.0.id();
        #[cfg(windows)]
        let done = std::process::Command::new("powershell")
            .args(["-NoProfile", "-Command"])
            .arg(format!(
                "$t = Add-Type -PassThru -Namespace T -Name P -MemberDefinition '[DllImport(\"ntdll.dll\")] public static extern int Nt{0}Process(IntPtr h);'; exit $t::Nt{0}Process((Get-Process -Id {pid}).Handle)",
                if on { "Suspend" } else { "Resume" }
            ))
            .status();
        #[cfg(not(windows))]
        let done = std::process::Command::new("kill").arg(if on { "-STOP" } else { "-CONT" }).arg(pid.to_string()).status();
        assert!(done.unwrap().success());
    }
}

impl Drop for Server {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

/// Messages written while the server is away wait, survive closing the
/// app, and go in order once it's back. One it refuses stays as not sent.
///
///     SELFCHAT_TEST_COMMUNITY_SERVER=…/selfchat-community \
///       cargo test -p selfchat-core --test community_server messages_wait -- --ignored
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "needs the community server's program: set SELFCHAT_TEST_COMMUNITY_SERVER"]
async fn messages_wait_for_the_server() {
    use selfchat_core::MessageStatus;
    let dir = tempfile::tempdir().unwrap();
    let (server, link) = Server::start(dir.path());
    let cfg = NetConfig { mdns: false, ..NetConfig::default() };
    let home = tempfile::tempdir().unwrap();
    let secrets = MemorySecrets::default();
    let core = Arc::new(Core::open(home.path(), Box::new(secrets)).unwrap());
    core.create_account("Alice", "#c8f542").unwrap();
    let net = Net::start(core.clone(), cfg).await.unwrap();
    let made = net.create_community(&link.expect("an owner link"), "Book club").await.unwrap();
    let general = made.channels.iter().find(|c| c.kind == "text").unwrap().id.clone();
    let page = || async { net.community_messages(&made.id, &general, None).await };
    net.send_community_message(&made.id, &general, "Before", "n0", None, vec![], vec![]).await.unwrap();

    drop(server);
    let file = selfchat_core::OutgoingFile {
        path: None,
        data: Some("aGVsbG8=".into()),
        name: Some("notes.txt".into()),
        mime: Some("text/plain".into()),
        width: None,
        height: None,
        thumb: None,
    };
    let first = net.send_community_message(&made.id, &general, "First", "n1", None, vec![file], vec![]);
    let first = first.await.unwrap();
    assert_eq!((first.id.as_str(), first.status, first.attachments[0].name.as_str()), ("local-n1", MessageStatus::Waiting, "notes.txt"));
    for (nonce, text) in [("n2", "Second"), ("n3", "Deleted"), ("n4", "Third")] {
        assert_eq!(net.send_community_message(&made.id, &general, text, nonce, None, vec![], vec![]).await.unwrap().status, MessageStatus::Waiting);
    }
    net.delete_waiting_message(&made.id, &general, "n3").unwrap();

    let (_server, _) = Server::start(dir.path());
    let started = Instant::now();
    let after = loop {
        assert!(started.elapsed() < Duration::from_secs(90), "still waiting after 90 s");
        match page().await {
            Ok(p) if p.waiting.is_empty() => break p,
            _ => tokio::time::sleep(Duration::from_millis(500)).await,
        }
    };
    println!("all sent {:?} after the server came back", started.elapsed());
    let bodies: Vec<&str> = after.messages.iter().map(|m| m.body.as_str()).collect();
    assert_eq!(bodies, ["Before", "First", "Second", "Third"]);
    assert_eq!(after.messages[1].attachments.len(), 1);

    // Refused: it stays, and can be sent again or deleted.
    let gone = "no-such-channel";
    assert!(net.send_community_message(&made.id, gone, "Lost", "n5", None, vec![], vec![]).await.is_err());
    assert!(net.resend_community_message(gone, "n5").await.is_err());
    net.delete_waiting_message(&made.id, gone, "n5").unwrap();
    assert!(net.resend_community_message(gone, "n5").await.is_err(), "deleted");
}

/// A link preview reaches everyone in the channel, and a device you
/// removed can't sign in to the community server any more.
///
///     SELFCHAT_TEST_COMMUNITY_SERVER=…/selfchat-community \
///       cargo test -p selfchat-core --test community_server previews_and -- --ignored
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "needs the community server's program: set SELFCHAT_TEST_COMMUNITY_SERVER"]
async fn previews_and_removed_devices() {
    let dir = tempfile::tempdir().unwrap();
    let (_server, link) = Server::start(dir.path());
    let cfg = NetConfig { mdns: false, ..NetConfig::default() };
    let (alice, _a, _) = device("Alice");
    let (bob, _b, bob_events) = device("Bob");
    let na = Net::start(alice.clone(), cfg.clone()).await.unwrap();
    let nb = Net::start(bob.clone(), cfg.clone()).await.unwrap();
    let made = na.create_community(&link.expect("an owner link"), "Book club").await.unwrap();
    let general = made.channels.iter().find(|c| c.kind == "text").unwrap().id.clone();
    let invite = na.create_community_invite(&made.id, None, None).await.unwrap();
    nb.join_community(&invite.link).await.unwrap();

    // Alice's preview: made on Alice's device, seen by Bob.
    let sent = na.send_community_message(&made.id, &general, "Look: https://example.com/book", "p1", None, vec![], vec![]).await.unwrap();
    let embed = selfchat_core::EmbedInfo {
        url: "https://example.com/book".into(),
        title: Some("  A good book  ".into()),
        description: None,
        site: Some("Example".into()),
        image: Some("data:image/png;base64,aGk=".into()),
        is_image: false,
        video: None,
    };
    bob_events.lock().unwrap().clear();
    na.set_community_embed(&made.id, &sent.id, embed.clone()).await.unwrap();
    wait_for(&bob_events, "the preview", |e| matches!(e, CoreEvent::Community { channel: Some(c), .. } if *c == general)).await;
    let page = nb.community_messages(&made.id, &general, None).await.unwrap();
    let got = page.messages.iter().find(|m| m.id == sent.id).unwrap().embed.clone().expect("Bob sees the preview");
    assert_eq!((got.title.as_deref(), got.image), (Some("A good book"), embed.image.clone()));
    // Not on someone else's message, nor for a link that isn't in it.
    assert!(nb.set_community_embed(&made.id, &sent.id, embed.clone()).await.is_err());
    let other = selfchat_core::EmbedInfo { url: "https://example.org/".into(), ..embed };
    assert!(na.set_community_embed(&made.id, &sent.id, other).await.is_err());
    // Taking the link out takes the preview with it.
    na.edit_community_message(&made.id, &sent.id, "Never mind").await.unwrap();
    let page = nb.community_messages(&made.id, &general, None).await.unwrap();
    assert!(page.messages.iter().find(|m| m.id == sent.id).unwrap().embed.is_none());

    // Your recovery words never leave, whatever box they're typed in.
    let words = alice.recovery_words().unwrap().join(" ");
    assert!(na.send_community_message(&made.id, &general, &words, "p2", None, vec![], vec![]).await.is_err());
    assert!(na.edit_community_message(&made.id, &sent.id, &words).await.is_err());
    assert!(na.create_community_category(&made.id, &words).await.is_err());

    // Another device of Alice's, signed in with the words, then removed.
    let home = tempfile::tempdir().unwrap();
    let phone = Arc::new(Core::open(home.path(), Box::<MemorySecrets>::default()).unwrap());
    phone.restore_account(&words, "Alice", "#c8f542", None).unwrap();
    let np = Net::start(phone.clone(), cfg).await.unwrap();
    np.join_community(&invite.link).await.unwrap();
    np.community_messages(&made.id, &general, None).await.unwrap();
    let phone_id = phone.devices().unwrap()[0].id.clone();
    alice.remove_device(&phone_id).unwrap();
    let started = Instant::now();
    while np.community_messages(&made.id, &general, None).await.is_ok() {
        assert!(started.elapsed() < Duration::from_secs(30), "the removed device still gets in after 30 s");
        tokio::time::sleep(Duration::from_millis(500)).await;
    }
    let refused = np.community_messages(&made.id, &general, None).await.unwrap_err();
    assert!(refused.to_string().contains("removed from your account"), "{refused}");
    // Its list says why, not that the server is offline.
    let list = np.communities().await.unwrap();
    assert!(list[0].refused.as_deref().is_some_and(|w| w.contains("removed from your account")), "{:?}", list[0].refused);
    na.community_messages(&made.id, &general, None).await.expect("Alice's own device is as before");
}

/// Members see the status you choose, on whichever device you're using,
/// and never that you're there when you're Invisible.
///
///     SELFCHAT_TEST_COMMUNITY_SERVER=…/selfchat-community \
///       cargo test -p selfchat-core --test community_server statuses_reach -- --ignored
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "needs the community server's program: set SELFCHAT_TEST_COMMUNITY_SERVER"]
async fn statuses_reach_members() {
    use selfchat_core::{OnlineTo, Presence, UserStatus};
    let dir = tempfile::tempdir().unwrap();
    let (_server, link) = Server::start(dir.path());
    let cfg = NetConfig { mdns: false, ..NetConfig::default() };
    let (alice, _a, _) = device("Alice");
    let (bob, _b, _) = device("Bob");
    let na = Net::start(alice.clone(), cfg.clone()).await.unwrap();
    // Bob is Invisible from the start, and on a phone.
    bob.set_on_phone(true);
    bob.set_status(UserStatus::Invisible, None).unwrap();
    let nb = Net::start(bob.clone(), cfg).await.unwrap();
    let made = na.create_community(&link.expect("an owner link"), "Book club").await.unwrap();
    let invite = na.create_community_invite(&made.id, None, None).await.unwrap();
    nb.join_community(&invite.link).await.unwrap();
    let bob_id = bob.state().unwrap().profile.unwrap().identity_id;
    let sees = async |what: &str, want: (bool, Presence, bool)| {
        let started = Instant::now();
        loop {
            let list = na.communities().await.unwrap();
            let m = list[0].members.iter().find(|m| m.identity == bob_id).unwrap();
            let got = (m.online, m.presence.expect("this server knows statuses"), m.on_phone);
            if got == want {
                return;
            }
            assert!(started.elapsed() < Duration::from_secs(15), "{what}: {got:?}");
            tokio::time::sleep(Duration::from_millis(200)).await;
        }
    };
    sees("Invisible", (false, Presence::Offline, false)).await;
    bob.set_status(UserStatus::Online, None).unwrap();
    sees("Online on a phone", (true, Presence::Online, true)).await;
    bob.set_status(UserStatus::DoNotDisturb, None).unwrap();
    sees("Do not disturb", (true, Presence::Busy, true)).await;
    bob.set_status(UserStatus::Away, None).unwrap();
    sees("Away", (true, Presence::Away, true)).await;
    bob.set_status(UserStatus::Online, None).unwrap();
    bob.set_idle(true);
    sees("Away after leaving the app", (true, Presence::Away, true)).await;
    bob.set_idle(false);
    sees("back", (true, Presence::Online, true)).await;
    // Friends only: a community isn't told.
    let mut settings = bob.state().unwrap().settings;
    settings.privacy.online_to = OnlineTo::Friends;
    bob.update_settings(settings).unwrap();
    sees("shown to friends only", (false, Presence::Offline, false)).await;
    // "Show in communities" is a choice of its own.
    let set = |change: &dyn Fn(&mut selfchat_core::PrivacySettings)| {
        let mut settings = bob.state().unwrap().settings;
        change(&mut settings.privacy);
        bob.update_settings(settings).unwrap();
    };
    set(&|p| p.online_in_communities = Some(true));
    sees("friends and communities", (true, Presence::Online, true)).await;
    // And so is each community, which is on this server.
    set(&|p| p.community_online = [(made.id.clone(), false)].into());
    sees("hidden from this community", (false, Presence::Offline, false)).await;
    set(&|p| p.community_online = [(made.id.clone(), true)].into());
    set(&|p| p.online_in_communities = Some(false));
    sees("shown in this community only", (true, Presence::Online, true)).await;
    // A second community on the server that you're hidden from: it hears one
    // status for both, so you're hidden from both.
    let other = nb.create_community(&owner_link(dir.path()), "Garden").await.unwrap();
    sees("hidden from another on the same server", (false, Presence::Offline, false)).await;
    set(&|p| p.community_online = [(made.id.clone(), true), (other.id.clone(), true)].into());
    sees("shown in both", (true, Presence::Online, true)).await;
    set(&|p| p.online_to = OnlineTo::Nobody);
    sees("nobody", (false, Presence::Offline, false)).await;
}

/// A server that goes quiet for a moment (a phone waking up, or moving from
/// Wi-Fi to mobile data) shows as offline, and the app hears when it's
/// back without anyone tapping Try again.
///
///     SELFCHAT_TEST_COMMUNITY_SERVER=…/selfchat-community \
///       cargo test -p selfchat-core --test community_server quiet_server -- --ignored
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "needs the community server's program: set SELFCHAT_TEST_COMMUNITY_SERVER"]
async fn a_quiet_server_is_noticed_when_its_back() {
    let dir = tempfile::tempdir().unwrap();
    let (server, link) = Server::start(dir.path());
    let (alice, _a, events) = device("Alice");
    let net = Net::start(alice, NetConfig { mdns: false, ..NetConfig::default() }).await.unwrap();
    let made = net.create_community(&link.expect("an owner link"), "Book club").await.unwrap();
    tokio::time::sleep(Duration::from_secs(1)).await;

    server.pause(true);
    let quiet = net.communities().await.unwrap();
    assert!(quiet[0].offline && quiet[0].refused.is_none());
    events.lock().unwrap().clear();
    server.pause(false);
    wait_for(&events, "the server is back", |e| matches!(e, CoreEvent::Community { community_id, .. } if *community_id == made.id)).await;
    assert!(!net.communities().await.unwrap()[0].offline);
}

/// Your communities follow you to every device: a device added later is in
/// them straight away, and leaving or joining on one device does the same
/// on the others.
///
///     SELFCHAT_TEST_COMMUNITY_SERVER=…/selfchat-community \
///       cargo test -p selfchat-core --test community_server communities_follow -- --ignored
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "needs the community server's program: set SELFCHAT_TEST_COMMUNITY_SERVER"]
async fn communities_follow_you_to_every_device() {
    let dir = tempfile::tempdir().unwrap();
    let (_server, link) = Server::start(dir.path());
    let cfg = NetConfig { mdns: false, ..NetConfig::default() };
    let (bob, _b, _) = device("Bob");
    let (computer, _c, _) = device("Alice");
    let nb = Net::start(bob.clone(), cfg.clone()).await.unwrap();
    let nc = Net::start(computer.clone(), cfg.clone()).await.unwrap();
    let made = nb.create_community(&link.expect("an owner link"), "Book club").await.unwrap();
    let invite = nb.create_community_invite(&made.id, None, None).await.unwrap();
    nc.join_community(&invite.link).await.unwrap();

    // Alice adds her phone: it's in Book club without joining again.
    let home = tempfile::tempdir().unwrap();
    let phone = Arc::new(Core::open(home.path(), Box::<MemorySecrets>::default()).unwrap());
    let (account, key_packages) = computer.link_payload().unwrap();
    let setup = phone.complete_link(&selfchat_proto::identity::DeviceKey::generate(), account, key_packages).unwrap();
    computer.finish_link("Alice's phone", &setup.cert, &setup.key_packages).unwrap();
    assert!(phone.known_communities().unwrap().iter().any(|c| c.id == made.id));
    let np = Net::start(phone.clone(), cfg).await.unwrap();
    let seen = np.community(&made.id).await.unwrap();
    assert_eq!((seen.name.as_str(), seen.offline), ("Book club", false));

    // Left on the phone: gone from the computer too.
    np.leave_community(&made.id).await.unwrap();
    let started = Instant::now();
    while computer.known_communities().unwrap().iter().any(|c| c.id == made.id) {
        assert!(started.elapsed() < Duration::from_secs(30), "the computer still has it after 30 s");
        tokio::time::sleep(Duration::from_millis(200)).await;
    }

    // Joined again on the computer: back on the phone.
    let invite = nb.create_community_invite(&made.id, None, None).await.unwrap();
    nc.join_community(&invite.link).await.unwrap();
    let started = Instant::now();
    while !phone.known_communities().unwrap().iter().any(|c| c.id == made.id) {
        assert!(started.elapsed() < Duration::from_secs(30), "the phone doesn't have it after 30 s");
        tokio::time::sleep(Duration::from_millis(200)).await;
    }
    assert!(!np.community(&made.id).await.unwrap().offline);
}

/// A free UDP port on this computer.
fn free_port() -> u16 {
    std::net::UdpSocket::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port()
}

/// Your devices tell each other where a community server is. A server that
/// can't be looked up is still found by a phone added later, and again
/// after it moves, as long as another of your devices has reached it.
///
///     SELFCHAT_TEST_COMMUNITY_SERVER=…/selfchat-community \
///       cargo test -p selfchat-core --test community_server where_a_server_is -- --ignored
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "needs the community server's program: set SELFCHAT_TEST_COMMUNITY_SERVER"]
async fn your_devices_share_where_a_server_is() {
    use iroh::address_lookup::MemoryLookup;
    let at = |id: iroh::EndpointId, port: u16| iroh::EndpointAddr::new(id).with_ip_addr(([127, 0, 0, 1], port).into());
    let dir = tempfile::tempdir().unwrap();
    let port = free_port();
    let run = |port: u16| Server::start_with(dir.path(), &["--no-relays", "--no-dht", "--port", &port.to_string()]);
    let (server, link) = run(port);
    let link = link.expect("an owner link");
    let id = selfchat_proto::community::OwnerLink::decode(&link).unwrap().server;
    let id = selfchat_core::net::endpoint_id(&id).unwrap();

    // Only the computer is told where the server is.
    let (servers, devices) = (MemoryLookup::new(), MemoryLookup::new());
    servers.add_endpoint_info(at(id, port));
    let (computer, _c, _) = device("Alice");
    let nc = Net::start(computer.clone(), NetConfig::local(servers.clone())).await.unwrap();
    let made = nc.create_community(&link, "Book club").await.unwrap();

    let home = tempfile::tempdir().unwrap();
    let phone = Arc::new(Core::open(home.path(), Box::<MemorySecrets>::default()).unwrap());
    let (account, key_packages) = computer.link_payload().unwrap();
    let setup = phone.complete_link(&selfchat_proto::identity::DeviceKey::generate(), account, key_packages).unwrap();
    computer.finish_link("Alice's phone", &setup.cert, &setup.key_packages).unwrap();
    devices.add_endpoint_info(nc.addr());
    let np = Net::start(phone.clone(), NetConfig::local(devices)).await.unwrap();
    servers.add_endpoint_info(np.addr());
    let seen = np.community(&made.id).await.unwrap();
    assert!(!seen.offline, "the phone wasn't told where the server is");

    // It moves: the computer finds it, and the phone hears where from it.
    // Both ask while it's away, so the first answer is the old place.
    drop(server);
    let port = free_port();
    let started = Instant::now();
    while !np.community(&made.id).await.unwrap().offline {
        assert!(started.elapsed() < Duration::from_secs(60), "the phone still thinks it's there");
    }
    let (_server, _) = run(port);
    servers.set_endpoint_info(at(id, port));
    for (net, who) in [(&nc, "computer"), (&np, "phone")] {
        let started = Instant::now();
        while net.community(&made.id).await.unwrap().offline {
            assert!(started.elapsed() < Duration::from_secs(90), "the {who} doesn't find it after 90 s");
            tokio::time::sleep(Duration::from_millis(500)).await;
        }
    }
}
