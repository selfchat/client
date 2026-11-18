//! Offline delivery through a real personal node: Thando pairs his node,
//! goes offline, and Adam still adds him, starts the chat and sends him
//! messages. When Thando comes back, he collects everything from his node.

use std::sync::Arc;
use std::time::Duration;

use iroh::address_lookup::MemoryLookup;
use selfchat_core::net::{Net, NetConfig};
use selfchat_core::secrets::MemorySecrets;
use selfchat_core::{Core, MessageStatus};
use selfchat_node::iroh_api::{id_string, IrohConfig, NodeEndpoint};
use selfchat_node::{Node, NodeConfig};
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
async fn messages_wait_on_the_personal_node() {
    let lookup = MemoryLookup::new();

    // Thando's personal node.
    let node_dir = tempfile::tempdir().unwrap();
    let node = Node::open(NodeConfig::new(node_dir.path())).await.unwrap();
    let cfg = IrohConfig { relays: false, dht: false, mdns: false, localhost_only: true };
    let endpoint = NodeEndpoint::start(node.clone(), cfg).await.unwrap();
    lookup.set_endpoint_info(endpoint.addr());
    let node_id = id_string(&endpoint.id());

    let (adam, _a) = device("Adam");
    let (thando, _t) = device("Thando");
    let net_adam = Net::start(adam.clone(), NetConfig::local(lookup.clone())).await.unwrap();
    lookup.set_endpoint_info(net_adam.addr());
    let net_thando = Net::start(thando.clone(), NetConfig::local(lookup.clone())).await.unwrap();
    lookup.set_endpoint_info(net_thando.addr());

    // Thando pairs his node.
    let link = PairingLink { v: 1, code: node.new_pairing_code().await.unwrap(), node: Some(node_id.clone()), relay: None, url: None };
    net_thando.pair_node(&link.encode()).await.unwrap();
    assert_eq!(thando.personal_nodes().unwrap().len(), 1);
    assert_eq!(thando.identity_record().unwrap().nodes, vec![node_id.clone()]);

    // Thando goes offline. Adam adds him; Adam's app would learn Thando's
    // node from his identity record on the DHT (no DHT in this test).
    let thando_link = thando.friend_link().unwrap().full;
    net_thando.shutdown().await;
    let chat = adam.add_friend(&thando_link).unwrap();
    let thando_id = chat.members[0].identity_id.clone();
    adam.set_contact_nodes(&thando_id, std::slice::from_ref(&node_id)).unwrap();
    net_adam.wake();

    // The chat starts from a key package Thando left on his node, and the
    // message waits there.
    eventually("encryption set up from the node's key package", 60, || {
        adam.chats().unwrap().iter().any(|c| c.id == chat.id && c.ready)
    })
    .await;
    adam.send_message(&chat.id, "see this when you're back").unwrap();
    eventually("Adam sees Sent to their personal node", 60, || {
        adam.messages(&chat.id, None, 10).unwrap().last().map(|m| m.status) == Some(MessageStatus::Stored)
    })
    .await;

    // Thando comes back: his app collects from the node straight away.
    let net_thando = Net::start(thando.clone(), NetConfig::local(lookup.clone())).await.unwrap();
    lookup.set_endpoint_info(net_thando.addr());
    eventually("Thando gets the message from his node", 30, || {
        thando
            .messages(&chat.id, None, 10)
            .map(|m| m.iter().any(|m| m.body == "see this when you're back"))
            .unwrap_or(false)
    })
    .await;

    // And the chat carries on directly.
    thando.send_message(&chat.id, "back now").unwrap();
    eventually("Adam gets the reply", 30, || adam.messages(&chat.id, None, 10).unwrap().iter().any(|m| m.body == "back now")).await;
    thando.mark_read(&chat.id).unwrap();
    eventually("Adam sees Read", 30, || {
        adam.messages(&chat.id, None, 10).unwrap().iter().any(|m| m.mine && m.status == MessageStatus::Read)
    })
    .await;

    // A file from Thando is copied to his node, so Adam gets it even after
    // Thando's device goes offline.
    let mut settings = adam.state().unwrap().settings;
    settings.auto_download_mb = 0;
    adam.update_settings(settings).unwrap();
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
    let sent = thando.send_message_with(&chat.id, "", selfchat_core::SendOptions { files: vec![file], ..Default::default() }).unwrap();
    let att = sent.attachments[0].id.clone();
    eventually("Adam gets the message (not the file yet)", 30, || {
        adam.messages(&chat.id, None, 20).unwrap().iter().any(|m| m.id == sent.id && !m.attachments[0].ready)
    })
    .await;
    for _ in 0..300 {
        if node.read_blob(&att, 0, 1).await.is_ok() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    assert!(node.read_blob(&att, 0, 1).await.is_ok(), "Thando's app copied the file to his node");
    net_thando.shutdown().await;
    adam.download_attachment(&att);
    eventually("Adam downloads it from Thando's node", 30, || {
        adam.messages(&chat.id, None, 20).unwrap().iter().any(|m| m.id == sent.id && m.attachments[0].ready)
    })
    .await;
    assert_eq!(adam.attachment_bytes(&sent.id, &att).unwrap().2, content);

    net_adam.shutdown().await;
    endpoint.shutdown().await;
}
