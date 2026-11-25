//! Stand-ins for Google and Microsoft in tests: their token address, what
//! happens on their sign-in pages, and enough of the Drive and Microsoft
//! Graph APIs for backups, over real HTTP on localhost, with ways to make
//! them misbehave. The real ones are never asked.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::{Arc, Mutex};

use reqwest::redirect::Policy;
use serde_json::{json, Value};

use super::fake_http::{self, ok, ranged, status, Request, Response};
use super::signin::{self, Account, Endpoints, SignInClient, SignInKeys, SignedIn};
use super::{drive, onedrive};
use crate::now_ms;

pub(crate) const GOOGLE_ID: &str = "123456789012-test.apps.googleusercontent.com";
pub(crate) const GOOGLE_SECRET: &str = "GOCSPX-test-secret";
pub(crate) const MICROSOFT_ID: &str = "00000000-1111-2222-3333-444444444444";
const ROOT: &str = "/v1.0/me/drive/special/approot";

struct Code {
    client: String,
    redirect: String,
    challenge: String,
}

#[derive(Debug, Clone)]
pub(crate) struct DriveFile {
    pub id: String,
    pub name: String,
    pub bytes: Vec<u8>,
    created: u64,
}

struct Upload {
    /// A Drive file's id, or a OneDrive path.
    target: Target,
    total: Option<usize>,
    received: Vec<u8>,
    done: bool,
}

enum Target {
    NewDrive(String),
    Drive(String),
    OneDrive(String),
}

#[derive(Default)]
pub(crate) struct State {
    base: String,
    codes: HashMap<String, Code>,
    /// Lasting sign-ins that work, and whose app each is.
    pub refresh: HashMap<String, String>,
    /// Access tokens that work.
    access: HashSet<String>,
    /// What each token request sent.
    pub asked: Vec<HashMap<String, String>>,
    /// Answer the next token request with this error and description.
    pub refuse: Option<(String, String)>,
    /// Seconds Google says the lasting sign-in has.
    pub lasts: Option<u64>,
    /// What was allowed, if not everything asked for.
    pub scope: Option<String>,
    /// Turn down the access token this many times.
    pub reject_access: u32,

    pub drive: Vec<DriveFile>,
    /// OneDrive files by path in the app folder.
    pub onedrive: BTreeMap<String, Vec<u8>>,
    uploads: HashMap<String, Upload>,
    next: u64,

    /// The `Content-Range` of every part sent and every question about one.
    pub ranges: Vec<String>,
    /// Cut the connection on this many parts.
    pub drop_parts: u32,
    /// Keep only half of this many parts.
    pub half_parts: u32,
    /// Forget the upload this many times when a part arrives.
    pub forget: u32,
    /// Answer this many API requests with "slow down".
    pub busy: u32,
    pub full: bool,
    /// The Drive API is off, or there's no OneDrive.
    pub off: bool,
    /// Files per page of a list; 0 for all.
    pub page: usize,
    /// Requests that took the sign-in to an upload or download address.
    pub leaked: u32,
}

impl State {
    fn number(&mut self) -> u64 {
        self.next += 1;
        self.next
    }

    pub(crate) fn drive_names(&self) -> Vec<String> {
        self.drive.iter().map(|f| f.name.clone()).collect()
    }

    pub(crate) fn add_drive(&mut self, name: &str, bytes: &[u8]) {
        let n = self.number();
        self.drive.push(DriveFile { id: format!("file-{n}"), name: name.into(), bytes: bytes.to_vec(), created: n });
    }

    /// Every sign-in stops working, as when access is taken back.
    pub(crate) fn revoke(&mut self) {
        self.refresh.clear();
        self.access.clear();
    }
}

#[derive(Clone)]
pub(crate) struct FakeAccounts {
    base: String,
    pub state: Arc<Mutex<State>>,
}

impl FakeAccounts {
    pub(crate) async fn start() -> Self {
        let state = Arc::new(Mutex::new(State::default()));
        let shared = state.clone();
        let base = fake_http::serve(move |request| answer(&mut shared.lock().unwrap(), request)).await;
        state.lock().unwrap().base = base.clone();
        Self { base, state }
    }

    pub(crate) fn endpoints(&self, account: Account) -> Endpoints {
        let base = &self.base;
        let (api, upload) = match account {
            Account::Google => (format!("{base}/drive/v3"), format!("{base}/upload/drive/v3")),
            Account::Microsoft => (format!("{base}/v1.0"), format!("{base}/v1.0")),
        };
        Endpoints { authorize: format!("{base}/authorize"), token: format!("{base}/token"), api, upload }
    }

    /// A sign-in that already happened, for tests of the storage itself.
    pub(crate) fn signed_in(&self, account: Account) -> Arc<SignedIn> {
        let client = client(account);
        let token = {
            let mut s = self.state.lock().unwrap();
            let token = format!("refresh-{}", s.number());
            s.refresh.insert(token.clone(), client.client_id.clone());
            token
        };
        let keys = SignInKeys {
            client_id: client.client_id.clone(),
            client_secret: client.client_secret.clone(),
            refresh_token: token,
            signed_in_at: now_ms(),
            used_at: now_ms(),
            session: "test".into(),
            expires_at: None,
            ended: false,
        };
        let signed = SignedIn::new(account, self.endpoints(account), keys, |_| {}).unwrap();
        Arc::new(signed.tuned(std::time::Duration::from_millis(1)))
    }

    /// What a person does on the sign-in page: allows the app, and the
    /// browser goes back to selfchat. Gives what the tab ends on.
    pub(crate) async fn allow(&self, page: &str) -> (u16, String) {
        let query = query_of(page);
        assert_eq!(query["code_challenge_method"], "S256");
        assert_eq!(query["response_type"], "code");
        let code = {
            let mut s = self.state.lock().unwrap();
            let code = format!("code-{}", s.number());
            let entry = Code {
                client: query["client_id"].clone(),
                redirect: query["redirect_uri"].clone(),
                challenge: query["code_challenge"].clone(),
            };
            s.codes.insert(code.clone(), entry);
            code
        };
        come_back(&query, &[("code", &code)]).await
    }

    /// The sign-in page going back with an error instead.
    pub(crate) async fn deny(&self, page: &str, error: &str, description: &str) -> (u16, String) {
        come_back(&query_of(page), &[("error", error), ("error_description", description)]).await
    }
}

pub(crate) fn client(account: Account) -> SignInClient {
    match account {
        Account::Google => SignInClient { client_id: GOOGLE_ID.into(), client_secret: GOOGLE_SECRET.into() },
        Account::Microsoft => SignInClient { client_id: MICROSOFT_ID.into(), client_secret: String::new() },
    }
}

fn query_of(url: &str) -> HashMap<String, String> {
    url::Url::parse(url).unwrap().query_pairs().into_owned().collect()
}

async fn come_back(query: &HashMap<String, String>, with: &[(&str, &str)]) -> (u16, String) {
    let mut url = url::Url::parse(&query["redirect_uri"]).unwrap();
    url.query_pairs_mut().extend_pairs(with).append_pair("state", &query["state"]);
    let http = super::http::client(Policy::none()).unwrap();
    let answer = http.get(url).send().await.unwrap();
    (answer.status().as_u16(), answer.text().await.unwrap())
}

fn json_answer(code: u16, body: Value) -> Response {
    Response { status: code, ..ok(body.to_string()) }
}

/// None: cut the connection without answering.
fn answer(s: &mut State, r: Request) -> Option<Response> {
    if r.path == "/token" {
        return Some(token(s, &r));
    }
    // Upload and download addresses carry their own permission.
    let session = r.path.strip_prefix("/upload-session/").or_else(|| r.path.strip_prefix("/graph-upload/"));
    if session.is_some() || r.path.starts_with("/download/") {
        if r.header("authorization").is_some() {
            s.leaked += 1;
        }
        if let Some(path) = r.path.strip_prefix("/download/") {
            return Some(match s.onedrive.get(path) {
                Some(bytes) => ranged(bytes, r.range()),
                None => status(404),
            });
        }
        let id = session?.to_owned();
        return upload(s, &id, &r);
    }
    let token = r.header("authorization").and_then(|a| a.strip_prefix("Bearer ")).unwrap_or_default().to_owned();
    if s.reject_access > 0 {
        s.reject_access -= 1;
        s.access.remove(&token);
    }
    if !s.access.contains(&token) {
        return Some(json_answer(401, json!({ "error": { "code": "InvalidAuthenticationToken", "status": "UNAUTHENTICATED" } })));
    }
    if r.path.starts_with("/v1.0/") {
        Some(graph(s, r))
    } else {
        Some(drive_api(s, r))
    }
}

fn token(s: &mut State, r: &Request) -> Response {
    let form: HashMap<String, String> = url::form_urlencoded::parse(&r.body).into_owned().collect();
    s.asked.push(form.clone());
    let refused = |error: &str, description: &str| json_answer(400, json!({ "error": error, "error_description": description }));
    if let Some((error, description)) = s.refuse.take() {
        return refused(&error, &description);
    }
    let get = |name: &str| form.get(name).cloned().unwrap_or_default();
    let client = get("client_id");
    let google = client == GOOGLE_ID;
    let secret_right = if google { get("client_secret") == GOOGLE_SECRET } else { !form.contains_key("client_secret") };
    if (!google && client != MICROSOFT_ID) || !secret_right {
        return refused("invalid_client", "");
    }
    let lasting = match get("grant_type").as_str() {
        "authorization_code" => {
            let Some(code) = s.codes.remove(&get("code")) else { return refused("invalid_grant", "no such code") };
            if code.client != client
                || code.redirect != get("redirect_uri")
                || code.challenge != signin::challenge(&get("code_verifier"))
            {
                return refused("invalid_grant", "that code isn't yours");
            }
            Some(format!("refresh-{}", s.number()))
        }
        "refresh_token" => {
            if s.refresh.get(&get("refresh_token")) != Some(&client) {
                return refused("invalid_grant", "Token has been expired or revoked.");
            }
            // Microsoft gives a new one each time; Google keeps it.
            (!google).then(|| format!("refresh-{}", s.number()))
        }
        _ => return refused("unsupported_grant_type", ""),
    };
    let access = format!("access-{}", s.number());
    s.access.insert(access.clone());
    let scope = s.scope.clone().unwrap_or_else(|| {
        if google { "https://www.googleapis.com/auth/drive.appdata".into() } else { "Files.ReadWrite.AppFolder".into() }
    });
    let mut body = json!({ "access_token": access, "expires_in": 3599, "scope": scope, "token_type": "Bearer" });
    if let Some(lasting) = lasting {
        s.refresh.insert(lasting.clone(), client);
        body["refresh_token"] = lasting.into();
        if let Some(seconds) = s.lasts {
            body["refresh_token_expires_in"] = seconds.into();
        }
    }
    json_answer(200, body)
}

/// `bytes 0-99/200` or `bytes */200`.
fn content_range(value: &str) -> Option<(Option<(usize, usize)>, usize)> {
    let (range, total) = value.strip_prefix("bytes ")?.split_once('/')?;
    let total = total.parse().ok()?;
    if range == "*" {
        return Some((None, total));
    }
    let (from, to) = range.split_once('-')?;
    Some((Some((from.parse().ok()?, to.parse().ok()?)), total))
}

/// A part of an upload, or a question about one: Drive and Graph answer
/// differently.
fn upload(s: &mut State, id: &str, r: &Request) -> Option<Response> {
    let graph = r.path.starts_with("/graph-upload/");
    let unit = if graph { onedrive::CHUNK_UNIT } else { drive::CHUNK_UNIT };
    let Some(mut session) = s.uploads.remove(id) else { return Some(status(404)) };
    if r.method == "DELETE" {
        return Some(status(204));
    }
    let so_far = |received: usize, code: u16| {
        if graph {
            json_answer(code, json!({ "nextExpectedRanges": [format!("{received}-")] }))
        } else if received == 0 {
            status(308)
        } else {
            status(308).header("Range", format!("bytes=0-{}", received - 1))
        }
    };
    // Graph is asked with GET, Drive with an empty range.
    if graph && r.method == "GET" {
        let answer = if session.done { status(404) } else { so_far(session.received.len(), 200) };
        s.uploads.insert(id.to_owned(), session);
        return Some(answer);
    }
    // An empty file goes up with no range.
    if !graph && r.header("content-range").is_none() && r.body.is_empty() && session.total == Some(0) {
        session.done = true;
        if let Target::NewDrive(name) = &session.target {
            s.add_drive(name, &[]);
        }
        s.uploads.insert(id.to_owned(), session);
        return Some(ok("{}"));
    }
    let Some((range, total)) = r.header("content-range").and_then(content_range) else {
        return Some(status(400));
    };
    s.ranges.push(r.header("content-range").unwrap_or_default().to_owned());
    let Some((from, to)) = range else {
        let answer = if session.done { ok("{}") } else { so_far(session.received.len(), 200) };
        s.uploads.insert(id.to_owned(), session);
        return Some(answer);
    };
    if s.forget > 0 {
        s.forget -= 1;
        return Some(status(404));
    }
    if s.drop_parts > 0 {
        s.drop_parts -= 1;
        s.uploads.insert(id.to_owned(), session);
        return None;
    }
    let length = to + 1 - from;
    let last = to + 1 == total;
    let expected = session.total.unwrap_or(total);
    if length != r.body.len() || total != expected || (!last && length % unit != 0) {
        s.uploads.insert(id.to_owned(), session);
        return Some(status(400));
    }
    if from != session.received.len() {
        let answer = if graph { status(416) } else { so_far(session.received.len(), 308) };
        s.uploads.insert(id.to_owned(), session);
        return Some(answer);
    }
    if s.half_parts > 0 {
        s.half_parts -= 1;
        session.received.extend_from_slice(&r.body[..length / 2]);
        let answer = so_far(session.received.len(), 202);
        s.uploads.insert(id.to_owned(), session);
        return Some(answer);
    }
    session.received.extend_from_slice(&r.body);
    let answer = if session.received.len() == total {
        session.done = true;
        let bytes = session.received.clone();
        match &session.target {
            Target::NewDrive(name) => s.add_drive(name, &bytes),
            Target::Drive(file) => {
                if let Some(f) = s.drive.iter_mut().find(|f| &f.id == file) {
                    f.bytes = bytes;
                }
            }
            Target::OneDrive(path) => {
                s.onedrive.insert(path.clone(), bytes);
            }
        }
        json_answer(if graph { 201 } else { 200 }, json!({ "id": "done" }))
    } else {
        so_far(session.received.len(), 202)
    };
    s.uploads.insert(id.to_owned(), session);
    Some(answer)
}

fn start_upload(s: &mut State, target: Target, total: Option<usize>) -> String {
    let id = format!("session-{}", s.number());
    s.uploads.insert(id.clone(), Upload { target, total, received: Vec::new(), done: false });
    id
}

fn drive_error(code: u16, reason: &str) -> Response {
    json_answer(code, json!({ "error": { "code": code, "errors": [{ "reason": reason }] } }))
}

fn drive_api(s: &mut State, r: Request) -> Response {
    if s.busy > 0 {
        s.busy -= 1;
        return drive_error(403, "userRateLimitExceeded");
    }
    if s.off {
        return drive_error(403, "accessNotConfigured");
    }
    if let Some(rest) = r.path.strip_prefix("/upload/drive/v3/files") {
        if r.query.get("uploadType").map(String::as_str) != Some("resumable") {
            return status(400);
        }
        if s.full {
            return drive_error(403, "storageQuotaExceeded");
        }
        let details: Value = serde_json::from_slice(&r.body).unwrap_or_default();
        let total = r.header("x-upload-content-length").and_then(|v| v.parse().ok());
        let target = match (r.method.as_str(), rest.strip_prefix('/')) {
            ("POST", None) => {
                if details["parents"] != json!(["appDataFolder"]) {
                    return drive_error(403, "insufficientPermissions");
                }
                Target::NewDrive(details["name"].as_str().unwrap_or_default().to_owned())
            }
            ("PATCH", Some(file)) if s.drive.iter().any(|f| f.id == file) => Target::Drive(file.to_owned()),
            _ => return drive_error(404, "notFound"),
        };
        let id = start_upload(s, target, total);
        return ok("").header("Location", format!("{}/upload-session/{id}", s.base));
    }
    let Some(rest) = r.path.strip_prefix("/drive/v3/files") else { return status(404) };
    match (r.method.as_str(), rest.strip_prefix('/')) {
        ("GET", None) => {
            if r.query.get("spaces").map(String::as_str) != Some("appDataFolder") {
                return drive_error(403, "insufficientPermissions");
            }
            let search = r.query.get("q").cloned().unwrap_or_default();
            let name = search
                .strip_prefix("name = '")
                .and_then(|q| q.strip_suffix("' and trashed = false"))
                .map(|n| n.replace("\\'", "'").replace("\\\\", "\\"));
            let mut files: Vec<&DriveFile> = s.drive.iter().filter(|f| name.as_ref().is_none_or(|n| &f.name == n)).collect();
            // Drive keeps no particular order.
            files.reverse();
            let from: usize = r.query.get("pageToken").and_then(|t| t.parse().ok()).unwrap_or(0);
            let to = if s.page > 0 { (from + s.page).min(files.len()) } else { files.len() };
            let page: Vec<Value> = files[from.min(to)..to]
                .iter()
                .map(|f| {
                    json!({
                        "id": f.id,
                        "name": f.name,
                        "size": f.bytes.len().to_string(),
                        "createdTime": format!("2026-01-01T00:00:00.{:06}Z", f.created),
                    })
                })
                .collect();
            let mut body = json!({ "files": page });
            if to < files.len() {
                body["nextPageToken"] = to.to_string().into();
            }
            json_answer(200, body)
        }
        ("GET", Some(id)) => match s.drive.iter().find(|f| f.id == id) {
            Some(f) if r.query.get("alt").map(String::as_str) == Some("media") => ranged(&f.bytes, r.range()),
            _ => drive_error(404, "notFound"),
        },
        ("DELETE", Some(id)) => {
            let before = s.drive.len();
            s.drive.retain(|f| f.id != id);
            if s.drive.len() < before { status(204) } else { drive_error(404, "notFound") }
        }
        _ => status(405),
    }
}

fn graph_error(code: u16, name: &str) -> Response {
    json_answer(code, json!({ "error": { "code": name, "message": "" } }))
}

fn graph(s: &mut State, r: Request) -> Response {
    if s.busy > 0 {
        s.busy -= 1;
        return graph_error(429, "activityLimitReached").header("Retry-After", "0");
    }
    if r.path == ROOT {
        return if s.off { graph_error(404, "itemNotFound") } else { json_answer(200, json!({ "name": "selfchat", "folder": {} })) };
    }
    let Some(rest) = r.path.strip_prefix(&format!("{ROOT}:/")) else { return graph_error(404, "itemNotFound") };
    if let Some(folder) = rest.strip_suffix(":/children") {
        let prefix = format!("{folder}/");
        let files: Vec<(&str, usize)> =
            s.onedrive.iter().filter_map(|(path, b)| Some((path.strip_prefix(&prefix)?, b.len()))).collect();
        if files.is_empty() {
            return graph_error(404, "itemNotFound");
        }
        let from: usize = r.query.get("skip").and_then(|t| t.parse().ok()).unwrap_or(0);
        let to = if s.page > 0 { (from + s.page).min(files.len()) } else { files.len() };
        let mut page: Vec<Value> =
            files[from..to].iter().map(|(name, size)| json!({ "name": name, "size": size, "file": {} })).collect();
        page.push(json!({ "name": "a folder", "size": 0, "folder": {} }));
        let mut body = json!({ "value": page });
        if to < files.len() {
            body["@odata.nextLink"] = format!("{}{ROOT}:/{folder}:/children?skip={to}", s.base).into();
        }
        return json_answer(200, body);
    }
    if let Some(path) = rest.strip_suffix(":/content") {
        if r.method != "PUT" {
            return status(405);
        }
        if s.full {
            return graph_error(507, "quotaLimitReached");
        }
        s.onedrive.insert(path.to_owned(), r.body);
        return json_answer(201, json!({ "id": "done" }));
    }
    if let Some(path) = rest.strip_suffix(":/createUploadSession") {
        if s.full {
            return graph_error(507, "quotaLimitReached");
        }
        let details: Value = serde_json::from_slice(&r.body).unwrap_or_default();
        if r.method != "POST" || details["item"]["@microsoft.graph.conflictBehavior"] != "replace" {
            return status(400);
        }
        let id = start_upload(s, Target::OneDrive(path.to_owned()), None);
        return json_answer(200, json!({ "uploadUrl": format!("{}/graph-upload/{id}", s.base) }));
    }
    match r.method.as_str() {
        "GET" => match s.onedrive.get(rest) {
            Some(bytes) => json_answer(
                200,
                json!({ "size": bytes.len(), "file": {}, "@microsoft.graph.downloadUrl": format!("{}/download/{rest}", s.base) }),
            ),
            None => graph_error(404, "itemNotFound"),
        },
        "DELETE" => match s.onedrive.remove(rest) {
            Some(_) => status(204),
            None => graph_error(404, "itemNotFound"),
        },
        _ => status(405),
    }
}
