//! Two and three devices messaging each other over real iroh connections on
//! localhost, with MLS end to end. No relays, DHT or mDNS: each side learns
//! the others' addresses from a shared in-memory lookup.

use std::sync::Arc;
use std::time::Duration;

use iroh::address_lookup::MemoryLookup;
use selfchat_core::net::{Net, NetConfig};
use selfchat_core::secrets::MemorySecrets;
use selfchat_core::{ChatSummary, Core, MessageStatus};

struct Device {
    core: Arc<Core>,
    net: Option<Arc<Net>>,
    _dir: tempfile::TempDir,
}

impl Device {
    fn new(name: &str) -> Self {
        let dir = tempfile::tempdir().unwrap();
        let core = Arc::new(Core::open(dir.path(), Box::<MemorySecrets>::default()).unwrap());
        core.create_account(name, "#c8f542").unwrap();
        Self { core, net: None, _dir: dir }
    }

    async fn go_online(&mut self, lookup: &MemoryLookup) {
        let net = Net::start(self.core.clone(), NetConfig::local(lookup.clone())).await.unwrap();
        lookup.set_endpoint_info(net.addr());
        self.net = Some(net);
    }

    async fn go_offline(&mut self) {
        if let Some(n) = self.net.take() {
            n.shutdown().await;
        }
    }

    fn chat(&self, id: &str) -> Option<ChatSummary> {
        self.core.chats().unwrap().into_iter().find(|c| c.id == id)
    }

    fn bodies(&self, chat: &str) -> Vec<String> {
        self.core
            .messages(chat, None, 100)
            .map(|ms| ms.into_iter().map(|m| m.body).collect())
            .unwrap_or_default()
    }
}

/// Polls until `f` holds, or fails after 20 seconds.
async fn eventually(what: &str, mut f: impl FnMut() -> bool) {
    for _ in 0..200 {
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

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn two_people_chat_over_iroh() {
    logs();
    let lookup = MemoryLookup::new();
    let mut adam = Device::new("Adam");
    let mut thando = Device::new("Thando");
    adam.go_online(&lookup).await;
    thando.go_online(&lookup).await;

    // Adam pastes Thando's link. Thando never adds Adam by hand.
    let chat = adam.core.add_friend(&thando.core.friend_link().unwrap().full).unwrap();
    let id = chat.id.clone();
    let sent = adam.core.send_message(&id, "hello from Adam").unwrap();
    assert_eq!(sent.status, MessageStatus::Waiting);

    eventually("Thando gets the message", || thando.bodies(&id) == vec!["hello from Adam"]).await;
    let t_chat = thando.chat(&id).unwrap();
    assert_eq!(t_chat.title, "Adam", "Thando learns Adam's name from the Welcome");
    eventually("Adam learns Thando's name from his profile", || adam.chat(&id).unwrap().title == "Thando").await;
    assert!(t_chat.ready);
    assert_eq!(t_chat.unread, 1);

    eventually("Adam sees Delivered", || {
        adam.core.messages(&id, None, 10).unwrap()[0].status == MessageStatus::Delivered
    })
    .await;

    // Thando reads and replies; Adam sees Read and the reply.
    thando.core.mark_read(&id).unwrap();
    thando.core.send_message(&id, "hi Adam!").unwrap();
    eventually("Adam gets the reply", || adam.bodies(&id).len() == 2).await;
    eventually("Adam sees Read", || adam.core.messages(&id, None, 10).unwrap()[0].status == MessageStatus::Read).await;
    assert_eq!(adam.chat(&id).unwrap().members[0].safety_code, thando.chat(&id).unwrap().members[0].safety_code);

    // Thando goes offline; Adam's next message waits, then arrives later.
    thando.go_offline().await;
    adam.core.send_message(&id, "are you there?").unwrap();
    tokio::time::sleep(Duration::from_secs(1)).await;
    assert_eq!(adam.core.messages(&id, None, 10).unwrap()[2].status, MessageStatus::Waiting);
    thando.go_online(&lookup).await;
    eventually("Thando gets it after coming back", || thando.bodies(&id).len() == 3).await;
    eventually("then it shows Delivered", || {
        adam.core.messages(&id, None, 10).unwrap()[2].status == MessageStatus::Delivered
    })
    .await;

    // Names travel: Thando renames and Adam's chat follows.
    thando.core.update_profile("Thando M", "#42d6f5").unwrap();
    eventually("Adam sees the new name", || adam.chat(&id).unwrap().title == "Thando M").await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn both_add_each_other_at_once() {
    let lookup = MemoryLookup::new();
    let mut a = Device::new("A");
    let mut b = Device::new("B");
    a.go_online(&lookup).await;
    b.go_online(&lookup).await;
    let id = a.core.add_friend(&b.core.friend_link().unwrap().full).unwrap().id;
    b.core.add_friend(&a.core.friend_link().unwrap().full).unwrap();
    a.core.send_message(&id, "one").unwrap();
    b.core.send_message(&id, "two").unwrap();
    eventually("both see both messages", || a.bodies(&id).len() == 2 && b.bodies(&id).len() == 2).await;
    // After converging, later messages still flow both ways.
    a.core.send_message(&id, "three").unwrap();
    b.core.send_message(&id, "four").unwrap();
    eventually("both see all four", || a.bodies(&id).len() == 4 && b.bodies(&id).len() == 4).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn group_chat_add_and_remove() {
    let lookup = MemoryLookup::new();
    let mut a = Device::new("Adam");
    let mut b = Device::new("Bongi");
    let mut c = Device::new("Cara");
    for d in [&mut a, &mut b, &mut c] {
        d.go_online(&lookup).await;
    }
    let b_id = a.core.add_friend(&b.core.friend_link().unwrap().full).unwrap().members[0].identity_id.clone();
    let c_id = a.core.add_friend(&c.core.friend_link().unwrap().full).unwrap().members[0].identity_id.clone();

    let group = a.core.create_group_chat("Braai club", std::slice::from_ref(&b_id)).unwrap();
    let id = group.id.clone();
    a.core.send_message(&id, "welcome to the braai club").unwrap();
    eventually("Bongi joins and reads", || b.bodies(&id) == vec!["welcome to the braai club"]).await;
    assert_eq!(b.chat(&id).unwrap().title, "Braai club");

    // Adam adds Cara; she gets messages from then on, from both others.
    a.core.add_to_group(&id, &c_id).unwrap();
    eventually("Cara joins", || c.chat(&id).is_some_and(|ch| ch.ready)).await;
    b.core.send_message(&id, "hi Cara").unwrap();
    eventually("Cara hears Bongi", || c.bodies(&id).contains(&"hi Cara".to_string())).await;
    eventually("Adam hears Bongi", || a.bodies(&id).contains(&"hi Cara".to_string())).await;
    eventually("everyone knows everyone", || {
        c.chat(&id).unwrap().members.len() == 2 && b.chat(&id).unwrap().members.len() == 2
    })
    .await;

    // Adam removes Cara: she sees she left, and stops getting messages.
    a.core.remove_from_group(&id, &c_id).unwrap();
    eventually("Cara is out", || c.chat(&id).unwrap().left).await;
    a.core.send_message(&id, "just us now").unwrap();
    eventually("Bongi gets it", || b.bodies(&id).contains(&"just us now".to_string())).await;
    tokio::time::sleep(Duration::from_secs(1)).await;
    assert!(!c.bodies(&id).contains(&"just us now".to_string()));
    assert!(c.core.send_message(&id, "hello?").is_err());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn status_reaches_friends() {
    use selfchat_core::{Presence, UserStatus};
    let lookup = MemoryLookup::new();
    let mut adam = Device::new("Adam");
    let mut thando = Device::new("Thando");
    adam.go_online(&lookup).await;
    thando.go_online(&lookup).await;
    let id = adam.core.add_friend(&thando.core.friend_link().unwrap().full).unwrap().id;
    adam.core.send_message(&id, "hi").unwrap();
    eventually("Thando has the chat", || thando.chat(&id).is_some()).await;
    let presence = |d: &Device| d.chat(&id).unwrap().members[0].presence;

    thando.core.set_status(UserStatus::DoNotDisturb, None).unwrap();
    eventually("Adam sees Do not disturb", || presence(&adam) == Presence::Busy).await;
    thando.core.set_status(UserStatus::Invisible, None).unwrap();
    eventually("Adam sees Thando offline", || presence(&adam) == Presence::Offline).await;
    thando.core.set_status(UserStatus::Online, None).unwrap();
    thando.core.set_idle(true);
    eventually("Adam sees Away when Thando is idle", || presence(&adam) == Presence::Away).await;
    thando.core.set_idle(false);
    eventually("and Online again", || presence(&adam) == Presence::Online).await;
    // A status with an end time runs out on its own.
    thando.core.set_status(UserStatus::DoNotDisturb, Some(selfchat_core::now_ms() - 1)).unwrap();
    assert_eq!(thando.core.my_presence(), Presence::Online);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn typing_shows_and_clears() {
    let lookup = MemoryLookup::new();
    let mut adam = Device::new("Adam");
    let mut thando = Device::new("Thando");
    adam.go_online(&lookup).await;
    thando.go_online(&lookup).await;
    let id = adam.core.add_friend(&thando.core.friend_link().unwrap().full).unwrap().id;
    adam.core.send_message(&id, "hi").unwrap();
    eventually("Thando gets it", || thando.bodies(&id).len() == 1).await;

    let net = adam.net.clone().unwrap();
    net.send_typing(&id, true);
    eventually("Thando sees Adam typing", || thando.core.typing_in(&id).unwrap() == vec!["Adam"]).await;
    net.send_typing(&id, false);
    eventually("and stop", || thando.core.typing_in(&id).unwrap().is_empty()).await;

    // A message clears it too.
    net.send_typing(&id, true);
    eventually("typing again", || !thando.core.typing_in(&id).unwrap().is_empty()).await;
    adam.core.send_message(&id, "done").unwrap();
    eventually("cleared by the message", || {
        thando.bodies(&id).len() == 2 && thando.core.typing_in(&id).unwrap().is_empty()
    })
    .await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn profile_pictures_reach_friends() {
    let lookup = MemoryLookup::new();
    let mut adam = Device::new("Adam");
    let mut thando = Device::new("Thando");
    adam.go_online(&lookup).await;
    thando.go_online(&lookup).await;
    let id = adam.core.add_friend(&thando.core.friend_link().unwrap().full).unwrap().id;
    adam.core.send_message(&id, "hi").unwrap();
    eventually("Thando gets it", || thando.bodies(&id).len() == 1).await;

    let pic = "data:image/png;base64,iVBORw0KGgo=".to_string();
    assert!(adam.core.set_avatar(Some("data:text/html;base64,PGI+".into())).is_err());
    adam.core.set_avatar(Some(pic.clone())).unwrap();
    let adam_of = |t: &Device| t.core.chats().unwrap().iter().find(|c| c.id == id).unwrap().members[0].avatar.clone();
    eventually("Thando sees Adam's picture", || adam_of(&thando) == Some(pic.clone())).await;

    // Renaming keeps the picture; removing it removes it.
    adam.core.update_profile("Adam G", "#c8f542").unwrap();
    eventually("renamed", || thando.chat(&id).unwrap().title == "Adam G").await;
    assert_eq!(adam_of(&thando), Some(pic.clone()));
    adam.core.set_avatar(None).unwrap();
    eventually("picture removed", || adam_of(&thando).is_none()).await;
}
