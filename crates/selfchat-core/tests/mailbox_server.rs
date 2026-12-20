//! Offline delivery through a real mailbox server: Bob pairs his node,
//! goes offline, and Alice still adds him, starts the chat and sends him
//! messages. When Bob comes back, he collects everything from his node.

use std::sync::Arc;
use std::time::Duration;

use iroh::address_lookup::MemoryLookup;
use selfchat_core::net::{Net, NetConfig};
use selfchat_core::secrets::MemorySecrets;
use selfchat_core::{Core, MessageStatus};
use selfchat_mailbox::iroh_api::{id_string, IrohConfig, NodeEndpoint};
use selfchat_mailbox::{Node, NodeConfig};
use selfchat_proto::pairing::PairingLink;

async fn eventually(what: &str, secs: u64, mut f: impl FnMut() -> bool) {
    let start = std::time::Instant::now();
    for _ in 0..secs * 10 {
        if f() {
            println!("{what}: {:?}", start.elapsed());
            return;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    panic!("timed out waiting for: {what}");
}

fn device(name: &str) -> (Arc<Core>, tempfile::TempDir) {
    let dir = tempfile::tempdir().unwrap();
    let core = Arc::new(Core::open(dir.path(), Box::<MemorySecrets>::default()).unwrap());
    core.create_account(name, "#c8f542").unwrap();
    (core, dir)
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn messages_wait_on_the_mailbox_server() {
    let lookup = MemoryLookup::new();

    // Bob's mailbox server.
    let node_dir = tempfile::tempdir().unwrap();
    let node = Node::open(NodeConfig::new(node_dir.path())).await.unwrap();
    let cfg = IrohConfig { relays: false, own_relay: None, dht: false, mdns: false, localhost_only: true };
    let endpoint = NodeEndpoint::start(node.clone(), cfg).await.unwrap();
    lookup.set_endpoint_info(endpoint.addr());
    let node_id = id_string(&endpoint.id());

    let (alice, _a) = device("Alice");
    let (bob, _t) = device("Bob");
    let net_adam = Net::start(alice.clone(), NetConfig::local(lookup.clone())).await.unwrap();
    lookup.set_endpoint_info(net_adam.addr());
    let net_thando = Net::start(bob.clone(), NetConfig::local(lookup.clone())).await.unwrap();
    lookup.set_endpoint_info(net_thando.addr());

    // Bob pairs his node.
    let link = PairingLink { v: 1, code: node.new_pairing_code().await.unwrap(), node: Some(node_id.clone()), relay: None, url: None };
    net_thando.pair_mailbox_server(&link.encode()).await.unwrap();
    assert_eq!(bob.mailboxes().unwrap().len(), 1);
    assert_eq!(bob.identity_record().unwrap().nodes, vec![node_id.clone()]);
    // What it can do is known at once, not at the next hourly check.
    assert!(bob.mailboxes().unwrap()[0].features.iter().any(|f| f == "mailbox"));

    // Bob goes offline. Alice adds him; Alice's app would learn Bob's
    // node from his identity record on the DHT (no DHT in this test).
    let thando_link = bob.friend_link().unwrap().full;
    net_thando.shutdown().await;
    let chat = alice.add_friend(&thando_link).unwrap();
    let thando_id = chat.members[0].identity_id.clone();
    alice.set_contact_nodes(&thando_id, std::slice::from_ref(&node_id)).unwrap();
    net_adam.wake();

    // The chat starts from a key package Bob left on his node, and the
    // message waits there.
    eventually("encryption set up from the node's key package", 60, || {
        alice.chats().unwrap().iter().any(|c| c.id == chat.id && c.ready)
    })
    .await;
    alice.send_message(&chat.id, "see this when you're back").unwrap();
    eventually("Alice sees Sent to their mailbox server", 60, || {
        alice.messages(&chat.id, None, 10).unwrap().last().map(|m| m.status) == Some(MessageStatus::Stored)
    })
    .await;

    // Bob comes back: his app collects from the node straight away.
    let net_thando = Net::start(bob.clone(), NetConfig::local(lookup.clone())).await.unwrap();
    lookup.set_endpoint_info(net_thando.addr());
    eventually("Bob gets the message from his node", 30, || {
        bob
            .messages(&chat.id, None, 10)
            .map(|m| m.iter().any(|m| m.body == "see this when you're back"))
            .unwrap_or(false)
    })
    .await;

    // And the chat carries on directly.
    bob.send_message(&chat.id, "back now").unwrap();
    eventually("Alice gets the reply", 30, || alice.messages(&chat.id, None, 10).unwrap().iter().any(|m| m.body == "back now")).await;
    bob.mark_read(&chat.id).unwrap();
    eventually("Alice sees Read", 30, || {
        alice.messages(&chat.id, None, 10).unwrap().iter().any(|m| m.mine && m.status == MessageStatus::Read)
    })
    .await;

    // A file from Bob is copied to his node, so Alice gets it even after
    // Bob's device goes offline.
    let mut settings = alice.state().unwrap().settings;
    settings.auto_download_mb = 0;
    alice.update_settings(settings).unwrap();
    let content: Vec<u8> = (0..1_500_000u32).map(|i| (i % 249) as u8).collect();
    let file = selfchat_core::OutgoingFile {
        path: None,
        data: Some(base64::Engine::encode(&base64::engine::general_purpose::STANDARD, &content)),
        name: Some("notes.txt".into()),
        mime: Some("text/plain".into()),
        width: None,
        height: None,
        thumb: None,
    };
    let sent = bob.send_message_with(&chat.id, "", selfchat_core::SendOptions { files: vec![file], ..Default::default() }).unwrap();
    let att = sent.attachments[0].id.clone();
    eventually("Alice gets the message (not the file yet)", 30, || {
        alice.messages(&chat.id, None, 20).unwrap().iter().any(|m| m.id == sent.id && !m.attachments[0].ready)
    })
    .await;
    for _ in 0..300 {
        if node.read_blob(&att, 0, 1).await.is_ok() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    assert!(node.read_blob(&att, 0, 1).await.is_ok(), "Bob's app copied the file to his node");
    net_thando.shutdown().await;
    alice.download_attachment(&att);
    eventually("Alice downloads it from Bob's node", 30, || {
        alice.messages(&chat.id, None, 20).unwrap().iter().any(|m| m.id == sent.id && m.attachments[0].ready)
    })
    .await;
    assert_eq!(alice.attachment_bytes(&sent.id, &att).unwrap().2, content);

    net_adam.shutdown().await;
    endpoint.shutdown().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn backup_on_the_mailbox_restores_a_new_device() {
    let lookup = MemoryLookup::new();
    let node_dir = tempfile::tempdir().unwrap();
    let node = Node::open(NodeConfig::new(node_dir.path())).await.unwrap();
    let cfg = IrohConfig { relays: false, own_relay: None, dht: false, mdns: false, localhost_only: true };
    let endpoint = NodeEndpoint::start(node.clone(), cfg).await.unwrap();
    lookup.set_endpoint_info(endpoint.addr());
    let node_id = id_string(&endpoint.id());

    let (alice, _a) = device("Alice");
    let (bob, _b) = device("Bob");
    let net = Net::start(alice.clone(), NetConfig::local(lookup.clone())).await.unwrap();
    lookup.set_endpoint_info(net.addr());
    let link = PairingLink { v: 1, code: node.new_pairing_code().await.unwrap(), node: Some(node_id.clone()), relay: None, url: None };
    net.pair_mailbox_server(&link.encode()).await.unwrap();
    let chat = alice.add_friend(&bob.friend_link().unwrap().full).unwrap();
    alice.send_message(&chat.id, "kept in the backup").unwrap();

    // One made on pairing, before the message, doesn't count.
    let asked_at = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis() as i64;
    alice.back_up_now();
    eventually("the backup reaches the mailbox", 30, || alice.last_mailbox_backup().unwrap().is_some_and(|at| at >= asked_at)).await;
    let identity = alice.state().unwrap().profile.unwrap().identity_id;
    assert!(node.backup(&identity).await.is_ok());

    // A new device with only the recovery words.
    let words = alice.recovery_words().unwrap().join(" ");
    let dir = tempfile::tempdir().unwrap();
    let fresh = Core::open(dir.path(), Box::<MemorySecrets>::default()).unwrap();
    let parsed = selfchat_proto::identity::RecoveryWords::parse(&words).unwrap();
    let fetched = selfchat_core::net::fetch_backup(&parsed, NetConfig::local(lookup.clone()), vec![node_id.clone()]).await.unwrap();
    assert!(fetched.made_at > 0, "the backup says when it was made");
    assert!(!fetched.older_elsewhere);
    let profile = fresh.restore_from_backup_bytes(&words, &fetched.bytes).unwrap();
    assert_eq!(profile.name, "Alice");
    assert!(fresh.messages(&chat.id, None, 10).unwrap().iter().any(|m| m.body == "kept in the backup"));

    // Someone else's words can't get it.
    let other = selfchat_proto::identity::RecoveryWords::generate();
    assert!(selfchat_core::net::fetch_backup(&other, NetConfig::local(lookup.clone()), vec![node_id]).await.is_err());

    net.shutdown().await;
    endpoint.shutdown().await;
}

/// Alice pastes the setup command on her server: it starts with the token,
/// checks in with her laptop, and her laptop pairs with it. Then she names
/// it and opens its details.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_server_started_with_a_setup_token_pairs_and_shows_its_details() {
    let lookup = MemoryLookup::new();
    let (alice, _a) = device("Alice");
    let net = Net::start(alice.clone(), NetConfig::local(lookup.clone())).await.unwrap();
    lookup.set_endpoint_info(net.addr());

    let setup = net.start_setup().unwrap();
    assert_eq!(net.start_setup().unwrap().token, setup.token, "the same token until it's used");
    let token = selfchat_proto::setup::SetupToken::decode(&setup.token).unwrap();

    // Her server, started with the token, finds her laptop on localhost.
    let node_dir = tempfile::tempdir().unwrap();
    let node = Node::open(NodeConfig::new(node_dir.path())).await.unwrap();
    let cfg = IrohConfig { relays: false, own_relay: None, dht: false, mdns: false, localhost_only: true };
    let mut endpoint = NodeEndpoint::start(node.clone(), cfg).await.unwrap();
    let laptop = MemoryLookup::new();
    laptop.add_endpoint_info(net.addr());
    endpoint.endpoint().address_lookup().unwrap().add(laptop);
    let node_id = id_string(&endpoint.id());
    // selfchat-mailbox is built on the older protocol until its next release: same JSON.
    let token = serde_json::from_value(serde_json::to_value(&token).unwrap()).unwrap();
    endpoint.start_setup(token).await.unwrap();

    eventually("the laptop pairs with the server", 30, || alice.mailboxes().unwrap().iter().any(|n| n.id == node_id)).await;
    eventually("the app hears it paired", 10, || net.setup_state().paired.as_deref() == Some(node_id.as_str())).await;
    assert!(net.setup_state().waiting.is_none(), "the token is used up");
    assert!(node.is_paired().await.unwrap());

    alice.rename_mailbox(&node_id, Some("  Home server ")).unwrap();
    let details = net.mailbox_details(&node_id).await.unwrap();
    assert_eq!(details.error, None);
    assert_eq!(details.node.name.as_deref(), Some("Home server"));
    assert!(details.node.features.iter().any(|f| f == "name"));
    assert!(details.version.version.is_some());
    assert!(details.started_at.is_some());
    let holds = details.holds.unwrap();
    assert!(holds.devices.iter().any(|d| d.this_device), "{holds:?}");
    let conn = details.connection.expect("connected");
    assert!(conn.direct, "localhost is direct");

    // A name that's too long never leaves the app.
    assert!(alice.rename_mailbox(&node_id, Some(&"x".repeat(65))).is_err());
    endpoint.shutdown().await;
}

/// A mailbox server added on one device reaches Alice's other device: one
/// paired before her laptop was linked comes with the link, one paired
/// after comes as a note, and the laptop's checks find both accept it.
/// Removing one on the laptop removes it on the phone.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn mailbox_servers_follow_you_to_your_other_devices() {
    use selfchat_core::net::{DeviceCodeBoard, DeviceCodeListener};
    let lookup = MemoryLookup::new();
    let board = DeviceCodeBoard::default();
    let cfg = || NetConfig { link_board: Some(board.clone()), ..NetConfig::local(lookup.clone()) };
    let start_server = || async {
        let dir = tempfile::tempdir().unwrap();
        let node = Node::open(NodeConfig::new(dir.path())).await.unwrap();
        let ncfg = IrohConfig { relays: false, own_relay: None, dht: false, mdns: false, localhost_only: true };
        let ep = NodeEndpoint::start(node.clone(), ncfg).await.unwrap();
        lookup.set_endpoint_info(ep.addr());
        let id = id_string(&ep.id());
        let link = PairingLink { v: 1, code: node.new_pairing_code().await.unwrap(), node: Some(id.clone()), relay: None, url: None };
        (dir, ep, link.encode(), id)
    };

    let (phone, _p) = device("Alice");
    let phone_net = Net::start(phone.clone(), cfg()).await.unwrap();
    lookup.set_endpoint_info(phone_net.addr());
    let (_d1, home_ep, home_link, home) = start_server().await;
    phone_net.pair_mailbox_server(&home_link).await.unwrap();

    // Alice links her laptop: it starts with the home server.
    let laptop_dir = tempfile::tempdir().unwrap();
    let laptop = Arc::new(Core::open(laptop_dir.path(), Box::<MemorySecrets>::default()).unwrap());
    let listener = DeviceCodeListener::start(laptop.clone(), cfg()).await.unwrap();
    lookup.set_endpoint_info(listener.addr());
    phone_net.add_device(&listener.code).await.unwrap();
    listener.finished().await;
    listener.stop().await;
    let ids = |c: &Core| c.mailboxes().unwrap().into_iter().map(|n| n.id).collect::<Vec<_>>();
    assert_eq!(ids(&laptop), vec![home.clone()]);
    let laptop_net = Net::start(laptop.clone(), cfg()).await.unwrap();
    lookup.set_endpoint_info(laptop_net.addr());

    // A second server, paired on the phone after linking, reaches the laptop.
    let (_d2, attic_ep, attic_link, attic) = start_server().await;
    phone_net.pair_mailbox_server(&attic_link).await.unwrap();
    phone_net.wake();
    eventually("the laptop gets the attic server", 30, || ids(&laptop).contains(&attic)).await;
    // It accepts the laptop without pairing again.
    eventually("the attic server answers the laptop", 30, || {
        laptop.mailboxes().unwrap().iter().any(|n| n.id == attic && n.online)
    })
    .await;
    // Both devices publish the same list.
    assert_eq!(phone.identity_record().unwrap().nodes, laptop.identity_record().unwrap().nodes);

    // Removed on the laptop: removed on the phone.
    laptop.remove_node(&home).unwrap();
    laptop_net.wake();
    eventually("the phone drops the home server", 30, || !ids(&phone).contains(&home)).await;
    assert_eq!(phone.identity_record().unwrap().nodes, vec![attic.clone()]);
    assert_eq!(laptop.identity_record().unwrap().nodes, vec![attic]);
    home_ep.shutdown().await;
    attic_ep.shutdown().await;
}

/// Your mailbox server is reached from where it was last seen, with no
/// lookup answering, and a moved server is still found through the lookup.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_mailbox_server_is_reached_from_where_it_was_last_seen() {
    use selfchat_proto::node::{NodeRequest, NodeResponse};

    let node_dir = tempfile::tempdir().unwrap();
    let node = Node::open(NodeConfig::new(node_dir.path())).await.unwrap();
    let cfg = IrohConfig { relays: false, own_relay: None, dht: false, mdns: false, localhost_only: true };
    let endpoint = NodeEndpoint::start(node.clone(), cfg.clone()).await.unwrap();
    let node_id = id_string(&endpoint.id());

    let (bob, _t) = device("Bob");
    let lookup = MemoryLookup::new();
    lookup.set_endpoint_info(endpoint.addr());
    let net = Net::start(bob.clone(), NetConfig::local(lookup)).await.unwrap();
    let link = PairingLink { v: 1, code: node.new_pairing_code().await.unwrap(), node: Some(node_id.clone()), relay: None, url: None };
    net.pair_mailbox_server(&link.encode()).await.unwrap();
    bob.rename_mailbox(&node_id, Some("Home server")).unwrap();
    net.shutdown().await;

    // The app opens again and no lookup knows the server: the remembered
    // address is enough.
    let net = Net::start(bob.clone(), NetConfig::local(MemoryLookup::new())).await.unwrap();
    let answer = net.node_call(&node_id, &NodeRequest::Info).await;
    assert!(matches!(answer, Ok(NodeResponse::Info { .. })), "reached from the remembered address: {answer:?}");
    let name = |bob: &Core| bob.mailboxes().unwrap().into_iter().find(|m| m.id == node_id).unwrap().name;
    assert_eq!(name(&bob).as_deref(), Some("Home server"), "named straight away");
    net.shutdown().await;

    // The server moved (same key, new port): the old address fails and the
    // lookup still finds it.
    endpoint.shutdown().await;
    let moved = NodeEndpoint::start(node.clone(), cfg).await.unwrap();
    assert_eq!(id_string(&moved.id()), node_id);
    let lookup = MemoryLookup::new();
    lookup.set_endpoint_info(moved.addr());
    let net = Net::start(bob.clone(), NetConfig::local(lookup)).await.unwrap();
    let answer = net.node_call(&node_id, &NodeRequest::Info).await;
    assert!(matches!(answer, Ok(NodeResponse::Info { .. })), "found through the lookup: {answer:?}");
    net.shutdown().await;
    moved.shutdown().await;
}
