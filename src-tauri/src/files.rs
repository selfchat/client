//! Serving files to the UI.
//!
//! - `attachment://localhost/<message>/<file>` (on Windows
//!   `http://attachment.localhost/...`): a file in a message, decrypted a
//!   piece at a time. Supports ranges, and waits briefly for pieces still
//!   downloading, so a video plays before it has all arrived.
//! - `localfile://localhost/<token>`: a file you picked or dropped, before
//!   sending, so the UI can shrink photos and make previews. Only files
//!   staged with [`stage_files`] are served, by a random token.

use std::collections::{HashMap, HashSet};
use std::io::{Read, Seek, SeekFrom};
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use selfchat_core::net::Net;
use selfchat_core::Core;
use serde::Serialize;
use tauri::http::{header, Request, Response, StatusCode};

/// Largest piece answered at once when no range is asked for (videos ask
/// for ranges; pictures are small).
const MAX_ANSWER: u64 = 8 * 1024 * 1024;
/// How long to wait for a piece that's still downloading.
const WAIT_FOR_PIECE: Duration = Duration::from_secs(20);

/// Files picked or dropped, by token.
#[derive(Default)]
pub struct Staged(pub Mutex<HashMap<String, PathBuf>>);

impl Staged {
    /// Whether `path` is a file you picked or dropped and the app staged.
    pub fn holds(&self, path: &str) -> bool {
        self.0.lock().unwrap_or_else(|p| p.into_inner()).values().any(|p| p.to_string_lossy() == path)
    }
}

/// Paths you chose: in a file dialog the app opened, or dropped on its
/// window. Commands that read or write a file take only these, so a page
/// in the window can't name any file on the computer.
#[derive(Default)]
pub struct Picked(Mutex<HashSet<String>>);

impl Picked {
    pub fn add(&self, paths: impl IntoIterator<Item = String>) {
        self.0.lock().unwrap_or_else(|p| p.into_inner()).extend(paths);
    }

    /// Whether you chose `path`; it stays chosen (files to send are looked
    /// at again when staged).
    pub fn has(&self, path: &str) -> bool {
        self.0.lock().unwrap_or_else(|p| p.into_inner()).contains(path)
    }

    /// Whether you chose `path`, using it up (a place to save is used once).
    pub fn take(&self, path: &str) -> bool {
        self.0.lock().unwrap_or_else(|p| p.into_inner()).remove(path)
    }
}

/// A file ready to preview and send.
#[derive(Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct StagedFile {
    pub token: String,
    pub path: String,
    pub name: String,
    pub size: u64,
}

fn fail(code: StatusCode) -> Response<Vec<u8>> {
    Response::builder().status(code).body(Vec::new()).expect("response")
}

/// `bytes=a-b` within `total`.
fn range_of(request: &Request<Vec<u8>>, total: u64) -> Option<(u64, u64)> {
    let (a, b) = request
        .headers()
        .get(header::RANGE)?
        .to_str()
        .ok()?
        .strip_prefix("bytes=")?
        .split_once('-')?;
    let start: u64 = a.parse().ok()?;
    let end: u64 = if b.is_empty() { total.saturating_sub(1) } else { b.parse().ok()? };
    (start <= end && end < total).then_some((start, end.min(total - 1)))
}

fn safe_mime(mime: &str) -> String {
    // Never let a file be read as a page of this app.
    if mime.starts_with("text/html") || mime.contains("xml") || mime.contains("javascript") {
        "application/octet-stream".into()
    } else {
        mime.into()
    }
}

/// The app's own pages, which may read these files from script: the web
/// view's origin on each system, and the dev server. Nothing else is told
/// it may (no `*`).
fn app_origin(request: &Request<Vec<u8>>) -> Option<&str> {
    let origin = request.headers().get(header::ORIGIN)?.to_str().ok()?;
    matches!(origin, "tauri://localhost" | "http://tauri.localhost" | "https://tauri.localhost" | "http://localhost:1420").then_some(origin)
}

fn answer(origin: Option<&str>, mime: &str, start: u64, end: u64, total: u64, ranged: bool, body: Vec<u8>) -> Response<Vec<u8>> {
    let mut b = Response::builder()
        .header(header::CONTENT_TYPE, safe_mime(mime))
        .header(header::ACCEPT_RANGES, "bytes")
        .header("X-Content-Type-Options", "nosniff");
    if let Some(o) = origin {
        b = b.header(header::ACCESS_CONTROL_ALLOW_ORIGIN, o).header(header::VARY, "Origin");
    }
    if ranged || end + 1 < total {
        b.status(StatusCode::PARTIAL_CONTENT)
            .header(header::CONTENT_RANGE, format!("bytes {start}-{end}/{total}"))
            .body(body)
            .expect("response")
    } else {
        b.status(StatusCode::OK).body(body).expect("response")
    }
}

pub fn attachment_response(core: &Core, net: Option<&Net>, request: &Request<Vec<u8>>) -> Response<Vec<u8>> {
    let mut parts = request.uri().path().trim_start_matches('/').split('/');
    let (Some(message), Some(file)) = (parts.next(), parts.next()) else { return fail(StatusCode::NOT_FOUND) };
    let Ok((_, mime, total, _)) = core.attachment_range(message, file, 0, 0) else {
        return match net.filter(|n| n.is_community_file(file)) {
            Some(net) => community_file_response(net, file, request),
            None => fail(StatusCode::NOT_FOUND),
        };
    };
    if total == 0 {
        return answer(app_origin(request), &mime, 0, 0, 0, false, Vec::new());
    }
    let ranged = range_of(request, total);
    let (start, end) = ranged.unwrap_or((0, total - 1));
    let end = end.min(start + MAX_ANSWER - 1);
    let deadline = Instant::now() + WAIT_FOR_PIECE;
    loop {
        match core.attachment_range(message, file, start, end) {
            Ok((_, _, _, Some(bytes))) => {
                let end = start + bytes.len() as u64 - 1;
                return answer(app_origin(request), &mime, start, end, total, ranged.is_some(), bytes);
            }
            Ok((_, _, _, None)) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(250)),
            Ok(_) => return fail(StatusCode::SERVICE_UNAVAILABLE),
            Err(_) => return fail(StatusCode::NOT_FOUND),
        }
    }
}

/// A file in a community channel: fetched from its community server the
/// first time (which can take a moment), then answered like a chat's.
fn community_file_response(net: &Net, file: &str, request: &Request<Vec<u8>>) -> Response<Vec<u8>> {
    let Ok((_, mime, total, _)) = tauri::async_runtime::block_on(net.community_file_range(file, 0, 0)) else {
        return fail(StatusCode::NOT_FOUND);
    };
    if total == 0 {
        return answer(app_origin(request), &mime, 0, 0, 0, false, Vec::new());
    }
    let ranged = range_of(request, total);
    let (start, end) = ranged.unwrap_or((0, total - 1));
    let end = end.min(start + MAX_ANSWER - 1);
    match tauri::async_runtime::block_on(net.community_file_range(file, start, end)) {
        Ok((_, _, _, bytes)) if !bytes.is_empty() => {
            let end = start + bytes.len() as u64 - 1;
            answer(app_origin(request), &mime, start, end, total, ranged.is_some(), bytes)
        }
        _ => fail(StatusCode::NOT_FOUND),
    }
}

pub fn localfile_response(staged: &Staged, request: &Request<Vec<u8>>) -> Response<Vec<u8>> {
    let token = request.uri().path().trim_start_matches('/');
    let Some(path) = staged.0.lock().unwrap_or_else(|p| p.into_inner()).get(token).cloned() else {
        return fail(StatusCode::NOT_FOUND);
    };
    let Ok(mut f) = std::fs::File::open(&path) else { return fail(StatusCode::NOT_FOUND) };
    let total = f.metadata().map(|m| m.len()).unwrap_or(0);
    let name = path.file_name().map(|n| n.to_string_lossy().to_lowercase()).unwrap_or_default();
    let mime = match name.rsplit('.').next().unwrap_or("") {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "avif" => "image/avif",
        "heic" => "image/heic",
        "mp4" | "m4v" => "video/mp4",
        "webm" => "video/webm",
        "mov" => "video/quicktime",
        _ => "application/octet-stream",
    };
    if total == 0 {
        return answer(app_origin(request), mime, 0, 0, 0, false, Vec::new());
    }
    let ranged = range_of(request, total);
    let (start, end) = ranged.unwrap_or((0, total - 1));
    let end = end.min(start + MAX_ANSWER * 4 - 1);
    let mut buf = vec![0u8; (end - start + 1) as usize];
    if f.seek(SeekFrom::Start(start)).is_err() || f.read_exact(&mut buf).is_err() {
        return fail(StatusCode::INTERNAL_SERVER_ERROR);
    }
    answer(app_origin(request), mime, start, end, total, ranged.is_some(), buf)
}

/// Registers files you picked or dropped so the UI can preview them.
pub fn stage(staged: &Staged, picked: &Picked, paths: Vec<String>) -> Vec<StagedFile> {
    let mut map = staged.0.lock().unwrap_or_else(|p| p.into_inner());
    paths
        .into_iter()
        .filter(|p| picked.has(p))
        .filter_map(|p| {
            let path = PathBuf::from(&p);
            let meta = std::fs::metadata(&path).ok().filter(|m| m.is_file())?;
            let token = uuid::Uuid::new_v4().simple().to_string();
            map.insert(token.clone(), path.clone());
            Some(StagedFile {
                token,
                name: path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default(),
                path: p,
                size: meta.len(),
            })
        })
        .collect()
}
