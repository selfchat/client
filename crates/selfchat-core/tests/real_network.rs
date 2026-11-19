//! Two devices find each other the way they do on different home networks:
//! the Mainline DHT for addresses, relays when a direct path fails. No mDNS
//! or shared lookup. Needs internet access, so it's ignored by default:
//!
//!     cargo test -p selfchat-core --test real_network -- --ignored --nocapture

use std::sync::Arc;
use std::time::{Duration, Instant};

use selfchat_core::net::{Net, NetConfig};
use selfchat_core::secrets::MemorySecrets;
use selfchat_core::{Core, MessageStatus};

fn device(name: &str) -> (Arc<Core>, tempfile::TempDir) {
    let dir = tempfile::tempdir().unwrap();
    let core = Arc::new(Core::open(dir.path(), Box::<MemorySecrets>::default()).unwrap());
    core.create_account(name, "#c8f542").unwrap();
    (core, dir)
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "uses the internet: Mainline DHT and public relays"]
async fn dht_and_relays_only() {
    let _ = tracing_subscriber::fmt().with_env_filter("selfchat_core=info").with_test_writer().try_init();
    let cfg = NetConfig { mdns: false, ..NetConfig::default() };
    let (alice, _a) = device("Alice");
    let (bob, _t) = device("Bob");
    let na = Net::start(alice.clone(), cfg.clone()).await.unwrap();
    let nt = Net::start(bob.clone(), cfg).await.unwrap();

    // Let Bob find his home relay, as a real app would have long before
    // someone copies their link.
    tokio::time::sleep(Duration::from_secs(3)).await;
    let started = Instant::now();
    // The short link: only the identity key, so Bob's devices come from
    // his identity record on the DHT.
    let links = bob.friend_link().unwrap();
    let chat = alice.add_friend(if std::env::var("SHORT").is_ok() { &links.short } else { &links.full }).unwrap();
    alice.send_message(&chat.id, "found you through the DHT").unwrap();
    let deadline = Duration::from_secs(180);
    loop {
        let got = bob.messages(&chat.id, None, 10).map(|m| m.len()).unwrap_or(0);
        if got == 1 {
            break;
        }
        assert!(started.elapsed() < deadline, "no delivery within {deadline:?}");
        tokio::time::sleep(Duration::from_millis(250)).await;
    }
    println!("first message delivered after {:?}", started.elapsed());

    let t = Instant::now();
    bob.send_message(&chat.id, "and back").unwrap();
    while alice.messages(&chat.id, None, 10).unwrap().len() < 2 {
        assert!(t.elapsed() < Duration::from_secs(30));
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    println!("reply delivered after {:?}", t.elapsed());
    while alice.messages(&chat.id, None, 10).unwrap()[0].status == MessageStatus::Waiting {
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    println!("network: {:?}", alice.network_status());
    na.shutdown().await;
    nt.shutdown().await;
}
