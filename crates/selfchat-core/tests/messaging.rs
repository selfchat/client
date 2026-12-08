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

/// `a` adds `b` by their link, and `b` approves the friend request when it
/// arrives, so they're friends on both sides.
async fn befriend(a: &Device, b: &Device) -> ChatSummary {
    let chat = a.core.add_friend(&b.core.friend_link().unwrap().full).unwrap();
    eventually("the friend request arrives", || b.chat(&chat.id).is_some_and(|c| c.request)).await;
    b.core.approve_request(&a.core.state().unwrap().profile.unwrap().identity_id).unwrap();
    chat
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
    let mut alice = Device::new("Alice");
    let mut bob = Device::new("Bob");
    alice.go_online(&lookup).await;
    bob.go_online(&lookup).await;

    // Alice pastes Bob's link: Bob gets a friend request, and approves it.
    let chat = alice.core.add_friend(&bob.core.friend_link().unwrap().full).unwrap();
    let id = chat.id.clone();
    let sent = alice.core.send_message(&id, "hello from Alice").unwrap();
    assert_eq!(sent.status, MessageStatus::Waiting);

    eventually("Bob gets the message", || bob.bodies(&id) == vec!["hello from Alice"]).await;
    let t_chat = bob.chat(&id).unwrap();
    assert_eq!(t_chat.title, "Alice", "Bob learns Alice's name from the Welcome");
    assert!(t_chat.request, "a link isn't friendship until Bob approves");
    assert_eq!(t_chat.unread, 0, "requests don't count as unread");
    assert!(bob.core.contacts().unwrap().is_empty());
    let alice_id = alice.core.state().unwrap().profile.unwrap().identity_id;
    bob.core.approve_request(&alice_id).unwrap();
    let t_chat = bob.chat(&id).unwrap();
    assert!(!t_chat.request);
    assert_eq!(t_chat.unread, 1);
    eventually("Alice learns Bob's name from his profile", || alice.chat(&id).unwrap().title == "Bob").await;
    assert!(t_chat.ready);

    eventually("Alice sees Delivered", || {
        alice.core.messages(&id, None, 10).unwrap()[0].status == MessageStatus::Delivered
    })
    .await;

    // Bob reads and replies; Alice sees Read and the reply.
    bob.core.mark_read(&id).unwrap();
    bob.core.send_message(&id, "hi Alice!").unwrap();
    eventually("Alice gets the reply", || alice.bodies(&id).len() == 2).await;
    eventually("Alice sees Read", || alice.core.messages(&id, None, 10).unwrap()[0].status == MessageStatus::Read).await;
    assert_eq!(alice.chat(&id).unwrap().members[0].safety_code, bob.chat(&id).unwrap().members[0].safety_code);

    // Bob goes offline; Alice's next message waits, then arrives later.
    bob.go_offline().await;
    alice.core.send_message(&id, "are you there?").unwrap();
    tokio::time::sleep(Duration::from_secs(1)).await;
    assert_eq!(alice.core.messages(&id, None, 10).unwrap()[2].status, MessageStatus::Waiting);
    bob.go_online(&lookup).await;
    eventually("Bob gets it after coming back", || bob.bodies(&id).len() == 3).await;
    eventually("then it shows Delivered", || {
        alice.core.messages(&id, None, 10).unwrap()[2].status == MessageStatus::Delivered
    })
    .await;

    // Names travel: Bob renames and Alice's chat follows.
    bob.core.update_profile("Bob M", "#42d6f5").unwrap();
    eventually("Alice sees the new name", || alice.chat(&id).unwrap().title == "Bob M").await;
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
    let mut a = Device::new("Alice");
    let mut b = Device::new("Bongi");
    let mut c = Device::new("Cara");
    for d in [&mut a, &mut b, &mut c] {
        d.go_online(&lookup).await;
    }
    let b_id = befriend(&a, &b).await.members[0].identity_id.clone();
    let c_id = befriend(&a, &c).await.members[0].identity_id.clone();

    let group = a.core.create_group_chat("Braai club", std::slice::from_ref(&b_id)).unwrap();
    let id = group.id.clone();
    a.core.send_message(&id, "welcome to the braai club").unwrap();
    eventually("Bongi joins and reads", || b.bodies(&id) == vec!["welcome to the braai club"]).await;
    assert_eq!(b.chat(&id).unwrap().title, "Braai club");

    // Alice adds Cara; she gets messages from then on, from both others.
    a.core.add_to_group(&id, &c_id).unwrap();
    eventually("Cara joins", || c.chat(&id).is_some_and(|ch| ch.ready)).await;
    b.core.send_message(&id, "hi Cara").unwrap();
    eventually("Cara hears Bongi", || c.bodies(&id).contains(&"hi Cara".to_string())).await;
    eventually("Alice hears Bongi", || a.bodies(&id).contains(&"hi Cara".to_string())).await;
    eventually("everyone knows everyone", || {
        c.chat(&id).unwrap().members.len() == 2 && b.chat(&id).unwrap().members.len() == 2
    })
    .await;

    // Alice removes Cara: she sees she left, and stops getting messages.
    a.core.remove_from_group(&id, &c_id).unwrap();
    eventually("Cara is out", || c.chat(&id).unwrap().left).await;
    a.core.send_message(&id, "just us now").unwrap();
    eventually("Bongi gets it", || b.bodies(&id).contains(&"just us now".to_string())).await;
    tokio::time::sleep(Duration::from_secs(1)).await;
    assert!(!c.bodies(&id).contains(&"just us now".to_string()));
    assert!(c.core.send_message(&id, "hello?").is_err());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn message_info_shows_who_has_it_and_who_read_it() {
    logs();
    let lookup = MemoryLookup::new();
    let mut a = Device::new("Alice");
    let mut b = Device::new("Bob");
    let mut c = Device::new("Carol");
    for d in [&mut a, &mut b, &mut c] {
        d.go_online(&lookup).await;
    }
    let b_id = befriend(&a, &b).await.members[0].identity_id.clone();
    let c_id = befriend(&a, &c).await.members[0].identity_id.clone();
    let group = a.core.create_group_chat("Book club", &[b_id.clone(), c_id.clone()]).unwrap();
    let id = group.id.clone();
    let sent = a.core.send_message(&id, "chapter one tonight").unwrap();

    let info = a.core.message_info(&sent.id).unwrap();
    let mut people: Vec<_> = info.people.iter().map(|p| p.identity.clone()).collect();
    people.sort();
    let mut want = vec![b_id.clone(), c_id.clone()];
    want.sort();
    assert_eq!(people, want, "one row for each person it went to, not you");
    assert!(b.core.message_info(&sent.id).is_err(), "only for your own messages");

    let receipt = |who: &str| a.core.message_info(&sent.id).unwrap().people.into_iter().find(|p| p.identity == who).unwrap();
    eventually("both have it", || receipt(&b_id).delivered_at.is_some() && receipt(&c_id).delivered_at.is_some()).await;
    assert!(receipt(&b_id).read_at.is_none());

    // Bob reads it: his time shows, but the ticks wait for Carol too.
    eventually("Bob has it", || b.bodies(&id).len() == 1).await;
    b.core.mark_read(&id).unwrap();
    eventually("Bob's read shows", || receipt(&b_id).read_at.is_some()).await;
    assert!(receipt(&c_id).read_at.is_none());
    assert_eq!(a.core.message_info(&sent.id).unwrap().status, MessageStatus::Delivered);

    eventually("Carol has it", || c.bodies(&id).len() == 1).await;
    c.core.mark_read(&id).unwrap();
    eventually("read by everyone", || a.core.message_info(&sent.id).unwrap().status == MessageStatus::Read).await;
    assert!(receipt(&c_id).read_at.is_some());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn status_reaches_friends() {
    use selfchat_core::{Presence, UserStatus};
    let lookup = MemoryLookup::new();
    let mut alice = Device::new("Alice");
    let mut bob = Device::new("Bob");
    alice.go_online(&lookup).await;
    bob.go_online(&lookup).await;
    let id = befriend(&alice, &bob).await.id;
    alice.core.send_message(&id, "hi").unwrap();
    eventually("Bob has the chat", || bob.chat(&id).is_some()).await;
    let presence = |d: &Device| d.chat(&id).unwrap().members[0].presence;

    bob.core.set_status(UserStatus::DoNotDisturb, None).unwrap();
    eventually("Alice sees Do not disturb", || presence(&alice) == Presence::Busy).await;
    bob.core.set_status(UserStatus::Invisible, None).unwrap();
    eventually("Alice sees Bob offline", || presence(&alice) == Presence::Offline).await;
    bob.core.set_status(UserStatus::Online, None).unwrap();
    bob.core.set_idle(true);
    eventually("Alice sees Away when Bob is idle", || presence(&alice) == Presence::Away).await;
    bob.core.set_idle(false);
    eventually("and Online again", || presence(&alice) == Presence::Online).await;
    // A status with an end time runs out on its own.
    bob.core.set_status(UserStatus::DoNotDisturb, Some(selfchat_core::now_ms() - 1)).unwrap();
    assert_eq!(bob.core.my_presence(), Presence::Online);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn typing_shows_and_clears() {
    let lookup = MemoryLookup::new();
    let mut alice = Device::new("Alice");
    let mut bob = Device::new("Bob");
    alice.go_online(&lookup).await;
    bob.go_online(&lookup).await;
    let id = befriend(&alice, &bob).await.id;
    alice.core.send_message(&id, "hi").unwrap();
    eventually("Bob gets it", || bob.bodies(&id).len() == 1).await;

    let net = alice.net.clone().unwrap();
    net.send_typing(&id, true);
    eventually("Bob sees Alice typing", || bob.core.typing_in(&id).unwrap() == vec!["Alice"]).await;
    net.send_typing(&id, false);
    eventually("and stop", || bob.core.typing_in(&id).unwrap().is_empty()).await;

    // A message clears it too.
    net.send_typing(&id, true);
    eventually("typing again", || !bob.core.typing_in(&id).unwrap().is_empty()).await;
    alice.core.send_message(&id, "done").unwrap();
    eventually("cleared by the message", || {
        bob.bodies(&id).len() == 2 && bob.core.typing_in(&id).unwrap().is_empty()
    })
    .await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn profile_pictures_reach_friends() {
    let lookup = MemoryLookup::new();
    let mut alice = Device::new("Alice");
    let mut bob = Device::new("Bob");
    alice.go_online(&lookup).await;
    bob.go_online(&lookup).await;
    let id = befriend(&alice, &bob).await.id;
    alice.core.send_message(&id, "hi").unwrap();
    eventually("Bob gets it", || bob.bodies(&id).len() == 1).await;

    let pic = "data:image/png;base64,iVBORw0KGgo=".to_string();
    assert!(alice.core.set_avatar(Some("data:text/html;base64,PGI+".into())).is_err());
    alice.core.set_avatar(Some(pic.clone())).unwrap();
    let adam_of = |t: &Device| t.core.chats().unwrap().iter().find(|c| c.id == id).unwrap().members[0].avatar.clone();
    eventually("Bob sees Alice's picture", || adam_of(&bob) == Some(pic.clone())).await;

    // Renaming keeps the picture; removing it removes it.
    alice.core.update_profile("Alice G", "#c8f542").unwrap();
    eventually("renamed", || bob.chat(&id).unwrap().title == "Alice G").await;
    assert_eq!(adam_of(&bob), Some(pic.clone()));
    alice.core.set_avatar(None).unwrap();
    eventually("picture removed", || adam_of(&bob).is_none()).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn replies_reactions_edits_files_and_forwards() {
    use selfchat_core::{EmbedInfo, OutgoingFile, SendOptions};
    let lookup = MemoryLookup::new();
    let mut alice = Device::new("Alice");
    let mut bob = Device::new("Bob");
    alice.go_online(&lookup).await;
    bob.go_online(&lookup).await;
    let id = befriend(&alice, &bob).await.id;
    let first = alice.core.send_message(&id, "first").unwrap();
    eventually("Bob gets it", || bob.bodies(&id).len() == 1).await;
    let bob_id = bob.core.state().unwrap().profile.unwrap().identity_id;
    let alice_id = alice.core.state().unwrap().profile.unwrap().identity_id;

    // A reply with a mention.
    let opts = SendOptions { reply_to: Some(first.id.clone()), mentions: vec![alice_id.clone()], ..Default::default() };
    let reply = bob.core.send_message_with(&id, "@Alice yes", opts).unwrap();
    eventually("Alice gets the reply", || alice.bodies(&id).len() == 2).await;
    let got = alice.core.messages(&id, None, 10).unwrap().into_iter().find(|m| m.id == reply.id).unwrap();
    assert_eq!(got.reply_to.as_ref().unwrap().snippet, "first");
    assert_eq!(got.mentions, vec![alice_id.clone()]);

    // Reactions both ways.
    alice.core.react(&reply.id, "😂", true).unwrap();
    let reactions = |d: &Device| {
        d.core.messages(&id, None, 10).unwrap().into_iter().find(|m| m.id == reply.id).unwrap().reactions
    };
    eventually("Bob sees the reaction", || reactions(&bob).first().is_some_and(|r| r.emoji == "😂" && r.count == 1 && !r.mine)).await;
    alice.core.react(&reply.id, "😂", false).unwrap();
    eventually("and its removal", || reactions(&bob).is_empty()).await;

    // An edit shows as edited; only the author can edit.
    assert!(alice.core.edit_message(&reply.id, "hacked", vec![]).is_err());
    bob.core.edit_message(&reply.id, "@Alice yes!", vec![alice_id.clone()]).unwrap();
    eventually("Alice sees the edit", || {
        alice.core.messages(&id, None, 10).unwrap().iter().any(|m| m.id == reply.id && m.body == "@Alice yes!" && m.edited_at.is_some())
    })
    .await;

    // A file: stored encrypted here, fetched by Bob, the same bytes.
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("notes.txt");
    let content: Vec<u8> = (0..1_300_000u32).map(|i| (i % 251) as u8).collect();
    std::fs::write(&path, &content).unwrap();
    let file = OutgoingFile { path: Some(path.display().to_string()), data: None, name: None, mime: None, width: None, height: None, thumb: None };
    let sent = alice.core.send_message_with(&id, "", SendOptions { files: vec![file], ..Default::default() }).unwrap();
    assert!(sent.attachments[0].ready);
    let att = sent.attachments[0].id.clone();
    eventually("Bob downloads the file", || {
        bob.core.messages(&id, None, 10).unwrap().iter().any(|m| m.id == sent.id && m.attachments.first().is_some_and(|a| a.ready))
    })
    .await;
    let (name, mime, bytes) = bob.core.attachment_bytes(&sent.id, &att).unwrap();
    assert_eq!((name.as_str(), mime.as_str()), ("notes.txt", "text/plain"));
    assert_eq!(bytes, content);

    // Forwarding to a group keeps the file.
    let group = bob.core.create_group_chat("Pals", std::slice::from_ref(&alice_id)).unwrap().id;
    let fwd = bob.core.forward_message(&sent.id, &group).unwrap();
    assert!(fwd.forwarded && fwd.attachments[0].id == att);

    // A link preview from the author.
    let link = alice.core.send_message(&id, "see https://example.com").unwrap();
    let embed = EmbedInfo {
        url: "https://example.com".into(),
        title: Some("Example".into()),
        description: None,
        site: Some("example.com".into()),
        image: None,
        is_image: false,
        video: None,
    };
    assert!(alice.core.set_embed(&link.id, EmbedInfo { url: "javascript:alert(1)".into(), ..embed.clone() }).is_err());
    alice.core.set_embed(&link.id, embed).unwrap();
    eventually("Bob sees the preview", || {
        bob.core.messages(&id, None, 20).unwrap().iter().any(|m| m.id == link.id && m.embed.as_ref().is_some_and(|e| e.title.as_deref() == Some("Example")))
    })
    .await;
    let _ = bob_id;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn new_friends_show_checking_then_their_status() {
    use selfchat_core::Presence;
    let lookup = MemoryLookup::new();
    let mut alice = Device::new("Alice");
    let bob = Device::new("Bob"); // never goes online
    let mut carol = Device::new("Carol");
    alice.go_online(&lookup).await;
    carol.go_online(&lookup).await;
    // Only Alice's side matters: Bob is never online to approve.
    alice.core.add_friend(&bob.core.friend_link().unwrap().full).unwrap();
    let id = |d: &Device| d.core.state().unwrap().profile.unwrap().identity_id;
    let (bob_id, carol_id) = (id(&bob), id(&carol));
    let presence = |who: &str| alice.core.contacts().unwrap().into_iter().find(|c| c.identity_id == who).unwrap().presence;
    // Checking until the first try to reach him, which may already have
    // found him unreachable; never Online, since he isn't.
    assert!(matches!(presence(&bob_id), Presence::Checking | Presence::Offline));
    // Carol approves: only then does she share her status with Alice.
    befriend(&alice, &carol).await;
    eventually("an unreachable friend shows Offline", || presence(&bob_id) == Presence::Offline).await;
    eventually("a reachable friend shows Online", || presence(&carol_id) == Presence::Online).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn group_owner_and_permissions() {
    use selfchat_core::GroupGrant;
    let lookup = MemoryLookup::new();
    let mut alice = Device::new("Alice");
    let mut bob = Device::new("Bob");
    let mut carol = Device::new("Carol");
    for d in [&mut alice, &mut bob, &mut carol] {
        d.go_online(&lookup).await;
    }
    let id = |d: &Device| d.core.state().unwrap().profile.unwrap().identity_id;
    let (alice_id, bob_id, carol_id) = (id(&alice), id(&bob), id(&carol));
    befriend(&alice, &bob).await;
    befriend(&alice, &carol).await;
    befriend(&bob, &carol).await;
    let group = alice.core.create_group_chat("Pals", &[bob_id.clone(), carol_id.clone()]).unwrap().id;
    alice.core.send_message(&group, "hi all").unwrap();
    let chat = |d: &Device| d.chat(&group);
    eventually("everyone is in the group", || chat(&bob).is_some_and(|c| c.ready) && chat(&carol).is_some_and(|c| c.ready)).await;

    // The owner may do everything; others may only talk.
    let a = chat(&alice).unwrap();
    assert_eq!(a.owner.as_deref(), Some(alice_id.as_str()));
    assert!(a.rights.manage && a.rights.add_people);
    let t = chat(&bob).unwrap();
    assert_eq!(t.owner.as_deref(), Some(alice_id.as_str()));
    assert!(!t.rights.add_people && !t.rights.remove_people && !t.rights.edit_group && !t.rights.manage);
    assert!(bob.core.rename_group(&group, "Mine now").is_err());
    assert!(bob.core.remove_from_group(&group, &carol_id).is_err());
    assert!(bob.core.set_group_grant(&group, GroupGrant { identity: carol_id.clone(), add_people: true, remove_people: true, edit_group: true, delete_group: false }).is_err());

    // The owner lets Bob rename the group; everyone sees it.
    alice.core
        .set_group_grant(&group, GroupGrant { identity: bob_id.clone(), add_people: false, remove_people: false, edit_group: true, delete_group: false })
        .unwrap();
    eventually("Bob may now rename", || chat(&bob).is_some_and(|c| c.rights.edit_group && !c.rights.add_people)).await;
    eventually("Carol knows too", || chat(&carol).is_some_and(|c| c.grants.iter().any(|g| g.identity == bob_id && g.edit_group))).await;
    bob.core.rename_group(&group, "Best pals").unwrap();
    eventually("the rename reaches the others", || {
        chat(&alice).is_some_and(|c| c.title == "Best pals") && chat(&carol).is_some_and(|c| c.title == "Best pals")
    })
    .await;
    // The owner can't be removed.
    assert!(alice.core.remove_from_group(&group, &alice_id).is_err());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn groups_can_be_left_and_deleted() {
    use selfchat_core::GroupGrant;
    let lookup = MemoryLookup::new();
    let mut alice = Device::new("Alice");
    let mut bob = Device::new("Bob");
    let mut carol = Device::new("Carol");
    let mut dave = Device::new("Dave");
    for d in [&mut alice, &mut bob, &mut carol, &mut dave] {
        d.go_online(&lookup).await;
    }
    let id = |d: &Device| d.core.state().unwrap().profile.unwrap().identity_id;
    let (bob_id, carol_id, dave_id) = (id(&bob), id(&carol), id(&dave));
    befriend(&alice, &bob).await;
    befriend(&alice, &carol).await;
    befriend(&alice, &dave).await;
    let group = alice.core.create_group_chat("Pals", &[bob_id.clone(), carol_id.clone(), dave_id.clone()]).unwrap().id;
    alice.core.send_message(&group, "hi all").unwrap();
    let chat = |d: &Device| d.chat(&group);
    eventually("everyone is in the group", || [&bob, &carol, &dave].iter().all(|d| chat(d).is_some_and(|c| c.ready))).await;

    // Only the owner, or someone they allow, can delete it; the owner can't leave.
    assert!(!chat(&bob).unwrap().rights.delete_group);
    assert!(bob.core.delete_group(&group).is_err());
    assert!(alice.core.leave_group(&group).is_err());
    // Someone who's still in it can't just make it disappear.
    assert!(bob.core.forget_group(&group).is_err());

    // Dave leaves: it's gone from his list, and the others see him go.
    dave.core.leave_group(&group).unwrap();
    assert!(chat(&dave).is_none());
    eventually("the others see Dave left", || {
        [&alice, &bob, &carol].iter().all(|d| chat(d).is_some_and(|c| c.members.iter().all(|m| m.identity_id != dave_id)))
    })
    .await;
    alice.core.send_message(&group, "Dave's gone").unwrap();
    eventually("the rest still talk", || chat(&carol).is_some_and(|_| carol.bodies(&group).contains(&"Dave's gone".to_string()))).await;

    // The owner lets Bob delete it, and he does: it's gone from his list,
    // and the others see that he deleted it, with what was said.
    alice.core.set_group_grant(&group, GroupGrant { identity: bob_id.clone(), delete_group: true, ..Default::default() }).unwrap();
    eventually("Bob may delete it", || chat(&bob).is_some_and(|c| c.rights.delete_group && !c.rights.add_people)).await;
    bob.core.delete_group(&group).unwrap();
    assert!(chat(&bob).is_none());
    let ended = |d: &Device| chat(d).is_some_and(|c| c.left && c.deleted_by.as_deref() == Some(bob_id.as_str()));
    eventually("Alice and Carol see Bob deleted it", || ended(&alice) && ended(&carol)).await;
    assert!(carol.bodies(&group).contains(&"Dave's gone".to_string()), "its messages stay until you remove it");
    assert!(alice.core.send_message(&group, "anyone?").is_err());
    // Removing it from the list takes it and its messages away.
    carol.core.forget_group(&group).unwrap();
    assert!(chat(&carol).is_none());
    assert!(carol.bodies(&group).is_empty());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn the_owner_can_hand_a_group_to_someone_else() {
    use selfchat_core::GroupGrant;
    let lookup = MemoryLookup::new();
    let mut alice = Device::new("Alice");
    let mut bob = Device::new("Bob");
    let mut carol = Device::new("Carol");
    for d in [&mut alice, &mut bob, &mut carol] {
        d.go_online(&lookup).await;
    }
    let id = |d: &Device| d.core.state().unwrap().profile.unwrap().identity_id;
    let (alice_id, bob_id, carol_id) = (id(&alice), id(&bob), id(&carol));
    befriend(&alice, &bob).await;
    befriend(&alice, &carol).await;
    let group = alice.core.create_group_chat("Pals", &[bob_id.clone(), carol_id.clone()]).unwrap().id;
    alice.core.send_message(&group, "hi all").unwrap();
    let chat = |d: &Device| d.chat(&group);
    eventually("everyone is in the group", || [&bob, &carol].iter().all(|d| chat(d).is_some_and(|c| c.ready))).await;
    alice.core.set_group_grant(&group, GroupGrant { identity: bob_id.clone(), edit_group: true, ..Default::default() }).unwrap();
    eventually("Bob may rename it", || chat(&bob).is_some_and(|c| c.rights.edit_group)).await;

    // Only the owner can hand it over, and only to someone in it.
    assert!(bob.core.transfer_group(&group, &carol_id).is_err());
    assert!(alice.core.transfer_group(&group, &alice_id).is_err());
    assert!(alice.core.transfer_group(&group, "not-a-member").is_err());

    // Alice hands it to Bob: everyone follows, and Bob may do everything.
    let after = alice.core.transfer_group(&group, &bob_id).unwrap();
    assert_eq!(after.owner.as_deref(), Some(bob_id.as_str()));
    assert!(!after.rights.manage && !after.rights.delete_group);
    let bob_owns = |d: &Device| chat(d).is_some_and(|c| c.owner.as_deref() == Some(bob_id.as_str()));
    eventually("everyone sees Bob owns it", || bob_owns(&alice) && bob_owns(&bob) && bob_owns(&carol)).await;
    let bob_chat = chat(&bob).unwrap();
    assert!(bob_chat.rights.manage && bob_chat.rights.delete_group && bob_chat.rights.remove_people);
    assert!(bob_chat.grants.iter().all(|g| g.identity != bob_id), "the owner needs no grant");

    // Alice can't take it back, but may now leave.
    assert!(alice.core.transfer_group(&group, &alice_id).is_err());
    alice.core.leave_group(&group).unwrap();
    assert!(chat(&alice).is_none());
    eventually("the others see Alice left", || {
        [&bob, &carol].iter().all(|d| chat(d).is_some_and(|c| c.members.iter().all(|m| m.identity_id != alice_id)))
    })
    .await;
    // Bob runs it now: he can give Carol rights.
    bob.core.set_group_grant(&group, GroupGrant { identity: carol_id.clone(), add_people: true, ..Default::default() }).unwrap();
    eventually("Carol may add people", || chat(&carol).is_some_and(|c| c.rights.add_people)).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn pins_reach_everyone_and_follow_group_rights() {
    let lookup = MemoryLookup::new();
    let mut alice = Device::new("Alice");
    let mut bob = Device::new("Bob");
    let mut carol = Device::new("Carol");
    for d in [&mut alice, &mut bob, &mut carol] {
        d.go_online(&lookup).await;
    }
    let id = |d: &Device| d.core.state().unwrap().profile.unwrap().identity_id;
    let (alice_id, bob_id, carol_id) = (id(&alice), id(&bob), id(&carol));
    let pins = |d: &Device, chat: &str| d.core.pinned(chat).unwrap().into_iter().map(|p| p.message.body).collect::<Vec<_>>();

    // In a direct chat, either of you pins and unpins.
    let dm = befriend(&alice, &bob).await.id;
    let note = alice.core.send_message(&dm, "the address is 12 Main St").unwrap();
    eventually("Bob gets it", || bob.bodies(&dm).len() == 1).await;
    bob.core.pin(&note.id, true).unwrap();
    eventually("Alice sees Bob's pin", || pins(&alice, &dm) == ["the address is 12 Main St"]).await;
    let pinned = alice.core.pinned(&dm).unwrap().remove(0);
    assert_eq!(pinned.pinned_by, bob_id);
    assert!(pinned.message.pinned);
    alice.core.pin(&note.id, false).unwrap();
    eventually("Bob sees it unpinned", || pins(&bob, &dm).is_empty()).await;

    // In a group with an owner, only people who may edit the group pin.
    // Carol has Alice as a friend first, so the group isn't an invite.
    let carol_dm = befriend(&alice, &carol).await.id;
    alice.core.send_message(&carol_dm, "hi Carol").unwrap();
    eventually("Carol gets Alice's message", || carol.bodies(&carol_dm).len() == 1).await;
    let group = alice.core.create_group_chat("Trip", &[bob_id.clone(), carol_id.clone()]).unwrap().id;
    let plan = alice.core.send_message(&group, "flights on Friday").unwrap();
    eventually("everyone has the plan", || bob.bodies(&group).len() == 1 && carol.bodies(&group).len() == 1).await;
    assert!(carol.core.pin(&plan.id, true).is_err());
    alice.core.pin(&plan.id, true).unwrap();
    eventually("the owner's pin reaches everyone", || {
        pins(&bob, &group) == ["flights on Friday"] && pins(&carol, &group) == ["flights on Friday"]
    })
    .await;
    assert_eq!(carol.core.pinned(&group).unwrap()[0].pinned_by, alice_id);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn people_from_groups_friend_requests_and_blocking() {
    use selfchat_core::MessageStatus;
    let lookup = MemoryLookup::new();
    let mut alice = Device::new("Alice");
    let mut bob = Device::new("Bob");
    let mut carol = Device::new("Carol");
    for d in [&mut alice, &mut bob, &mut carol] {
        d.go_online(&lookup).await;
    }
    let id = |d: &Device| d.core.state().unwrap().profile.unwrap().identity_id;
    let (bob_id, carol_id) = (id(&bob), id(&carol));
    befriend(&alice, &bob).await;
    befriend(&alice, &carol).await;
    let group = alice.core.create_group_chat("Trip", &[bob_id.clone(), carol_id.clone()]).unwrap().id;
    alice.core.send_message(&group, "hi both").unwrap();
    eventually("everyone is in the group", || {
        bob.chat(&group).is_some_and(|c| c.ready && c.members.len() == 2) && carol.chat(&group).is_some_and(|c| c.ready && c.members.len() == 2)
    })
    .await;
    let is_friend = |d: &Device, who: &str| d.core.contacts().unwrap().iter().any(|c| c.identity_id == who);

    // Meeting someone in a group doesn't make them a friend.
    assert!(!is_friend(&bob, &carol_id));
    let in_group = bob.chat(&group).unwrap().members.into_iter().find(|m| m.identity_id == carol_id).unwrap();
    assert!(!in_group.friend && !in_group.blocked);

    // Bob adds Carol; she gets his message as a request.
    let dm = bob.core.befriend(&carol_id).unwrap().id;
    assert!(is_friend(&bob, &carol_id));
    bob.core.send_message(&dm, "hi Carol, from the trip").unwrap();
    eventually("Carol gets Bob's request", || carol.bodies(&dm) == ["hi Carol, from the trip"]).await;
    assert!(!is_friend(&carol, &bob_id));
    assert!(!carol.chat(&dm).unwrap().members[0].friend);
    assert!(carol.chat(&dm).unwrap().request);
    assert!(!bob.chat(&dm).unwrap().request);

    // Declining hides it; approving later brings it back as a friend's chat.
    carol.core.decline_request(&bob_id).unwrap();
    assert!(carol.chat(&dm).is_none());
    carol.core.approve_request(&bob_id).unwrap();
    assert!(is_friend(&carol, &bob_id));
    assert!(!carol.chat(&dm).unwrap().request);

    // Carol blocks Bob: he's off her list, she can't write to him, and his
    // messages don't show.
    carol.core.block(&bob_id).unwrap();
    assert!(!is_friend(&carol, &bob_id));
    assert!(carol.chat(&dm).unwrap().members[0].blocked);
    assert_eq!(carol.core.blocked_people().unwrap()[0].identity_id, bob_id);
    assert!(carol.core.send_message(&dm, "nope").is_err());
    let ignored = bob.core.send_message(&dm, "are you there?").unwrap();
    let status = |d: &Device, chat: &str, mid: &str| d.core.messages(chat, None, 50).unwrap().into_iter().find(|m| m.id == mid).map(|m| m.status);
    eventually("Bob's message reaches Carol's device", || status(&bob, &dm, &ignored.id) == Some(MessageStatus::Delivered)).await;
    assert_eq!(carol.bodies(&dm), ["hi Carol, from the trip"]);

    // Unblocking lets her write again.
    carol.core.unblock(&bob_id).unwrap();
    assert!(carol.core.blocked_people().unwrap().is_empty());
    carol.core.send_message(&dm, "sorry, I'm back").unwrap();
    eventually("Bob gets it", || bob.bodies(&dm).contains(&"sorry, I'm back".to_string())).await;
}

/// "About me" and a custom status reach friends; clearing them clears
/// them for friends too, and a status that ended disappears by itself.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn about_me_and_custom_status_reach_friends() {
    use selfchat_core::CustomStatus;
    let lookup = MemoryLookup::new();
    let mut alice = Device::new("Alice");
    let mut bob = Device::new("Bob");
    alice.go_online(&lookup).await;
    bob.go_online(&lookup).await;
    let id = befriend(&alice, &bob).await.id;
    alice.core.send_message(&id, "hi").unwrap();
    eventually("Bob has the chat", || bob.chat(&id).is_some()).await;
    let alice_on_bob = |b: &Device| b.chat(&id).unwrap().members.into_iter().next().unwrap();

    assert!(alice.core.set_about(&"x".repeat(191)).is_err(), "too long");
    alice.core.set_about("  Climbing, coffee and bad puns  ").unwrap();
    let holiday = CustomStatus { text: "On holiday until Monday".into(), emoji: Some("🏖️".into()), until: None };
    alice.core.set_custom_status(Some(holiday.clone())).unwrap();
    eventually("Bob sees Alice's About me and status", || {
        let a = alice_on_bob(&bob);
        a.about.as_deref() == Some("Climbing, coffee and bad puns") && a.status.as_ref() == Some(&holiday)
    })
    .await;

    // Cleared: cleared for Bob.
    alice.core.set_about("").unwrap();
    alice.core.set_custom_status(None).unwrap();
    eventually("Bob sees them cleared", || {
        let a = alice_on_bob(&bob);
        a.about.is_none() && a.status.is_none()
    })
    .await;

    // A status that ends soon disappears for Bob when it ends.
    let soon = CustomStatus { text: "In a meeting".into(), emoji: None, until: Some(selfchat_core::now_ms() + 1500) };
    alice.core.set_custom_status(Some(soon)).unwrap();
    eventually("Bob sees the meeting", || alice_on_bob(&bob).status.is_some()).await;
    eventually("and then it's over", || alice_on_bob(&bob).status.is_none()).await;
}

/// A group from someone who isn't your friend waits as an invite: quiet,
/// nothing goes back to the group, and you accept, decline or block.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn group_invites_from_people_who_arent_friends() {
    use std::sync::Mutex;
    use selfchat_core::CoreEvent;
    let lookup = MemoryLookup::new();
    let mut alice = Device::new("Alice");
    let mut bob = Device::new("Bob");
    let mut carol = Device::new("Carol");
    for d in [&mut alice, &mut bob, &mut carol] {
        d.go_online(&lookup).await;
    }
    let id = |d: &Device| d.core.state().unwrap().profile.unwrap().identity_id;
    let (bob_id, carol_id) = (id(&bob), id(&carol));
    befriend(&alice, &bob).await;
    befriend(&alice, &carol).await;

    // Bob and Carol meet in Alice's group: not friends.
    let trip = alice.core.create_group_chat("Trip", &[bob_id.clone(), carol_id.clone()]).unwrap().id;
    alice.core.send_message(&trip, "hi both").unwrap();
    eventually("everyone is in the trip", || {
        bob.chat(&trip).is_some_and(|c| c.ready && c.members.len() == 2) && carol.chat(&trip).is_some_and(|c| c.ready && c.members.len() == 2)
    })
    .await;
    // A friend's group is no invite.
    assert_eq!(carol.chat(&trip).unwrap().invited_by, None);

    let incoming = Arc::new(Mutex::new(Vec::<String>::new()));
    let seen = incoming.clone();
    carol.core.set_event_sink(move |e| {
        if let CoreEvent::Incoming { chat_id, .. } = e {
            seen.lock().unwrap().push(chat_id);
        }
    });

    // Bob puts Carol in a group of his own: it's an invite.
    let spam = bob.core.create_group_chat("Deals", std::slice::from_ref(&carol_id)).unwrap().id;
    bob.core.send_message(&spam, "buy now").unwrap();
    eventually("Carol has the invite", || carol.chat(&spam).is_some_and(|c| c.invited_by.as_deref() == Some(bob_id.as_str()))).await;
    eventually("Bob's message is kept, quietly", || carol.bodies(&spam) == ["buy now"]).await;
    let invite = carol.chat(&spam).unwrap();
    assert_eq!(invite.title, "Deals");
    assert_eq!(invite.unread, 0, "invites don't count as unread");
    assert!(!incoming.lock().unwrap().contains(&spam), "no notification for an invite");
    assert!(carol.core.send_message(&spam, "who are you?").is_err(), "can't write before accepting");
    // Carol's profile didn't go to the group: Bob still has her name from the trip only.

    // Accepting joins: Carol can write, and Bob hears her.
    let joined = carol.core.accept_invite(&spam).unwrap();
    assert_eq!(joined.invited_by, None);
    carol.core.send_message(&spam, "no thanks").unwrap();
    eventually("Bob hears Carol", || bob.bodies(&spam).contains(&"no thanks".to_string())).await;
    bob.core.send_message(&spam, "last chance").unwrap();
    eventually("Carol is notified now", || incoming.lock().unwrap().contains(&spam)).await;

    // Declining: the group goes, and nothing more from it is kept.
    let spam2 = bob.core.create_group_chat("More deals", std::slice::from_ref(&carol_id)).unwrap().id;
    bob.core.send_message(&spam2, "deal one").unwrap();
    eventually("Carol has the second invite", || carol.chat(&spam2).is_some_and(|c| c.invited_by.is_some())).await;
    carol.core.decline_invite(&spam2, false).unwrap();
    assert!(carol.chat(&spam2).is_none());
    assert!(carol.bodies(&spam2).is_empty());
    let after = bob.core.send_message(&spam2, "deal two").unwrap();
    let status = |d: &Device, chat: &str, mid: &str| d.core.messages(chat, None, 50).unwrap().into_iter().find(|m| m.id == mid).map(|m| m.status);
    eventually("it reaches Carol's device", || status(&bob, &spam2, &after.id) == Some(MessageStatus::Delivered)).await;
    assert!(carol.chat(&spam2).is_none(), "a declined group stays away");
    assert!(carol.bodies(&spam2).is_empty());

    // Block: declines and blocks Bob, and his next group never arrives.
    let spam3 = bob.core.create_group_chat("Deals again", std::slice::from_ref(&carol_id)).unwrap().id;
    bob.core.send_message(&spam3, "hello?").unwrap();
    eventually("Carol has the third invite", || carol.chat(&spam3).is_some_and(|c| c.invited_by.is_some())).await;
    carol.core.decline_invite(&spam3, true).unwrap();
    assert_eq!(carol.core.blocked_people().unwrap()[0].identity_id, bob_id);
    let spam4 = bob.core.create_group_chat("Last one", std::slice::from_ref(&carol_id)).unwrap().id;
    bob.core.send_message(&spam4, "really").unwrap();
    tokio::time::sleep(Duration::from_secs(2)).await;
    assert!(carol.chat(&spam4).is_none(), "someone you blocked can't add you to a group");
}

/// A friend request keeps only a few messages, and never notifies.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn friend_requests_are_quiet_and_short() {
    use std::sync::Mutex;
    use selfchat_core::CoreEvent;
    let lookup = MemoryLookup::new();
    let mut alice = Device::new("Alice");
    let mut bob = Device::new("Bob");
    let mut carol = Device::new("Carol");
    for d in [&mut alice, &mut bob, &mut carol] {
        d.go_online(&lookup).await;
    }
    let id = |d: &Device| d.core.state().unwrap().profile.unwrap().identity_id;
    let (bob_id, carol_id) = (id(&bob), id(&carol));
    befriend(&alice, &bob).await;
    befriend(&alice, &carol).await;
    let trip = alice.core.create_group_chat("Trip", &[bob_id.clone(), carol_id.clone()]).unwrap().id;
    alice.core.send_message(&trip, "hi both").unwrap();
    eventually("everyone is in the trip", || {
        bob.chat(&trip).is_some_and(|c| c.ready && c.members.len() == 2) && carol.chat(&trip).is_some_and(|c| c.ready && c.members.len() == 2)
    })
    .await;

    let incoming = Arc::new(Mutex::new(Vec::<String>::new()));
    let seen = incoming.clone();
    carol.core.set_event_sink(move |e| {
        if let CoreEvent::Incoming { chat_id, .. } = e {
            seen.lock().unwrap().push(chat_id);
        }
    });
    let dm = bob.core.befriend(&carol_id).unwrap().id;
    let limit = selfchat_core::MAX_REQUEST_MESSAGES as usize;
    let mut last = None;
    for i in 0..limit + 3 {
        last = Some(bob.core.send_message(&dm, &format!("message {i}")).unwrap());
    }
    let last = last.unwrap();
    let status = |d: &Device, chat: &str, mid: &str| d.core.messages(chat, None, 50).unwrap().into_iter().find(|m| m.id == mid).map(|m| m.status);
    eventually("all reach Carol's device", || status(&bob, &dm, &last.id) == Some(MessageStatus::Delivered)).await;
    assert_eq!(carol.bodies(&dm).len(), limit, "only the first few are kept");
    let request = carol.chat(&dm).unwrap();
    assert!(request.request);
    assert_eq!(request.unread, 0);
    assert!(!incoming.lock().unwrap().contains(&dm), "no notification for a request");
    assert!(carol.core.is_quiet_chat(&dm).unwrap());

    // Approving: the next messages come through and notify.
    carol.core.approve_request(&bob_id).unwrap();
    carol.core.send_message(&dm, "hi Bob").unwrap();
    eventually("Bob hears Carol", || bob.bodies(&dm).contains(&"hi Bob".to_string())).await;
    bob.core.send_message(&dm, "after").unwrap();
    eventually("Carol is notified", || incoming.lock().unwrap().contains(&dm)).await;
    assert!(carol.bodies(&dm).contains(&"after".to_string()));
}

/// Privacy settings: who may send a friend request, message you, or
/// invite you to a group without being your friend.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn privacy_settings_decide_who_reaches_you() {
    use selfchat_core::{MessagesFrom, RequestSwitches};
    let lookup = MemoryLookup::new();
    let mut alice = Device::new("Alice");
    let mut bob = Device::new("Bob");
    let mut carol = Device::new("Carol");
    for d in [&mut alice, &mut bob, &mut carol] {
        d.go_online(&lookup).await;
    }
    let set = |d: &Device, f: &dyn Fn(&mut selfchat_core::PrivacySettings)| {
        let mut s = d.core.state().unwrap().settings;
        f(&mut s.privacy);
        d.core.update_settings(s).unwrap();
    };
    // Nobody: Bob's link doesn't let Alice reach him.
    set(&bob, &|p| p.requests = Some(RequestSwitches { link: false, friends_of_friends: false, groups: false }));
    let dm = alice.core.add_friend(&bob.core.friend_link().unwrap().full).unwrap().id;
    let m = alice.core.send_message(&dm, "hi Bob").unwrap();
    let _ = m;
    tokio::time::sleep(Duration::from_secs(2)).await;
    assert!(bob.chat(&dm).is_none(), "Bob never gets the chat");

    // People in my groups: a stranger with Carol's link can't, someone
    // from a group can.
    set(&carol, &|p| p.requests = Some(RequestSwitches { link: false, friends_of_friends: false, groups: true }));
    let dm = alice.core.add_friend(&carol.core.friend_link().unwrap().full).unwrap().id;
    let m = alice.core.send_message(&dm, "hi Carol").unwrap();
    let _ = m;
    tokio::time::sleep(Duration::from_secs(2)).await;
    assert!(carol.chat(&dm).is_none(), "Carol never gets the chat");

    // Messages from anyone: Bob writes straight into Carol's chats once
    // they've met in a group, as a chat and not a request.
    set(&bob, &|p| p.requests = Some(RequestSwitches { link: true, friends_of_friends: true, groups: true }));
    // Alice already added both; they add her back now that they can.
    bob.core.add_friend(&alice.core.friend_link().unwrap().full).unwrap();
    carol.core.add_friend(&alice.core.friend_link().unwrap().full).unwrap();
    set(&carol, &|p| p.messages = Some(MessagesFrom::Anyone));
    let carol_id = carol.core.state().unwrap().profile.unwrap().identity_id;
    let bob_id = bob.core.state().unwrap().profile.unwrap().identity_id;
    let trip = alice.core.create_group_chat("Trip", &[bob_id.clone(), carol_id.clone()]).unwrap().id;
    alice.core.send_message(&trip, "hi both").unwrap();
    eventually("everyone is in the trip", || {
        bob.chat(&trip).is_some_and(|c| c.ready && c.members.len() == 2) && carol.chat(&trip).is_some_and(|c| c.ready && c.members.len() == 2)
    })
    .await;
    let dm = bob.core.befriend(&carol_id).unwrap().id;
    for i in 0..selfchat_core::MAX_REQUEST_MESSAGES + 2 {
        bob.core.send_message(&dm, &format!("message {i}")).unwrap();
    }
    eventually("all of Bob's messages arrive", || carol.bodies(&dm).len() == selfchat_core::MAX_REQUEST_MESSAGES as usize + 2).await;
    let chat = carol.chat(&dm).unwrap();
    assert!(!chat.request && !chat.members[0].friend, "a chat, not a request, and not a friend");

    // Group invites only from friends: Bob's group never reaches Carol.
    set(&carol, &|p| p.invites_from_anyone = false);
    let deals = bob.core.create_group_chat("Deals", std::slice::from_ref(&carol_id)).unwrap().id;
    bob.core.send_message(&deals, "buy now").unwrap();
    tokio::time::sleep(Duration::from_secs(2)).await;
    assert!(carol.chat(&deals).is_none());
}

/// Ignore, "Your profile: friends only" and pictures from people who
/// aren't your friends.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn ignore_and_what_strangers_see() {
    use std::sync::Mutex;
    use selfchat_core::CoreEvent;
    let lookup = MemoryLookup::new();
    let mut alice = Device::new("Alice");
    let mut bob = Device::new("Bob");
    let mut carol = Device::new("Carol");
    for d in [&mut alice, &mut bob, &mut carol] {
        d.go_online(&lookup).await;
    }
    let id = |d: &Device| d.core.state().unwrap().profile.unwrap().identity_id;
    let (bob_id, carol_id) = (id(&bob), id(&carol));
    befriend(&alice, &bob).await;
    befriend(&alice, &carol).await;
    let set = |d: &Device, f: &dyn Fn(&mut selfchat_core::PrivacySettings)| {
        let mut s = d.core.state().unwrap().settings;
        f(&mut s.privacy);
        d.core.update_settings(s).unwrap();
    };
    // Bob keeps his profile for friends; Carol hides pictures of strangers.
    set(&bob, &|p| p.profile_to = Some(selfchat_core::ProfileTo::Friends));
    bob.core.set_about("Only for friends").unwrap();
    let trip = alice.core.create_group_chat("Trip", &[bob_id.clone(), carol_id.clone()]).unwrap().id;
    alice.core.send_message(&trip, "hi both").unwrap();
    eventually("everyone is in the trip", || {
        bob.chat(&trip).is_some_and(|c| c.ready && c.members.len() == 2) && carol.chat(&trip).is_some_and(|c| c.ready && c.members.len() == 2)
    })
    .await;
    bob.core.send_message(&trip, "hello").unwrap();
    eventually("Carol hears Bob", || carol.bodies(&trip).contains(&"hello".to_string())).await;
    let bob_on = |d: &Device| d.chat(&trip).unwrap().members.into_iter().find(|m| m.identity_id == bob_id).unwrap();
    eventually("Alice, a friend, gets Bob's About me", || bob_on(&alice).about.as_deref() == Some("Only for friends")).await;
    tokio::time::sleep(Duration::from_secs(1)).await;
    assert_eq!(bob_on(&carol).about, None, "Carol isn't Bob's friend");
    assert_eq!(bob_on(&carol).name, "Bob", "but she sees his name");

    // Carol ignores Bob: his messages arrive, quietly.
    let incoming = Arc::new(Mutex::new(Vec::<String>::new()));
    let seen = incoming.clone();
    carol.core.set_event_sink(move |e| {
        if let CoreEvent::Incoming { author, .. } = e {
            seen.lock().unwrap().push(author);
        }
    });
    carol.core.ignore(&bob_id, true).unwrap();
    assert!(bob_on(&carol).ignored);
    assert_eq!(carol.core.ignored_people().unwrap()[0].identity_id, bob_id);
    bob.core.send_message(&trip, "are you ignoring me?").unwrap();
    alice.core.send_message(&trip, "dinner at 8").unwrap();
    eventually("both arrive", || {
        let b = carol.bodies(&trip);
        b.contains(&"are you ignoring me?".to_string()) && b.contains(&"dinner at 8".to_string())
    })
    .await;
    let heard = incoming.lock().unwrap().clone();
    assert!(heard.contains(&"Alice".to_string()) && !heard.contains(&"Bob".to_string()), "only Alice notifies: {heard:?}");
    carol.core.ignore(&bob_id, false).unwrap();
    assert!(carol.core.ignored_people().unwrap().is_empty());
}

/// A profile banner (colour, gradient or picture) reaches friends, and
/// removing it removes it for them.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn banners_reach_friends() {
    let lookup = MemoryLookup::new();
    let mut alice = Device::new("Alice");
    let mut bob = Device::new("Bob");
    alice.go_online(&lookup).await;
    bob.go_online(&lookup).await;
    let id = befriend(&alice, &bob).await.id;
    alice.core.send_message(&id, "hi").unwrap();
    eventually("Bob has the chat", || bob.chat(&id).is_some()).await;
    let alice_on_bob = || bob.core.contacts().unwrap().into_iter().next().and_then(|c| c.banner);

    assert!(alice.core.set_banner(Some("javascript:alert(1)".into())).is_err(), "only colours, gradients and pictures");
    alice.core.set_banner(Some("gradient:#c8f542,#42d6f5,135".into())).unwrap();
    assert_eq!(alice.core.state().unwrap().profile.unwrap().banner.as_deref(), Some("gradient:#c8f542,#42d6f5,135"));
    eventually("Bob sees Alice's banner", || alice_on_bob().as_deref() == Some("gradient:#c8f542,#42d6f5,135")).await;
    alice.core.set_banner(None).unwrap();
    eventually("and sees it removed", || alice_on_bob().is_none()).await;
}

/// Your name colour reaches friends with your profile, and going back to
/// the usual colour reaches them too.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn name_colours_reach_friends() {
    let lookup = MemoryLookup::new();
    let mut alice = Device::new("Alice");
    let mut bob = Device::new("Bob");
    alice.go_online(&lookup).await;
    bob.go_online(&lookup).await;
    let id = befriend(&alice, &bob).await.id;
    alice.core.send_message(&id, "hi").unwrap();
    eventually("Bob has the chat", || bob.chat(&id).is_some()).await;
    let alice_on_bob = || bob.core.contacts().unwrap().into_iter().next().and_then(|c| c.name_color);

    assert!(alice.core.set_name_color(Some("red".into())).is_err(), "only #rrggbb");
    alice.core.set_name_color(Some("#7cb8ff".into())).unwrap();
    assert_eq!(alice.core.state().unwrap().profile.unwrap().name_color.as_deref(), Some("#7cb8ff"));
    eventually("Bob sees Alice's name colour", || alice_on_bob().as_deref() == Some("#7cb8ff")).await;
    alice.core.set_name_color(None).unwrap();
    eventually("and sees it go", || alice_on_bob().is_none()).await;
}

/// After a restart the app connects to friends where they were last
/// reached, without waiting for a lookup: here the lookup after the restart
/// doesn't know Bob at all, so the saved address is the only way to him.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn reconnects_after_a_restart_without_a_lookup() {
    logs();
    let lookup = MemoryLookup::new();
    let mut alice = Device::new("Alice");
    let mut bob = Device::new("Bob");
    alice.go_online(&lookup).await;
    bob.go_online(&lookup).await;
    let chat = befriend(&alice, &bob).await;
    alice.core.send_message(&chat.id, "before").unwrap();
    eventually("Bob gets the first message", || bob.bodies(&chat.id).contains(&"before".to_string())).await;

    // Alice restarts, and her new lookup has never heard of Bob.
    alice.go_offline().await;
    let empty = MemoryLookup::new();
    // Nor does Bob's know where the restarted Alice is, so Bob can't
    // reach her first: Alice has to find him.
    alice.go_online(&empty).await;

    let after = alice.core.send_message(&chat.id, "after a restart").unwrap();
    eventually("Bob gets it straight from Alice", || bob.bodies(&chat.id).contains(&"after a restart".to_string())).await;
    eventually("and it shows delivered, not left on a mailbox", || {
        alice.core.messages(&chat.id, None, 10).unwrap_or_default().iter().any(|m| m.id == after.id && m.status == MessageStatus::Delivered)
    })
    .await;
}
