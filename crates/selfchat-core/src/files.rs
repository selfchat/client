//! Files in messages: encrypted in pieces, stored, fetched and shown.
//!
//! A file is cut into 1 MiB pieces; each is sealed on its own
//! (XChaCha20-Poly1305 with the file's key, bound to its position), and the
//! sealed pieces are stored back to back under `files/`, named by the BLAKE3
//! hash of the whole. Because pieces stand alone, a video can be decrypted
//! and played piece by piece while the rest is still downloading, and a
//! download that stopped carries on from where it got to.
//!
//! Recipients fetch a file from any device that has it, or from the
//! sender's mailbox servers, where the sender's devices copy every file
//! they send.
//!
//! Files are padded with zeros to one of a few sizes before they're sealed
//! (`selfchat_proto::padding::file_size`), so a mailbox or anyone watching
//! can't tell a file's exact size. The message carries the real size, and
//! nothing past it is ever shown or saved. Files sent before padding are
//! told apart by their length and still open.

use std::collections::{HashMap, HashSet};
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};

use base64::Engine as _;
use selfchat_proto::dm::{self, Attachment};

use crate::{crypto, Core, CoreEvent, Error, OutgoingFile, Result, Session, StorageInfo, StorageChat};

const B64: base64::engine::GeneralPurpose = base64::engine::general_purpose::STANDARD;
const FILE_AAD: &[u8] = b"selfchat/file/v2";
/// Plain bytes per piece.
pub(crate) const CHUNK: u64 = 1024 * 1024;
/// A nonce and a tag per piece.
const OVERHEAD: u64 = 24 + 16;
/// Largest file you can send.
pub const MAX_FILE_BYTES: u64 = 100 * 1024 * 1024;
/// Pictures and videos up to this size download by themselves.
const AUTO_MEDIA_BYTES: u64 = 50 * 1024 * 1024;
/// A file in a message older than this is fetched from your own devices
/// first: they've had time to get it, and they're the ones that have it
/// when this device was just added (its history came without the files).
const OWN_DEVICES_FIRST_AFTER_MS: i64 = 2 * 60 * 1000;

/// A file to fetch: its id, sizes, and where it may be.
#[derive(Debug, Clone)]
pub struct BlobWant {
    pub id: String,
    /// Encrypted size, what's transferred.
    pub sealed_size: u64,
    /// The encrypted size of the same file sent before padding.
    pub legacy_size: u64,
    pub chat_id: String,
    /// Devices that may have it.
    pub sources: Vec<String>,
    /// Mailbox servers that may have it (the sender's).
    pub nodes: Vec<String>,
}

pub(crate) fn is_hex_id(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit())
}

fn pieces(size: u64) -> u64 {
    size.div_ceil(CHUNK).max(1)
}

/// Encrypted size of `size` plain bytes, laid out in pieces.
pub fn sealed_size(size: u64) -> u64 {
    size + pieces(size) * OVERHEAD
}

/// The size a file of `size` bytes is padded to before it's sealed.
pub fn padded_size(size: u64) -> u64 {
    selfchat_proto::padding::file_size(size).max(size)
}

fn aad(i: u64) -> Vec<u8> {
    [FILE_AAD, &i.to_be_bytes()].concat()
}

/// A preview we'd keep: a small base64 image data URL.
pub(crate) fn valid_thumb(t: &str) -> bool {
    t.len() <= dm::MAX_THUMB_BYTES
        && ["data:image/png;base64,", "data:image/jpeg;base64,", "data:image/webp;base64,"]
            .iter()
            .any(|p| t.starts_with(p) && t[p.len()..].bytes().all(|b| b.is_ascii_alphanumeric() || b"+/=".contains(&b)))
}

/// The bytes of piece `i` from a stored (or partly downloaded) file, if
/// they're there yet.
fn read_piece(path: &Path, size: u64, i: u64) -> Result<Option<Vec<u8>>> {
    let plain = (size - (i * CHUNK).min(size)).min(CHUNK);
    let len = plain + OVERHEAD;
    let at = i * (CHUNK + OVERHEAD);
    let mut f = std::fs::File::open(path)?;
    if f.metadata()?.len() < at + len {
        return Ok(None);
    }
    f.seek(SeekFrom::Start(at))?;
    let mut buf = vec![0u8; len as usize];
    f.read_exact(&mut buf)?;
    Ok(Some(buf))
}

impl Core {
    pub(crate) fn files_dir(&self) -> PathBuf {
        self.data_dir.join("files")
    }

    fn blob_path(&self, id: &str) -> PathBuf {
        self.files_dir().join(id)
    }

    /// Deletes files from this device (the encrypted copy and any partial
    /// download), e.g. after clearing a chat.
    pub(crate) fn remove_blobs(&self, ids: &[String]) {
        for id in ids {
            let _ = std::fs::remove_file(self.blob_path(id));
            let _ = std::fs::remove_file(self.part_path(id));
            let _ = std::fs::remove_file(self.files_dir().join(format!("{id}.legacy")));
        }
    }

    /// Deletes one file's copy on this device; returns the bytes freed.
    pub(crate) fn remove_blob_counting(&self, id: &str) -> u64 {
        let freed = std::fs::metadata(self.blob_path(id)).map(|m| m.len()).unwrap_or(0);
        self.remove_blobs(&[id.to_owned()]);
        freed
    }

    pub(crate) fn is_legacy(&self, id: &str) -> bool {
        self.files_dir().join(format!("{id}.legacy")).exists()
    }

    /// Marks a download as a file sent before padding.
    pub(crate) fn mark_legacy(&self, id: &str) {
        let _ = std::fs::write(self.files_dir().join(format!("{id}.legacy")), b"");
    }

    /// The plain size a stored (or partly downloaded) file is laid out
    /// over: padded, or the real size for files sent before padding.
    fn layout_of(&self, id: &str, size: u64) -> u64 {
        if let Ok(m) = std::fs::metadata(self.blob_path(id)) {
            return if m.len() == sealed_size(size) { size } else { padded_size(size) };
        }
        if self.files_dir().join(format!("{id}.legacy")).exists() {
            size
        } else {
            padded_size(size)
        }
    }

    fn part_path(&self, id: &str) -> PathBuf {
        self.files_dir().join(format!("{id}.part"))
    }

    pub fn has_blob(&self, id: &str) -> bool {
        is_hex_id(id) && self.blob_path(id).is_file()
    }

    // Sending -----------------------------------------------------------------

    /// Encrypts a file piece by piece and keeps it under `files/`.
    pub(crate) fn store_file(&self, f: &OutgoingFile, clean_name: impl Fn(&str) -> String, clean_mime: impl Fn(&str) -> String) -> Result<Attachment> {
        let (mut reader, size, default_name) = outgoing_reader(f)?;
        let name = clean_name(f.name.as_deref().unwrap_or(&default_name));
        let mime = clean_mime(f.mime.as_deref().filter(|m| !m.is_empty()).unwrap_or_else(|| crate::rich::mime_for(&name)));
        let key = crypto::random_key();
        std::fs::create_dir_all(self.files_dir())?;
        let tmp = self.files_dir().join(format!("sending-{}.tmp", uuid::Uuid::new_v4()));
        let mut out = std::io::BufWriter::new(std::fs::File::create(&tmp)?);
        let mut hasher = blake3::Hasher::new();
        let mut buf = vec![0u8; CHUNK as usize];
        let padded = padded_size(size);
        for i in 0..pieces(padded) {
            let want = (padded - i * CHUNK).min(CHUNK) as usize;
            // The real bytes, then zeros up to the padded size.
            let real = size.saturating_sub(i * CHUNK).min(want as u64) as usize;
            reader.read_exact(&mut buf[..real])?;
            buf[real..want].fill(0);
            let sealed = crypto::seal(&key, &buf[..want], &aad(i))?;
            hasher.update(&sealed);
            out.write_all(&sealed)?;
        }
        out.flush()?;
        drop(out);
        let id = hasher.finalize().to_hex().to_string();
        let path = self.blob_path(&id);
        if path.exists() {
            std::fs::remove_file(&tmp)?;
        } else {
            std::fs::rename(&tmp, &path)?;
        }
        Ok(Attachment {
            id,
            name,
            mime,
            size,
            key: B64.encode(*key),
            width: f.width,
            height: f.height,
            thumb: f.thumb.clone().filter(|t| valid_thumb(t)),
        })
    }

    // Showing and saving --------------------------------------------------------

    fn attachment(&self, message_id: &str, attachment_id: &str) -> Result<Attachment> {
        self.with(|s| {
            let row = s.store.message(message_id)?.ok_or(Error::UnknownChat)?;
            row.attachments
                .into_iter()
                .find(|a| a.id == attachment_id)
                .ok_or_else(|| Error::Protocol("That file can't be found.".into()))
        })
    }

    /// Plain bytes `start..=end` of a file, decrypting only the pieces
    /// needed. Works while it's still downloading, as far as it's got; None
    /// if those pieces haven't arrived yet. Also returns its name, type and
    /// size.
    pub fn attachment_range(
        &self,
        message_id: &str,
        attachment_id: &str,
        start: u64,
        end: u64,
    ) -> Result<(String, String, u64, Option<Vec<u8>>)> {
        let a = self.attachment(message_id, attachment_id)?;
        let path = if self.has_blob(&a.id) { self.blob_path(&a.id) } else { self.part_path(&a.id) };
        if !path.is_file() {
            return Ok((a.name, a.mime, a.size, None));
        }
        let key: [u8; 32] = B64
            .decode(&a.key)
            .ok()
            .and_then(|k| k.try_into().ok())
            .ok_or_else(|| Error::Protocol("That file can't be opened.".into()))?;
        let end = end.min(a.size.saturating_sub(1));
        let layout = self.layout_of(&a.id, a.size);
        let mut out = Vec::with_capacity((end + 1).saturating_sub(start) as usize);
        if a.size > 0 && start <= end {
            for i in start / CHUNK..=end / CHUNK {
                let Some(sealed) = read_piece(&path, layout, i)? else {
                    return Ok((a.name, a.mime, a.size, None));
                };
                let plain = crypto::open(&key, &sealed, &aad(i))?;
                let from = if i == start / CHUNK { (start % CHUNK) as usize } else { 0 };
                let to = if i == end / CHUNK { (end % CHUNK) as usize + 1 } else { plain.len() };
                out.extend_from_slice(&plain[from..to.min(plain.len())]);
            }
        }
        Ok((a.name, a.mime, a.size, Some(out)))
    }

    /// A whole file, decrypted.
    pub fn attachment_bytes(&self, message_id: &str, attachment_id: &str) -> Result<(String, String, Vec<u8>)> {
        let (name, mime, size, bytes) = self.attachment_range(message_id, attachment_id, 0, u64::MAX)?;
        let bytes = bytes.ok_or_else(|| Error::Protocol("That file hasn't downloaded yet.".into()))?;
        if bytes.len() as u64 != size {
            return Err(Error::Protocol("That file hasn't finished downloading.".into()));
        }
        Ok((name, mime, bytes))
    }

    /// Writes a file you received to `path`, a piece at a time.
    pub fn save_attachment(&self, message_id: &str, attachment_id: &str, path: &Path) -> Result<()> {
        let a = self.attachment(message_id, attachment_id)?;
        if !self.has_blob(&a.id) {
            return Err(Error::Protocol("That file hasn't downloaded yet.".into()));
        }
        let mut out = std::io::BufWriter::new(std::fs::File::create(path)?);
        let mut at = 0;
        while at < a.size {
            let end = (at + CHUNK).min(a.size) - 1;
            let (_, _, _, bytes) = self.attachment_range(message_id, attachment_id, at, end)?;
            out.write_all(&bytes.ok_or(Error::Crypto)?)?;
            at = end + 1;
        }
        out.flush()?;
        drop(out);
        mark_downloaded(path);
        Ok(())
    }

    /// How many files in messages should be here and aren't yet: pictures,
    /// videos and small files on their way to this device.
    pub fn files_left(&self) -> u32 {
        self.files_left.load(std::sync::atomic::Ordering::Relaxed)
    }

    pub(crate) fn set_files_left(&self, n: usize) {
        let n = u32::try_from(n).unwrap_or(u32::MAX);
        if self.files_left.swap(n, std::sync::atomic::Ordering::Relaxed) != n {
            self.emit(CoreEvent::FilesLeft);
        }
    }

    /// Asks for a large file that doesn't download by itself.
    pub fn download_attachment(&self, attachment_id: &str) {
        let _ = self.with(|s| s.store.set_cleared(attachment_id, false));
        self.wanted.lock().unwrap_or_else(|p| p.into_inner()).insert(attachment_id.to_owned());
        self.wake();
    }

    // Fetching ---------------------------------------------------------------------

    /// Files to fetch now: pictures and videos up to 50 MB, anything up to
    /// your auto-download size, and anything you asked for.
    pub fn blob_wants(&self) -> Result<Vec<BlobWant>> {
        let wanted = self.wanted.lock().unwrap_or_else(|p| p.into_inner()).clone();
        self.with(|s| {
            let auto = u64::from(s.store.settings()?.auto_download_mb) * 1024 * 1024;
            let me = s.me();
            let mine: Vec<String> = s.store.my_devices()?.into_iter().map(|d| d.device).collect();
            let my_nodes: Vec<String> = s.store.nodes()?.into_iter().map(|n| n.id).collect();
            let cleared: HashSet<String> = s.store.cleared_blobs()?.into_iter().collect();
            let mut seen = HashSet::new();
            let mut out = Vec::new();
            let now = crate::now_ms();
            // Nothing downloads from someone you haven't accepted.
            let mut quiet = std::collections::HashMap::new();
            for row in s.store.messages_with_files(500)? {
                let q = match quiet.get(&row.chat_id) {
                    Some(q) => *q,
                    None => {
                        let q = self.is_quiet(s, &row.chat_id)?;
                        quiet.insert(row.chat_id.clone(), q);
                        q
                    }
                };
                if q {
                    continue;
                }
                // Your privacy settings for who sent it: blurred pictures
                // still download, other files wait; "don't download" waits
                // for everything.
                let rule = Self::media_rule(s, &row.author_id)?;
                for a in &row.attachments {
                    if self.has_blob(&a.id) || !seen.insert(a.id.clone()) {
                        continue;
                    }
                    let media = a.mime.starts_with("image/") || a.mime.starts_with("video/");
                    let allowed = match rule {
                        crate::MediaRule::Show => true,
                        crate::MediaRule::Blur => media,
                        crate::MediaRule::DontDownload => false,
                    };
                    let auto_ok = allowed && !cleared.contains(&a.id) && (a.size <= auto || (media && a.size <= AUTO_MEDIA_BYTES));
                    if !(wanted.contains(&a.id) || auto_ok) {
                        continue;
                    }
                    let mut sources = Vec::new();
                    if let Some(d) = &row.author_device {
                        sources.push(d.clone());
                    }
                    let nodes = if row.author_id == me {
                        sources.extend(mine.iter().cloned());
                        my_nodes.clone()
                    } else {
                        if let Some(c) = s.store.contact(&row.author_id)? {
                            sources.extend(c.devices);
                        }
                        s.store.contact_nodes(&row.author_id)?
                    };
                    sources.extend(mine.iter().cloned());
                    // An older file: your own devices first (see the constant).
                    if now - row.sent_at > OWN_DEVICES_FIRST_AFTER_MS {
                        sources.sort_by_key(|d| !mine.contains(d));
                    }
                    let mut uniq = HashSet::new();
                    sources.retain(|d| *d != s.my_device() && uniq.insert(d.clone()));
                    out.push(BlobWant {
                        id: a.id.clone(),
                        sealed_size: sealed_size(padded_size(a.size)),
                        legacy_size: sealed_size(a.size),
                        chat_id: row.chat_id.clone(), sources, nodes });
                }
            }
            // Favourite GIFs starred on your other devices, from them.
            let others: Vec<String> = mine.iter().filter(|d| **d != s.my_device()).cloned().collect();
            for (blob, size) in s.store.waiting_gif_favorites()? {
                if self.has_blob(&blob) || !seen.insert(blob.clone()) || others.is_empty() {
                    continue;
                }
                out.push(BlobWant { id: blob, sealed_size: size, legacy_size: size, chat_id: String::new(), sources: others.clone(), nodes: Vec::new() });
            }
            Ok(out)
        })
    }

    pub(crate) fn set_fetching(&self, id: &str, on: bool, chat_id: &str) {
        {
            let mut f = self.fetching.lock().unwrap_or_else(|p| p.into_inner());
            if on {
                f.insert(id.to_owned());
            } else {
                f.remove(id);
            }
        }
        // A favourite GIF has no chat to refresh.
        if !chat_id.is_empty() {
            self.emit(CoreEvent::Messages { chat_id: chat_id.to_owned() });
        }
    }

    /// How much of a file has arrived so far (to carry on from there).
    pub(crate) fn part_len(&self, id: &str) -> u64 {
        std::fs::metadata(self.part_path(id)).map(|m| m.len()).unwrap_or(0)
    }

    /// Adds the next bytes of a file being fetched, at `offset`.
    pub(crate) fn append_part(&self, id: &str, offset: u64, bytes: &[u8]) -> Result<()> {
        std::fs::create_dir_all(self.files_dir())?;
        let mut f = std::fs::OpenOptions::new().create(true).write(true).truncate(false).open(self.part_path(id))?;
        f.set_len(offset)?;
        f.seek(SeekFrom::Start(offset))?;
        f.write_all(bytes)?;
        Ok(())
    }

    /// Keeps a fetched file once its hash matches; otherwise throws it away.
    pub(crate) fn finish_part(&self, id: &str, chat_id: &str) -> Result<bool> {
        let part = self.part_path(id);
        let mut hasher = blake3::Hasher::new();
        hasher.update_reader(std::fs::File::open(&part)?)?;
        if hasher.finalize().to_hex().as_str() != id {
            std::fs::remove_file(&part)?;
            return Ok(false);
        }
        std::fs::rename(&part, self.blob_path(id))?;
        let _ = std::fs::remove_file(self.files_dir().join(format!("{id}.legacy")));
        self.wanted.lock().unwrap_or_else(|p| p.into_inner()).remove(id);
        if chat_id.is_empty() {
            if let Err(e) = self.gif_favorite_arrived(id) {
                tracing::warn!(error = %e, "a favourite GIF from another device couldn't be opened");
            }
        } else {
            self.emit(CoreEvent::Messages { chat_id: chat_id.to_owned() });
        }
        Ok(true)
    }

    /// Answers another device asking for part of a file: only friends and
    /// your own devices, only files in your messages.
    pub(crate) fn blob_chunk(&self, s: &Session, requester: &str, id: &str, offset: u64) -> Result<dm::Response> {
        let allowed = requester == s.me() || s.store.contact(requester)?.is_some();
        // Your favourite GIFs' copies go to your own devices only.
        let mine = requester == s.me() && is_hex_id(id) && self.is_gif_favorite_blob(s, id)?;
        if !mine && (!allowed || !is_hex_id(id) || !s.store.has_attachment(id)?) {
            return Ok(dm::Response::Error { message: "That file can't be found.".into(), retry: false });
        }
        let path = self.blob_path(id);
        let Ok(mut f) = std::fs::File::open(&path) else {
            return Ok(dm::Response::Error { message: "Not here yet.".into(), retry: true });
        };
        let total = f.metadata()?.len();
        f.seek(SeekFrom::Start(offset.min(total)))?;
        let mut buf = Vec::with_capacity(dm::BLOB_CHUNK);
        f.take(dm::BLOB_CHUNK as u64).read_to_end(&mut buf)?;
        Ok(dm::Response::Blob { data: dm::encode_bytes(&buf), total })
    }

    // Copies on your mailbox servers ------------------------------------------------

    /// Files you sent that one of your nodes doesn't have yet: (id, size).
    pub fn uploads_due(&self, node: &str) -> Result<Vec<(String, u64)>> {
        self.with(|s| {
            let me = s.me();
            let done: HashSet<String> = s.store.uploaded_blobs(node)?.into_iter().collect();
            let mut out = Vec::new();
            let mut seen = HashSet::new();
            for row in s.store.messages_with_files(200)?.into_iter().filter(|r| r.author_id == me) {
                for a in row.attachments {
                    if self.has_blob(&a.id) && !done.contains(&a.id) && seen.insert(a.id.clone()) {
                        let len = std::fs::metadata(self.blob_path(&a.id)).map(|m| m.len()).unwrap_or_else(|_| sealed_size(a.size));
                        out.push((a.id, len));
                    }
                }
            }
            Ok(out)
        })
    }

    pub(crate) fn blob_file(&self, id: &str) -> PathBuf {
        self.blob_path(id)
    }

    pub(crate) fn mark_uploaded(&self, id: &str, node: &str) -> Result<()> {
        self.with(|s| s.store.mark_uploaded(id, node))
    }

    // Storage --------------------------------------------------------------------------

    /// Space files take on this device, in total and by chat.
    pub fn storage_info(&self) -> Result<StorageInfo> {
        self.with(|s| {
            let me = s.me();
            let titles: HashMap<String, String> = s
                .store
                .chats()?
                .into_iter()
                .map(|c| (c.id.clone(), c.title.unwrap_or_default()))
                .collect();
            let mut seen = HashSet::new();
            let mut by_chat: HashMap<String, (u64, u32)> = HashMap::new();
            let (mut sent, mut received) = (0u64, 0u64);
            for row in s.store.messages_with_files(u32::MAX)? {
                for a in &row.attachments {
                    if !self.has_blob(&a.id) || !seen.insert(a.id.clone()) {
                        continue;
                    }
                    let bytes = std::fs::metadata(self.blob_path(&a.id)).map(|m| m.len()).unwrap_or_else(|_| sealed_size(a.size));
                    if row.author_id == me {
                        sent += bytes;
                    } else {
                        received += bytes;
                    }
                    let e = by_chat.entry(row.chat_id.clone()).or_default();
                    e.0 += bytes;
                    e.1 += 1;
                }
            }
            let mut chats: Vec<StorageChat> = by_chat
                .into_iter()
                .map(|(id, (bytes, files))| StorageChat { title: titles.get(&id).cloned().unwrap_or_default(), chat_id: id, bytes, files })
                .collect();
            chats.sort_by_key(|c| std::cmp::Reverse(c.bytes));
            Ok(StorageInfo { sent_bytes: sent, received_bytes: received, chats })
        })
    }
}

impl Core {
    /// Tells the UI a download moved on (at most four times a second).
    pub(crate) fn emit_progress(&self, chat_id: &str) {
        static LAST: std::sync::Mutex<i64> = std::sync::Mutex::new(0);
        let now = crate::now_ms();
        let due = {
            let mut last = LAST.lock().unwrap_or_else(|p| p.into_inner());
            let due = now - *last > 250;
            if due {
                *last = now;
            }
            due
        };
        if due && !chat_id.is_empty() {
            self.emit(CoreEvent::Messages { chat_id: chat_id.to_owned() });
        }
    }
}

/// Marks a saved file as downloaded from the internet, so Windows and macOS
/// warn before opening it, as they do for a browser's downloads. Best
/// effort: a disk that can't hold the mark (FAT, a network drive) still
/// keeps the file.
fn mark_downloaded(path: &Path) {
    #[cfg(windows)]
    {
        let mut stream = path.as_os_str().to_owned();
        stream.push(":Zone.Identifier");
        let _ = std::fs::write(stream, "[ZoneTransfer]\r\nZoneId=3\r\n");
    }
    #[cfg(target_os = "macos")]
    {
        use std::os::unix::ffi::OsStrExt;
        let (Ok(file), Ok(name)) = (std::ffi::CString::new(path.as_os_str().as_bytes()), std::ffi::CString::new("com.apple.quarantine")) else {
            return;
        };
        let secs = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
        let value = format!("0081;{secs:x};selfchat;");
        // SAFETY: both strings are NUL-terminated and outlive the call; the
        // value pointer and length describe `value`.
        // nosemgrep: rust.lang.security.unsafe-usage.unsafe-usage
        unsafe {
            libc::setxattr(file.as_ptr(), name.as_ptr(), value.as_ptr().cast(), value.len(), 0, 0);
        }
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    let _ = path;
}


/// A file you chose to send, opened for reading: its bytes, size and the
/// name it came with (its file name, or "pasted"). Checks it isn't too big.
pub(crate) fn outgoing_reader(f: &OutgoingFile) -> Result<(Box<dyn Read + Send>, u64, String)> {
    match (&f.path, &f.data) {
        (Some(path), _) => {
            let p = PathBuf::from(path);
            let meta = std::fs::metadata(&p)?;
            if !meta.is_file() {
                return Err(Error::Protocol("Only files can be sent, not folders.".into()));
            }
            if meta.len() > MAX_FILE_BYTES {
                return Err(Error::Protocol("Files can be up to 100 MB.".into()));
            }
            let name = p.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
            Ok((Box::new(std::io::BufReader::new(std::fs::File::open(&p)?)), meta.len(), name))
        }
        (None, Some(data)) => {
            let b = B64.decode(data).map_err(|_| Error::Protocol("That file couldn't be read.".into()))?;
            if b.len() as u64 > MAX_FILE_BYTES {
                return Err(Error::Protocol("Files can be up to 100 MB.".into()));
            }
            let len = b.len() as u64;
            Ok((Box::new(std::io::Cursor::new(b)), len, "pasted".into()))
        }
        (None, None) => Err(Error::Protocol("Choose a file to send.".into())),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::core;
    use crate::{OutgoingFile, SendOptions};

    #[test]
    fn files_are_padded_and_open_at_their_real_size() {
        let (dir, dir2) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let (a, _) = core(dir.path());
        let (b, _) = core(dir2.path());
        a.create_account("Alice", "#c8f542").unwrap();
        b.create_account("Bob", "#42d6f5").unwrap();
        let chat = a.add_friend(&b.friend_link().unwrap().full).unwrap();
        let text = b"Things to bring: tent, torch.";
        let file = OutgoingFile {
            data: Some(B64.encode(text)),
            name: Some("notes.txt".into()),
            path: None,
            mime: None,
            width: None,
            height: None,
            thumb: None,
        };
        let m = a.send_message_with(&chat.id, "", SendOptions { files: vec![file], ..Default::default() }).unwrap();
        let att = &m.attachments[0];
        assert_eq!(att.size, text.len() as u64);
        // On disk it's padded, so its length doesn't give the size away.
        let on_disk = std::fs::metadata(a.blob_path(&att.id)).unwrap().len();
        assert_eq!(on_disk, sealed_size(padded_size(text.len() as u64)));
        assert!(padded_size(text.len() as u64) > text.len() as u64);
        // It opens at exactly its real size.
        let (_, _, size, bytes) = a.attachment_range(&m.id, &att.id, 0, u64::MAX).unwrap();
        assert_eq!(size, text.len() as u64);
        assert_eq!(bytes.unwrap(), text);
    }
}
