//! One account on several devices: adding a new device with a code, then
//! messages, read status and profile changes reaching all of them.

use std::sync::Arc;
use std::time::Duration;

use iroh::address_lookup::MemoryLookup;
use selfchat_core::net::{DeviceCodeBoard, DeviceCodeListener, DeviceCodeState, Net, NetConfig};
use selfchat_core::secrets::MemorySecrets;
use selfchat_core::{Core, MediaRule, MessagesFrom, OnlineTo, ProfileTo};

struct Device {
    core: Arc<Core>,
    net: Option<Arc<Net>>,
    _dir: tempfile::TempDir,
}

fn cfg(lookup: &MemoryLookup, board: &DeviceCodeBoard) -> NetConfig {
    NetConfig { link_board: Some(board.clone()), ..NetConfig::local(lookup.clone()) }
}

impl Device {
    fn blank() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let core = Arc::new(Core::open(dir.path(), Box::<MemorySecrets>::default()).unwrap());
        Self { core, net: None, _dir: dir }
    }

    fn new(name: &str) -> Self {
        let d = Self::blank();
        d.core.create_account(name, "#c8f542").unwrap();
        d
    }

    async fn go_online(&mut self, lookup: &MemoryLookup, board: &DeviceCodeBoard) {
        let net = Net::start(self.core.clone(), cfg(lookup, board)).await.unwrap();
        lookup.set_endpoint_info(net.addr());
        self.net = Some(net);
    }

    fn bodies(&self, chat: &str) -> Vec<String> {
        let mut ms = self.core.messages(chat, None, 100).unwrap_or_default();
        ms.sort_by_key(|m| m.sent_at);
        ms.into_iter().map(|m| m.body).collect()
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

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn removing_a_phone_signs_it_out_online_or_when_it_reconnects() {
    for online in [true, false] {
        let lookup = MemoryLookup::new();
        let board = DeviceCodeBoard::default();
        let mut laptop = Device::new("Alice");
        let mut phone = Device::blank();
        let (account, needed) = laptop.core.link_payload().unwrap();
        let setup = phone.core.complete_link(&selfchat_proto::identity::DeviceKey::generate(), account, needed).unwrap();
        laptop.core.finish_link("Phone", &setup.cert, &setup.key_packages).unwrap();
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
        phone.core.set_event_sink(move |event| {
            if matches!(event, selfchat_core::CoreEvent::SignedOut) {
                let _ = tx.send(());
            }
        });
        laptop.go_online(&lookup, &board).await;
        if online {
            phone.go_online(&lookup, &board).await;
        }
        laptop.core.remove_device(&setup.cert.device).unwrap();
        if !online {
            assert!(phone.core.has_account());
            phone.go_online(&lookup, &board).await;
        }
        eventually("the removed phone signs out", || rx.try_recv().is_ok()).await;
        assert!(!phone.core.has_account());
        assert!(phone.core.state().unwrap().profile.is_none());
        assert!(phone.core.recovery_words().is_err());
        assert!(laptop.core.has_account());
        assert_eq!(laptop.core.devices().unwrap().len(), 1);
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn link_a_device_and_stay_in_sync() {
    let _ = tracing_subscriber::fmt()
        .with_env_filter(std::env::var("RUST_LOG").unwrap_or_else(|_| "warn".into()))
        .with_test_writer()
        .try_init();
    let lookup = MemoryLookup::new();
    let board = DeviceCodeBoard::default();
    let mut phone = Device::new("Alice");
    let mut bob = Device::new("Bob");
    phone.go_online(&lookup, &board).await;
    bob.go_online(&lookup, &board).await;

    let id = phone.core.add_friend(&bob.core.friend_link().unwrap().full).unwrap().id;
    phone.core.send_message(&id, "first").unwrap();
    eventually("Bob gets it", || bob.bodies(&id).len() == 1).await;
    bob.core.send_message(&id, "reply").unwrap();
    eventually("Alice gets the reply", || phone.bodies(&id).len() == 2).await;

    // A new laptop shows a code; the phone types it in.
    let mut laptop = Device::blank();
    let listener = DeviceCodeListener::start(laptop.core.clone(), cfg(&lookup, &board)).await.unwrap();
    lookup.set_endpoint_info(listener.addr());
    assert_eq!(listener.state(), DeviceCodeState::Waiting);

    // A wrong code finds nothing.
    let net = phone.net.clone().unwrap();
    assert!(net.add_device("2222-2222").await.is_err());

    let name = net.add_device(&listener.code.to_lowercase()).await.unwrap();
    assert!(!name.is_empty());
    assert_eq!(listener.finished().await, DeviceCodeState::Done);
    listener.stop().await;

    // The laptop has the account and the history straight away.
    assert!(laptop.core.has_account());
    assert_eq!(laptop.core.state().unwrap().profile.unwrap().name, "Alice");
    assert_eq!(laptop.bodies(&id), vec!["first", "reply"]);
    assert_eq!(phone.core.devices().unwrap().len(), 2);
    assert_eq!(laptop.core.devices().unwrap().len(), 2);

    laptop.go_online(&lookup, &board).await;
    eventually("the laptop joins the chat", || {
        laptop.core.chats().unwrap().iter().any(|c| c.id == id && c.ready)
    })
    .await;

    // Bob's message reaches both of Alice's devices.
    bob.core.send_message(&id, "hi both").unwrap();
    eventually("the phone gets it", || phone.bodies(&id).len() == 3).await;
    eventually("the laptop gets it", || laptop.bodies(&id).len() == 3).await;

    // Sent from the laptop: Bob gets it, and the phone shows it as Alice's.
    laptop.core.send_message(&id, "from my laptop").unwrap();
    eventually("Bob gets the laptop's message", || bob.bodies(&id).len() == 4).await;
    eventually("the phone gets it too", || phone.bodies(&id).len() == 4).await;
    let on_phone = phone.core.messages(&id, None, 10).unwrap();
    let from_laptop = on_phone.iter().find(|m| m.body == "from my laptop").unwrap();
    assert!(from_laptop.mine);

    // The laptop knows it arrived before Bob reads it: a read receipt that
    // overtakes the delivery counts as both, with one time.
    eventually("the laptop shows it delivered", || {
        laptop.core.message_info(&from_laptop.id).unwrap().people.iter().any(|p| p.delivered_at.is_some())
    })
    .await;
    tokio::time::sleep(std::time::Duration::from_millis(5)).await;

    // Bob reads it: Message info on the phone says so, not only the laptop's.
    bob.core.mark_read(&id).unwrap();
    for (device, name) in [(&phone, "phone"), (&laptop, "laptop")] {
        eventually(&format!("the {name} shows Bob read it"), || {
            let info = device.core.message_info(&from_laptop.id).unwrap();
            info.people.len() == 1 && info.people[0].read_at.is_some()
        })
        .await;
    }
    // The laptop it was sent from tells the phone when it was delivered, and
    // both settle on the same times.
    eventually("both show the same times", || {
        let times = |d: &Device| {
            let r = d.core.message_info(&from_laptop.id).unwrap().people.remove(0);
            (r.stored_at, r.delivered_at, r.read_at)
        };
        times(&laptop) == times(&phone) && times(&phone).1 < times(&phone).2
    })
    .await;
    assert!(laptop.core.message_info(&from_laptop.id).unwrap().sent_here);
    assert!(!phone.core.message_info(&from_laptop.id).unwrap().sent_here);

    // Read on the laptop: read on the phone.
    bob.core.send_message(&id, "unread?").unwrap();
    eventually("both get it", || phone.bodies(&id).len() == 5 && laptop.bodies(&id).len() == 5).await;
    assert!(phone.core.chats().unwrap().iter().find(|c| c.id == id).unwrap().unread > 0);
    laptop.core.mark_read(&id).unwrap();
    eventually("the phone shows it read", || {
        phone.core.chats().unwrap().iter().find(|c| c.id == id).unwrap().unread == 0
    })
    .await;

    // Renamed on the phone: renamed on the laptop.
    phone.core.update_profile("Alice G", "#42d6f5").unwrap();
    eventually("the laptop follows", || laptop.core.state().unwrap().profile.unwrap().name == "Alice G").await;

    // Privacy settings follow you too, from either device.
    let mut settings = phone.core.state().unwrap().settings;
    settings.privacy.online_to = OnlineTo::Friends;
    settings.privacy.show_typing = false;
    settings.privacy.media_from_others = MediaRule::DontDownload;
    settings.privacy.profile_to = Some(ProfileTo::Friends);
    phone.core.update_settings(settings).unwrap();
    eventually("the laptop gets the new privacy settings", || {
        let p = laptop.core.state().unwrap().settings.privacy;
        p.online_to == OnlineTo::Friends
            && !p.show_typing
            && p.media_from_others == MediaRule::DontDownload
            && p.profile_now() == ProfileTo::Friends
            && !p.profile_to_groups
    })
    .await;
    let mut settings = laptop.core.state().unwrap().settings;
    settings.privacy.messages = Some(MessagesFrom::Off);
    laptop.core.update_settings(settings).unwrap();
    eventually("the phone gets the laptop's change", || {
        phone.core.state().unwrap().settings.privacy.messages_now() == MessagesFrom::Off
    })
    .await;
}

/// A status you choose is yours on every device, a new one too, and friends
/// see one status for all of them.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn your_status_is_the_same_on_all_your_devices() {
    use selfchat_core::{Presence, UserStatus};
    let (lookup, board) = (MemoryLookup::new(), DeviceCodeBoard::default());
    let (mut phone, mut bob, mut laptop) = (Device::new("Alice"), Device::new("Bob"), Device::blank());
    phone.core.set_on_phone(true);
    phone.go_online(&lookup, &board).await;
    bob.go_online(&lookup, &board).await;
    let id = phone.core.add_friend(&bob.core.friend_link().unwrap().full).unwrap().id;
    phone.core.send_message(&id, "hi").unwrap();
    eventually("Bob gets it", || bob.bodies(&id).len() == 1).await;
    bob.core.send_message(&id, "hello").unwrap();
    // Chosen before the laptop was added.
    phone.core.set_status(UserStatus::Away, None).unwrap();

    let (account, needed) = phone.core.link_payload().unwrap();
    let setup = laptop.core.complete_link(&selfchat_proto::identity::DeviceKey::generate(), account, needed).unwrap();
    phone.core.finish_link("Laptop", &setup.cert, &setup.key_packages).unwrap();
    laptop.go_online(&lookup, &board).await;

    let chosen = |d: &Device| d.core.state().unwrap().settings.status;
    let seen = || {
        let alice = bob.core.chats().unwrap().into_iter().find(|c| c.id == id).unwrap().members.remove(0);
        (alice.presence, alice.on_phone)
    };
    eventually("the laptop is Away too", || chosen(&laptop) == UserStatus::Away).await;
    eventually("Bob sees Away", || seen() == (Presence::Away, false)).await;

    laptop.core.set_status(UserStatus::DoNotDisturb, None).unwrap();
    eventually("the phone doesn't disturb either", || chosen(&phone) == UserStatus::DoNotDisturb).await;
    eventually("Bob sees Do not disturb", || seen().0 == Presence::Busy).await;
    // A screen saving settings it read before the change doesn't undo it.
    let mut stale = phone.core.state().unwrap().settings;
    stale.status = UserStatus::Online;
    phone.core.update_settings(stale).unwrap();
    assert_eq!(chosen(&phone), UserStatus::DoNotDisturb);

    phone.core.set_status(UserStatus::Online, None).unwrap();
    eventually("Bob sees Alice at her laptop", || seen() == (Presence::Online, false)).await;
    // She leaves the laptop and uses her phone.
    laptop.core.set_idle(true);
    eventually("Bob sees her on her phone", || seen() == (Presence::Online, true)).await;
    eventually("so does the laptop", || {
        let s = laptop.core.state().unwrap();
        (s.presence, s.on_phone) == (Presence::Online, true)
    })
    .await;
    phone.core.set_idle(true);
    eventually("Away from both", || seen().0 == Presence::Away).await;
    laptop.core.set_idle(false);
    eventually("back at the laptop", || seen() == (Presence::Online, false)).await;
    // Woken to collect mail, the phone says nothing; Invisible hides both.
    phone.core.set_woken(true);
    laptop.core.set_status(UserStatus::Invisible, None).unwrap();
    phone.core.set_woken(false);
    eventually("Bob sees her offline", || seen() == (Presence::Offline, false)).await;
}

/// Linking over the internet: the code is found on the Mainline DHT and the
/// account goes through public relays if needed.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "uses the internet: Mainline DHT and public relays"]
async fn link_over_the_dht() {
    let phone = Device::new("Alice");
    let net = Net::start(phone.core.clone(), NetConfig::default()).await.unwrap();
    let laptop = Device::blank();
    let listener = DeviceCodeListener::start(laptop.core.clone(), NetConfig::default()).await.unwrap();
    let started = std::time::Instant::now();
    let name = net.add_device(&listener.code).await.unwrap();
    println!("linked {name} in {:?}", started.elapsed());
    assert_eq!(listener.finished().await, DeviceCodeState::Done);
    assert!(laptop.core.has_account());
    listener.stop().await;
    net.shutdown().await;
}

/// Friend codes: 8 characters, signed by the person's identity, and
/// they work once.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn add_a_friend_with_a_code_that_works_once() {
    let lookup = MemoryLookup::new();
    let board = DeviceCodeBoard::default();
    let mut alice = Device::new("Alice");
    let mut bob = Device::new("Bob");
    let mut carol = Device::new("Carol");
    alice.go_online(&lookup, &board).await;
    bob.go_online(&lookup, &board).await;
    carol.go_online(&lookup, &board).await;
    let (alice_net, bob_net, carol_net) = (alice.net.clone().unwrap(), bob.net.clone().unwrap(), carol.net.clone().unwrap());

    // Alice's code is 8 characters, stays the same while it's fresh.
    let code = alice_net.friend_code(false).unwrap();
    assert_eq!(code.code.len(), 9, "7KQ2-M9XD");
    assert!(!code.used);
    assert_eq!(alice_net.friend_code(false).unwrap(), code);
    assert!(alice_net.find_friend_code(&code.code).await.is_err(), "your own code isn't a friend");

    // Bob types it in lower case without the dash, sees it's Alice and the
    // start of their safety code, and adds her.
    let typed = code.code.replace('-', "").to_lowercase();
    let found = bob_net.find_friend_code(&typed).await.unwrap();
    assert_eq!(found.name, "Alice");
    assert_eq!(found.code, code.code);
    let chat = bob.core.add_friend(&found.link).unwrap();
    assert!(chat.members[0].safety_code.starts_with(&found.safety));
    bob_net.use_friend_code(&found.code).await.unwrap();
    bob.core.send_message(&chat.id, "found you by code").unwrap();
    eventually("Alice gets it", || alice.bodies(&chat.id) == ["found you by code"]).await;

    // It worked once: Carol can't use it, and Alice's device notices.
    let err = carol_net.find_friend_code(&code.code).await.unwrap_err().to_string();
    assert!(err.contains("already been used"), "{err}");
    eventually("Alice's code shows as used", || alice_net.friend_code(false).unwrap().used).await;
    assert!(!alice_net.friend_code(true).unwrap().used, "a new code works again");

    // A record that isn't signed by the identity in its link is ignored:
    // Carol puts Alice's link under a code, signed by herself.
    let alice_link = alice.core.friend_link().unwrap().full;
    let fake = selfchat_proto::code::new_code();
    let carol_identity = selfchat_proto::identity::RecoveryWords::generate().identity();
    let txt = selfchat_proto::friend_code::record(&alice_link, "Alice", selfchat_core::now_ms() + 60_000, &carol_identity, &fake);
    board.lock().unwrap().insert(format!("friend:{fake}"), txt.join("
"));
    assert!(bob_net.find_friend_code(&fake).await.is_err(), "a record signed by someone else is refused");

    // Old 6-digit codes say to update; wrong ones say so too.
    let err = bob_net.find_friend_code("482 913").await.unwrap_err().to_string();
    assert!(err.contains("update selfchat"), "{err}");
    assert!(bob_net.find_friend_code("1234").await.is_err());
}

/// Someone who only saw the code can't use it up: a used marker counts once
/// the person it names has asked to be your friend, and otherwise the code
/// works again.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_friend_code_marked_used_by_someone_who_never_asked_comes_back() {
    let lookup = MemoryLookup::new();
    let board = DeviceCodeBoard::default();
    let mut alice = Device::new("Alice");
    let mut bob = Device::new("Bob");
    let mut mallory = Device::new("Mallory");
    alice.go_online(&lookup, &board).await;
    bob.go_online(&lookup, &board).await;
    mallory.go_online(&lookup, &board).await;
    let (alice_net, bob_net, mallory_net) = (alice.net.clone().unwrap(), bob.net.clone().unwrap(), mallory.net.clone().unwrap());

    let code = alice_net.friend_code(false).unwrap();
    // Mallory marks it used without adding Alice, then so does an app from
    // before markers were signed.
    mallory_net.use_friend_code(&code.code).await.unwrap();
    assert!(bob_net.find_friend_code(&code.code).await.is_err(), "marked used for now");
    eventually("the code works again", || board.lock().unwrap()[&format!("friend:{}", code.code)].contains("l0=")).await;
    let key = format!("friend:{}", code.code);
    board.lock().unwrap().insert(key.clone(), selfchat_proto::friend_code::used_record().join("\n"));
    eventually("it's put back at once the second time", || board.lock().unwrap()[&key].contains("l0=")).await;
    assert!(!alice_net.friend_code(false).unwrap().used);

    // Bob really adds her: now it's used.
    let found = bob_net.find_friend_code(&code.code).await.unwrap();
    let chat = bob.core.add_friend(&found.link).unwrap();
    bob_net.use_friend_code(&found.code).await.unwrap();
    bob.core.send_message(&chat.id, "it's me").unwrap();
    eventually("Alice's code shows as used", || alice_net.friend_code(false).unwrap().used).await;
    eventually("and nobody else can use it", || board.lock().unwrap()[&key].starts_with("u=1")).await;
}

/// The other way round: the phone that has the account shows a code (as a QR
/// code) and waits; the new device scans it a moment later and listens under it.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn link_a_device_that_scans_your_code() {
    let lookup = MemoryLookup::new();
    let board = DeviceCodeBoard::default();
    let mut phone = Device::new("Alice");
    phone.go_online(&lookup, &board).await;

    let code = selfchat_proto::link::new_code();
    let net = phone.net.clone().unwrap();
    let waiting = {
        let code = code.clone();
        tokio::spawn(async move { net.add_device_within(&code, Duration::from_secs(30)).await })
    };
    // Nobody has scanned it yet.
    tokio::time::sleep(Duration::from_millis(500)).await;
    assert!(!waiting.is_finished());

    let laptop = Device::blank();
    // Scanned as it reads, in whatever case.
    let listener = DeviceCodeListener::start_with(laptop.core.clone(), cfg(&lookup, &board), Some(&code.to_lowercase()))
        .await
        .unwrap();
    assert_eq!(listener.code, code);
    lookup.set_endpoint_info(listener.addr());

    let name = waiting.await.unwrap().unwrap();
    assert!(!name.is_empty());
    assert_eq!(listener.finished().await, DeviceCodeState::Done);
    listener.stop().await;
    assert_eq!(laptop.core.state().unwrap().profile.unwrap().name, "Alice");
    assert_eq!(phone.core.devices().unwrap().len(), 2);

    // Something that isn't a code is refused before anything starts.
    let other = Device::blank();
    assert!(DeviceCodeListener::start_with(other.core.clone(), cfg(&lookup, &board), Some("not a code")).await.is_err());
}

/// The app stops listening the moment the new device says it's done. That
/// must not cut off the answer the other device is still reading: on a slow
/// connection it did, so the device that sent the account reported an error
/// and never recorded the new one.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn the_sending_device_hears_back_when_the_new_one_stops_at_once() {
    let lookup = MemoryLookup::new();
    let board = DeviceCodeBoard::default();
    let mut phone = Device::new("Alice");
    phone.go_online(&lookup, &board).await;

    let laptop = Device::blank();
    let listener = DeviceCodeListener::start(laptop.core.clone(), cfg(&lookup, &board)).await.unwrap();
    lookup.set_endpoint_info(listener.addr());
    let net = phone.net.clone().unwrap();
    let code = listener.code.clone();
    let sending = tokio::spawn(async move { net.add_device(&code).await });

    // As the app does: hear "done", then stop straight away.
    assert_eq!(listener.finished().await, DeviceCodeState::Done);
    listener.stop().await;

    let name = sending.await.unwrap().expect("the sending device finishes without an error");
    assert!(!name.is_empty());
    let devices = phone.core.devices().unwrap();
    assert_eq!(devices.len(), 2);
    assert!(devices.iter().any(|d| d.name == name), "the new device is recorded by name: {devices:?}");
    assert!(laptop.core.has_account());
}

/// The account reached the new device, but the answer it sent back was lost
/// on the way (the connection dropped as it arrived), so the device that
/// sent the account never recorded the new one. Once both are online, it
/// still learns the new device's name, what it runs on, its version, and
/// that it was added from another of your devices.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_lost_link_answer_still_names_the_new_device() {
    let lookup = MemoryLookup::new();
    let board = DeviceCodeBoard::default();
    let mut computer = Device::new("Alice");
    let mut bob = Device::new("Bob");
    computer.go_online(&lookup, &board).await;
    bob.go_online(&lookup, &board).await;
    let chat = computer.core.add_friend(&bob.core.friend_link().unwrap().full).unwrap().id;
    computer.core.send_message(&chat, "first").unwrap();
    eventually("Bob gets it", || bob.bodies(&chat).len() == 1).await;

    let mut phone = Device::blank();
    let (account, key_packages) = computer.core.link_payload().unwrap();
    let key = selfchat_proto::identity::DeviceKey::generate();
    let setup = phone.core.complete_link(&key, account, key_packages).unwrap();
    // The computer never hears back: no finish_link.
    assert_eq!(computer.core.devices().unwrap().len(), 1);

    // The phone already knows what the computer runs on, from the link.
    let on_phone = phone.core.devices().unwrap();
    let computer_seen = on_phone.iter().find(|d| !d.this_device).unwrap();
    assert_eq!(computer_seen.platform.as_deref(), Some(std::env::consts::OS));
    assert!(computer_seen.version.is_some());

    phone.go_online(&lookup, &board).await;
    let phone_id = setup.cert.device.clone();
    eventually("the computer learns the phone's name, kind and version", || {
        computer.core.devices().unwrap().iter().any(|d| {
            d.id == phone_id
                && d.name == selfchat_core::this_device_name()
                && d.platform.as_deref() == Some(std::env::consts::OS)
                && d.version.as_deref() == Some(env!("CARGO_PKG_VERSION"))
                && d.signed_in == Some(selfchat_core::SignInWay::Linked)
        })
    })
    .await;

    // And it's in your chats: Bob's next message reaches it too.
    eventually("the phone joins the chat", || phone.core.chats().unwrap().iter().any(|c| c.id == chat && c.ready)).await;
    bob.core.send_message(&chat, "hi both").unwrap();
    eventually("the phone gets it", || phone.bodies(&chat).len() == 2).await;
}
