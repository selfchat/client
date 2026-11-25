//! Google Drive backup storage, in the hidden folder Drive keeps for your
//! app (`appDataFolder`): selfchat can't see anything else in the Drive.
//!
//! A file's name is the account's folder and the file's own name,
//! `selfchat-…/selfchat-backup-….selfchat`, so no Drive folders are needed.
//! Drive allows two files with one name: the oldest counts, so devices that
//! write the lock at once agree on whose it is. Backups go up with resumable
//! uploads.

use std::collections::HashSet;
use std::ops::Range;
use std::sync::Arc;

use reqwest::header::{CONTENT_RANGE, CONTENT_TYPE, LOCATION, RANGE};
use serde::Deserialize;
use serde_json::{json, Value};

use super::backend::{Backend, StoredFile};
use super::http::{self, Answer, Progress, Sent, Service, MAX_ANSWER};
use super::signin::{safe_address, same_server, Remote, SignedIn};
use crate::{Error, Result};

/// What every part of an upload but the last must be a multiple of.
pub(super) const CHUNK_UNIT: usize = 256 * 1024;
/// The size of each part of an upload or download.
const CHUNK: usize = 32 * CHUNK_UNIT;
/// Pages of a list before giving up (a thousand files each).
const MAX_PAGES: usize = 100;
/// Uploads started again when Drive forgets one.
const SESSIONS: u32 = 3;
/// The hidden folder of your app.
const APP_FOLDER: &str = "appDataFolder";

/// How requests to Drive go wrong.
struct Words;

impl Service for Words {
    fn busy(&self, answer: &Answer) -> bool {
        matches!(answer.status, 408 | 429 | 500 | 502 | 503 | 504)
            || (answer.status == 403 && reasons(answer).iter().any(|r| r.ends_with("ateLimitExceeded")))
    }

    fn unreachable(&self, timed_out: bool) -> Error {
        Error::Network(if timed_out {
            "Google Drive took too long to answer.".into()
        } else {
            "Couldn't reach Google Drive. Check your connection.".into()
        })
    }

    fn too_big(&self) -> Error {
        Error::Network("That file in your Google Drive is too big.".into())
    }

    fn unreadable(&self) -> Error {
        Error::Network("Google Drive gave an answer selfchat couldn't read.".into())
    }
}

/// The names Drive gives what went wrong.
fn reasons(answer: &Answer) -> Vec<String> {
    let body: Value = serde_json::from_slice(&answer.body).unwrap_or_default();
    let error = &body["error"];
    ["errors", "details"]
        .iter()
        .flat_map(|list| error[*list].as_array().into_iter().flatten())
        .filter_map(|e| e["reason"].as_str().map(str::to_owned))
        .chain(error["status"].as_str().map(str::to_owned))
        .collect()
}

/// Why Drive refused, in words that say what to do.
fn explain(answer: &Answer) -> Error {
    let reasons = reasons(answer);
    let is = |names: &[&str]| reasons.iter().any(|r| names.contains(&r.as_str()));
    Error::Network(if is(&["storageQuotaExceeded", "teamDriveFileLimitExceeded"]) {
        "Your Google Drive is full. Free up space, then try again.".into()
    } else if is(&["accessNotConfigured", "SERVICE_DISABLED"]) {
        "The Google Drive API is off in your Google project. Turn it on there, then try again.".into()
    } else if is(&["insufficientPermissions", "insufficientScopes", "ACCESS_TOKEN_SCOPE_INSUFFICIENT", "appNotAuthorizedToFile"]) {
        "selfchat can't use its folder in your Drive. Sign in again and allow it.".into()
    } else if answer.status == 401 {
        "Google signed selfchat out. Sign in again.".into()
    } else if Words.busy(answer) && answer.status < 500 {
        "Google Drive is busy. selfchat will try again.".into()
    } else if answer.status >= 500 {
        format!("Google Drive had a problem (error {}).", answer.status)
    } else {
        let reason: String = reasons.first().map(|r| r.chars().filter(char::is_ascii_alphanumeric).take(48).collect()).unwrap_or_default();
        match reason.as_str() {
            "" => format!("Google Drive refused (error {}).", answer.status),
            reason => format!("Google Drive refused (error {}, {reason}).", answer.status),
        }
    })
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct File {
    id: String,
    name: String,
    /// Drive writes it as text.
    #[serde(default)]
    size: Option<String>,
    #[serde(default)]
    created_time: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Page {
    #[serde(default)]
    files: Vec<File>,
    next_page_token: Option<String>,
}

/// A value inside a Drive search.
fn quoted(value: &str) -> String {
    value.replace('\\', "\\\\").replace('\'', "\\'")
}

/// A Drive file id, as part of an address.
fn safe_id(id: &str) -> Result<&str> {
    let plain = !id.is_empty() && id.bytes().all(|b| b.is_ascii_alphanumeric() || b"-_".contains(&b));
    plain.then_some(id).ok_or_else(|| Words.unreadable())
}

/// One account's files in your app's folder.
pub(super) struct DriveBackend {
    remote: Remote,
    /// The account's folder, ending in `/`.
    folder: String,
    part: usize,
}

impl DriveBackend {
    pub(super) fn new(signed: Arc<SignedIn>, account: &str) -> Result<Self> {
        Ok(Self { remote: Remote::new(signed)?, folder: format!("{account}/"), part: CHUNK })
    }

    /// Smaller parts and shorter waits, for tests.
    #[cfg(test)]
    pub(super) fn tuned(mut self, part: usize, wait: std::time::Duration) -> Self {
        self.part = part;
        self.remote.wait = wait;
        self
    }

    fn api(&self) -> &str {
        &self.remote.signed.endpoints.api
    }

    /// Whether the sign-in can reach the app's folder.
    pub(super) async fn check(&self) -> Result<()> {
        let url = format!("{}/files", self.api());
        let query = [("spaces", APP_FOLDER), ("pageSize", "1"), ("fields", "files(id)")];
        let answer = self.remote.send(&Words, |token| self.remote.api.get(with_query(&url, &query)).bearer_auth(token), MAX_ANSWER).await?;
        if answer.ok() {
            Ok(())
        } else {
            Err(explain(&answer))
        }
    }

    /// The files a search finds, oldest first.
    async fn files(&self, search: &str) -> Result<Vec<File>> {
        let url = format!("{}/files", self.api());
        let mut files = Vec::new();
        let mut next: Option<String> = None;
        for _ in 0..MAX_PAGES {
            let mut query = vec![
                ("spaces", APP_FOLDER),
                ("pageSize", "1000"),
                ("fields", "nextPageToken,files(id,name,size,createdTime)"),
                ("q", search),
            ];
            if let Some(next) = &next {
                query.push(("pageToken", next));
            }
            let address = with_query(&url, &query);
            let answer = self.remote.send(&Words, |token| self.remote.api.get(address.as_str()).bearer_auth(token), MAX_ANSWER).await?;
            if !answer.ok() {
                return Err(explain(&answer));
            }
            let page: Page = serde_json::from_slice(&answer.body).map_err(|_| Words.unreadable())?;
            files.extend(page.files);
            next = page.next_page_token;
            if next.is_none() {
                files.sort_by(|a, b| a.created_time.cmp(&b.created_time).then_with(|| a.id.cmp(&b.id)));
                return Ok(files);
            }
        }
        Err(Error::Network("There are too many files in selfchat's folder in your Drive.".into()))
    }

    /// The files called `name` in the account's folder, oldest first.
    async fn named(&self, name: &str) -> Result<Vec<File>> {
        let full = format!("{}{name}", self.folder);
        self.files(&format!("name = '{}' and trashed = false", quoted(&full))).await
    }

    /// Starts a resumable upload: of a new file, or new contents for the one
    /// with `id`. Gives where to send it.
    async fn start(&self, id: Option<&str>, name: &str, size: usize) -> Result<String> {
        let upload = &self.remote.signed.endpoints.upload;
        let url = match id {
            Some(id) => format!("{upload}/files/{}?uploadType=resumable", safe_id(id)?),
            None => format!("{upload}/files?uploadType=resumable"),
        };
        let details = match id {
            Some(_) => json!({}),
            None => json!({ "name": format!("{}{name}", self.folder), "parents": [APP_FOLDER] }),
        }
        .to_string();
        let answer = self
            .remote
            .send(
                &Words,
                |token| {
                    let request = match id {
                        Some(_) => self.remote.api.patch(url.as_str()),
                        None => self.remote.api.post(url.as_str()),
                    };
                    request
                        .bearer_auth(token)
                        .header(CONTENT_TYPE, "application/json; charset=UTF-8")
                        .header("X-Upload-Content-Type", "application/octet-stream")
                        .header("X-Upload-Content-Length", size)
                        .body(details.clone())
                },
                MAX_ANSWER,
            )
            .await?;
        if !answer.ok() {
            return Err(explain(&answer));
        }
        answer
            .headers
            .get(LOCATION)
            .and_then(|v| v.to_str().ok())
            .filter(|at| safe_address(at, upload) && same_server(at, upload))
            .map(str::to_owned)
            .ok_or_else(|| Words.unreadable())
    }

    /// Sends all of `bytes` to an upload that was started. The address holds
    /// its own permission.
    async fn send_to(&self, session: &str, bytes: &[u8]) -> Result<Sent> {
        let total = bytes.len();
        let part = |range: Range<usize>, chunk: Vec<u8>| {
            let request = self.remote.api.put(session);
            let request = match range.is_empty() {
                true => request,
                false => request.header(CONTENT_RANGE, format!("bytes {}-{}/{total}", range.start, range.end - 1)),
            };
            request.body(chunk)
        };
        let ask = || self.remote.api.put(session).header(CONTENT_RANGE, format!("bytes */{total}")).body(Vec::new());
        let read = |answer: &Answer| match answer.status {
            200 | 201 => Progress::Done,
            // "Carry on": what has arrived, if anything has.
            308 => Progress::At(
                answer
                    .headers
                    .get(RANGE)
                    .and_then(|v| v.to_str().ok())
                    .and_then(|v| v.rsplit('-').next()?.parse::<usize>().ok())
                    .map_or(0, |last| last.saturating_add(1)),
            ),
            404 | 410 => Progress::Gone,
            _ if Words.busy(answer) => Progress::Again,
            _ => Progress::Refused(explain(answer)),
        };
        http::upload(&Words, self.remote.wait, bytes, self.part, part, ask, read).await
    }
}

fn with_query(url: &str, query: &[(&str, &str)]) -> String {
    let mut search = url::form_urlencoded::Serializer::new(String::new());
    search.extend_pairs(query);
    format!("{url}?{}", search.finish())
}

impl Backend for DriveBackend {
    async fn list(&self) -> Result<Vec<StoredFile>> {
        let mut seen = HashSet::new();
        Ok(self
            .files("trashed = false")
            .await?
            .into_iter()
            .filter_map(|f| {
                let name = f.name.strip_prefix(&self.folder)?;
                if name.is_empty() || name.contains('/') || !seen.insert(name.to_owned()) {
                    return None;
                }
                let size = f.size.as_deref().and_then(|s| s.parse().ok()).unwrap_or(0);
                Some(StoredFile { name: name.to_owned(), size })
            })
            .collect())
    }

    async fn read(&self, name: &str, max: u64) -> Result<Option<Vec<u8>>> {
        let Some(file) = self.named(name).await?.into_iter().next() else { return Ok(None) };
        let url = format!("{}/files/{}?alt=media", self.api(), safe_id(&file.id)?);
        let url = url.as_str();
        http::download(
            &Words,
            self.part,
            max,
            |range| async move {
                self.remote
                    .send(
                        &Words,
                        |token| self.remote.download.get(url).bearer_auth(token).header(RANGE, &range),
                        max.max(MAX_ANSWER),
                    )
                    .await
            },
            // Deleted since it was found.
            |answer: &Answer, first: bool| if answer.status == 404 && first { Ok(()) } else { Err(explain(answer)) },
        )
        .await
    }

    async fn write(&self, name: &str, bytes: &[u8]) -> Result<()> {
        let mut existing = self.named(name).await?.into_iter().next().map(|f| f.id);
        for _ in 0..SESSIONS {
            let session = self.start(existing.as_deref(), name, bytes.len()).await?;
            if self.send_to(&session, bytes).await? == Sent::Done {
                return Ok(());
            }
            // It may be gone because the file is.
            existing = self.named(name).await?.into_iter().next().map(|f| f.id);
        }
        Err(Error::Network("The backup couldn't be uploaded to Google Drive. selfchat will try again.".into()))
    }

    async fn delete(&self, name: &str) -> Result<()> {
        for file in self.named(name).await? {
            let url = format!("{}/files/{}", self.api(), safe_id(&file.id)?);
            let answer = self.remote.send(&Words, |token| self.remote.api.delete(url.as_str()).bearer_auth(token), MAX_ANSWER).await?;
            if !answer.ok() && answer.status != 404 {
                return Err(explain(&answer));
            }
        }
        Ok(())
    }
}

#[cfg(test)]
#[path = "drive_tests.rs"]
mod tests;
