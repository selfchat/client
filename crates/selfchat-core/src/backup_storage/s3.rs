//! S3-compatible backup storage: Backblaze B2, Amazon S3, Cloudflare R2,
//! Wasabi, a self-hosted server, and anything else that speaks the same API.
//!
//! Requests are signed with `rusty-s3` and sent with the HTTP client the app
//! already has. Only the bucket is ever asked about (list, read, write and
//! delete), so a key limited to one bucket works. Big backups go up and come
//! down in parts, and a part that fails is tried again.

use std::time::Duration;

use reqwest::header::{CONTENT_RANGE, ETAG, RANGE};
use rusty_s3::actions::{CompleteMultipartUploadResponse, CreateMultipartUpload, ListObjectsV2};
use rusty_s3::{Bucket, Credentials, S3Action, UrlStyle};
use serde::{Deserialize, Serialize};
use zeroize::{Zeroize, ZeroizeOnDrop};

use super::backend::{Backend, StoredFile};
use crate::{Error, Result};

/// The size of each part of a big upload or download. S3 needs at least 5 MB.
const PART_BYTES: usize = 8 * 1024 * 1024;
/// How often one request is tried before giving up.
const TRIES: u32 = 5;
/// The wait before trying again, doubled each time.
const RETRY_WAIT: Duration = Duration::from_secs(1);
const CONNECT_TIMEOUT: Duration = Duration::from_secs(20);
/// Long enough to send one part over a slow connection.
const REQUEST_TIMEOUT: Duration = Duration::from_secs(5 * 60);
/// How long a signed request stays valid.
const SIGNED_FOR: Duration = Duration::from_secs(60 * 60);
/// The biggest answer read that isn't a file (lists and errors).
const MAX_ANSWER: u64 = 8 * 1024 * 1024;
/// Pages of a list before giving up (a thousand files each).
const MAX_PAGES: usize = 100;

/// Who runs the storage, for the endpoint the app fills in.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub enum S3Provider {
    BackblazeB2,
    AmazonS3,
    CloudflareR2,
    Wasabi,
    #[default]
    #[serde(other)]
    Custom,
}

/// Where in S3-compatible storage backups go. Never holds keys.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct S3Location {
    pub provider: S3Provider,
    /// Like `https://s3.us-west-004.backblazeb2.com`.
    pub endpoint: String,
    /// Empty for the provider's usual one.
    pub region: String,
    pub bucket: String,
    /// A folder in the bucket, or empty for the top.
    pub folder: String,
}

/// The keys to a bucket. Kept in the OS key store only.
#[derive(Clone, Serialize, Deserialize, Zeroize, ZeroizeOnDrop)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct S3Keys {
    pub access_key: String,
    pub secret_key: String,
}

impl std::fmt::Debug for S3Keys {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("S3Keys(hidden)")
    }
}

fn wrong(message: &str) -> Error {
    Error::Protocol(message.into())
}

impl S3Location {
    /// Tidied and checked: what to save and use.
    pub fn checked(mut self) -> Result<Self> {
        let endpoint = self.endpoint.trim();
        let endpoint = if endpoint.contains("://") { endpoint.to_owned() } else { format!("https://{endpoint}") };
        let url = url::Url::parse(&endpoint).ok().filter(|u| {
            matches!(u.scheme(), "http" | "https")
                && u.host_str().is_some_and(|h| !h.is_empty())
                && u.username().is_empty()
                && u.password().is_none()
                && u.query().is_none()
                && u.fragment().is_none()
        });
        let Some(url) = url.filter(|u| u.as_str().len() <= 512) else {
            return Err(wrong("That endpoint isn't a web address, like https://s3.example.com."));
        };
        self.endpoint = url.as_str().trim_end_matches('/').to_owned();

        self.region = self.region.trim().to_owned();
        if self.region.is_empty() {
            self.region = if self.provider == S3Provider::CloudflareR2 { "auto" } else { "us-east-1" }.into();
        }
        let plain = |s: &str| s.bytes().all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b));
        if self.region.len() > 64 || !plain(&self.region) {
            return Err(wrong("That region doesn't look right. It's something like us-east-1."));
        }
        self.bucket = self.bucket.trim().to_owned();
        if self.bucket.is_empty() || self.bucket.len() > 255 || !plain(&self.bucket) || self.bucket.bytes().all(|b| b == b'.') {
            return Err(wrong("Type the bucket's name: letters, numbers, dots and dashes."));
        }
        let folders: Vec<&str> = self.folder.split(['/', '\\']).map(str::trim).filter(|f| !f.is_empty()).collect();
        if folders.iter().any(|f| *f == "." || *f == ".." || f.chars().any(char::is_control)) {
            return Err(wrong("That folder name can't be used."));
        }
        self.folder = folders.join("/");
        if self.folder.len() > 512 {
            return Err(wrong("That folder name is too long."));
        }
        Ok(self)
    }

    /// Whether two point at the same folder of the same bucket.
    pub(crate) fn same_place(&self, other: &Self) -> bool {
        self.endpoint == other.endpoint && self.bucket == other.bucket && self.folder == other.folder
    }
}

impl S3Keys {
    pub fn checked(self) -> Result<Self> {
        let tidy = |k: &str| {
            let k = k.trim();
            (!k.is_empty() && k.len() <= 512 && k.bytes().all(|b| b.is_ascii_graphic())).then(|| k.to_owned())
        };
        match (tidy(&self.access_key), tidy(&self.secret_key)) {
            (Some(access_key), Some(secret_key)) => Ok(Self { access_key, secret_key }),
            _ => Err(wrong("Paste both the access key and the secret key, without spaces.")),
        }
    }
}

/// What was being done, for the words when it's refused.
#[derive(Debug, Clone, Copy)]
enum Doing {
    List,
    Read,
    Write,
    Delete,
}

struct Answer {
    status: u16,
    headers: reqwest::header::HeaderMap,
    body: Vec<u8>,
}

impl Answer {
    fn ok(&self) -> bool {
        (200..300).contains(&self.status)
    }

    fn text(&self) -> String {
        String::from_utf8_lossy(&self.body).into_owned()
    }
}

/// One account's folder in a bucket.
pub(crate) struct S3Backend {
    bucket: Bucket,
    keys: Credentials,
    /// The folder, ending in `/`.
    folder: String,
    http: reqwest::Client,
    part: usize,
    wait: Duration,
}

impl S3Backend {
    /// `account` is the folder kept for one set of recovery words, inside the
    /// one chosen.
    pub(crate) fn new(location: &S3Location, keys: &S3Keys, account: &str) -> Result<Self> {
        let location = location.clone().checked()?;
        let url = url::Url::parse(&location.endpoint).map_err(|_| wrong("That endpoint isn't a web address."))?;
        // Amazon wants the bucket in the host name; others take it in the
        // path, which also works for a server reached by its number.
        let amazon = location.provider == S3Provider::AmazonS3
            && url.host_str().is_some_and(|h| h.ends_with(".amazonaws.com"))
            && !location.bucket.contains(['.', '_']);
        let style = if amazon { UrlStyle::VirtualHost } else { UrlStyle::Path };
        let bucket = Bucket::new(url, style, location.bucket.clone(), location.region.clone())
            .map_err(|_| wrong("That endpoint and bucket don't make a web address."))?;
        let folder = match location.folder.as_str() {
            "" => format!("{account}/"),
            chosen => format!("{chosen}/{account}/"),
        };
        let _ = rustls::crypto::ring::default_provider().install_default();
        let http = reqwest::Client::builder()
            .connect_timeout(CONNECT_TIMEOUT)
            .timeout(REQUEST_TIMEOUT)
            // A signed request only fits the address it was signed for.
            .redirect(reqwest::redirect::Policy::none())
            .user_agent("selfchat")
            .build()
            .map_err(|_| Error::Network("Couldn't get ready to reach the storage.".into()))?;
        Ok(Self {
            bucket,
            keys: Credentials::new(keys.access_key.clone(), keys.secret_key.clone()),
            folder,
            http,
            part: PART_BYTES,
            wait: RETRY_WAIT,
        })
    }

    /// Smaller parts and shorter waits, for tests.
    #[cfg(test)]
    pub(crate) fn tuned(mut self, part: usize, wait: Duration) -> Self {
        self.part = part;
        self.wait = wait;
        self
    }

    /// "Test connection": lists, writes, reads and deletes a small file, so a
    /// key missing any of those is found now.
    pub(crate) async fn test(&self, device: &str) -> Result<()> {
        self.list().await?;
        let name = format!("selfchat-connection-test-{device}");
        self.write(&name, b"selfchat").await?;
        if self.read(&name, 64).await?.as_deref() != Some(b"selfchat") {
            return Err(Error::Network("The storage didn't give back what was written to it.".into()));
        }
        self.delete(&name).await
    }

    fn key(&self, name: &str) -> String {
        format!("{}{name}", self.folder)
    }

    async fn backoff(&self, tried: u32) {
        tokio::time::sleep(self.wait * 2u32.saturating_pow(tried)).await;
    }

    /// Sends a request, signed again each try, until it gets an answer worth
    /// having: a dropped connection and a busy server are tried again.
    async fn send(&self, request: impl Fn() -> reqwest::RequestBuilder + Send, max: u64) -> Result<Answer> {
        let mut tried = 0;
        loop {
            let again = tried + 1 < TRIES;
            let failed = match request().send().await {
                Ok(response) => {
                    let status = response.status().as_u16();
                    let headers = response.headers().clone();
                    // Errors have a short body, whatever was asked for.
                    let max = if (200..300).contains(&status) { max } else { MAX_ANSWER };
                    match read_capped(response, max).await {
                        Ok(body) => {
                            let answer = Answer { status, headers, body };
                            if !(again && busy(&answer)) {
                                return Ok(answer);
                            }
                            None
                        }
                        Err(e) => Some(e),
                    }
                }
                // The address in a reqwest error holds the signed request.
                Err(e) => Some(unreachable_error(&e.without_url())),
            };
            match failed {
                Some(e) if !again => return Err(e),
                _ => self.backoff(tried).await,
            }
            tried += 1;
        }
    }

    fn refused(&self, doing: Doing, answer: &Answer) -> Error {
        Error::Network(explain(doing, answer.status, &answer.text(), self.bucket.name()))
    }

    async fn expect_ok(&self, doing: Doing, request: impl Fn() -> reqwest::RequestBuilder + Send) -> Result<Answer> {
        let answer = self.send(request, MAX_ANSWER).await?;
        if answer.ok() {
            Ok(answer)
        } else {
            Err(self.refused(doing, &answer))
        }
    }

    async fn put(&self, key: &str, bytes: &[u8]) -> Result<()> {
        self.expect_ok(Doing::Write, || {
            let url = self.bucket.put_object(Some(&self.keys), key).sign(SIGNED_FOR);
            self.http.put(url).body(bytes.to_vec())
        })
        .await
        .map(|_| ())
    }

    /// A big upload, in parts.
    async fn put_parts(&self, key: &str, bytes: &[u8]) -> Result<()> {
        let started = self
            .expect_ok(Doing::Write, || {
                // Empty, but said to be: some servers insist on a length.
                self.http.post(self.bucket.create_multipart_upload(Some(&self.keys), key).sign(SIGNED_FOR)).body(Vec::new())
            })
            .await?;
        let upload = CreateMultipartUpload::parse_response(&started.text()).map_err(|_| unreadable())?.upload_id().to_owned();
        let sent = self.send_parts(key, &upload, bytes).await;
        if sent.is_err() {
            // So the parts don't stay there, taking space.
            let abort = self
                .send(
                    || self.http.delete(self.bucket.abort_multipart_upload(Some(&self.keys), key, &upload).sign(SIGNED_FOR)),
                    MAX_ANSWER,
                )
                .await;
            if !abort.is_ok_and(|a| a.ok()) {
                tracing::debug!("couldn't drop the parts of an unfinished backup");
            }
        }
        sent
    }

    async fn send_parts(&self, key: &str, upload: &str, bytes: &[u8]) -> Result<()> {
        let mut tags = Vec::new();
        for (i, chunk) in bytes.chunks(self.part).enumerate() {
            let number = u16::try_from(i + 1).map_err(|_| wrong("That backup is too big for this storage."))?;
            let answer = self
                .expect_ok(Doing::Write, || {
                    let url = self.bucket.upload_part(Some(&self.keys), key, number, upload).sign(SIGNED_FOR);
                    self.http.put(url).body(chunk.to_vec())
                })
                .await?;
            let tag = answer.headers.get(ETAG).and_then(|v| v.to_str().ok()).ok_or_else(unreadable)?;
            tags.push(tag.to_owned());
        }
        let mut tried = 0;
        loop {
            let answer = self
                .send(
                    || {
                        let tags = tags.iter().map(String::as_str);
                        let action = self.bucket.complete_multipart_upload(Some(&self.keys), key, upload, tags);
                        let url = action.sign(SIGNED_FOR);
                        self.http.post(url).body(action.body())
                    },
                    MAX_ANSWER,
                )
                .await?;
            // It can answer "OK" and still say in the body that it failed.
            if answer.ok() && CompleteMultipartUploadResponse::parse(&answer.text()).is_ok() {
                return Ok(());
            }
            // An earlier try worked and its answer was lost.
            if tried > 0 && xml_tag(&answer.text(), "Code").as_deref() == Some("NoSuchUpload") {
                return Ok(());
            }
            tried += 1;
            let retry = answer.ok() || xml_tag(&answer.text(), "Code").as_deref() == Some("InternalError");
            if !retry || tried >= TRIES {
                return Err(self.refused(Doing::Write, &answer));
            }
            self.backoff(tried).await;
        }
    }
}

impl Backend for S3Backend {
    async fn list(&self) -> Result<Vec<StoredFile>> {
        let mut files = Vec::new();
        let mut next: Option<String> = None;
        for _ in 0..MAX_PAGES {
            let answer = self
                .expect_ok(Doing::List, || {
                    let mut action = self.bucket.list_objects_v2(Some(&self.keys));
                    action.with_prefix(self.folder.as_str());
                    if let Some(token) = &next {
                        action.with_continuation_token(token.as_str());
                    }
                    self.http.get(action.sign(SIGNED_FOR))
                })
                .await?;
            let page = ListObjectsV2::parse_response(&answer.text()).map_err(|_| unreadable())?;
            files.extend(page.contents.into_iter().filter_map(|c| {
                let name = c.key.strip_prefix(&self.folder)?;
                (!name.is_empty() && !name.contains('/')).then(|| StoredFile { name: name.to_owned(), size: c.size.unwrap_or(0) })
            }));
            next = page.next_continuation_token;
            if next.is_none() {
                return Ok(files);
            }
        }
        Err(Error::Network("There are too many files in that folder. Choose another.".into()))
    }

    async fn read(&self, name: &str, max: u64) -> Result<Option<Vec<u8>>> {
        let key = self.key(name);
        let mut out: Vec<u8> = Vec::new();
        loop {
            let range = format!("bytes={}-{}", out.len(), out.len() + self.part - 1);
            let answer = self
                .send(
                    || {
                        let url = self.bucket.get_object(Some(&self.keys), &key).sign(SIGNED_FOR);
                        self.http.get(url).header(RANGE, &range)
                    },
                    // A server may ignore the range and send everything.
                    max.max(MAX_ANSWER),
                )
                .await?;
            match answer.status {
                404 if out.is_empty() && xml_tag(&answer.text(), "Code").as_deref() != Some("NoSuchBucket") => return Ok(None),
                // Nothing in it.
                416 if out.is_empty() => return Ok(Some(out)),
                200 if out.is_empty() => {
                    return if answer.body.len() as u64 > max { Err(too_big()) } else { Ok(Some(answer.body)) };
                }
                206 => {
                    let total = answer
                        .headers
                        .get(CONTENT_RANGE)
                        .and_then(|v| v.to_str().ok())
                        .and_then(|v| v.rsplit('/').next()?.parse::<u64>().ok())
                        .ok_or_else(unreadable)?;
                    if total > max {
                        return Err(too_big());
                    }
                    if answer.body.is_empty() || (out.len() + answer.body.len()) as u64 > total {
                        return Err(Error::Network("The backup didn't download completely. Try again.".into()));
                    }
                    out.extend_from_slice(&answer.body);
                    if out.len() as u64 == total {
                        return Ok(Some(out));
                    }
                }
                _ => return Err(self.refused(Doing::Read, &answer)),
            }
        }
    }

    async fn write(&self, name: &str, bytes: &[u8]) -> Result<()> {
        let key = self.key(name);
        if bytes.len() <= self.part {
            self.put(&key, bytes).await
        } else {
            self.put_parts(&key, bytes).await
        }
    }

    async fn delete(&self, name: &str) -> Result<()> {
        let key = self.key(name);
        let answer = self
            .send(|| self.http.delete(self.bucket.delete_object(Some(&self.keys), &key).sign(SIGNED_FOR)), MAX_ANSWER)
            .await?;
        if answer.ok() || (answer.status == 404 && xml_tag(&answer.text(), "Code").as_deref() != Some("NoSuchBucket")) {
            Ok(())
        } else {
            Err(self.refused(Doing::Delete, &answer))
        }
    }
}

async fn read_capped(mut response: reqwest::Response, max: u64) -> Result<Vec<u8>> {
    if response.content_length().is_some_and(|n| n > max) {
        return Err(too_big());
    }
    let mut body = Vec::new();
    loop {
        match response.chunk().await {
            Ok(Some(chunk)) => {
                if (body.len() + chunk.len()) as u64 > max {
                    return Err(too_big());
                }
                body.extend_from_slice(&chunk);
            }
            Ok(None) => return Ok(body),
            Err(e) => return Err(unreachable_error(&e.without_url())),
        }
    }
}

fn too_big() -> Error {
    Error::Network("That file in the storage is too big.".into())
}

fn unreadable() -> Error {
    Error::Network("The storage gave an answer selfchat couldn't read. Check the endpoint is an S3 one.".into())
}

fn unreachable_error(e: &reqwest::Error) -> Error {
    tracing::debug!(error = %e, "couldn't reach backup storage");
    Error::Network(if e.is_timeout() {
        "The storage took too long to answer.".into()
    } else {
        "Couldn't reach the storage. Check the endpoint and your connection.".into()
    })
}

/// Whether an answer means "try again in a moment".
fn busy(answer: &Answer) -> bool {
    matches!(answer.status, 408 | 429 | 500 | 502 | 503 | 504)
        || (answer.status == 400 && xml_tag(&answer.text(), "Code").as_deref() == Some("RequestTimeout"))
}

/// The text of the first `<name>` in an error.
fn xml_tag(body: &str, name: &str) -> Option<String> {
    let rest = body.split_once(&format!("<{name}>"))?.1;
    Some(rest.split_once(&format!("</{name}>"))?.0.trim().to_owned())
}

/// Why the storage refused, in words that say what to do.
fn explain(doing: Doing, status: u16, body: &str, bucket: &str) -> String {
    let code = xml_tag(body, "Code").unwrap_or_default();
    let said = format!("{code} {}", xml_tag(body, "Message").unwrap_or_default()).to_ascii_lowercase();
    let full = ["storagefull", "quotaexceeded", "quota exceeded", "cap exceeded", "cap_exceeded", "insufficientstorage"];
    if status == 507 || full.iter().any(|w| said.contains(w)) {
        return "The storage is full. Free up space there, or raise its limit.".into();
    }
    let keys = "The access key or secret key is wrong.";
    let region = "The bucket is in another region. Check the region and the endpoint.";
    let missing = format!("There's no bucket called “{bucket}” there. Check the bucket name, region and endpoint.");
    match code.as_str() {
        "InvalidAccessKeyId" | "SignatureDoesNotMatch" | "InvalidAccessKey" | "InvalidClientTokenId" | "ExpiredToken" | "InvalidToken"
        | "Unauthorized" => return keys.into(),
        "NoSuchBucket" => return missing,
        "PermanentRedirect" | "TemporaryRedirect" | "AuthorizationHeaderMalformed" | "AuthorizationQueryParametersError"
        | "IllegalLocationConstraintException" => return region.into(),
        "RequestTimeTooSkewed" => return "This computer's clock is wrong. Set it, then try again.".into(),
        _ => {}
    }
    match status {
        301 | 307 => region.into(),
        401 => keys.into(),
        403 => match doing {
            Doing::List => "This key can't look in the bucket. Give it list, read, write and delete access to it.",
            Doing::Read => "This key can't read from the bucket. Give it list, read, write and delete access to it.",
            Doing::Write => "This key can't write to the bucket. It may be read-only: give it list, read, write and delete access.",
            Doing::Delete => "This key can't delete from the bucket. Give it list, read, write and delete access to it.",
        }
        .into(),
        404 => missing,
        500.. => format!("The storage had a problem (error {status})."),
        _ if code.is_empty() => format!("The storage refused (error {status})."),
        _ => format!("The storage refused (error {status}, {code})."),
    }
}

#[cfg(test)]
#[path = "s3_tests.rs"]
mod tests;
