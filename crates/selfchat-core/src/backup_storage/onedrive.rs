//! OneDrive backup storage, in the folder OneDrive keeps for your app
//! (`Apps/…`, named after your app registration): selfchat can't see
//! anything else in the OneDrive. Reached through Microsoft Graph; backups
//! bigger than a few megabytes go up in an upload session, in parts.

use std::ops::Range;
use std::sync::Arc;

use reqwest::header::{CONTENT_RANGE, CONTENT_TYPE, RANGE};
use serde::Deserialize;
use serde_json::{json, Value};
use tokio::sync::OnceCell;

use super::backend::{Backend, StoredFile};
use super::http::{self, Answer, Progress, Sent, Service, MAX_ANSWER};
use super::signin::{safe_address, same_server, Remote, SignedIn};
use crate::{Error, Result};

/// What every part of an upload session but the last must be a multiple of.
pub(super) const CHUNK_UNIT: usize = 320 * 1024;
/// The size of each part of a big upload, and of each part downloaded.
const CHUNK: usize = 32 * CHUNK_UNIT;
/// Files up to this size go up in one request.
const SMALL: usize = 4 * 1024 * 1024;
/// Pages of a list before giving up (200 files each).
const MAX_PAGES: usize = 500;
/// Upload sessions started again when OneDrive forgets one.
const SESSIONS: u32 = 3;
/// Where a download's address is in a file's details.
const DOWNLOAD: &str = "@microsoft.graph.downloadUrl";

/// How requests to OneDrive go wrong.
struct Words;

impl Service for Words {
    fn busy(&self, answer: &Answer) -> bool {
        matches!(answer.status, 408 | 429 | 500 | 502 | 503 | 504)
    }

    fn unreachable(&self, timed_out: bool) -> Error {
        Error::Network(if timed_out {
            "OneDrive took too long to answer.".into()
        } else {
            "Couldn't reach OneDrive. Check your connection.".into()
        })
    }

    fn too_big(&self) -> Error {
        Error::Network("That file in your OneDrive is too big.".into())
    }

    fn unreadable(&self) -> Error {
        Error::Network("OneDrive gave an answer selfchat couldn't read.".into())
    }
}

const NO_DRIVE: &str = "This Microsoft account has no OneDrive yet. Open OneDrive once in your browser, then try again.";

/// Why OneDrive refused, in words that say what to do.
fn explain(answer: &Answer) -> Error {
    let body: Value = serde_json::from_slice(&answer.body).unwrap_or_default();
    let code = body["error"]["code"].as_str().unwrap_or_default();
    let message = body["error"]["message"].as_str().unwrap_or_default();
    let full = ["quotaLimitReached", "insufficientStorage", "storageLimitExceeded"];
    Error::Network(if answer.status == 507 || full.contains(&code) {
        "Your OneDrive is full. Free up space, then try again.".into()
    } else if message.contains("SPO license") || code == "ResourceNotFound" {
        NO_DRIVE.into()
    } else if answer.status == 401 {
        "Microsoft signed selfchat out. Sign in again.".into()
    } else if answer.status == 403 {
        "selfchat can't use its folder in your OneDrive. Sign in again and allow it.".into()
    } else if answer.status == 429 {
        "OneDrive is busy. selfchat will try again.".into()
    } else if answer.status >= 500 {
        format!("OneDrive had a problem (error {}).", answer.status)
    } else {
        let code: String = code.chars().filter(char::is_ascii_alphanumeric).take(48).collect();
        match code.as_str() {
            "" => format!("OneDrive refused (error {}).", answer.status),
            code => format!("OneDrive refused (error {}, {code}).", answer.status),
        }
    })
}

#[derive(Deserialize)]
struct Item {
    #[serde(default)]
    name: String,
    #[serde(default)]
    size: u64,
    /// Only files have this, not folders.
    file: Option<Value>,
}

#[derive(Deserialize)]
struct Page {
    #[serde(default)]
    value: Vec<Item>,
    #[serde(rename = "@odata.nextLink")]
    next: Option<String>,
}

/// A name that can go in a path as it is. Ours always can.
fn safe_name(name: &str) -> Result<&str> {
    let plain = !name.is_empty()
        && name != "."
        && name != ".."
        && name.bytes().all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b));
    plain.then_some(name).ok_or_else(|| Error::Network("That file name can't be used in OneDrive.".into()))
}

/// How much of an upload session has arrived, from where it expects more.
fn expected(body: &Value) -> Option<usize> {
    body["nextExpectedRanges"].as_array()?.first()?.as_str()?.split('-').next()?.parse().ok()
}

/// One account's folder in your app's folder.
pub(super) struct OneDriveBackend {
    remote: Remote,
    folder: String,
    part: usize,
    small: usize,
    /// Set once your app's folder is known to be there.
    ready: OnceCell<()>,
}

impl OneDriveBackend {
    pub(super) fn new(signed: Arc<SignedIn>, account: &str) -> Result<Self> {
        Ok(Self { remote: Remote::new(signed)?, folder: account.to_owned(), part: CHUNK, small: SMALL, ready: OnceCell::new() })
    }

    /// Smaller parts and shorter waits, for tests.
    #[cfg(test)]
    pub(super) fn tuned(mut self, part: usize, wait: std::time::Duration) -> Self {
        self.part = part;
        self.small = part;
        self.remote.wait = wait;
        self
    }

    /// The address of your app's folder.
    fn root(&self) -> String {
        format!("{}/me/drive/special/approot", self.remote.signed.endpoints.api)
    }

    /// The address of a file in the account's folder, `then` something about it.
    fn item(&self, name: &str, then: &str) -> Result<String> {
        let path = format!("{}:/{}/{}", self.root(), safe_name(&self.folder)?, safe_name(name)?);
        Ok(match then {
            "" => path,
            then => format!("{path}:/{then}"),
        })
    }

    async fn get(&self, url: &str) -> Result<Answer> {
        self.remote.send(&Words, |token| self.remote.api.get(url).bearer_auth(token), MAX_ANSWER).await
    }

    /// Whether the sign-in can reach your app's folder, which OneDrive makes
    /// the first time it's asked for.
    pub(super) async fn check(&self) -> Result<()> {
        self.ready
            .get_or_try_init(|| async {
                let answer = self.get(&self.root()).await?;
                match answer.status {
                    _ if answer.ok() => Ok(()),
                    404 => Err(Error::Network(NO_DRIVE.into())),
                    _ => Err(explain(&answer)),
                }
            })
            .await
            .map(|_| ())
    }

    /// Sends a big file in an upload session. The session's address holds its
    /// own permission and must not be sent the sign-in.
    async fn send_in_parts(&self, name: &str, bytes: &[u8]) -> Result<Sent> {
        let url = self.item(name, "createUploadSession")?;
        let details = json!({ "item": { "@microsoft.graph.conflictBehavior": "replace" } }).to_string();
        let answer = self
            .remote
            .send(
                &Words,
                |token| {
                    self.remote
                        .api
                        .post(url.as_str())
                        .bearer_auth(token)
                        .header(CONTENT_TYPE, "application/json")
                        .body(details.clone())
                },
                MAX_ANSWER,
            )
            .await?;
        if !answer.ok() {
            return Err(explain(&answer));
        }
        let body: Value = serde_json::from_slice(&answer.body).map_err(|_| Words.unreadable())?;
        let session = body["uploadUrl"]
            .as_str()
            .filter(|at| safe_address(at, &self.remote.signed.endpoints.api))
            .ok_or_else(|| Words.unreadable())?;
        let total = bytes.len();
        let part = |range: Range<usize>, chunk: Vec<u8>| {
            self.remote
                .api
                .put(session)
                .header(CONTENT_RANGE, format!("bytes {}-{}/{total}", range.start, range.end - 1))
                .body(chunk)
        };
        let ask = || self.remote.api.get(session);
        let read = |answer: &Answer| {
            let there = || expected(&serde_json::from_slice(&answer.body).unwrap_or_default());
            match answer.status {
                // Asking how far it got answers "OK" too.
                200 | 201 => there().map_or(Progress::Done, Progress::At),
                202 => there().map_or(Progress::Again, Progress::At),
                // That part is there already: ask what's wanted.
                416 => Progress::Again,
                404 | 410 => Progress::Gone,
                _ if Words.busy(answer) => Progress::Again,
                _ => Progress::Refused(explain(answer)),
            }
        };
        let sent = http::upload(&Words, self.remote.wait, bytes, self.part, part, ask, read).await;
        if sent.is_err() {
            // So the unfinished upload doesn't stay there.
            if http::once(&Words, self.remote.api.delete(session), MAX_ANSWER).await.is_err() {
                tracing::debug!("couldn't drop an unfinished upload to OneDrive");
            }
        }
        sent
    }
}

impl Backend for OneDriveBackend {
    async fn list(&self) -> Result<Vec<StoredFile>> {
        self.check().await?;
        let api = &self.remote.signed.endpoints.api;
        let mut url = format!("{}:/{}:/children?$select=name,size,file&$top=200", self.root(), safe_name(&self.folder)?);
        let mut files = Vec::new();
        for _ in 0..MAX_PAGES {
            let answer = self.get(&url).await?;
            // No backup there yet, so no folder.
            if answer.status == 404 {
                return Ok(files);
            }
            if !answer.ok() {
                return Err(explain(&answer));
            }
            let page: Page = serde_json::from_slice(&answer.body).map_err(|_| Words.unreadable())?;
            files.extend(page.value.into_iter().filter(|i| i.file.is_some()).map(|i| StoredFile { name: i.name, size: i.size }));
            match page.next {
                None => return Ok(files),
                Some(next) if same_server(&next, api) => url = next,
                Some(_) => return Err(Words.unreadable()),
            }
        }
        Err(Error::Network("There are too many files in selfchat's folder in your OneDrive.".into()))
    }

    async fn read(&self, name: &str, max: u64) -> Result<Option<Vec<u8>>> {
        let answer = self.get(&self.item(name, "")?).await?;
        if answer.status == 404 {
            return Ok(None);
        }
        if !answer.ok() {
            return Err(explain(&answer));
        }
        let body: Value = serde_json::from_slice(&answer.body).map_err(|_| Words.unreadable())?;
        if body["size"].as_u64().is_some_and(|size| size > max) {
            return Err(Words.too_big());
        }
        // A short-lived address that holds its own permission.
        let url = body[DOWNLOAD]
            .as_str()
            .filter(|at| safe_address(at, &self.remote.signed.endpoints.api))
            .ok_or_else(|| Words.unreadable())?;
        http::download(
            &Words,
            self.part,
            max,
            |range| async move {
                let request = || self.remote.download.get(url).header(RANGE, &range);
                http::send(&Words, self.remote.wait, request, max.max(MAX_ANSWER)).await
            },
            // Deleted since it was found.
            |answer: &Answer, first: bool| if answer.status == 404 && first { Ok(()) } else { Err(explain(answer)) },
        )
        .await
    }

    async fn write(&self, name: &str, bytes: &[u8]) -> Result<()> {
        self.check().await?;
        if bytes.len() <= self.small {
            let url = self.item(name, "content")?;
            let answer = self
                .remote
                .send(
                    &Words,
                    |token| {
                        self.remote
                            .api
                            .put(url.as_str())
                            .bearer_auth(token)
                            .header(CONTENT_TYPE, "application/octet-stream")
                            .body(bytes.to_vec())
                    },
                    MAX_ANSWER,
                )
                .await?;
            return if answer.ok() { Ok(()) } else { Err(explain(&answer)) };
        }
        for _ in 0..SESSIONS {
            if self.send_in_parts(name, bytes).await? == Sent::Done {
                return Ok(());
            }
        }
        Err(Error::Network("The backup couldn't be uploaded to OneDrive. selfchat will try again.".into()))
    }

    async fn delete(&self, name: &str) -> Result<()> {
        let url = self.item(name, "")?;
        let answer = self.remote.send(&Words, |token| self.remote.api.delete(url.as_str()).bearer_auth(token), MAX_ANSWER).await?;
        if answer.ok() || answer.status == 404 {
            Ok(())
        } else {
            Err(explain(&answer))
        }
    }
}

#[cfg(test)]
#[path = "onedrive_tests.rs"]
mod tests;
