//! Friend recovery over real iroh connections on localhost: friends keep
//! shares of Alice's recovery words, and two of them help her new device
//! get back in.

use std::sync::Arc;
use std::time::Duration;

use iroh::address_lookup::MemoryLookup;
use selfchat_core::net::{HelpSession, Net, NetConfig};
use selfchat_core::secrets::MemorySecrets;
use selfchat_core::Core;

struct Device {
    core: Arc<Core>,
    net: Arc<Net>,
    _dir: tempfile::TempDir,
}

impl Device {
    async fn new(name: &str, lookup: &MemoryLookup) -> Self {
        let dir = tempfile::tempdir().unwrap();
        let core = Arc::new(Core::open(dir.path(), Box::<MemorySecrets>::default()).unwrap());
        core.create_account(name, "#c8f542").unwrap();
        let net = Net::start(core.clone(), NetConfig::local(lookup.clone())).await.unwrap();
        lookup.set_endpoint_info(net.addr());
        Self { core, net, _dir: dir }
    }

    fn id(&self) -> String {
        self.core.state().unwrap().profile.unwrap().identity_id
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

/// Alice adds `b`, `b` approves, both chats are ready, and Alice has `b`'s name.
async fn befriend(a: &Device, b: &Device) {
    let chat = a.core.add_friend(&b.core.friend_link().unwrap().full).unwrap();
    eventually("the friend request arrives", || b.core.chats().unwrap().iter().any(|c| c.id == chat.id && c.request)).await;
    b.core.approve_request(&a.id()).unwrap();
    eventually("the chat is ready on both sides", || {
        [&a.core, &b.core].iter().all(|c| c.chats().unwrap().iter().any(|x| x.id == chat.id && x.ready))
    })
    .await;
    // Their profile comes in its own message, a moment after the chat.
    let (id, name) = (b.id(), b.core.state().unwrap().profile.unwrap().name);
    eventually("Alice has their name", || a.core.contacts().unwrap().iter().any(|c| c.identity_id == id && c.name == name)).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn two_friends_help_alice_back_in() {
    let lookup = MemoryLookup::new();
    let alice = Device::new("Alice", &lookup).await;
    let bob = Device::new("Bob", &lookup).await;
    let carol = Device::new("Carol", &lookup).await;
    let dave = Device::new("Dave", &lookup).await;
    for f in [&bob, &carol, &dave] {
        befriend(&alice, f).await;
    }

    let fr = alice.core.set_friend_recovery(&[bob.id(), carol.id(), dave.id()], 2).unwrap();
    assert!(fr.on);
    assert_eq!(fr.friends.iter().map(|f| f.name.as_str()).collect::<Vec<_>>(), ["Bob", "Carol", "Dave"]);
    for f in [&bob, &carol, &dave] {
        eventually("each friend holds Alice's share", || f.core.held_shares().unwrap().iter().any(|p| p.name == "Alice")).await;
    }

    // Alice's laptop is gone. Her new one asks for help.
    let help = HelpSession::start(NetConfig::local(lookup.clone())).await.unwrap();
    lookup.set_endpoint_info(help.addr());
    let status = help.status();
    assert!(!status.done);
    assert_eq!(status.helped, 0);

    // Bob opens the link and sees the same code as Alice's new device.
    let check = bob.core.check_help_link(&status.link).unwrap();
    assert_eq!(check.code, status.code);
    assert_eq!(check.people[0].identity_id, alice.id());

    // Someone who holds nothing for Alice can't help.
    let erin = Device::new("Erin", &lookup).await;
    assert!(erin.net.help_friend(&status.link, &alice.id()).await.is_err());

    bob.net.help_friend(&status.link, &alice.id()).await.unwrap();
    // The same friend twice still counts once.
    bob.net.help_friend(&status.link, &alice.id()).await.unwrap();
    let after_one = help.status();
    assert_eq!((after_one.helped, after_one.needed, after_one.done), (1, Some(2), false));
    assert!(help.words().is_none(), "one friend alone can't open it");

    carol.net.help_friend(&status.link, &alice.id()).await.unwrap();
    let done = help.status();
    assert!(done.done);
    assert_eq!(help.words().unwrap(), alice.core.recovery_words().unwrap());
    help.stop().await;
}
