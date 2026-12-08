//! Group calls over real iroh connections on localhost: three to five (and
//! a sixth) devices, each with a fake microphone (a tone) and fake speakers
//! (a recording). No relays, DHT or mDNS, and no real audio devices.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use iroh::address_lookup::MemoryLookup;
use selfchat_core::audio::{rms, AudioDevice, AudioPorts, Speaker, FRAME_10MS};
use selfchat_core::net::{Net, NetConfig};
use selfchat_core::secrets::MemorySecrets;
use selfchat_core::{CallOutcome, CallState, ChatSummary, Core};

/// A microphone that hums a tone that comes and goes, like speech, and
/// speakers that record what they play. Both run in real time.
#[derive(Clone, Default)]
struct FakeAudio {
    heard: Arc<Mutex<Vec<f32>>>,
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

struct Device {
    name: &'static str,
    core: Arc<Core>,
    net: Option<Arc<Net>>,
    audio: FakeAudio,
    _dir: tempfile::TempDir,
}

impl Device {
    fn new(name: &'static str) -> Self {
        let dir = tempfile::tempdir().unwrap();
        let core = Arc::new(Core::open(dir.path(), Box::<MemorySecrets>::default()).unwrap());
        core.create_account(name, "#c8f542").unwrap();
        Self { name, core, net: None, audio: FakeAudio::default(), _dir: dir }
    }

    async fn go_online(&mut self, lookup: &MemoryLookup, ring_secs: u64) {
        let cfg = NetConfig {
            ring_for: Duration::from_secs(ring_secs),
            silent_for: Duration::from_secs(4),
            reconnect_for: Duration::from_secs(6),
            ..NetConfig::local(lookup.clone())
        };
        let net = Net::start(self.core.clone(), cfg).await.unwrap();
        net.set_audio_device(Arc::new(self.audio.clone()));
        lookup.set_endpoint_info(net.addr());
        self.net = Some(net);
    }

    fn net(&self) -> &Arc<Net> {
        self.net.as_ref().unwrap()
    }

    fn id(&self) -> String {
        self.core.state().unwrap().profile.unwrap().identity_id
    }

    fn state(&self) -> Option<CallState> {
        self.net().current_call().map(|c| c.state)
    }

    fn chat(&self, id: &str) -> Option<ChatSummary> {
        self.core.chats().unwrap().into_iter().find(|c| c.id == id)
    }

    /// How many other devices this one is connected to in its call.
    fn connections(&self) -> usize {
        self.net().call_stats().map_or(0, |s| s.connections.len())
    }

    /// People shown in the group's call, from its messages.
    fn going(&self, chat: &str) -> Option<usize> {
        self.chat(chat).and_then(|c| c.group_call).map(|g| g.people.len())
    }

    /// Call records in a chat, oldest first: (summary, outcome, mine).
    fn calls(&self, chat: &str) -> Vec<(String, CallOutcome, bool)> {
        let mut ms = self.core.messages(chat, None, 100).unwrap_or_default();
        ms.sort_by_key(|m| m.sent_at);
        ms.into_iter().filter_map(|m| m.call.map(|c| (m.body, c.outcome, m.mine))).collect()
    }
}

async fn eventually(what: &str, mut f: impl FnMut() -> bool) {
    // Up to a minute, three on CI: a ceiling, not a wait, so fast machines
    // don't notice it, and the slow CI runner (five devices sending audio on
    // one small machine) has room.
    let tries = if std::env::var_os("CI").is_some() { 1800 } else { 600 };
    for _ in 0..tries {
        if f() {
            return;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    panic!("timed out waiting for: {what}");
}

/// Each of these tests runs up to five devices sending audio. Run together
/// on a slow machine they starve each other until calls drop for silence, so
/// they take turns: hold the guard for the whole test.
static ONE_AT_A_TIME: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

async fn take_turn() -> tokio::sync::MutexGuard<'static, ()> {
    ONE_AT_A_TIME.lock().await
}

fn logs() {
    let _ = tracing_subscriber::fmt()
        .with_env_filter(std::env::var("RUST_LOG").unwrap_or_else(|_| "warn".into()))
        .with_test_writer()
        .try_init();
}

/// A group called "Pals" of everyone, made by the first, who is friends with
/// the rest. Returns once every device has it set up.
async fn group_of(names: &[&'static str], ring_secs: u64) -> (Vec<Device>, String) {
    let lookup = MemoryLookup::new();
    let mut devices: Vec<Device> = names.iter().map(|n| Device::new(n)).collect();
    for d in &mut devices {
        d.go_online(&lookup, ring_secs).await;
    }
    let ids: Vec<String> = devices.iter().map(Device::id).collect();
    for i in 1..devices.len() {
        let chat = devices[0].core.add_friend(&devices[i].core.friend_link().unwrap().full).unwrap();
        eventually("the friend request arrives", || devices[i].chat(&chat.id).is_some_and(|c| c.request)).await;
        devices[i].core.approve_request(&ids[0]).unwrap();
    }
    let group = devices[0].core.create_group_chat("Pals", &ids[1..]).unwrap().id;
    devices[0].core.send_message(&group, "hi all").unwrap();
    eventually("everyone is in the group", || devices.iter().all(|d| d.chat(&group).is_some_and(|c| c.ready))).await;
    (devices, group)
}

fn by_name<'a>(devices: &'a [Device], name: &str) -> &'a Device {
    devices.iter().find(|d| d.name == name).unwrap()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn group_call_rings_everyone_and_the_last_to_leave_ends_it() {
    let _turn = take_turn().await;
    logs();
    let (devices, group) = group_of(&["Alice", "Bob", "Carol"], 30).await;
    let (alice, bob, carol) = (by_name(&devices, "Alice"), by_name(&devices, "Bob"), by_name(&devices, "Carol"));
    assert!(alice.chat(&group).unwrap().group_call.is_none());

    // The group's call button rings everyone once.
    let call = alice.net().start_call(&group).await.unwrap();
    assert!(call.group && call.outgoing);
    assert_eq!(call.friend_name, "Pals");
    eventually("Bob and Carol ring", || bob.state() == Some(CallState::Ringing) && carol.state() == Some(CallState::Ringing)).await;
    let ringing = bob.net().current_call().unwrap();
    assert!(ringing.group && !ringing.outgoing);
    assert_eq!((ringing.chat_id.as_str(), ringing.friend_name.as_str()), (group.as_str(), "Pals"));
    assert_eq!(ringing.friend_id, alice.id(), "the ring says who called");
    assert!(alice.net().start_call(&group).await.is_err(), "one call at a time");

    // Carol declining doesn't end the call for the others.
    carol.net().decline_call();
    assert!(carol.state().is_none());
    tokio::time::sleep(Duration::from_millis(500)).await;
    assert_eq!(alice.state(), Some(CallState::Ringing), "Bob is still ringing");

    bob.net().answer_call().await.unwrap();
    eventually("Alice and Bob are talking", || alice.state() == Some(CallState::Active) && bob.state() == Some(CallState::Active)).await;
    eventually("they hear each other", || alice.audio.loudness(1000) > 0.03 && bob.audio.loudness(1000) > 0.03).await;
    eventually("everyone is told who's in", || [alice, bob, carol].iter().all(|d| d.going(&group) == Some(2))).await;
    let join = carol.chat(&group).unwrap().group_call.unwrap();
    assert!(!join.full && join.people.contains(&alice.id()) && join.people.contains(&bob.id()));
    assert_eq!(join.call, call.id);

    // Carol missed the ring but joins late, through anyone in the call.
    let joined = carol.net().join_call(&group).await.unwrap();
    assert_eq!((joined.id.as_str(), joined.group, joined.state), (call.id.as_str(), true, CallState::Active));
    eventually("all three are connected to each other", || [alice, bob, carol].iter().all(|d| d.connections() == 2)).await;
    eventually("everyone is told", || [alice, bob, carol].iter().all(|d| d.going(&group) == Some(3))).await;
    eventually("they all hear everyone", || [alice, bob, carol].iter().all(|d| d.audio.loudness(1000) > 0.03)).await;
    for d in [alice, bob, carol] {
        let info = d.net().current_call().unwrap();
        assert_eq!(info.people.len(), 2, "{} sees the others", d.name);
        eventually("each connection brings audio", || {
            d.net().call_stats().is_some_and(|s| s.connections.len() == 2 && s.connections.iter().all(|c| c.audio_received > 20))
        })
        .await;
    }
    // Who's talking is told per person.
    eventually("Alice sees who is talking", || {
        alice.net().call_levels().is_some_and(|l| l.them && !l.talking.is_empty() && l.talking.len() <= 2)
    })
    .await;

    // Bob mutes: the others see his badge.
    bob.net().set_microphone(false);
    eventually("Alice sees Bob muted", || {
        alice.net().current_call().unwrap().people.iter().any(|p| p.identity == bob.id() && p.muted && !p.deafened)
    })
    .await;
    bob.net().set_deafened(true);
    eventually("Carol sees Bob's sound off", || {
        carol.net().current_call().unwrap().people.iter().any(|p| p.identity == bob.id() && p.deafened)
    })
    .await;
    bob.net().set_deafened(false);
    bob.net().set_microphone(true);

    // Bob leaves: it goes on for Alice and Carol.
    bob.net().hang_up();
    eventually("Bob is out", || bob.state().is_none()).await;
    eventually("Alice and Carol stay, with one connection each", || {
        alice.connections() == 1 && carol.connections() == 1 && alice.state() == Some(CallState::Active) && carol.state() == Some(CallState::Active)
    })
    .await;
    eventually("everyone is told Bob left", || [alice, bob, carol].iter().all(|d| d.going(&group) == Some(2))).await;
    assert!(alice.calls(&group).is_empty(), "no record while the call goes on");
    eventually("Alice and Carol still hear each other", || alice.audio.loudness(500) > 0.03 && carol.audio.loudness(500) > 0.03).await;
    // Bob can come back.
    bob.net().join_call(&group).await.unwrap();
    eventually("Bob is back", || [alice, bob, carol].iter().all(|d| d.connections() == 2)).await;
    bob.net().hang_up();
    eventually("Bob is out again", || bob.state().is_none() && alice.connections() == 1).await;

    // Carol leaves; Alice is the last, and the call ends.
    carol.net().hang_up();
    eventually("the call ends for everyone", || alice.state().is_none() && carol.state().is_none()).await;
    eventually("the group shows no call", || [alice, bob, carol].iter().all(|d| d.chat(&group).unwrap().group_call.is_none())).await;
    eventually("each chat shows it once", || [alice, bob, carol].iter().all(|d| d.calls(&group).len() == 1)).await;
    for d in [alice, bob, carol] {
        let (body, outcome, _) = d.calls(&group).remove(0);
        assert_eq!(outcome, CallOutcome::Answered, "{}", d.name);
        assert!(body.starts_with("Group call, "), "{body}");
    }
    assert!(alice.net().join_call(&group).await.is_err(), "there's no call to join now");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn group_call_gets_a_dropped_person_back() {
    let _turn = take_turn().await;
    logs();
    let (mut devices, group) = group_of(&["Alice", "Bob", "Carol"], 30).await;
    {
        let (alice, bob, carol) = (by_name(&devices, "Alice"), by_name(&devices, "Bob"), by_name(&devices, "Carol"));
        alice.net().start_call(&group).await.unwrap();
        eventually("Bob and Carol ring", || bob.state() == Some(CallState::Ringing) && carol.state() == Some(CallState::Ringing)).await;
        bob.net().answer_call().await.unwrap();
        carol.net().answer_call().await.unwrap();
        eventually("all three are connected", || [alice, bob, carol].iter().all(|d| d.connections() == 2)).await;

        // Bob's network blinks: everyone gets him back, and the call goes on.
        bob.net().drop_call_connections();
        eventually("all three are connected again", || {
            [alice, bob, carol].iter().all(|d| {
                d.connections() == 2
                    && d.net().current_call().is_some_and(|c| !c.reconnecting && c.people.len() == 2 && c.people.iter().all(|p| !p.reconnecting))
            })
        })
        .await;
        eventually("they all hear everyone", || [alice, bob, carol].iter().all(|d| d.audio.loudness(1000) > 0.03)).await;
    }

    // Bob's device goes away: he shows as reconnecting, then he's gone.
    let bob_at = devices.iter().position(|d| d.name == "Bob").unwrap();
    let mut bob = devices.remove(bob_at);
    let bob_id = bob.id();
    let gone = bob.net.take().unwrap();
    gone.drop_call_connections();
    gone.shutdown().await;
    let (alice, carol) = (by_name(&devices, "Alice"), by_name(&devices, "Carol"));
    eventually("Alice sees Bob reconnecting", || {
        alice.net().current_call().is_some_and(|c| !c.reconnecting && c.people.iter().any(|p| p.identity == bob_id && p.reconnecting))
    })
    .await;
    eventually("then Bob is out of the call", || {
        [alice, carol].iter().all(|d| d.net().current_call().is_some_and(|c| c.people.len() == 1 && c.people[0].identity != bob_id))
    })
    .await;
    alice.net().hang_up();
    carol.net().hang_up();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn group_call_late_join_and_a_full_call_of_five() {
    let _turn = take_turn().await;
    logs();
    let (devices, group) = group_of(&["Alice", "Bob", "Carol", "Dave", "Erin", "Frank"], 60).await;
    let by = |n: &str| by_name(&devices, n);
    let (alice, bob, carol, dave, erin, frank) = (by("Alice"), by("Bob"), by("Carol"), by("Dave"), by("Erin"), by("Frank"));

    alice.net().start_call(&group).await.unwrap();
    eventually("everyone rings", || devices[1..].iter().all(|d| d.state() == Some(CallState::Ringing))).await;
    bob.net().answer_call().await.unwrap();
    carol.net().answer_call().await.unwrap();
    dave.net().answer_call().await.unwrap();
    eventually("four people are connected to each other", || {
        [alice, bob, carol, dave].iter().all(|d| d.connections() == 3) && [alice, bob, carol, dave].iter().all(|d| d.going(&group) == Some(4))
    })
    .await;

    // Erin answers last and joins the fifth place, connecting to all four.
    erin.net().answer_call().await.unwrap();
    eventually("five people, four connections each", || {
        [alice, bob, carol, dave, erin].iter().all(|d| d.connections() == 4)
    })
    .await;
    eventually("everyone is told", || devices.iter().all(|d| d.going(&group) == Some(5))).await;
    assert!(frank.chat(&group).unwrap().group_call.unwrap().full, "the group sees the call is full");
    eventually("everyone hears everyone", || [alice, bob, carol, dave, erin].iter().all(|d| d.audio.loudness(1000) > 0.03)).await;

    // A sixth person, still ringing, can't get in.
    let err = frank.net().answer_call().await.unwrap_err().to_string();
    assert_eq!(err, "This call is full.");
    assert!(frank.state().is_none());
    let err = frank.net().join_call(&group).await.unwrap_err().to_string();
    assert_eq!(err, "This call is full.");
    tokio::time::sleep(Duration::from_millis(500)).await;
    assert!([alice, bob, carol, dave, erin].iter().all(|d| d.connections() == 4), "the five are undisturbed");

    // Someone leaves and the sixth takes the place.
    dave.net().hang_up();
    eventually("Dave is out and the others have three connections", || {
        dave.state().is_none() && [alice, bob, carol, erin].iter().all(|d| d.connections() == 3)
    })
    .await;
    eventually("the group sees room", || frank.chat(&group).and_then(|c| c.group_call).is_some_and(|g| g.people.len() == 4 && !g.full)).await;
    frank.net().join_call(&group).await.unwrap();
    eventually("Frank is connected to the four", || {
        frank.connections() == 4 && [alice, bob, carol, erin].iter().all(|d| d.connections() == 4)
    })
    .await;

    // Everyone leaves; the last to go ends it.
    for d in [alice, bob, carol, erin, frank] {
        d.net().hang_up();
    }
    eventually("everyone is out", || devices.iter().all(|d| d.state().is_none())).await;
    eventually("no call is going", || devices.iter().all(|d| d.chat(&group).unwrap().group_call.is_none())).await;
    eventually("one record of the call in each chat", || devices.iter().all(|d| d.calls(&group).len() == 1)).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn group_call_nobody_answers_and_four_people_talk() {
    let _turn = take_turn().await;
    logs();
    let (devices, group) = group_of(&["Alice", "Bob", "Carol", "Dave"], 4).await;
    let (alice, bob, carol, dave) = (by_name(&devices, "Alice"), by_name(&devices, "Bob"), by_name(&devices, "Carol"), by_name(&devices, "Dave"));

    // Nobody answers: it rings out (4 s in tests) and everyone sees a missed call.
    alice.net().start_call(&group).await.unwrap();
    eventually("they ring", || devices[1..].iter().all(|d| d.state() == Some(CallState::Ringing))).await;
    eventually("it rings out for Alice", || alice.state().is_none()).await;
    eventually("and stops for the others", || devices[1..].iter().all(|d| d.state().is_none())).await;
    eventually("everyone sees it", || devices.iter().all(|d| d.calls(&group).len() == 1)).await;
    assert_eq!(alice.calls(&group)[0].0, "Group call, no answer");
    assert_eq!(bob.calls(&group)[0].0, "Missed group call");
    assert!(devices.iter().all(|d| d.chat(&group).unwrap().group_call.is_none()));

    // Bob calls, only Carol answers; Dave misses the ring and joins late
    // while Bob and Carol talk, then everyone but Dave leaves and he's last.
    bob.net().start_call(&group).await.unwrap();
    eventually("they ring", || [alice, carol, dave].iter().all(|d| d.state() == Some(CallState::Ringing))).await;
    carol.net().answer_call().await.unwrap();
    eventually("Bob and Carol talk", || bob.connections() == 1 && carol.connections() == 1).await;
    eventually("Alice and Dave hear a call is going", || alice.going(&group) == Some(2) && dave.going(&group) == Some(2)).await;
    // The ring ends for those who didn't answer, the call goes on.
    eventually("the ring stops", || alice.state().is_none() && dave.state().is_none()).await;
    assert_eq!(bob.state(), Some(CallState::Active));
    dave.net().join_call(&group).await.unwrap();
    alice.net().join_call(&group).await.unwrap();
    eventually("four connected", || devices.iter().all(|d| d.connections() == 3)).await;
    eventually("all hear all", || devices.iter().all(|d| d.audio.loudness(1000) > 0.03)).await;
    // Call details fill in over a few seconds of audio, slower on a busy machine.
    eventually("Dave's call details fill in", || {
        dave.net().call_stats().is_some_and(|s| s.rtt_ms.is_some() && s.send_kbps > 10.0 && s.receive_kbps > 30.0)
    })
    .await;
    let stats = dave.net().call_stats().unwrap();
    assert_eq!(stats.connections.len(), 3);
    assert!(stats.connections.iter().all(|c| c.direct == Some(true)), "{stats:?}");

    for d in [bob, carol, alice] {
        d.net().hang_up();
    }
    eventually("Dave is alone, and the call ends", || dave.state().is_none()).await;
    eventually("one record", || devices.iter().all(|d| d.calls(&group).len() == 2)).await;
    assert!(dave.calls(&group)[1].0.starts_with("Group call, "));
}
