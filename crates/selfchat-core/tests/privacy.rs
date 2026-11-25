//! Privacy settings over real iroh connections on localhost: friend
//! requests from friends of friends only, with who you both know, and
//! direct messages from people who aren't friends turned off.

use std::sync::Arc;
use std::time::Duration;

use iroh::address_lookup::MemoryLookup;
use selfchat_core::net::{Net, NetConfig};
use selfchat_core::secrets::MemorySecrets;
use selfchat_core::{Core, MessagesFrom, PrivacySettings, RequestSwitches};

struct Device {
    core: Arc<Core>,
    _net: Arc<Net>,
    _dir: tempfile::TempDir,
}

impl Device {
    async fn new(name: &str, lookup: &MemoryLookup) -> Self {
        let dir = tempfile::tempdir().unwrap();
        let core = Arc::new(Core::open(dir.path(), Box::<MemorySecrets>::default()).unwrap());
        core.create_account(name, "#c8f542").unwrap();
        let net = Net::start(core.clone(), NetConfig::local(lookup.clone())).await.unwrap();
        lookup.set_endpoint_info(net.addr());
        Self { core, _net: net, _dir: dir }
    }

    fn id(&self) -> String {
        self.core.state().unwrap().profile.unwrap().identity_id
    }

    fn privacy(&self, f: impl Fn(&mut PrivacySettings)) {
        let mut s = self.core.state().unwrap().settings;
        f(&mut s.privacy);
        self.core.update_settings(s).unwrap();
    }

    fn requests_from(&self, other: &Device) -> bool {
        let them = other.id();
        self.core.chats().unwrap().iter().any(|c| c.request && c.members.iter().any(|m| m.identity_id == them))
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

async fn befriend(a: &Device, b: &Device) {
    let chat = a.core.add_friend(&b.core.friend_link().unwrap().full).unwrap();
    eventually("the request arrives", || b.core.chats().unwrap().iter().any(|c| c.id == chat.id && c.request)).await;
    b.core.approve_request(&a.id()).unwrap();
    eventually("the chat is ready", || {
        [&a.core, &b.core].iter().all(|c| c.chats().unwrap().iter().any(|x| x.id == chat.id && x.ready))
    })
    .await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn friends_of_friends_get_in_and_show_who_you_both_know() {
    let lookup = MemoryLookup::new();
    let alice = Device::new("Alice", &lookup).await;
    let bob = Device::new("Bob", &lookup).await;
    let carol = Device::new("Carol", &lookup).await;
    let dave = Device::new("Dave", &lookup).await;
    // Bob is friends with Alice and with Carol, and vouches for both.
    befriend(&bob, &alice).await;
    befriend(&bob, &carol).await;
    bob.core.send_vouches();
    alice.core.send_vouches();
    carol.core.send_vouches();
    // The vouches travel in the direct chats.
    tokio::time::sleep(Duration::from_secs(2)).await;

    // Carol takes requests from friends of friends only.
    carol.privacy(|p| p.requests = Some(RequestSwitches { link: false, friends_of_friends: true, groups: false }));

    // Dave knows nobody Carol knows: his request goes nowhere.
    dave.core.add_friend(&carol.core.friend_link().unwrap().full).unwrap();
    tokio::time::sleep(Duration::from_secs(3)).await;
    assert!(!carol.requests_from(&dave), "a stranger with only the link is refused");

    // Alice is Bob's friend: her request arrives, saying Carol and she both know Bob.
    alice.core.add_friend(&carol.core.friend_link().unwrap().full).unwrap();
    eventually("Alice's request reaches Carol", || carol.requests_from(&alice)).await;
    let alice_id = alice.id();
    let req = carol.core.chats().unwrap().into_iter().find(|c| c.request && c.members.iter().any(|m| m.identity_id == alice_id)).unwrap();
    assert_eq!(req.members[0].friends_in_common, vec![bob.id()]);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn messages_off_keeps_a_strangers_messages_out() {
    let lookup = MemoryLookup::new();
    let alice = Device::new("Alice", &lookup).await;
    let erin = Device::new("Erin", &lookup).await;
    alice.privacy(|p| p.messages = Some(MessagesFrom::Off));
    let chat = erin.core.add_friend(&alice.core.friend_link().unwrap().full).unwrap();
    erin.core.send_message(&chat.id, "buy my crypto").unwrap();
    eventually("Erin's request arrives", || alice.requests_from(&erin)).await;
    tokio::time::sleep(Duration::from_secs(2)).await;
    assert!(alice.core.messages(&chat.id, None, 10).unwrap().is_empty(), "the request shows, without the message");
}
