//! Requests to backup storage: sent again when a connection drops or the
//! storage is busy, answers read up to a limit, big files fetched in ranges
//! and big uploads sent in parts that carry on where they stopped.

use std::future::Future;
use std::ops::Range;
use std::time::Duration;

use reqwest::header::{HeaderMap, CONTENT_RANGE, RETRY_AFTER};
use reqwest::redirect::Policy;

use crate::{Error, Result};

/// How often one request is tried before giving up.
pub(super) const TRIES: u32 = 5;
/// The wait before trying again, doubled each time.
pub(super) const RETRY_WAIT: Duration = Duration::from_secs(1);
const CONNECT_TIMEOUT: Duration = Duration::from_secs(20);
/// Long enough to send one part over a slow connection.
const REQUEST_TIMEOUT: Duration = Duration::from_secs(5 * 60);
/// The biggest answer read that isn't a file (lists and errors).
pub(super) const MAX_ANSWER: u64 = 8 * 1024 * 1024;
/// The longest a storage can ask us to wait before trying again.
const MAX_ASKED_WAIT: Duration = Duration::from_secs(60);

pub(super) struct Answer {
    pub status: u16,
    pub headers: HeaderMap,
    pub body: Vec<u8>,
}

impl Answer {
    pub(super) fn ok(&self) -> bool {
        (200..300).contains(&self.status)
    }

    pub(super) fn text(&self) -> String {
        String::from_utf8_lossy(&self.body).into_owned()
    }
}

/// What differs between kinds of storage when asking them things.
pub(super) trait Service: Sync {
    /// Whether an answer means "try again in a moment".
    fn busy(&self, answer: &Answer) -> bool {
        matches!(answer.status, 408 | 429 | 500 | 502 | 503 | 504)
    }
    /// No answer came.
    fn unreachable(&self, timed_out: bool) -> Error;
    /// A file bigger than any backup.
    fn too_big(&self) -> Error;
    /// An answer that makes no sense.
    fn unreadable(&self) -> Error;
}

/// The HTTP client the app already has, set up for backup storage.
pub(super) fn client(redirects: Policy) -> Result<reqwest::Client> {
    let _ = rustls::crypto::ring::default_provider().install_default();
    reqwest::Client::builder()
        .connect_timeout(CONNECT_TIMEOUT)
        .timeout(REQUEST_TIMEOUT)
        .redirect(redirects)
        .user_agent("selfchat")
        .build()
        .map_err(|_| Error::Network("Couldn't get ready to reach the storage.".into()))
}

/// The wait after the `tried`th failure.
async fn backoff(wait: Duration, tried: u32, asked: Option<Duration>) {
    let ours = wait * 2u32.saturating_pow(tried);
    tokio::time::sleep(ours.max(asked.unwrap_or_default())).await;
}

/// How long the storage asked us to wait.
fn asked_wait(answer: &Answer) -> Option<Duration> {
    let seconds = answer.headers.get(RETRY_AFTER)?.to_str().ok()?.trim().parse().ok()?;
    Some(Duration::from_secs(seconds).min(MAX_ASKED_WAIT))
}

fn failed<S: Service>(service: &S, error: reqwest::Error) -> Error {
    // The address in a reqwest error can hold a signed request.
    let error = error.without_url();
    tracing::debug!(%error, "couldn't reach backup storage");
    service.unreachable(error.is_timeout())
}

/// One try. At most `max` bytes are read of an answer that went well.
pub(super) async fn once<S: Service>(service: &S, request: reqwest::RequestBuilder, max: u64) -> Result<Answer> {
    let mut response = request.send().await.map_err(|e| failed(service, e))?;
    let status = response.status().as_u16();
    let headers = response.headers().clone();
    // Errors have a short body, whatever was asked for.
    let max = if (200..300).contains(&status) { max } else { MAX_ANSWER };
    if response.content_length().is_some_and(|n| n > max) {
        return Err(service.too_big());
    }
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|e| failed(service, e))? {
        if (body.len() + chunk.len()) as u64 > max {
            return Err(service.too_big());
        }
        body.extend_from_slice(&chunk);
    }
    Ok(Answer { status, headers, body })
}

/// Sends a request, made again each try, until it gets an answer worth
/// having: a dropped connection and a busy storage are tried again.
pub(super) async fn send<S: Service>(
    service: &S,
    wait: Duration,
    request: impl Fn() -> reqwest::RequestBuilder + Send,
    max: u64,
) -> Result<Answer> {
    let mut tried = 0;
    loop {
        let again = tried + 1 < TRIES;
        let asked = match once(service, request(), max).await {
            Ok(answer) if again && service.busy(&answer) => asked_wait(&answer),
            Ok(answer) => return Ok(answer),
            Err(_) if again => None,
            Err(e) => return Err(e),
        };
        backoff(wait, tried, asked).await;
        tried += 1;
    }
}

/// A file, fetched `part` bytes at a time (at most `max` in all). `get` asks
/// for one range. For any other answer, `other` says what it means, given
/// whether nothing has arrived yet: `Ok` when there's no such file.
pub(super) async fn download<S: Service, F: Future<Output = Result<Answer>> + Send>(
    service: &S,
    part: usize,
    max: u64,
    get: impl Fn(String) -> F + Send,
    other: impl Fn(&Answer, bool) -> Result<()> + Send,
) -> Result<Option<Vec<u8>>> {
    let mut out: Vec<u8> = Vec::new();
    loop {
        let answer = get(format!("bytes={}-{}", out.len(), out.len() + part - 1)).await?;
        match answer.status {
            // Nothing in it.
            416 if out.is_empty() => return Ok(Some(out)),
            // The range was ignored and everything sent.
            200 if out.is_empty() => {
                return if answer.body.len() as u64 > max { Err(service.too_big()) } else { Ok(Some(answer.body)) };
            }
            206 => {
                let total = answer
                    .headers
                    .get(CONTENT_RANGE)
                    .and_then(|v| v.to_str().ok())
                    .and_then(|v| v.rsplit('/').next()?.parse::<u64>().ok())
                    .ok_or_else(|| service.unreadable())?;
                if total > max {
                    return Err(service.too_big());
                }
                if answer.body.is_empty() || (out.len() + answer.body.len()) as u64 > total {
                    return Err(Error::Network("The backup didn't download completely. Try again.".into()));
                }
                out.extend_from_slice(&answer.body);
                if out.len() as u64 == total {
                    return Ok(Some(out));
                }
            }
            _ => return other(&answer, out.is_empty()).map(|()| None),
        }
    }
}

/// What an answer to a part of an upload, or to asking how far it got, means.
pub(super) enum Progress {
    /// All of it is there.
    Done,
    /// This much is there.
    At(usize),
    /// The storage forgot the upload: start another.
    Gone,
    /// Try again in a moment.
    Again,
    Refused(Error),
}

/// How an upload in parts ended, when nothing went wrong.
#[derive(Debug, PartialEq)]
pub(super) enum Sent {
    Done,
    Gone,
}

/// Sends `bytes` to an upload the storage started, `chunk` bytes at a time.
/// After a failure it asks how far the upload got, so only what's missing is
/// sent again. `part` sends a range, `ask` asks, and `read` understands the
/// answers.
pub(super) async fn upload<S: Service>(
    service: &S,
    wait: Duration,
    bytes: &[u8],
    chunk: usize,
    part: impl Fn(Range<usize>, Vec<u8>) -> reqwest::RequestBuilder + Send,
    ask: impl Fn() -> reqwest::RequestBuilder + Send,
    read: impl Fn(&Answer) -> Progress + Send,
) -> Result<Sent> {
    let mut at = 0;
    // Failures since the upload last got further.
    let mut failures = 0;
    let mut asking = false;
    loop {
        let request = if asking {
            ask()
        } else {
            let end = (at + chunk).min(bytes.len());
            part(at..end, bytes[at..end].to_vec())
        };
        let (progress, error) = match once(service, request, MAX_ANSWER).await {
            Ok(answer) => (read(&answer), None),
            Err(e) => (Progress::Again, Some(e)),
        };
        match progress {
            Progress::Done => return Ok(Sent::Done),
            Progress::Gone => return Ok(Sent::Gone),
            Progress::Refused(e) => return Err(e),
            Progress::At(there) => {
                if there > bytes.len() {
                    return Err(service.unreadable());
                }
                // All there but not finished: ask again how it stands.
                let all = there == bytes.len();
                if there > at && !all {
                    failures = 0;
                } else if !asking || all {
                    failures += 1;
                    if failures >= TRIES {
                        return Err(Error::Network("The backup didn't arrive complete. selfchat will try again.".into()));
                    }
                    backoff(wait, failures - 1, None).await;
                }
                at = there;
                asking = all;
            }
            Progress::Again => {
                failures += 1;
                if failures >= TRIES {
                    return Err(error.unwrap_or_else(|| Error::Network("The backup couldn't be uploaded. selfchat will try again.".into())));
                }
                backoff(wait, failures - 1, None).await;
                asking = true;
            }
        }
    }
}
