//! A small S3-compatible server in memory, for tests: enough of the API that
//! the app uses (list, put, get with ranges, delete, uploads in parts), over
//! real HTTP on localhost, with ways to make it misbehave. It checks the
//! access key but not signatures; the test against a real server does.

use std::collections::{BTreeMap, HashMap};
use std::sync::{Arc, Mutex};

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};

use super::{S3Keys, S3Location, S3Provider};

pub(crate) const ACCESS_KEY: &str = "TESTACCESSKEY";
pub(crate) const BUCKET: &str = "backups";
const NS: &str = "http://s3.amazonaws.com/doc/2006-03-01/";

#[derive(Default)]
pub(crate) struct State {
    pub objects: BTreeMap<String, Vec<u8>>,
    /// Uploads in parts that haven't finished.
    pub uploads: HashMap<String, BTreeMap<u16, Vec<u8>>>,
    pub read_only: bool,
    pub full: bool,
    pub no_delete: bool,
    /// Cut the connection on this many part uploads.
    pub drop_parts: u32,
    /// Answer this many requests with "slow down".
    pub busy: u32,
    /// Say "OK" with an error inside to this many requests to finish an upload.
    pub fail_complete: u32,
    /// Files per page of a list; 0 for all.
    pub page: usize,
}

#[derive(Clone)]
pub(crate) struct FakeS3 {
    pub endpoint: String,
    pub state: Arc<Mutex<State>>,
}

impl FakeS3 {
    pub(crate) async fn start() -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").await.expect("a local port");
        let endpoint = format!("http://{}", listener.local_addr().expect("address"));
        let state = Arc::new(Mutex::new(State::default()));
        let shared = state.clone();
        tokio::spawn(async move {
            while let Ok((socket, _)) = listener.accept().await {
                tokio::spawn(serve(socket, shared.clone()));
            }
        });
        Self { endpoint, state }
    }

    pub(crate) fn location(&self, folder: &str) -> S3Location {
        S3Location {
            provider: S3Provider::Custom,
            endpoint: self.endpoint.clone(),
            region: String::new(),
            bucket: BUCKET.into(),
            folder: folder.into(),
        }
    }

    pub(crate) fn keys(&self) -> S3Keys {
        S3Keys { access_key: ACCESS_KEY.into(), secret_key: "test-secret".into() }
    }

    pub(crate) fn names(&self) -> Vec<String> {
        self.state.lock().unwrap().objects.keys().cloned().collect()
    }
}

struct Request {
    method: String,
    path: String,
    query: HashMap<String, String>,
    range: Option<(usize, usize)>,
    body: Vec<u8>,
}

struct Response {
    status: u16,
    headers: Vec<(String, String)>,
    body: Vec<u8>,
}

fn ok(body: impl Into<Vec<u8>>) -> Response {
    Response { status: 200, headers: Vec::new(), body: body.into() }
}

fn error(status: u16, code: &str, message: &str) -> Response {
    let body = format!("<?xml version=\"1.0\"?><Error><Code>{code}</Code><Message>{message}</Message></Error>");
    Response { status, ..ok(body) }
}

fn decode(path: &str) -> String {
    let bytes = path.as_bytes();
    let mut out = Vec::new();
    let mut i = 0;
    while i < bytes.len() {
        let hex = (bytes[i] == b'%').then(|| path.get(i + 1..i + 3)).flatten().and_then(|h| u8::from_str_radix(h, 16).ok());
        match hex {
            Some(b) => {
                out.push(b);
                i += 3;
            }
            None => {
                out.push(bytes[i]);
                i += 1;
            }
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

async fn read_request(socket: &mut TcpStream) -> Option<Request> {
    let mut buf = Vec::new();
    let mut chunk = [0u8; 16 * 1024];
    let end = loop {
        if let Some(i) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
            break i + 4;
        }
        let n = socket.read(&mut chunk).await.ok()?;
        if n == 0 {
            return None;
        }
        buf.extend_from_slice(&chunk[..n]);
    };
    let head = String::from_utf8_lossy(&buf[..end]).into_owned();
    let mut lines = head.lines();
    let mut first = lines.next()?.split(' ');
    let method = first.next()?.to_owned();
    let target = first.next()?.to_owned();
    let headers: HashMap<String, String> =
        lines.filter_map(|l| l.split_once(':')).map(|(k, v)| (k.trim().to_ascii_lowercase(), v.trim().to_owned())).collect();
    let length: usize = headers.get("content-length").and_then(|v| v.parse().ok()).unwrap_or(0);
    let mut body = buf[end..].to_vec();
    while body.len() < length {
        let n = socket.read(&mut chunk).await.ok()?;
        if n == 0 {
            return None;
        }
        body.extend_from_slice(&chunk[..n]);
    }
    let (path, query) = target.split_once('?').unwrap_or((&target, ""));
    let query = url::form_urlencoded::parse(query.as_bytes()).into_owned().collect();
    let range = headers.get("range").and_then(|r| {
        let (from, to) = r.strip_prefix("bytes=")?.split_once('-')?;
        Some((from.parse().ok()?, to.parse().ok()?))
    });
    Some(Request { method, path: decode(path), query, range, body })
}

async fn serve(mut socket: TcpStream, state: Arc<Mutex<State>>) {
    let Some(request) = read_request(&mut socket).await else { return };
    let Some(response) = answer(&mut state.lock().unwrap(), request) else { return };
    let mut head = format!("HTTP/1.1 {} Test\r\nContent-Length: {}\r\nConnection: close\r\n", response.status, response.body.len());
    for (k, v) in &response.headers {
        head.push_str(&format!("{k}: {v}\r\n"));
    }
    head.push_str("\r\n");
    let _ = socket.write_all(head.as_bytes()).await;
    let _ = socket.write_all(&response.body).await;
    let _ = socket.shutdown().await;
}

/// None: cut the connection without answering.
fn answer(s: &mut State, r: Request) -> Option<Response> {
    if !r.query.get("X-Amz-Credential").is_some_and(|c| c.starts_with(&format!("{ACCESS_KEY}/"))) {
        return Some(error(403, "InvalidAccessKeyId", "No such key."));
    }
    let Some(key) = r.path.strip_prefix(&format!("/{BUCKET}/")).map(str::to_owned) else {
        return Some(error(404, "NoSuchBucket", "No such bucket."));
    };
    if s.busy > 0 {
        s.busy -= 1;
        return Some(error(503, "SlowDown", "Slow down."));
    }
    let writes = matches!(r.method.as_str(), "PUT" | "POST");
    if writes && s.read_only {
        return Some(error(403, "AccessDenied", "Access Denied."));
    }
    if writes && s.full {
        return Some(error(403, "AccessDenied", "Cannot upload: storage_cap_exceeded."));
    }
    let upload = r.query.get("uploadId").cloned();
    Some(match r.method.as_str() {
        "GET" if key.is_empty() => list(s, &r.query),
        "GET" => match s.objects.get(&key) {
            None => error(404, "NoSuchKey", "No such file."),
            Some(bytes) => match r.range {
                Some((from, _)) if from >= bytes.len() => error(416, "InvalidRange", "Past the end."),
                Some((from, to)) => {
                    let to = to.min(bytes.len() - 1);
                    Response {
                        status: 206,
                        headers: vec![("Content-Range".into(), format!("bytes {from}-{to}/{}", bytes.len()))],
                        body: bytes[from..=to].to_vec(),
                    }
                }
                None => ok(bytes.clone()),
            },
        },
        "PUT" => match upload {
            Some(id) => {
                if s.drop_parts > 0 {
                    s.drop_parts -= 1;
                    return None;
                }
                let number: u16 = r.query.get("partNumber").and_then(|n| n.parse().ok()).unwrap_or(0);
                match s.uploads.get_mut(&id) {
                    Some(parts) => {
                        parts.insert(number, r.body);
                        Response { headers: vec![("ETag".into(), format!("\"part-{number}\""))], ..ok("") }
                    }
                    None => error(404, "NoSuchUpload", "No such upload."),
                }
            }
            None => {
                s.objects.insert(key, r.body);
                ok("")
            }
        },
        "POST" if r.query.contains_key("uploads") => {
            let id = format!("upload-{}", uuid::Uuid::new_v4().simple());
            s.uploads.insert(id.clone(), BTreeMap::new());
            ok(format!(
                "<InitiateMultipartUploadResult xmlns=\"{NS}\"><Bucket>{BUCKET}</Bucket><Key>{key}</Key><UploadId>{id}</UploadId></InitiateMultipartUploadResult>"
            ))
        }
        "POST" => {
            if s.fail_complete > 0 {
                s.fail_complete -= 1;
                return Some(error(200, "InternalError", "Try again."));
            }
            match upload.and_then(|id| s.uploads.remove(&id)) {
                Some(parts) => {
                    s.objects.insert(key, parts.into_values().flatten().collect());
                    ok(format!("<CompleteMultipartUploadResult xmlns=\"{NS}\"><ETag>\"done\"</ETag></CompleteMultipartUploadResult>"))
                }
                None => error(404, "NoSuchUpload", "No such upload."),
            }
        }
        "DELETE" if s.no_delete => error(403, "AccessDenied", "Access Denied."),
        "DELETE" => {
            match upload {
                Some(id) => {
                    s.uploads.remove(&id);
                }
                None => {
                    s.objects.remove(&key);
                }
            }
            Response { status: 204, ..ok("") }
        }
        _ => error(405, "MethodNotAllowed", "No."),
    })
}

fn list(s: &State, query: &HashMap<String, String>) -> Response {
    let prefix = query.get("prefix").cloned().unwrap_or_default();
    let after = query.get("continuation-token").cloned();
    let mut found: Vec<(&String, &Vec<u8>)> =
        s.objects.iter().filter(|(k, _)| k.starts_with(&prefix) && after.as_ref().is_none_or(|a| *k > a)).collect();
    let more = s.page > 0 && found.len() > s.page;
    if more {
        found.truncate(s.page);
    }
    let mut body = format!("<ListBucketResult xmlns=\"{NS}\"><Name>{BUCKET}</Name><IsTruncated>{more}</IsTruncated>");
    if more {
        body.push_str(&format!("<NextContinuationToken>{}</NextContinuationToken>", found.last().expect("a page").0));
    }
    for (key, bytes) in found {
        body.push_str(&format!("<Contents><Key>{key}</Key><Size>{}</Size></Contents>", bytes.len()));
    }
    body.push_str("</ListBucketResult>");
    ok(body)
}
