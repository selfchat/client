use std::time::Duration;

use super::super::fake_accounts::FakeAccounts;
use super::super::signin::Account;
use super::*;

const ACCOUNT: &str = "selfchat-0123456789abcdef";

fn backend(fake: &FakeAccounts) -> OneDriveBackend {
    OneDriveBackend::new(fake.signed_in(Account::Microsoft), ACCOUNT).unwrap().tuned(CHUNK_UNIT, Duration::from_millis(1))
}

/// Bytes that differ from part to part.
fn big(n: usize) -> Vec<u8> {
    (0..n).map(|i| (i % 251) as u8).collect()
}

fn path(name: &str) -> String {
    format!("{ACCOUNT}/{name}")
}

#[test]
fn parts_are_the_sizes_onedrive_takes() {
    assert_eq!(CHUNK_UNIT, 327_680);
    assert_eq!(CHUNK % CHUNK_UNIT, 0);
    // A request holds under 60 MiB.
    const { assert!(CHUNK < 60 * 1024 * 1024 && SMALL <= CHUNK) }
}

#[tokio::test]
async fn addresses_stay_in_the_app_folder() {
    let fake = FakeAccounts::start().await;
    let s = backend(&fake);
    let root = format!("{}/me/drive/special/approot", s.remote.signed.endpoints.api);
    assert_eq!(s.item("lock.json", "").unwrap(), format!("{root}:/{ACCOUNT}/lock.json"));
    assert_eq!(s.item("a", "content").unwrap(), format!("{root}:/{ACCOUNT}/a:/content"));
    for name in ["", "..", "a/b", "a?b", "a#b", "a:b", "a b"] {
        assert!(s.item(name, "").is_err(), "{name}");
    }
}

#[tokio::test]
async fn writes_lists_reads_and_deletes_in_its_own_folder() {
    let fake = FakeAccounts::start().await;
    {
        let mut state = fake.state.lock().unwrap();
        state.page = 2;
        state.onedrive.insert("selfchat-other/one".into(), b"theirs".to_vec());
    }
    let s = backend(&fake);
    assert!(s.list().await.unwrap().is_empty(), "no folder yet");
    s.write("one", b"1").await.unwrap();
    s.write("two", b"").await.unwrap();
    let bytes = big(2 * CHUNK_UNIT + 700);
    s.write("three", &bytes).await.unwrap();
    assert_eq!(fake.state.lock().unwrap().onedrive[&path("one")], b"1");
    let mut found = s.list().await.unwrap();
    found.sort_by(|a, b| a.name.cmp(&b.name));
    let found: Vec<(&str, u64)> = found.iter().map(|f| (f.name.as_str(), f.size)).collect();
    assert_eq!(found, vec![("one", 1), ("three", bytes.len() as u64), ("two", 0)], "two pages, only this account's files");
    assert_eq!(s.read("three", bytes.len() as u64).await.unwrap().unwrap(), bytes, "downloaded in parts");
    assert_eq!(s.read("two", 10).await.unwrap().unwrap(), Vec::<u8>::new());
    assert_eq!(s.read("four", 10).await.unwrap(), None);
    assert!(s.read("three", 10).await.is_err(), "bigger than allowed");
    s.write("one", b"again").await.unwrap();
    assert_eq!(s.read("one", 10).await.unwrap().unwrap(), b"again");
    s.delete("one").await.unwrap();
    s.delete("one").await.unwrap();
    assert_eq!(s.list().await.unwrap().len(), 2);
    assert_eq!(fake.state.lock().unwrap().leaked, 0, "upload and download addresses get no sign-in");
}

#[tokio::test]
async fn a_big_upload_goes_in_parts_of_a_whole_number_of_units() {
    let fake = FakeAccounts::start().await;
    let s = backend(&fake);
    let bytes = big(2 * CHUNK_UNIT + 5);
    s.write("backup", &bytes).await.unwrap();
    let (unit, total) = (CHUNK_UNIT, bytes.len());
    assert_eq!(
        fake.state.lock().unwrap().ranges,
        vec![
            format!("bytes 0-{}/{total}", unit - 1),
            format!("bytes {unit}-{}/{total}", 2 * unit - 1),
            format!("bytes {}-{}/{total}", 2 * unit, total - 1),
        ]
    );
    assert_eq!(fake.state.lock().unwrap().onedrive[&path("backup")], bytes);
}

#[tokio::test]
async fn an_upload_carries_on_from_where_it_stopped() {
    let fake = FakeAccounts::start().await;
    let s = backend(&fake);
    let bytes = big(3 * CHUNK_UNIT);
    {
        let mut state = fake.state.lock().unwrap();
        state.drop_parts = 1;
        state.half_parts = 1;
        state.busy = 2;
    }
    s.write("backup", &bytes).await.unwrap();
    let state = fake.state.lock().unwrap();
    assert_eq!(state.onedrive[&path("backup")], bytes);
    assert!(state.ranges.iter().any(|r| r.starts_with(&format!("bytes {}-", CHUNK_UNIT / 2))), "{:?}", state.ranges);
}

#[tokio::test]
async fn an_upload_onedrive_forgets_starts_again_and_one_that_keeps_failing_stops() {
    let fake = FakeAccounts::start().await;
    let s = backend(&fake);
    let bytes = big(2 * CHUNK_UNIT);
    fake.state.lock().unwrap().forget = 1;
    s.write("backup", &bytes).await.unwrap();
    assert_eq!(fake.state.lock().unwrap().onedrive.len(), 1);
    fake.state.lock().unwrap().drop_parts = 100;
    assert!(s.write("other", &bytes).await.unwrap_err().to_string().contains("OneDrive"));
    assert_eq!(fake.state.lock().unwrap().onedrive.len(), 1);
}

#[tokio::test]
async fn refusals_say_what_to_do() {
    let fake = FakeAccounts::start().await;
    let s = backend(&fake);
    fake.state.lock().unwrap().full = true;
    assert!(s.write("backup", b"x").await.unwrap_err().to_string().contains("OneDrive is full"));
    assert!(s.write("backup", &big(CHUNK_UNIT + 1)).await.unwrap_err().to_string().contains("OneDrive is full"));
    fake.state.lock().unwrap().off = true;
    assert!(backend(&fake).check().await.unwrap_err().to_string().contains("no OneDrive"));
}

#[tokio::test]
async fn microsoft_renews_the_sign_in_each_time_without_a_secret() {
    let fake = FakeAccounts::start().await;
    let s = backend(&fake);
    let before = s.remote.signed.keys().await.refresh_token.clone();
    s.list().await.unwrap();
    let after = s.remote.signed.keys().await.refresh_token.clone();
    assert_ne!(before, after, "the new one is the one kept");
    fake.state.lock().unwrap().reject_access = 1;
    s.list().await.unwrap();
    let asked = fake.state.lock().unwrap().asked.clone();
    assert_eq!(asked.len(), 2);
    assert_eq!(asked[1]["refresh_token"], after);
    assert_eq!(asked[1]["scope"], "Files.ReadWrite.AppFolder offline_access");
    assert!(!asked[1].contains_key("client_secret"));
    fake.state.lock().unwrap().revoke();
    assert!(s.list().await.unwrap_err().to_string().contains("Microsoft signed selfchat out"));
    let keys = s.remote.signed.keys().await;
    assert!(keys.ended && !keys.signed_in(), "not tried again until signed in again");
}
