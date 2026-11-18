//! One account on several devices: linking a new device with a code, then
//! messages, read status and profile changes reaching all of them.

use std::sync::Arc;
use std::time::Duration;

use iroh::address_lookup::MemoryLookup;
use selfchat_core::net::{LinkBoard, LinkListener, LinkState, Net, NetConfig};
use selfchat_core::secrets::MemorySecrets;
use selfchat_core::Core;

struct Device {
    core: Arc<Core>,
    net: Option<Arc<Net>>,
    _dir: tempfile::TempDir,
}

fn cfg(lookup: &MemoryLookup, board: &LinkBoard) -> NetConfig {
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

    async fn go_online(&mut self, lookup: &MemoryLookup, board: &LinkBoard) {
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
async fn link_a_device_and_stay_in_sync() {
    let _ = tracing_subscriber::fmt()
        .with_env_filter(std::env::var("RUST_LOG").unwrap_or_else(|_| "warn".into()))
        .with_test_writer()
        .try_init();
    let lookup = MemoryLookup::new();
    let board = LinkBoard::default();
    let mut phone = Device::new("Adam");
    let mut thando = Device::new("Thando");
    phone.go_online(&lookup, &board).await;
    thando.go_online(&lookup, &board).await;

    let id = phone.core.add_friend(&thando.core.friend_link().unwrap().full).unwrap().id;
    phone.core.send_message(&id, "first").unwrap();
    eventually("Thando gets it", || thando.bodies(&id).len() == 1).await;
    thando.core.send_message(&id, "reply").unwrap();
    eventually("Adam gets the reply", || phone.bodies(&id).len() == 2).await;

    // A new laptop shows a code; the phone types it in.
    let mut laptop = Device::blank();
    let listener = LinkListener::start(laptop.core.clone(), cfg(&lookup, &board)).await.unwrap();
    lookup.set_endpoint_info(listener.addr());
    assert_eq!(listener.state(), LinkState::Waiting);

    // A wrong code finds nothing.
    let net = phone.net.clone().unwrap();
    assert!(net.link_device("2222-2222").await.is_err());

    let name = net.link_device(&listener.code.to_lowercase()).await.unwrap();
    assert!(!name.is_empty());
    assert_eq!(listener.finished().await, LinkState::Done);
    listener.stop().await;

    // The laptop has the account and the history straight away.
    assert!(laptop.core.has_account());
    assert_eq!(laptop.core.state().unwrap().profile.unwrap().name, "Adam");
    assert_eq!(laptop.bodies(&id), vec!["first", "reply"]);
    assert_eq!(phone.core.devices().unwrap().len(), 2);
    assert_eq!(laptop.core.devices().unwrap().len(), 2);

    laptop.go_online(&lookup, &board).await;
    eventually("the laptop joins the chat", || {
        laptop.core.chats().unwrap().iter().any(|c| c.id == id && c.ready)
    })
    .await;

    // Thando's message reaches both of Adam's devices.
    thando.core.send_message(&id, "hi both").unwrap();
    eventually("the phone gets it", || phone.bodies(&id).len() == 3).await;
    eventually("the laptop gets it", || laptop.bodies(&id).len() == 3).await;

    // Sent from the laptop: Thando gets it, and the phone shows it as Adam's.
    laptop.core.send_message(&id, "from my laptop").unwrap();
    eventually("Thando gets the laptop's message", || thando.bodies(&id).len() == 4).await;
    eventually("the phone gets it too", || phone.bodies(&id).len() == 4).await;
    let on_phone = phone.core.messages(&id, None, 10).unwrap();
    assert!(on_phone.iter().find(|m| m.body == "from my laptop").unwrap().mine);

    // Read on the laptop: read on the phone.
    thando.core.send_message(&id, "unread?").unwrap();
    eventually("both get it", || phone.bodies(&id).len() == 5 && laptop.bodies(&id).len() == 5).await;
    assert!(phone.core.chats().unwrap().iter().find(|c| c.id == id).unwrap().unread > 0);
    laptop.core.mark_read(&id).unwrap();
    eventually("the phone shows it read", || {
        phone.core.chats().unwrap().iter().find(|c| c.id == id).unwrap().unread == 0
    })
    .await;

    // Renamed on the phone: renamed on the laptop.
    phone.core.update_profile("Adam G", "#42d6f5").unwrap();
    eventually("the laptop follows", || laptop.core.state().unwrap().profile.unwrap().name == "Adam G").await;
}

/// Linking over the internet: the code is found on the Mainline DHT and the
/// account goes through public relays if needed.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "uses the internet: Mainline DHT and public relays"]
async fn link_over_the_dht() {
    let phone = Device::new("Adam");
    let net = Net::start(phone.core.clone(), NetConfig::default()).await.unwrap();
    let laptop = Device::blank();
    let listener = LinkListener::start(laptop.core.clone(), NetConfig::default()).await.unwrap();
    let started = std::time::Instant::now();
    let name = net.link_device(&listener.code).await.unwrap();
    println!("linked {name} in {:?}", started.elapsed());
    assert_eq!(listener.finished().await, LinkState::Done);
    assert!(laptop.core.has_account());
    listener.stop().await;
    net.shutdown().await;
}
