//! Replacing recovery words over real iroh connections on localhost: Alice
//! has a phone and a laptop, a friend (Bob) and a group with Carol. Her
//! old words leaked. She makes new ones on her phone: her laptop follows,
//! Bob and Carol keep chatting with her, and someone holding the old words
//! gets nowhere.

use std::sync::Arc;
use std::time::Duration;

use iroh::address_lookup::MemoryLookup;
use selfchat_core::net::{DeviceCodeBoard, DeviceCodeListener, Net, NetConfig};
use selfchat_core::secrets::MemorySecrets;
use selfchat_core::Core;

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

    fn id(&self) -> String {
        self.core.state().unwrap().profile.unwrap().identity_id
    }

    fn bodies(&self, chat: &str) -> Vec<String> {
        let mut ms = self.core.messages(chat, None, 100).unwrap_or_default();
        ms.sort_by_key(|m| m.sent_at);
        ms.into_iter().map(|m| m.body).collect()
    }

    fn author_of(&self, chat: &str, body: &str) -> Option<String> {
        self.core.messages(chat, None, 100).ok()?.into_iter().find(|m| m.body == body).map(|m| m.author_id)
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
async fn alice_replaces_her_words_and_keeps_her_friends() {
    let _ = tracing_subscriber::fmt()
        .with_env_filter(std::env::var("RUST_LOG").unwrap_or_else(|_| "warn".into()))
        .with_test_writer()
        .try_init();
    let lookup = MemoryLookup::new();
    let board = DeviceCodeBoard::default();
    let mut phone = Device::new("Alice");
    let mut bob = Device::new("Bob");
    let mut carol = Device::new("Carol");
    phone.go_online(&lookup, &board).await;
    bob.go_online(&lookup, &board).await;
    carol.go_online(&lookup, &board).await;

    // Alice and Bob are friends; Bob and Carol too, and Bob's group has all three.
    let dm = phone.core.add_friend(&bob.core.friend_link().unwrap().full).unwrap().id;
    eventually("Bob gets the request", || bob.core.chats().unwrap().iter().any(|c| c.id == dm)).await;
    bob.core.approve_request(&phone.id()).unwrap();
    bob.core.add_friend(&carol.core.friend_link().unwrap().full).unwrap();
    eventually("Carol gets Bob's request", || carol.core.chats().unwrap().iter().any(|c| c.request)).await;
    carol.core.approve_request(&bob.id()).unwrap();
    phone.core.send_message(&dm, "hi Bob").unwrap();
    eventually("Bob gets it", || bob.bodies(&dm) == ["hi Bob"]).await;
    let group = bob.core.create_group_chat("Trip", &[phone.id(), carol.id()]).unwrap().id;
    eventually("the group is ready for everyone", || {
        [&phone, &bob, &carol].iter().all(|d| d.core.chats().unwrap().iter().any(|c| c.id == group && c.ready))
    })
    .await;

    // Alice adds her laptop.
    let mut laptop = Device::blank();
    let listener = DeviceCodeListener::start(laptop.core.clone(), cfg(&lookup, &board)).await.unwrap();
    lookup.set_endpoint_info(listener.addr());
    phone.net.clone().unwrap().add_device(&listener.code).await.unwrap();
    listener.finished().await;
    listener.stop().await;
    laptop.go_online(&lookup, &board).await;
    eventually("the laptop joins the chats", || {
        laptop.core.chats().unwrap().iter().filter(|c| c.ready).count() == 2
    })
    .await;

    let old_id = phone.id();
    let old_words = phone.core.recovery_words().unwrap();
    let old_code = bob.core.contacts().unwrap().into_iter().find(|c| c.identity_id == old_id).unwrap().safety_code;

    // Her words leaked: she replaces them on her phone.
    // She still trusts her laptop.
    let keep: Vec<String> = phone.core.devices().unwrap().into_iter().filter(|d| !d.this_device).map(|d| d.id).collect();
    let new_words = phone.core.replace_recovery_words(&keep).unwrap();
    assert_ne!(new_words, old_words);
    let new_id = phone.id();
    assert_ne!(new_id, old_id);
    assert!(!phone.core.state().unwrap().profile.unwrap().recovery_saved, "the new words need saving");

    // Her laptop follows.
    eventually("the laptop switches to the new words", || laptop.id() == new_id).await;
    assert_eq!(laptop.core.recovery_words().unwrap(), new_words);

    // Bob sees the same Alice under her new key, with a new safety code.
    eventually("Bob learns the new key", || bob.core.contacts().unwrap().iter().any(|c| c.identity_id == new_id)).await;
    let alice_at_bob = bob.core.contacts().unwrap().into_iter().find(|c| c.identity_id == new_id).unwrap();
    assert_eq!(alice_at_bob.name, "Alice");
    assert!(alice_at_bob.key_changed_at.is_some());
    assert_ne!(alice_at_bob.safety_code, old_code);
    assert!(!bob.core.contacts().unwrap().iter().any(|c| c.identity_id == old_id));
    assert_eq!(bob.author_of(&dm, "hi Bob").as_deref(), Some(new_id.as_str()), "her old messages are hers still");
    eventually("Carol learns it too", || carol.core.chats().unwrap().iter().any(|c| c.id == group && c.members.iter().any(|m| m.identity_id == new_id))).await;

    // Chatting carries on, both ways, on both of her devices.
    phone.core.send_message(&dm, "new words, same me").unwrap();
    eventually("Bob gets it", || bob.bodies(&dm).contains(&"new words, same me".to_string())).await;
    assert_eq!(bob.author_of(&dm, "new words, same me").as_deref(), Some(new_id.as_str()));
    bob.core.send_message(&dm, "got it").unwrap();
    eventually("the phone gets Bob's reply", || phone.bodies(&dm).contains(&"got it".to_string())).await;
    eventually("the laptop gets it too", || laptop.bodies(&dm).contains(&"got it".to_string())).await;
    carol.core.send_message(&group, "hello group").unwrap();
    eventually("Alice gets Carol's message", || phone.bodies(&group).contains(&"hello group".to_string())).await;
    laptop.core.send_message(&group, "from the laptop").unwrap();
    eventually("Carol gets the laptop's message", || carol.bodies(&group).contains(&"from the laptop".to_string())).await;
    assert_eq!(carol.author_of(&group, "from the laptop").as_deref(), Some(new_id.as_str()));

    // Someone with the old words makes a new device. Bob's app refuses it.
    let mut thief = Device::blank();
    thief.core.restore_account(&old_words.join(" "), "Alice", "#c8f542", None).unwrap();
    thief.go_online(&lookup, &board).await;
    let stolen = thief.core.add_friend(&bob.core.friend_link().unwrap().full).unwrap().id;
    thief.core.send_message(&stolen, "it's me, send money").unwrap();
    tokio::time::sleep(Duration::from_secs(3)).await;
    assert!(!bob.bodies(&dm).iter().any(|b| b.contains("send money")));
    assert!(!bob.core.chats().unwrap().iter().any(|c| c.request), "no request from the old key either");
}
