use std::time::Duration;

use super::super::fake_s3::{FakeS3, BUCKET};
use super::*;

const ACCOUNT: &str = "selfchat-0123456789abcdef";

fn backend(server: &FakeS3, folder: &str) -> S3Backend {
    S3Backend::new(&server.location(folder), &server.keys(), ACCOUNT).unwrap().tuned(1024, Duration::from_millis(1))
}

/// Bytes that differ from part to part.
fn big(n: usize) -> Vec<u8> {
    (0..n).map(|i| (i % 251) as u8).collect()
}

#[tokio::test]
async fn writes_lists_reads_and_deletes_in_its_own_folder() {
    let server = FakeS3::start().await;
    server.state.lock().unwrap().page = 2;
    server.state.lock().unwrap().objects.insert("holiday.jpg".into(), vec![1]);
    let s = backend(&server, "chats/home");
    s.test("ab12cd34").await.unwrap();
    s.write("one", b"1").await.unwrap();
    s.write("two", b"").await.unwrap();
    let bytes = big(5000);
    s.write("three", &bytes).await.unwrap();
    assert_eq!(server.names()[0], format!("chats/home/{ACCOUNT}/one"));
    let mut found = s.list().await.unwrap();
    found.sort_by(|a, b| a.name.cmp(&b.name));
    let found: Vec<(&str, u64)> = found.iter().map(|f| (f.name.as_str(), f.size)).collect();
    assert_eq!(found, vec![("one", 1), ("three", 5000), ("two", 0)], "three pages, nothing from outside the folder");
    assert_eq!(s.read("three", 5000).await.unwrap().unwrap(), bytes, "downloaded in parts");
    assert_eq!(s.read("two", 10).await.unwrap().unwrap(), Vec::<u8>::new());
    assert_eq!(s.read("four", 10).await.unwrap(), None);
    assert!(s.read("three", 4999).await.is_err(), "bigger than allowed");
    s.delete("three").await.unwrap();
    s.delete("three").await.unwrap();
    assert_eq!(s.list().await.unwrap().len(), 2);
    assert!(server.state.lock().unwrap().uploads.is_empty());
}

#[tokio::test]
async fn a_big_upload_survives_dropped_connections_and_a_busy_server() {
    let server = FakeS3::start().await;
    let s = backend(&server, "");
    {
        let mut state = server.state.lock().unwrap();
        state.drop_parts = 3;
        state.busy = 2;
        state.fail_complete = 1;
    }
    let bytes = big(4000);
    s.write("backup", &bytes).await.unwrap();
    assert_eq!(s.read("backup", 4000).await.unwrap().unwrap(), bytes);
}

#[tokio::test]
async fn an_upload_that_keeps_failing_is_dropped() {
    let server = FakeS3::start().await;
    let s = backend(&server, "");
    server.state.lock().unwrap().drop_parts = 100;
    let err = s.write("backup", &big(4000)).await.unwrap_err().to_string();
    assert!(err.starts_with("Couldn't reach the storage."), "{err}");
    let state = server.state.lock().unwrap();
    assert!(state.uploads.is_empty() && state.objects.is_empty(), "nothing left half sent");
}

#[tokio::test]
async fn refusals_say_what_to_do() {
    let server = FakeS3::start().await;
    let message = |r: Result<()>| r.unwrap_err().to_string();

    let wrong = S3Keys { access_key: "SOMEOTHERKEY".into(), secret_key: "x".into() };
    let s = S3Backend::new(&server.location(""), &wrong, ACCOUNT).unwrap();
    assert_eq!(message(s.test("d").await), "The access key or secret key is wrong.");

    let elsewhere = S3Location { bucket: "nothing-here".into(), ..server.location("") };
    let s = S3Backend::new(&elsewhere, &server.keys(), ACCOUNT).unwrap();
    let said = message(s.test("d").await);
    assert!(said.contains("There's no bucket called “nothing-here”"), "{said}");
    assert_ne!(BUCKET, "nothing-here");

    let s = backend(&server, "");
    server.state.lock().unwrap().read_only = true;
    assert!(message(s.test("d").await).contains("read-only"));
    server.state.lock().unwrap().read_only = false;
    server.state.lock().unwrap().full = true;
    assert!(message(s.test("d").await).starts_with("The storage is full."));
    assert!(message(s.write("b", &big(4000)).await).starts_with("The storage is full."));
    server.state.lock().unwrap().full = false;
    server.state.lock().unwrap().no_delete = true;
    assert!(message(s.test("d").await).contains("can't delete"));

    // Nobody there.
    let nobody = S3Location { endpoint: "http://127.0.0.1:9".into(), ..server.location("") };
    let s = S3Backend::new(&nobody, &server.keys(), ACCOUNT).unwrap().tuned(1024, Duration::from_millis(1));
    assert!(message(s.test("d").await).starts_with("Couldn't reach the storage."));
}

#[test]
fn known_refusals_from_other_servers() {
    let say = |status, code: &str| explain(Doing::Write, status, &format!("<Error><Code>{code}</Code></Error>"), "b");
    assert!(say(403, "SignatureDoesNotMatch").contains("secret key is wrong"));
    assert!(say(401, "Unauthorized").contains("secret key is wrong"));
    assert!(say(301, "PermanentRedirect").contains("another region"));
    assert!(say(400, "AuthorizationHeaderMalformed").contains("another region"));
    assert!(say(507, "XMinioStorageFull").contains("is full"));
    assert!(say(403, "QuotaExceeded").contains("is full"));
    assert!(say(403, "RequestTimeTooSkewed").contains("clock"));
    assert_eq!(say(418, "Teapot"), "The storage refused (error 418, Teapot).");
}

#[test]
fn details_are_tidied_and_checked() {
    let typed = S3Location {
        provider: S3Provider::CloudflareR2,
        endpoint: "  abc.r2.cloudflarestorage.com/ ".into(),
        region: String::new(),
        bucket: " my-bucket ".into(),
        folder: "/selfchat\\\\ alice /".into(),
    };
    let tidy = typed.clone().checked().unwrap();
    assert_eq!(tidy.endpoint, "https://abc.r2.cloudflarestorage.com");
    assert_eq!((tidy.region.as_str(), tidy.bucket.as_str(), tidy.folder.as_str()), ("auto", "my-bucket", "selfchat/alice"));
    for bad in [
        S3Location { endpoint: "ftp://x".into(), ..typed.clone() },
        S3Location { endpoint: "https://user:pass@x".into(), ..typed.clone() },
        S3Location { bucket: "a/b".into(), ..typed.clone() },
        S3Location { bucket: "..".into(), ..typed.clone() },
        S3Location { folder: "a/../b".into(), ..typed.clone() },
        S3Location { region: "us east".into(), ..typed.clone() },
        // Unencrypted over the internet.
        S3Location { endpoint: "http://s3.example.com".into(), ..typed.clone() },
    ] {
        assert!(bad.clone().checked().is_err(), "{bad:?}");
    }
    // Plain http:// is fine on this computer or your own network.
    for local in ["http://127.0.0.1:9000", "http://192.168.1.20:9000", "http://nas.local:9000", "http://minio:9000", "http://[::1]:9000"] {
        assert!(S3Location { endpoint: local.into(), ..typed.clone() }.checked().is_ok(), "{local}");
    }
    let keys = S3Keys { access_key: " AKID \n".into(), secret_key: "s3cr3t/+".into() }.checked().unwrap();
    assert_eq!(keys.access_key, "AKID");
    assert!(S3Keys { access_key: "".into(), secret_key: "x".into() }.checked().is_err());
    assert_eq!(format!("{keys:?}"), "S3Keys(hidden)");
    // A provider from a newer app reads as a custom one.
    assert_eq!(serde_json::from_str::<S3Provider>("\"somethingNew\"").unwrap(), S3Provider::Custom);
}

#[test]
fn amazon_puts_the_bucket_in_the_host_name() {
    let amazon = S3Location {
        provider: S3Provider::AmazonS3,
        endpoint: "https://s3.eu-west-1.amazonaws.com".into(),
        region: "eu-west-1".into(),
        bucket: "chats".into(),
        folder: String::new(),
    };
    let keys = S3Keys { access_key: "a".into(), secret_key: "b".into() };
    let s = S3Backend::new(&amazon, &keys, ACCOUNT).unwrap();
    assert_eq!(s.bucket.base_url().as_str(), "https://chats.s3.eu-west-1.amazonaws.com/");
    let dotted = S3Location { bucket: "my.chats".into(), ..amazon };
    let s = S3Backend::new(&dotted, &keys, ACCOUNT).unwrap();
    assert_eq!(s.bucket.base_url().as_str(), "https://s3.eu-west-1.amazonaws.com/my.chats/");
}

/// Against a real S3-compatible server (CI starts one on the machine). Set
/// `SELFCHAT_TEST_S3` to its endpoint, with `SELFCHAT_TEST_S3_ACCESS_KEY` and
/// `SELFCHAT_TEST_S3_SECRET_KEY`; without it, this does nothing.
#[tokio::test]
async fn against_a_real_s3_server() {
    let Ok(endpoint) = std::env::var("SELFCHAT_TEST_S3") else {
        eprintln!("SELFCHAT_TEST_S3 isn't set: skipped");
        return;
    };
    let keys = S3Keys {
        access_key: std::env::var("SELFCHAT_TEST_S3_ACCESS_KEY").expect("access key"),
        secret_key: std::env::var("SELFCHAT_TEST_S3_SECRET_KEY").expect("secret key"),
    };
    let location = S3Location {
        provider: S3Provider::Custom,
        endpoint,
        region: String::new(),
        bucket: "selfchat-test".into(),
        folder: "ci/folder one".into(),
    };
    let s = S3Backend::new(&location, &keys, &format!("selfchat-{}", uuid::Uuid::new_v4().simple()))
        .unwrap()
        .tuned(5 * 1024 * 1024, Duration::from_millis(100));
    // Make the bucket; it may be there from an earlier run.
    let create = s.bucket.create_bucket(&s.keys).sign(SIGNED_FOR);
    s.http.put(create).body(Vec::new()).send().await.expect("the server answers");

    s.test("ab12cd34").await.unwrap();
    s.write("small", b"hello").await.unwrap();
    // Three parts up, three down.
    let bytes = big(12 * 1024 * 1024);
    s.write("big", &bytes).await.unwrap();
    let mut names: Vec<(String, u64)> = s.list().await.unwrap().into_iter().map(|f| (f.name, f.size)).collect();
    names.sort();
    assert_eq!(names, vec![("big".into(), bytes.len() as u64), ("small".into(), 5)]);
    assert!(s.read("big", bytes.len() as u64).await.unwrap().unwrap() == bytes);
    assert_eq!(s.read("small", 100).await.unwrap().unwrap(), b"hello");
    assert_eq!(s.read("missing", 100).await.unwrap(), None);
    s.delete("big").await.unwrap();
    s.delete("small").await.unwrap();
    assert!(s.list().await.unwrap().is_empty());

    let wrong = S3Keys { access_key: keys.access_key.clone(), secret_key: "not-the-secret".into() };
    let other = S3Backend::new(&location, &wrong, "selfchat-x").unwrap();
    assert_eq!(other.test("d").await.unwrap_err().to_string(), "The access key or secret key is wrong.");
    let missing = S3Location { bucket: "selfchat-no-such-bucket".into(), ..location };
    let other = S3Backend::new(&missing, &keys, "selfchat-x").unwrap();
    assert!(other.test("d").await.unwrap_err().to_string().contains("no bucket called"));
}
