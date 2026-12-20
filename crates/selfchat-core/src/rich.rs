//! Everything a message can carry beyond its text: replies, @mentions,
//! reactions, edits, forwarding, files and link previews.
//!
//! Files are encrypted on the sender's device with a fresh key per file
//! and stored under `files/` as `nonce || ciphertext`, named by the BLAKE3
//! hash of that. The key travels inside the (MLS-encrypted) message;
//! recipients fetch the ciphertext from a device that has it
//! ([`dm::Request::Blob`]) and check the hash.

use std::collections::HashMap;

use base64::Engine as _;
use selfchat_proto::dm::{self, AppMessage, Attachment};

use crate::store::MessageRow;
use crate::{
    now_ms, AttachmentInfo, Core, CoreEvent, EmbedInfo, Error, Message, MessageInfo, MessageReceipt, MessageStatus, PinnedMessage,
    ReactionInfo, ReplyPreview, Result, SendOptions, Session, MAX_MESSAGE_CHARS,
};

const B64: base64::engine::GeneralPurpose = base64::engine::general_purpose::STANDARD;
const MAX_FILES: usize = 10;
const MAX_MENTIONS: usize = 50;
const MAX_EMOJI_CHARS: usize = 16;
/// Different reactions one message keeps, and one person may add to it.
const MAX_REACTIONS: usize = 50;
const MAX_REACTIONS_PER_PERSON: usize = 20;
/// Most pinned messages in one chat.
pub const MAX_PINS: usize = 50;

/// Characters that change how text around them shows without showing
/// themselves: direction overrides and isolates, zero-width characters,
/// the soft hyphen. `Invoice_<U+202E>fdp.exe` shows as `Invoice_exe.pdf`.
pub(crate) fn is_invisible(c: char) -> bool {
    matches!(
        c,
        '\u{00AD}'
            | '\u{034F}'
            | '\u{061C}'
            | '\u{115F}'
            | '\u{1160}'
            | '\u{17B4}'
            | '\u{17B5}'
            | '\u{180B}'..='\u{180F}'
            | '\u{200B}'..='\u{200F}'
            | '\u{202A}'..='\u{202E}'
            | '\u{2060}'..='\u{206F}'
            | '\u{3164}'
            | '\u{FE00}'..='\u{FE0F}'
            | '\u{FEFF}'
            | '\u{FFA0}'
            | '\u{FFF0}'..='\u{FFFB}'
    )
}

pub(crate) fn clean_file_name(name: &str) -> String {
    let n: String = name
        .chars()
        .filter(|c| !c.is_control() && !is_invisible(*c) && !matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|'))
        .take(120)
        .collect();
    let n = n.trim().trim_start_matches('.').to_owned();
    if n.is_empty() {
        "file".into()
    } else {
        n
    }
}

pub(crate) fn mime_for(name: &str) -> &'static str {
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
pub(crate) fn clean_mime(m: &str) -> String {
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

/// The type a received file is shown as. A picture, video or sound is shown
/// as one only if its name says so too, so `report.exe` sent as
/// `image/png` is a file, not a picture.
fn mime_matching_name(name: &str, claimed: &str) -> String {
    let kind = |m: &str| m.split('/').next().unwrap_or("").to_owned();
    let media = matches!(kind(claimed).as_str(), "image" | "video" | "audio");
    if media && kind(mime_for(name)) != kind(claimed) {
        mime_for(name).to_owned()
    } else {
        claimed.to_owned()
    }
}

fn valid_attachment(a: &Attachment) -> bool {
    crate::files::is_hex_id(&a.id)
        && a.size <= crate::files::MAX_FILE_BYTES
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
    // Sending -----------------------------------------------------------------

    /// Sends a message, with any reply, mentions and files.
    pub fn send_message_with(&self, chat_id: &str, body: &str, opts: SendOptions) -> Result<Message> {
        if opts.files.len() > MAX_FILES {
            return Err(Error::Protocol("You can send up to 10 files at once.".into()));
        }
        let attachments = opts.files.iter().map(|f| self.store_file(f, clean_file_name, clean_mime)).collect::<Result<Vec<_>>>()?;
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
            if s.store.chat_invite(chat_id)?.is_some() {
                return Err(Error::Protocol("Accept the invite to write in this group.".into()));
            }
            if s.store.chat_left_at(chat_id)?.is_some() {
                return Err(Error::LeftChat);
            }
            self.require_unblocked(s, chat_id)?;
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
            let others: Vec<String> = members.into_iter().filter(|m| *m != me).collect();
            s.store.add_receipts(&row.id, chat_id, &others)?;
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
            return Err(Error::Protocol("That message's files haven't finished downloading yet.".into()));
        }
        self.send_row(to_chat, &row.body, None, Vec::new(), row.attachments, true)
    }

    /// Who one of your messages has reached and who has read it, person by
    /// person.
    pub fn message_info(&self, message_id: &str) -> Result<MessageInfo> {
        self.with(|s| {
            let row = s.store.message(message_id)?.ok_or(Error::UnknownChat)?;
            if row.author_id != s.me() {
                return Err(Error::Protocol("You can only see this for your own messages.".into()));
            }
            let people = s
                .store
                .receipts(message_id)?
                .into_iter()
                .map(|r| MessageReceipt { identity: r.identity, stored_at: r.stored_at, delivered_at: r.delivered_at, read_at: r.read_at })
                .collect();
            // Messages from before devices were noted count as this one's.
            let sent_here = row.author_device.as_ref().is_none_or(|d| *d == s.my_device());
            Ok(MessageInfo { message_id: row.id, status: MessageStatus::parse(&row.status), people, sent_here })
        })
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

    /// Pins (`on`) or unpins a message for everyone in its chat. In a group
    /// with an owner, you need the right to edit the group.
    pub fn pin(&self, message_id: &str, on: bool) -> Result<()> {
        self.with(|s| {
            let chat_id = s.store.message_chat(message_id)?.ok_or(Error::UnknownChat)?;
            self.require(s, &chat_id, |r| r.edit_group, "Only people who may edit this group can pin messages.")?;
            if on && !s.store.is_pinned(message_id)? && s.store.pins(&chat_id)?.len() >= MAX_PINS {
                return Err(Error::Protocol(format!("A chat can have up to {MAX_PINS} pinned messages. Unpin one first.")));
            }
            s.store.set_pin(&chat_id, message_id, &s.me(), on, now_ms())?;
            self.send_app(s, &chat_id, &AppMessage::Pin { id: message_id.to_owned(), on }, None)?;
            self.emit(CoreEvent::Messages { chat_id });
            Ok(())
        })?;
        self.wake();
        Ok(())
    }

    /// A chat's pinned messages, newest pin first.
    pub fn pinned(&self, chat_id: &str) -> Result<Vec<PinnedMessage>> {
        self.with(|s| {
            let mut out = Vec::new();
            for (id, by, at) in s.store.pins(chat_id)? {
                let Some(row) = s.store.message(&id)? else { continue };
                if let Some(message) = self.enrich(s, vec![row])?.pop() {
                    out.push(PinnedMessage { message, pinned_by: by, pinned_at: at });
                }
            }
            Ok(out)
        })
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
                return Err(Error::Protocol("Only the person who sent a message can add its preview.".into()));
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
                a.mime = mime_matching_name(&a.name, &clean_mime(&a.mime));
                a.thumb = a.thumb.filter(|t| crate::files::valid_thumb(t));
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
        // A deleted message stays deleted: no edit brings its text back.
        if row.chat_id != chat_id || row.author_id != author || row.deleted || row.edited_at.is_some_and(|t| t >= edited_at) {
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
        let Some(row) = s.store.message(id)? else { return Ok(false) };
        if row.chat_id != chat_id || (on && row.deleted) {
            return Ok(false);
        }
        if on {
            let (all, theirs) = s.store.reaction_counts(id, who)?;
            if all >= MAX_REACTIONS || theirs >= MAX_REACTIONS_PER_PERSON {
                return Ok(false);
            }
        }
        s.store.set_reaction(id, who, emoji, on, now_ms())?;
        Ok(true)
    }

    pub(crate) fn apply_pin(&self, s: &Session, chat_id: &str, who: &str, id: &str, on: bool) -> Result<bool> {
        if s.store.message_chat(id)?.as_deref() != Some(chat_id) || !crate::groups::rights(s, chat_id, who)?.edit_group {
            return Ok(false);
        }
        if on && !s.store.is_pinned(id)? && s.store.pins(chat_id)?.len() >= MAX_PINS {
            return Ok(false);
        }
        s.store.set_pin(chat_id, id, who, on, now_ms())?;
        Ok(true)
    }

    pub(crate) fn apply_embed(&self, s: &Session, chat_id: &str, author: &str, id: &str, embed: dm::Embed) -> Result<bool> {
        let embed = clean_embed(embed);
        if !valid_embed(&embed) {
            return Ok(false);
        }
        let Some(row) = s.store.message(id)? else { return Ok(false) };
        if row.chat_id != chat_id || row.author_id != author || row.deleted {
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
                        progress: if self.has_blob(&a.id) {
                            1.0
                        } else {
                            (self.part_len(&a.id) as f64 / crate::files::sealed_size(a.size) as f64).min(1.0) as f32
                        },
                        thumb: a.thumb.clone(),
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
                m.media = Self::media_rule(s, &m.author_id)?;
                m.reply_to = reply;
                m.attachments = attachments;
                m.reactions = grouped;
                m.pinned = s.store.is_pinned(&m.id)?;
                Ok(m)
            })
            .collect()
    }

    // Files over the network ------------------------------------------------------------

    // Friends ----------------------------------------------------------------------

    /// Removes someone from your friends list. Your chats with them stay.
    pub fn remove_friend(&self, identity: &str) -> Result<()> {
        self.with(|s| {
            s.store.drop_vouch(identity)?;
            s.store.note_not_friends(identity, crate::now_ms())?;
            s.store.set_contact_hidden(identity, true)
        })?;
        self.emit(CoreEvent::Chats);
        Ok(())
    }

    /// Friends you removed, so lists can leave them out.
    pub fn removed_friends(&self) -> Result<HashMap<String, ()>> {
        self.with(|s| Ok(s.store.hidden_contacts()?.into_iter().map(|i| (i, ())).collect()))
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn received_files_cant_disguise_their_type() {
        // A direction override turns "fdp.exe" round on screen.
        assert_eq!(super::clean_file_name("Invoice_\u{202E}fdp.exe"), "Invoice_fdp.exe");
        assert_eq!(super::clean_file_name("a\u{200B}b\u{2066}c\u{FEFF}.txt"), "abc.txt");
        assert_eq!(super::clean_file_name("\u{202E}\u{200F}"), "file");
        // Pictures, videos and sounds must be named as one.
        assert_eq!(super::mime_matching_name("report.exe", "image/png"), "application/octet-stream");
        assert_eq!(super::mime_matching_name("clip.mp4", "image/png"), "video/mp4");
        assert_eq!(super::mime_matching_name("Photo.JPG", "image/jpeg"), "image/jpeg");
        assert_eq!(super::mime_matching_name("notes.docx", "application/msword"), "application/msword");
    }
}
