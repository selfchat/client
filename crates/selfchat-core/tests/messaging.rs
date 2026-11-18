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

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn replies_reactions_edits_files_and_forwards() {
    use selfchat_core::{EmbedInfo, OutgoingFile, SendOptions};
    let lookup = MemoryLookup::new();
    let mut adam = Device::new("Adam");
    let mut thando = Device::new("Thando");
    adam.go_online(&lookup).await;
    thando.go_online(&lookup).await;
    let id = adam.core.add_friend(&thando.core.friend_link().unwrap().full).unwrap().id;
    let first = adam.core.send_message(&id, "first").unwrap();
    eventually("Thando gets it", || thando.bodies(&id).len() == 1).await;
    let thando_id = thando.core.state().unwrap().profile.unwrap().identity_id;
    let adam_id = adam.core.state().unwrap().profile.unwrap().identity_id;

    // A reply with a mention.
    let opts = SendOptions { reply_to: Some(first.id.clone()), mentions: vec![adam_id.clone()], ..Default::default() };
    let reply = thando.core.send_message_with(&id, "@Adam yes", opts).unwrap();
    eventually("Adam gets the reply", || adam.bodies(&id).len() == 2).await;
    let got = adam.core.messages(&id, None, 10).unwrap().into_iter().find(|m| m.id == reply.id).unwrap();
    assert_eq!(got.reply_to.as_ref().unwrap().snippet, "first");
    assert_eq!(got.mentions, vec![adam_id.clone()]);

    // Reactions both ways.
    adam.core.react(&reply.id, "😂", true).unwrap();
    let reactions = |d: &Device| {
        d.core.messages(&id, None, 10).unwrap().into_iter().find(|m| m.id == reply.id).unwrap().reactions
    };
    eventually("Thando sees the reaction", || reactions(&thando).first().is_some_and(|r| r.emoji == "😂" && r.count == 1 && !r.mine)).await;
    adam.core.react(&reply.id, "😂", false).unwrap();
    eventually("and its removal", || reactions(&thando).is_empty()).await;

    // An edit shows as edited; only the author can edit.
    assert!(adam.core.edit_message(&reply.id, "hacked", vec![]).is_err());
    thando.core.edit_message(&reply.id, "@Adam yes!", vec![adam_id.clone()]).unwrap();
    eventually("Adam sees the edit", || {
        adam.core.messages(&id, None, 10).unwrap().iter().any(|m| m.id == reply.id && m.body == "@Adam yes!" && m.edited_at.is_some())
    })
    .await;

    // A file: stored encrypted here, fetched by Thando, the same bytes.
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("notes.txt");
    let content: Vec<u8> = (0..1_300_000u32).map(|i| (i % 251) as u8).collect();
    std::fs::write(&path, &content).unwrap();
    let file = OutgoingFile { path: Some(path.display().to_string()), data: None, name: None, mime: None, width: None, height: None, thumb: None };
    let sent = adam.core.send_message_with(&id, "", SendOptions { files: vec![file], ..Default::default() }).unwrap();
    assert!(sent.attachments[0].ready);
    let att = sent.attachments[0].id.clone();
    eventually("Thando downloads the file", || {
        thando.core.messages(&id, None, 10).unwrap().iter().any(|m| m.id == sent.id && m.attachments.first().is_some_and(|a| a.ready))
    })
    .await;
    let (name, mime, bytes) = thando.core.attachment_bytes(&sent.id, &att).unwrap();
    assert_eq!((name.as_str(), mime.as_str()), ("notes.txt", "text/plain"));
    assert_eq!(bytes, content);

    // Forwarding to a group keeps the file.
    let group = thando.core.create_group_chat("Pals", std::slice::from_ref(&adam_id)).unwrap().id;
    let fwd = thando.core.forward_message(&sent.id, &group).unwrap();
    assert!(fwd.forwarded && fwd.attachments[0].id == att);

    // A link preview from the author.
    let link = adam.core.send_message(&id, "see https://example.com").unwrap();
    let embed = EmbedInfo {
        url: "https://example.com".into(),
        title: Some("Example".into()),
        description: None,
        site: Some("example.com".into()),
        image: None,
        is_image: false,
        video: None,
    };
    assert!(adam.core.set_embed(&link.id, EmbedInfo { url: "javascript:alert(1)".into(), ..embed.clone() }).is_err());
    adam.core.set_embed(&link.id, embed).unwrap();
    eventually("Thando sees the preview", || {
        thando.core.messages(&id, None, 20).unwrap().iter().any(|m| m.id == link.id && m.embed.as_ref().is_some_and(|e| e.title.as_deref() == Some("Example")))
    })
    .await;
    let _ = thando_id;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn new_friends_show_checking_then_their_status() {
    use selfchat_core::Presence;
    let lookup = MemoryLookup::new();
    let mut adam = Device::new("Adam");
    let thando = Device::new("Thando"); // never goes online
    let mut lindi = Device::new("Lindi");
    adam.go_online(&lookup).await;
    lindi.go_online(&lookup).await;
    adam.core.add_friend(&thando.core.friend_link().unwrap().full).unwrap();
    adam.core.add_friend(&lindi.core.friend_link().unwrap().full).unwrap();
    let id = |d: &Device| d.core.state().unwrap().profile.unwrap().identity_id;
    let (thando_id, lindi_id) = (id(&thando), id(&lindi));
    let presence = |who: &str| adam.core.contacts().unwrap().into_iter().find(|c| c.identity_id == who).unwrap().presence;
    assert_eq!(presence(&thando_id), Presence::Checking);
    eventually("an unreachable friend shows Offline", || presence(&thando_id) == Presence::Offline).await;
    eventually("a reachable friend shows Online", || presence(&lindi_id) == Presence::Online).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn group_owner_and_permissions() {
    use selfchat_core::GroupGrant;
    let lookup = MemoryLookup::new();
    let mut adam = Device::new("Adam");
    let mut thando = Device::new("Thando");
    let mut lindi = Device::new("Lindi");
    for d in [&mut adam, &mut thando, &mut lindi] {
        d.go_online(&lookup).await;
    }
    let id = |d: &Device| d.core.state().unwrap().profile.unwrap().identity_id;
    let (adam_id, thando_id, lindi_id) = (id(&adam), id(&thando), id(&lindi));
    adam.core.add_friend(&thando.core.friend_link().unwrap().full).unwrap();
    adam.core.add_friend(&lindi.core.friend_link().unwrap().full).unwrap();
    thando.core.add_friend(&lindi.core.friend_link().unwrap().full).unwrap();
    let group = adam.core.create_group_chat("Pals", &[thando_id.clone(), lindi_id.clone()]).unwrap().id;
    adam.core.send_message(&group, "hi all").unwrap();
    let chat = |d: &Device| d.chat(&group);
    eventually("everyone is in the group", || chat(&thando).is_some_and(|c| c.ready) && chat(&lindi).is_some_and(|c| c.ready)).await;

    // The owner may do everything; others may only talk.
    let a = chat(&adam).unwrap();
    assert_eq!(a.owner.as_deref(), Some(adam_id.as_str()));
    assert!(a.rights.manage && a.rights.add_people);
    let t = chat(&thando).unwrap();
    assert_eq!(t.owner.as_deref(), Some(adam_id.as_str()));
    assert!(!t.rights.add_people && !t.rights.remove_people && !t.rights.edit_group && !t.rights.manage);
    assert!(thando.core.rename_group(&group, "Mine now").is_err());
    assert!(thando.core.remove_from_group(&group, &lindi_id).is_err());
    assert!(thando.core.set_group_grant(&group, GroupGrant { identity: lindi_id.clone(), add_people: true, remove_people: true, edit_group: true }).is_err());

    // The owner lets Thando rename the group; everyone sees it.
    adam.core
        .set_group_grant(&group, GroupGrant { identity: thando_id.clone(), add_people: false, remove_people: false, edit_group: true })
        .unwrap();
    eventually("Thando may now rename", || chat(&thando).is_some_and(|c| c.rights.edit_group && !c.rights.add_people)).await;
    eventually("Lindi knows too", || chat(&lindi).is_some_and(|c| c.grants.iter().any(|g| g.identity == thando_id && g.edit_group))).await;
    thando.core.rename_group(&group, "Best pals").unwrap();
    eventually("the rename reaches the others", || {
        chat(&adam).is_some_and(|c| c.title == "Best pals") && chat(&lindi).is_some_and(|c| c.title == "Best pals")
    })
    .await;
    // The owner can't be removed.
    assert!(adam.core.remove_from_group(&group, &adam_id).is_err());
}
