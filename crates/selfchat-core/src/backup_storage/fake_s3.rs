//! A small S3-compatible server in memory, for tests: enough of the API that
//! the app uses (list, put, get with ranges, delete, uploads in parts), over
//! real HTTP on localhost, with ways to make it misbehave. It checks the
//! access key but not signatures; the test against a real server does.

use std::collections::{BTreeMap, HashMap};
use std::sync::{Arc, Mutex};

use super::fake_http::{self, ok, ranged, Request, Response};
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
        let state = Arc::new(Mutex::new(State::default()));
        let shared = state.clone();
        let endpoint = fake_http::serve(move |request| answer(&mut shared.lock().unwrap(), request)).await;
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

fn error(status: u16, code: &str, message: &str) -> Response {
    let body = format!("<?xml version=\"1.0\"?><Error><Code>{code}</Code><Message>{message}</Message></Error>");
    Response { status, ..ok(body) }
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
            Some(bytes) => ranged(bytes, r.range()),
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
