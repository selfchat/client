//! Everything a message can carry beyond its text: replies, @mentions,
//! reactions, edits, forwarding, files and link previews.
//!
//! Files are encrypted on the sender's device with a fresh key per file
//! and stored under `files/` as `nonce || ciphertext`, named by the BLAKE3
//! hash of that. The key travels inside the (MLS-encrypted) message;
//! recipients fetch the ciphertext from a device that has it
//! ([`dm::Request::Blob`]) and check the hash.

use std::collections::{HashMap, HashSet};
use std::path::PathBuf;

use base64::Engine as _;
use selfchat_proto::dm::{self, AppMessage, Attachment};

use crate::store::MessageRow;
use crate::{
    crypto, now_ms, AttachmentInfo, Core, CoreEvent, EmbedInfo, Error, Message, MessageStatus, OutgoingFile,
    ReactionInfo, ReplyPreview, Result, SendOptions, Session, MAX_MESSAGE_CHARS,
};

const B64: base64::engine::GeneralPurpose = base64::engine::general_purpose::STANDARD;
const FILE_AAD: &[u8] = b"selfchat/file/v1";
/// Largest file you can send.
pub const MAX_FILE_BYTES: u64 = 100 * 1024 * 1024;
const MAX_FILES: usize = 10;
const MAX_MENTIONS: usize = 50;
const MAX_EMOJI_CHARS: usize = 16;
/// Pictures and videos up to this size download by themselves.
const AUTO_MEDIA_BYTES: u64 = 50 * 1024 * 1024;

/// A file to fetch: its id, size, and devices that may have it.
#[derive(Debug, Clone)]
pub struct BlobWant {
    pub id: String,
    pub size: u64,
    pub chat_id: String,
    pub sources: Vec<String>,
}

fn is_hex_id(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit())
}

fn clean_file_name(name: &str) -> String {
    let n: String = name
        .chars()
        .filter(|c| !c.is_control() && !matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|'))
        .take(120)
        .collect();
    let n = n.trim().trim_start_matches('.').to_owned();
    if n.is_empty() {
        "file".into()
    } else {
        n
    }
}

fn mime_for(name: &str) -> &'static str {
    let ext = name.rsplit('.').next().unwrap_or("").to_ascii_lowercase();
    match ext.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "avif" => "image/avif",
        "svg" => "image/svg+xml",
        "mp4" | "m4v" => "video/mp4",
        "webm" => "video/webm",
        "mov" => "video/quicktime",
        "mp3" => "audio/mpeg",
        "m4a" => "audio/mp4",
        "ogg" | "oga" => "audio/ogg",
        "wav" => "audio/wav",
        "pdf" => "application/pdf",
        "txt" | "md" | "log" => "text/plain",
        "zip" => "application/zip",
        _ => "application/octet-stream",
    }
}

/// A MIME type we pass on: plain `type/subtype`, nothing that could be
/// read as markup by the viewer.
fn clean_mime(m: &str) -> String {
    let ok = m.len() <= 100
        && m.split_once('/').is_some_and(|(a, b)| {
            !a.is_empty() && !b.is_empty() && m.bytes().all(|c| c.is_ascii_alphanumeric() || b"/+.-".contains(&c))
        });
    if ok {
        m.to_ascii_lowercase()
    } else {
        "application/octet-stream".into()
    }
}

fn valid_attachment(a: &Attachment) -> bool {
    is_hex_id(&a.id)
        && a.size <= MAX_FILE_BYTES
        && B64.decode(&a.key).is_ok_and(|k| k.len() == 32)
        && a.name.chars().count() <= 255
}

/// A preview we'd store and show.
fn valid_embed(e: &dm::Embed) -> bool {
    let http = |u: &str| u.starts_with("https://") || u.starts_with("http://");
    http(&e.url)
        && e.url.len() <= 2048
        && e.image.as_ref().is_none_or(|i| {
            i.len() <= dm::MAX_EMBED_IMAGE_BYTES
                && ["data:image/png;base64,", "data:image/jpeg;base64,", "data:image/webp;base64,"]
                    .iter()
                    .any(|p| i.starts_with(p))
        })
        && e.video.as_ref().is_none_or(|v| {
            v.strip_prefix("youtube:")
                .is_some_and(|id| (6..=20).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_alphanumeric() || b"-_".contains(&b)))
        })
}

fn trimmed(s: Option<String>, max: usize) -> Option<String> {
    s.map(|t| t.trim().chars().take(max).collect::<String>()).filter(|t| !t.is_empty())
}

fn clean_embed(mut e: dm::Embed) -> dm::Embed {
    e.title = trimmed(e.title, 200);
    e.description = trimmed(e.description, 400);
    e.site = trimmed(e.site, 80);
    e
}

impl Core {
    pub(crate) fn files_dir(&self) -> PathBuf {
        self.data_dir.join("files")
    }

    fn blob_path(&self, id: &str) -> PathBuf {
        self.files_dir().join(id)
    }

    pub fn has_blob(&self, id: &str) -> bool {
        is_hex_id(id) && self.blob_path(id).is_file()
    }

    // Sending -----------------------------------------------------------------

    /// Encrypts a file and keeps it under `files/`, ready to send.
    fn store_file(&self, f: &OutgoingFile) -> Result<Attachment> {
        let (bytes, default_name) = match (&f.path, &f.data) {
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
                (std::fs::read(&p)?, name)
            }
            (None, Some(data)) => {
                let b = B64.decode(data).map_err(|_| Error::Protocol("That file couldn't be read.".into()))?;
                if b.len() as u64 > MAX_FILE_BYTES {
                    return Err(Error::Protocol("Files can be up to 100 MB.".into()));
                }
                (b, "pasted".into())
            }
            (None, None) => return Err(Error::Protocol("No file given.".into())),
        };
        let name = clean_file_name(f.name.as_deref().unwrap_or(&default_name));
        let mime = clean_mime(f.mime.as_deref().filter(|m| !m.is_empty()).unwrap_or_else(|| mime_for(&name)));
        let key = crypto::random_key();
        let sealed = crypto::seal(&key, &bytes, FILE_AAD)?;
        let id = blake3::hash(&sealed).to_hex().to_string();
        std::fs::create_dir_all(self.files_dir())?;
        let path = self.blob_path(&id);
        if !path.exists() {
            let tmp = path.with_extension("part");
            std::fs::write(&tmp, &sealed)?;
            std::fs::rename(&tmp, &path)?;
        }
        Ok(Attachment {
            id,
            name,
            mime,
            size: bytes.len() as u64,
            key: B64.encode(*key),
            width: f.width,
            height: f.height,
        })
    }

    /// Sends a message, with any reply, mentions and files.
    pub fn send_message_with(&self, chat_id: &str, body: &str, opts: SendOptions) -> Result<Message> {
        if opts.files.len() > MAX_FILES {
            return Err(Error::Protocol("You can send up to 10 files at once.".into()));
        }
        let attachments = opts.files.iter().map(|f| self.store_file(f)).collect::<Result<Vec<_>>>()?;
        self.send_row(chat_id, body, opts.reply_to, opts.mentions, attachments, false)
    }

    fn send_row(
        &self,
        chat_id: &str,
        body: &str,
        reply_to: Option<String>,
        mentions: Vec<String>,
        attachments: Vec<Attachment>,
        forwarded: bool,
    ) -> Result<Message> {
        let body: String = body.trim().chars().take(MAX_MESSAGE_CHARS).collect();
        if body.is_empty() && attachments.is_empty() {
            return Err(Error::EmptyMessage);
        }
        let msg = self.with(|s| {
            if !s.store.chat_exists(chat_id)? {
                return Err(Error::UnknownChat);
            }
            if s.store.chat_left_at(chat_id)?.is_some() {
                return Err(Error::LeftChat);
            }
            let me = s.me();
            let members = s.store.chat_members(chat_id)?;
            let row = MessageRow {
                id: uuid::Uuid::new_v4().to_string(),
                chat_id: chat_id.to_owned(),
                author_id: me.clone(),
                body,
                sent_at: now_ms(),
                status: MessageStatus::Waiting.as_str().into(),
                reply_to: reply_to.filter(|r| s.store.message_chat(r).ok().flatten().as_deref() == Some(chat_id)),
                mentions: mentions.into_iter().filter(|m| members.contains(m)).take(MAX_MENTIONS).collect(),
                attachments,
                forwarded,
                author_device: Some(s.my_device()),
                ..Default::default()
            };
            s.store.put_message(&row)?;
            s.store.mark_read(chat_id, row.sent_at)?;
            self.flush_unqueued(s, chat_id)?;
            self.enrich(s, vec![row]).map(|mut v| v.remove(0))
        })?;
        self.emit(CoreEvent::Chats);
        self.wake();
        Ok(msg)
    }

    /// The Text message for one of your stored messages.
    pub(crate) fn text_of(row: &MessageRow) -> AppMessage {
        AppMessage::Text {
            id: row.id.clone(),
            body: row.body.clone(),
            sent_at: row.sent_at,
            reply_to: row.reply_to.clone(),
            mentions: row.mentions.clone(),
            attachments: row.attachments.clone(),
            forwarded: row.forwarded,
        }
    }

    /// Sends a copy of a message to another chat, files included.
    pub fn forward_message(&self, message_id: &str, to_chat: &str) -> Result<Message> {
        let row = self.with(|s| s.store.message(message_id)?.ok_or(Error::UnknownChat))?;
        if row.attachments.iter().any(|a| !self.has_blob(&a.id)) {
            return Err(Error::Protocol("Its files haven't finished downloading yet.".into()));
        }
        self.send_row(to_chat, &row.body, None, Vec::new(), row.attachments, true)
    }

    /// Changes the text of one of your messages, everywhere.
    pub fn edit_message(&self, message_id: &str, body: &str, mentions: Vec<String>) -> Result<Message> {
        let body: String = body.trim().chars().take(MAX_MESSAGE_CHARS).collect();
        let msg = self.with(|s| {
            let row = s.store.message(message_id)?.ok_or(Error::UnknownChat)?;
            if row.author_id != s.me() {
                return Err(Error::Protocol("You can only edit your own messages.".into()));
            }
            if body.is_empty() && row.attachments.is_empty() {
                return Err(Error::EmptyMessage);
            }
            let members = s.store.chat_members(&row.chat_id)?;
            let mentions: Vec<String> = mentions.into_iter().filter(|m| members.contains(m)).take(MAX_MENTIONS).collect();
            let at = now_ms();
            s.store.edit_message(message_id, &body, &mentions, at)?;
            let edit = AppMessage::Edit { id: message_id.to_owned(), body: body.clone(), edited_at: at, mentions };
            self.send_app(s, &row.chat_id, &edit, None)?;
            let row = s.store.message(message_id)?.ok_or(Error::UnknownChat)?;
            self.emit(CoreEvent::Messages { chat_id: row.chat_id.clone() });
            self.enrich(s, vec![row]).map(|mut v| v.remove(0))
        })?;
        self.emit(CoreEvent::Chats);
        self.wake();
        Ok(msg)
    }

    /// Adds or removes your reaction to a message.
    pub fn react(&self, message_id: &str, emoji: &str, on: bool) -> Result<()> {
        let emoji: String = emoji.trim().chars().take(MAX_EMOJI_CHARS).collect();
        if emoji.is_empty() {
            return Ok(());
        }
        self.with(|s| {
            let chat_id = s.store.message_chat(message_id)?.ok_or(Error::UnknownChat)?;
            s.store.set_reaction(message_id, &s.me(), &emoji, on, now_ms())?;
            let react = AppMessage::React { id: message_id.to_owned(), emoji: emoji.clone(), on };
            self.send_app(s, &chat_id, &react, None)?;
            self.emit(CoreEvent::Messages { chat_id });
            Ok(())
        })?;
        self.wake();
        Ok(())
    }

    /// Adds a link preview to one of your messages and sends it on.
    pub fn set_embed(&self, message_id: &str, embed: EmbedInfo) -> Result<()> {
        let embed = clean_embed(embed.into());
        if !valid_embed(&embed) {
            return Err(Error::Protocol("That preview can't be used.".into()));
        }
        self.with(|s| {
            let row = s.store.message(message_id)?.ok_or(Error::UnknownChat)?;
            if row.author_id != s.me() {
                return Err(Error::Protocol("Only the author adds a preview.".into()));
            }
            s.store.set_embed(message_id, &embed)?;
            self.send_app(s, &row.chat_id, &AppMessage::Embed { id: message_id.to_owned(), embed }, None)?;
            self.emit(CoreEvent::Messages { chat_id: row.chat_id });
            Ok(())
        })?;
        self.wake();
        Ok(())
    }

    // Receiving -------------------------------------------------------------------

    /// A new message's extras from the wire, checked.
    pub(crate) fn incoming_extras(
        s: &Session,
        chat_id: &str,
        reply_to: Option<String>,
        mentions: Vec<String>,
        attachments: Vec<Attachment>,
    ) -> Result<(Option<String>, Vec<String>, Vec<Attachment>)> {
        let members = s.store.chat_members(chat_id)?;
        let reply_to = reply_to.filter(|r| r.len() <= 64);
        let mentions = mentions.into_iter().filter(|m| members.contains(m)).take(MAX_MENTIONS).collect();
        let attachments = attachments
            .into_iter()
            .filter(valid_attachment)
            .take(MAX_FILES)
            .map(|mut a| {
                a.name = clean_file_name(&a.name);
                a.mime = clean_mime(&a.mime);
                a
            })
            .collect();
        Ok((reply_to, mentions, attachments))
    }

    pub(crate) fn apply_edit(
        s: &Session,
        chat_id: &str,
        author: &str,
        id: &str,
        body: &str,
        mentions: Vec<String>,
        edited_at: i64,
    ) -> Result<bool> {
        let Some(row) = s.store.message(id)? else { return Ok(false) };
        if row.chat_id != chat_id || row.author_id != author || row.edited_at.is_some_and(|t| t >= edited_at) {
            return Ok(false);
        }
        let members = s.store.chat_members(chat_id)?;
        let mentions: Vec<String> = mentions.into_iter().filter(|m| members.contains(m)).take(MAX_MENTIONS).collect();
        let body: String = body.chars().take(MAX_MESSAGE_CHARS).collect();
        s.store.edit_message(id, &body, &mentions, edited_at)?;
        Ok(true)
    }

    pub(crate) fn apply_react(&self, s: &Session, chat_id: &str, who: &str, id: &str, emoji: &str, on: bool) -> Result<bool> {
        if emoji.is_empty() || emoji.chars().count() > MAX_EMOJI_CHARS {
            return Ok(false);
        }
        if s.store.message_chat(id)?.as_deref() != Some(chat_id) {
            return Ok(false);
        }
        s.store.set_reaction(id, who, emoji, on, now_ms())?;
        Ok(true)
    }

    pub(crate) fn apply_embed(&self, s: &Session, chat_id: &str, author: &str, id: &str, embed: dm::Embed) -> Result<bool> {
        let embed = clean_embed(embed);
        if !valid_embed(&embed) {
            return Ok(false);
        }
        let Some(row) = s.store.message(id)? else { return Ok(false) };
        if row.chat_id != chat_id || row.author_id != author {
            return Ok(false);
        }
        s.store.set_embed(id, &embed)?;
        Ok(true)
    }

    // Showing -----------------------------------------------------------------------

    /// Fills in replies, files and reactions for the UI.
    pub(crate) fn enrich(&self, s: &Session, rows: Vec<MessageRow>) -> Result<Vec<Message>> {
        let me = s.me();
        let fetching = self.fetching.lock().unwrap_or_else(|p| p.into_inner()).clone();
        rows.into_iter()
            .map(|row| {
                let reply = match &row.reply_to {
                    Some(id) => Some(match s.store.message(id)? {
                        Some(r) => ReplyPreview {
                            id: id.clone(),
                            author_id: Some(r.author_id),
                            snippet: if r.body.trim().is_empty() {
                                r.attachments.first().map(|a| a.name.clone()).unwrap_or_default()
                            } else {
                                r.body.chars().take(140).collect()
                            },
                        },
                        None => ReplyPreview { id: id.clone(), author_id: None, snippet: String::new() },
                    }),
                    None => None,
                };
                let attachments = row
                    .attachments
                    .iter()
                    .map(|a| AttachmentInfo {
                        id: a.id.clone(),
                        name: a.name.clone(),
                        mime: a.mime.clone(),
                        size: a.size,
                        width: a.width,
                        height: a.height,
                        ready: self.has_blob(&a.id),
                        fetching: fetching.contains(&a.id),
                    })
                    .collect();
                let mut grouped: Vec<ReactionInfo> = Vec::new();
                for (who, emoji) in s.store.reactions(&row.id)? {
                    match grouped.iter_mut().find(|r| r.emoji == emoji) {
                        Some(r) => {
                            r.count += 1;
                            r.mine |= who == me;
                            r.people.push(who);
                        }
                        None => grouped.push(ReactionInfo { mine: who == me, count: 1, people: vec![who], emoji }),
                    }
                }
                let mut m = row.into_message(&me);
                m.reply_to = reply;
                m.attachments = attachments;
                m.reactions = grouped;
                Ok(m)
            })
            .collect()
    }

    /// A file's contents, decrypted, for showing or saving.
    pub fn attachment_bytes(&self, message_id: &str, attachment_id: &str) -> Result<(String, String, Vec<u8>)> {
        let a = self.with(|s| {
            let row = s.store.message(message_id)?.ok_or(Error::UnknownChat)?;
            row.attachments
                .into_iter()
                .find(|a| a.id == attachment_id)
                .ok_or_else(|| Error::Protocol("No such file.".into()))
        })?;
        let sealed = std::fs::read(self.blob_path(&a.id)).map_err(|_| Error::Protocol("That file hasn't downloaded yet.".into()))?;
        let key: [u8; 32] = B64
            .decode(&a.key)
            .ok()
            .and_then(|k| k.try_into().ok())
            .ok_or_else(|| Error::Protocol("That file's key is broken.".into()))?;
        let bytes = crypto::open(&key, &sealed, FILE_AAD)?;
        Ok((a.name, a.mime, bytes))
    }

    /// Writes a file you received to `path`.
    pub fn save_attachment(&self, message_id: &str, attachment_id: &str, path: &std::path::Path) -> Result<()> {
        let (_, _, bytes) = self.attachment_bytes(message_id, attachment_id)?;
        std::fs::write(path, bytes)?;
        Ok(())
    }

    /// Asks for a large file that doesn't download by itself.
    pub fn download_attachment(&self, attachment_id: &str) {
        self.wanted.lock().unwrap_or_else(|p| p.into_inner()).insert(attachment_id.to_owned());
        self.wake();
    }

    // Files over the network ------------------------------------------------------------

    /// Files to fetch now: pictures and videos up to 50 MB, anything up to
    /// your auto-download size, and anything you asked for.
    pub fn blob_wants(&self) -> Result<Vec<BlobWant>> {
        let wanted = self.wanted.lock().unwrap_or_else(|p| p.into_inner()).clone();
        self.with(|s| {
            let auto = u64::from(s.store.settings()?.auto_download_mb) * 1024 * 1024;
            let me = s.me();
            let mine: Vec<String> = s.store.my_devices()?.into_iter().map(|d| d.device).collect();
            let mut seen = HashSet::new();
            let mut out = Vec::new();
            for row in s.store.messages_with_files(500)? {
                for a in &row.attachments {
                    if self.has_blob(&a.id) || !seen.insert(a.id.clone()) {
                        continue;
                    }
                    let media = a.mime.starts_with("image/") || a.mime.starts_with("video/");
                    if !(wanted.contains(&a.id) || a.size <= auto || (media && a.size <= AUTO_MEDIA_BYTES)) {
                        continue;
                    }
                    let mut sources = Vec::new();
                    if let Some(d) = &row.author_device {
                        sources.push(d.clone());
                    }
                    if row.author_id == me {
                        sources.extend(mine.iter().cloned());
                    } else if let Some(c) = s.store.contact(&row.author_id)? {
                        sources.extend(c.devices);
                    }
                    sources.extend(mine.iter().cloned());
                    let mut uniq = HashSet::new();
                    sources.retain(|d| *d != s.my_device() && uniq.insert(d.clone()));
                    out.push(BlobWant { id: a.id.clone(), size: a.size, chat_id: row.chat_id.clone(), sources });
                }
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
        self.emit(CoreEvent::Messages { chat_id: chat_id.to_owned() });
    }

    /// Keeps a fetched file once its hash matches. False if it doesn't.
    pub(crate) fn finish_blob(&self, id: &str, sealed: &[u8], chat_id: &str) -> Result<bool> {
        if blake3::hash(sealed).to_hex().as_str() != id {
            return Ok(false);
        }
        std::fs::create_dir_all(self.files_dir())?;
        let path = self.blob_path(id);
        let tmp = path.with_extension("part");
        std::fs::write(&tmp, sealed)?;
        std::fs::rename(&tmp, &path)?;
        self.wanted.lock().unwrap_or_else(|p| p.into_inner()).remove(id);
        self.emit(CoreEvent::Messages { chat_id: chat_id.to_owned() });
        Ok(true)
    }

    /// Answers another device asking for part of a file: only friends and
    /// your own devices, only files in your messages.
    pub(crate) fn blob_chunk(&self, s: &Session, requester: &str, id: &str, offset: u64) -> Result<dm::Response> {
        let allowed = requester == s.me() || s.store.contact(requester)?.is_some();
        if !allowed || !is_hex_id(id) || !s.store.has_attachment(id)? {
            return Ok(dm::Response::Error { message: "No such file.".into(), retry: false });
        }
        let Ok(data) = std::fs::read(self.blob_path(id)) else {
            return Ok(dm::Response::Error { message: "Not here yet.".into(), retry: true });
        };
        let total = data.len() as u64;
        let start = offset.min(total) as usize;
        let end = (start + dm::BLOB_CHUNK).min(data.len());
        Ok(dm::Response::Blob { data: dm::encode_bytes(&data[start..end]), total })
    }

    // Friends ----------------------------------------------------------------------

    /// Removes someone from your friends list. Your chats with them stay.
    pub fn remove_friend(&self, identity: &str) -> Result<()> {
        self.with(|s| s.store.set_contact_hidden(identity, true))?;
        self.emit(CoreEvent::Chats);
        Ok(())
    }

    /// Friends you removed, so lists can leave them out.
    pub fn removed_friends(&self) -> Result<HashMap<String, ()>> {
        self.with(|s| Ok(s.store.hidden_contacts()?.into_iter().map(|i| (i, ())).collect()))
    }
}
