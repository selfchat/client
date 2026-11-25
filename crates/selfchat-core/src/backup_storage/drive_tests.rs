use std::time::Duration;

use super::super::fake_accounts::FakeAccounts;
use super::super::signin::Account;
use super::*;

const ACCOUNT: &str = "selfchat-0123456789abcdef";

fn backend(fake: &FakeAccounts) -> DriveBackend {
    DriveBackend::new(fake.signed_in(Account::Google), ACCOUNT).unwrap().tuned(CHUNK_UNIT, Duration::from_millis(1))
}

/// Bytes that differ from part to part.
fn big(n: usize) -> Vec<u8> {
    (0..n).map(|i| (i % 251) as u8).collect()
}

fn full(name: &str) -> String {
    format!("{ACCOUNT}/{name}")
}

#[test]
fn parts_are_the_sizes_drive_takes() {
    assert_eq!(CHUNK_UNIT, 262_144);
    assert_eq!(CHUNK % CHUNK_UNIT, 0);
}

#[test]
fn values_in_a_search_are_quoted() {
    assert_eq!(quoted(r"a'b\c"), r"a\'b\\c");
    assert_eq!(with_query("https://x/files", &[("q", "name = 'a&b'")]), "https://x/files?q=name+%3D+%27a%26b%27");
    assert!(safe_id("1Ab-_9").is_ok());
    for id in ["", "../x", "a?b", "a/b"] {
        assert!(safe_id(id).is_err(), "{id}");
    }
}

#[tokio::test]
async fn writes_lists_reads_and_deletes_in_its_own_folder() {
    let fake = FakeAccounts::start().await;
    {
        let mut state = fake.state.lock().unwrap();
        state.page = 2;
        state.add_drive("someone-else/one", b"theirs");
        state.add_drive("holiday.jpg", b"x");
    }
    let s = backend(&fake);
    s.check().await.unwrap();
    s.write("one", b"1").await.unwrap();
    s.write("two", b"").await.unwrap();
    let bytes = big(3 * CHUNK_UNIT + 1000);
    s.write("three", &bytes).await.unwrap();
    assert!(fake.state.lock().unwrap().drive_names().contains(&full("one")));
    let mut found = s.list().await.unwrap();
    found.sort_by(|a, b| a.name.cmp(&b.name));
    let found: Vec<(&str, u64)> = found.iter().map(|f| (f.name.as_str(), f.size)).collect();
    assert_eq!(found, vec![("one", 1), ("three", bytes.len() as u64), ("two", 0)], "three pages, only this account's");
    assert_eq!(s.read("three", bytes.len() as u64).await.unwrap().unwrap(), bytes, "downloaded in parts");
    assert_eq!(s.read("two", 10).await.unwrap().unwrap(), Vec::<u8>::new());
    assert_eq!(s.read("four", 10).await.unwrap(), None);
    assert!(s.read("three", 10).await.is_err(), "bigger than allowed");

    // Writing again changes the file there rather than adding another.
    s.write("one", b"again").await.unwrap();
    assert_eq!(fake.state.lock().unwrap().drive.iter().filter(|f| f.name == full("one")).count(), 1);
    assert_eq!(s.read("one", 10).await.unwrap().unwrap(), b"again");
    s.delete("one").await.unwrap();
    s.delete("one").await.unwrap();
    assert_eq!(s.list().await.unwrap().len(), 2);
    assert_eq!(fake.state.lock().unwrap().leaked, 0, "upload addresses get no sign-in");
}

#[tokio::test]
async fn the_oldest_of_two_files_with_one_name_counts() {
    let fake = FakeAccounts::start().await;
    {
        let mut state = fake.state.lock().unwrap();
        state.add_drive(&full("lock"), b"first");
        state.add_drive(&full("lock"), b"second");
    }
    let s = backend(&fake);
    assert_eq!(s.read("lock", 10).await.unwrap().unwrap(), b"first");
    assert_eq!(s.list().await.unwrap().len(), 1);
    s.write("lock", b"mine").await.unwrap();
    assert_eq!(s.read("lock", 10).await.unwrap().unwrap(), b"mine");
    s.delete("lock").await.unwrap();
    assert!(fake.state.lock().unwrap().drive.is_empty(), "both go");
}

#[tokio::test]
async fn a_big_upload_goes_in_parts_of_a_whole_number_of_units() {
    let fake = FakeAccounts::start().await;
    let s = backend(&fake);
    let bytes = big(2 * CHUNK_UNIT + 5);
    s.write("backup", &bytes).await.unwrap();
    let unit = CHUNK_UNIT;
    let total = bytes.len();
    assert_eq!(
        fake.state.lock().unwrap().ranges,
        vec![
            format!("bytes 0-{}/{total}", unit - 1),
            format!("bytes {unit}-{}/{total}", 2 * unit - 1),
            format!("bytes {}-{}/{total}", 2 * unit, total - 1),
        ]
    );
    assert_eq!(fake.state.lock().unwrap().drive[0].bytes, bytes);
}

#[tokio::test]
async fn an_upload_carries_on_from_where_it_stopped() {
    let fake = FakeAccounts::start().await;
    let s = backend(&fake);
    let bytes = big(3 * CHUNK_UNIT);
    {
        let mut state = fake.state.lock().unwrap();
        // A part is lost, then only half of one arrives.
        state.drop_parts = 1;
        state.half_parts = 1;
        state.busy = 2;
    }
    s.write("backup", &bytes).await.unwrap();
    let state = fake.state.lock().unwrap();
    assert_eq!(state.drive[0].bytes, bytes);
    let total = bytes.len();
    assert!(state.ranges.contains(&format!("bytes */{total}")), "asked how far it got: {:?}", state.ranges);
    assert!(state.ranges.iter().any(|r| r.starts_with(&format!("bytes {}-", CHUNK_UNIT / 2))), "{:?}", state.ranges);
}

#[tokio::test]
async fn an_upload_drive_forgets_starts_again_and_one_that_keeps_failing_stops() {
    let fake = FakeAccounts::start().await;
    let s = backend(&fake);
    let bytes = big(2 * CHUNK_UNIT);
    fake.state.lock().unwrap().forget = 1;
    s.write("backup", &bytes).await.unwrap();
    assert_eq!(fake.state.lock().unwrap().drive.len(), 1);
    fake.state.lock().unwrap().drop_parts = 100;
    assert!(s.write("other", &bytes).await.unwrap_err().to_string().contains("Google Drive"));
    assert_eq!(fake.state.lock().unwrap().drive.len(), 1);
}

#[tokio::test]
async fn refusals_say_what_to_do() {
    let fake = FakeAccounts::start().await;
    let s = backend(&fake);
    fake.state.lock().unwrap().full = true;
    assert!(s.write("backup", b"x").await.unwrap_err().to_string().contains("Drive is full"));
    fake.state.lock().unwrap().off = true;
    assert!(s.check().await.unwrap_err().to_string().contains("Google Drive API is off"));
}

#[tokio::test]
async fn a_refused_access_token_is_made_again_once() {
    let fake = FakeAccounts::start().await;
    let s = backend(&fake);
    s.list().await.unwrap();
    s.list().await.unwrap();
    assert_eq!(fake.state.lock().unwrap().asked.len(), 1, "one access token does for both");
    fake.state.lock().unwrap().reject_access = 1;
    s.list().await.unwrap();
    let asked = fake.state.lock().unwrap().asked.clone();
    assert_eq!(asked.len(), 2);
    assert_eq!(asked[1]["grant_type"], "refresh_token");
    assert_eq!(asked[1]["client_secret"], super::super::fake_accounts::GOOGLE_SECRET);
    assert!(!asked[1].contains_key("scope"));
    fake.state.lock().unwrap().revoke();
    assert!(s.list().await.unwrap_err().to_string().contains("Google signed selfchat out"));
}
