//! The local database: SQLite encrypted with SQLCipher, one file per device.
//! The key is random per device and lives in the OS key store, never on disk.

use std::path::Path;

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

use crate::error::Result;
use crate::types::{ChatKind, Message, MessageStatus, Profile, SearchFilter, SearchHas, Settings};

const SCHEMA_VERSION: i64 = 44;

/// A community you're in, as kept on this device.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StoredCommunity {
    pub id: String,
    /// The community server's key.
    pub server: String,
    pub name: String,
    pub relay: Option<String>,
    /// The last event seen from its server, for catching up.
    pub last_event: i64,
}

/// A channel message that hasn't reached its community server yet.
#[derive(Debug, Clone, PartialEq)]
pub struct WaitingMessage {
    pub nonce: String,
    pub community: String,
    pub channel: String,
    pub body: String,
    pub reply_to: Option<String>,
    pub files: Vec<crate::OutgoingFile>,
    pub mentions: Vec<String>,
    pub sent_at: i64,
    /// Why the server refused it; none while it waits.
    pub error: Option<String>,
}

/// Where a device was last reached: (device, relay, direct addresses).
pub type KnownAddr = (String, Option<String>, Vec<String>);

const MIGRATION_1: &str = r#"
CREATE TABLE profile (
    id              INTEGER PRIMARY KEY CHECK (id = 1),
    identity_id     TEXT NOT NULL,
    name            TEXT NOT NULL,
    color           TEXT NOT NULL,
    recovery_saved  INTEGER NOT NULL DEFAULT 0,
    created_at      INTEGER NOT NULL
);
CREATE TABLE settings (
    id    INTEGER PRIMARY KEY CHECK (id = 1),
    json  TEXT NOT NULL
);
CREATE TABLE contacts (
    identity_id  TEXT PRIMARY KEY,
    name         TEXT NOT NULL,
    color        TEXT NOT NULL,
    devices      TEXT NOT NULL DEFAULT '[]',
    added_at     INTEGER NOT NULL
);
CREATE TABLE chats (
    id          TEXT PRIMARY KEY,
    kind        TEXT NOT NULL,
    title       TEXT,
    created_at  INTEGER NOT NULL,
    read_up_to  INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE chat_members (
    chat_id      TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    identity_id  TEXT NOT NULL,
    PRIMARY KEY (chat_id, identity_id)
);
CREATE TABLE messages (
    id         TEXT PRIMARY KEY,
    chat_id    TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    author_id  TEXT NOT NULL,
    body       TEXT NOT NULL,
    sent_at    INTEGER NOT NULL,
    status     TEXT NOT NULL
);
CREATE INDEX messages_by_chat ON messages (chat_id, sent_at);
"#;

/// Networking: MLS state, groups, the outbox and messages that arrived
/// before the commit they depend on.
const MIGRATION_2: &str = r#"
ALTER TABLE messages ADD COLUMN queued INTEGER NOT NULL DEFAULT 0;
ALTER TABLE chats ADD COLUMN left_at INTEGER;
ALTER TABLE chats ADD COLUMN read_sent_up_to INTEGER NOT NULL DEFAULT 0;
ALTER TABLE chats ADD COLUMN creator TEXT;
UPDATE messages SET queued = 1 WHERE status != 'waiting';
CREATE TABLE mls_state (
    id    INTEGER PRIMARY KEY CHECK (id = 1),
    blob  BLOB NOT NULL
);
CREATE TABLE groups (
    group_id    TEXT PRIMARY KEY,
    chat_id     TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    creator     TEXT NOT NULL,
    active      INTEGER NOT NULL,
    created_at  INTEGER NOT NULL
);
CREATE INDEX groups_by_chat ON groups (chat_id);
-- People this device should add to a chat's group once their devices answer.
CREATE TABLE pending_adds (
    chat_id   TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    identity  TEXT NOT NULL,
    PRIMARY KEY (chat_id, identity)
);
-- Requests waiting to reach a device, sent strictly in order per device.
CREATE TABLE outbox (
    seq         INTEGER PRIMARY KEY AUTOINCREMENT,
    device      TEXT NOT NULL,
    request     TEXT NOT NULL,
    message_id  TEXT,
    created_at  INTEGER NOT NULL,
    attempts    INTEGER NOT NULL DEFAULT 0,
    next_try    INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX outbox_by_device ON outbox (device, seq);
-- MLS messages for an epoch this device hasn't reached yet.
CREATE TABLE inbox_pending (
    seq          INTEGER PRIMARY KEY AUTOINCREMENT,
    group_id     TEXT NOT NULL,
    message      BLOB NOT NULL,
    received_at  INTEGER NOT NULL
);
"#;

/// Mailbox servers: this identity's own, and where friends' mail can go.
const MIGRATION_3: &str = r#"
CREATE TABLE nodes (
    id         TEXT PRIMARY KEY,
    relay      TEXT,
    added_at   INTEGER NOT NULL,
    last_seen  INTEGER
);
ALTER TABLE contacts ADD COLUMN nodes TEXT NOT NULL DEFAULT '[]';
"#;

/// Your other devices on this account.
const MIGRATION_4: &str = r#"
CREATE TABLE my_devices (
    device     TEXT PRIMARY KEY,
    name       TEXT NOT NULL,
    added_at   INTEGER NOT NULL,
    last_seen  INTEGER
);
ALTER TABLE chats ADD COLUMN awaiting_welcome INTEGER;
"#;

/// Profile pictures.
const MIGRATION_5: &str = r#"
ALTER TABLE profile ADD COLUMN avatar TEXT;
ALTER TABLE contacts ADD COLUMN avatar TEXT;
"#;

/// Replies, mentions, files, link previews, edits, forwarding and
/// reactions; friends you've removed.
const MIGRATION_6: &str = r#"
ALTER TABLE messages ADD COLUMN reply_to TEXT;
ALTER TABLE messages ADD COLUMN mentions TEXT;
ALTER TABLE messages ADD COLUMN attachments TEXT;
ALTER TABLE messages ADD COLUMN embed TEXT;
ALTER TABLE messages ADD COLUMN forwarded INTEGER NOT NULL DEFAULT 0;
ALTER TABLE messages ADD COLUMN edited_at INTEGER;
ALTER TABLE messages ADD COLUMN author_device TEXT;
CREATE TABLE reactions (
    message_id  TEXT NOT NULL,
    identity    TEXT NOT NULL,
    emoji       TEXT NOT NULL,
    at          INTEGER NOT NULL,
    PRIMARY KEY (message_id, identity, emoji)
);
ALTER TABLE contacts ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0;
"#;

/// What members of a group may do (the owner is `chats.creator`).
const MIGRATION_7: &str = r#"
ALTER TABLE chats ADD COLUMN grants TEXT;
"#;

/// Which of your files each of your nodes has; files you cleared.
const MIGRATION_8: &str = r#"
CREATE TABLE blob_uploads (
    blob_id  TEXT NOT NULL,
    node_id  TEXT NOT NULL,
    PRIMARY KEY (blob_id, node_id)
);
CREATE TABLE cleared_blobs (blob_id TEXT PRIMARY KEY);
CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
"#;

/// Pinned messages.
const MIGRATION_9: &str = r#"
CREATE TABLE pins (
    message_id  TEXT PRIMARY KEY,
    chat_id     TEXT NOT NULL,
    pinned_by   TEXT NOT NULL,
    at          INTEGER NOT NULL
);
CREATE INDEX pins_by_chat ON pins (chat_id, at);
"#;

/// People you blocked; whether anyone has received each of your messages.
const MIGRATION_10: &str = r#"
CREATE TABLE blocked (identity TEXT PRIMARY KEY, at INTEGER NOT NULL);
ALTER TABLE messages ADD COLUMN reached INTEGER NOT NULL DEFAULT 0;
UPDATE messages SET reached = 1 WHERE status != 'waiting';
"#;

/// Friend requests you declined.
const MIGRATION_11: &str = r#"
CREATE TABLE declined (identity TEXT PRIMARY KEY, at INTEGER NOT NULL);
"#;

/// Chats you closed (hidden until something new arrives), and history you
/// cleared for yourself: messages sent up to `cleared_up_to` are gone and
/// stay gone if a copy arrives late.
const MIGRATION_12: &str = r#"
ALTER TABLE chats ADD COLUMN closed_at INTEGER;
ALTER TABLE chats ADD COLUMN cleared_up_to INTEGER NOT NULL DEFAULT 0;
"#;

/// Muted chats: no notification or chime until then, except @mentions.
const MIGRATION_13: &str = r#"
ALTER TABLE chats ADD COLUMN muted_until INTEGER;
"#;

/// Deleted messages: deleted for everyone keeps a row that says so;
/// deleted for you leaves only its id, so a late copy stays gone.
const MIGRATION_14: &str = r#"
ALTER TABLE messages ADD COLUMN deleted INTEGER NOT NULL DEFAULT 0;
CREATE TABLE deleted_for_me (message_id TEXT PRIMARY KEY);
"#;

/// Search: a full-text index of every message's text and file names, kept
/// up to date by triggers. It lives in the same encrypted database, so
/// nothing about it leaves the device.
const MIGRATION_15: &str = r#"
CREATE VIRTUAL TABLE messages_fts USING fts5(body, names, tokenize = 'unicode61 remove_diacritics 2');
INSERT INTO messages_fts (rowid, body, names)
    SELECT rowid, body, (SELECT group_concat(json_extract(value, '$.name'), ' ') FROM json_each(COALESCE(attachments, '[]')))
    FROM messages WHERE deleted = 0;
CREATE TRIGGER messages_fts_insert AFTER INSERT ON messages WHEN new.deleted = 0 BEGIN
    INSERT INTO messages_fts (rowid, body, names) VALUES (new.rowid, new.body,
        (SELECT group_concat(json_extract(value, '$.name'), ' ') FROM json_each(COALESCE(new.attachments, '[]'))));
END;
CREATE TRIGGER messages_fts_update AFTER UPDATE OF body, attachments, deleted ON messages BEGIN
    DELETE FROM messages_fts WHERE rowid = old.rowid;
    INSERT INTO messages_fts (rowid, body, names)
        SELECT new.rowid, new.body,
            (SELECT group_concat(json_extract(value, '$.name'), ' ') FROM json_each(COALESCE(new.attachments, '[]')))
        WHERE new.deleted = 0;
END;
CREATE TRIGGER messages_fts_delete AFTER DELETE ON messages BEGIN
    DELETE FROM messages_fts WHERE rowid = old.rowid;
END;
"#;

/// Mailboxes: friends' mailboxes from their records, offers to hold mail
/// (yours to friends and theirs to you), and owner commands waiting to go
/// to your mailboxes.
const MIGRATION_16: &str = r#"
ALTER TABLE contacts ADD COLUMN mailboxes TEXT;
CREATE TABLE mailbox_offers (
    id        TEXT PRIMARY KEY,
    outgoing  INTEGER NOT NULL,
    identity  TEXT NOT NULL,
    mailbox   TEXT NOT NULL,
    relay     TEXT,
    state     TEXT NOT NULL,
    inbox     TEXT,
    at        INTEGER NOT NULL
);
CREATE TABLE node_commands (
    seq      INTEGER PRIMARY KEY AUTOINCREMENT,
    node     TEXT NOT NULL,
    command  TEXT NOT NULL
);
"#;

/// Your mailboxes' names (set on the mailbox, so all your devices see the
/// same one) and what each can do, as last read from it.
const MIGRATION_17: &str = r#"
ALTER TABLE nodes ADD COLUMN name TEXT;
ALTER TABLE nodes ADD COLUMN features TEXT;
"#;

/// Mailboxes follow you to all your devices: which device added each one,
/// whose built-in mailbox it is, and mailboxes you removed (so an old note
/// can't bring one back).
const MIGRATION_18: &str = r#"
ALTER TABLE nodes ADD COLUMN added_by TEXT;
ALTER TABLE nodes ADD COLUMN builtin_device TEXT;
CREATE TABLE nodes_removed (
    id  TEXT PRIMARY KEY,
    at  INTEGER NOT NULL
);
"#;

/// "About me" and a custom status: yours, and each friend's.
const MIGRATION_19: &str = r#"
ALTER TABLE profile ADD COLUMN about TEXT;
ALTER TABLE profile ADD COLUMN status TEXT;
ALTER TABLE contacts ADD COLUMN about TEXT;
ALTER TABLE contacts ADD COLUMN status TEXT;
"#;

/// Group invites from people who aren't your friends: who invited you,
/// until you accept, and when you declined one (the group then stays away).
const MIGRATION_20: &str = r#"
ALTER TABLE chats ADD COLUMN invited_by TEXT;
ALTER TABLE chats ADD COLUMN invite_declined_at INTEGER;
"#;

/// People you ignored: their messages fold away and don't notify.
const MIGRATION_21: &str = r#"
CREATE TABLE ignored (identity TEXT PRIMARY KEY, at INTEGER NOT NULL);
"#;

/// A chat's own notification sound. Only 0.5.0 used it; the column stays
/// so databases from then still open.
const MIGRATION_22: &str = r#"
ALTER TABLE chats ADD COLUMN sound TEXT;
"#;

/// Profile banners, yours and friends', by identity.
const MIGRATION_23: &str = r#"
CREATE TABLE banners (identity TEXT PRIMARY KEY, banner TEXT NOT NULL);
"#;

/// Friend recovery: the shares of friends' recovery words you keep for them
/// (the newest from each), and what the database calls each person who
/// replaced their recovery words, so nothing more comes from their old key.
const MIGRATION_24: &str = r#"
CREATE TABLE recovery_held (account TEXT PRIMARY KEY, share TEXT NOT NULL, at INTEGER NOT NULL);
CREATE TABLE retired_keys (identity TEXT PRIMARY KEY, moved_to TEXT NOT NULL, at INTEGER NOT NULL);
"#;

/// Calls: a call that ended shows in its chat as a message with a record
/// of how it went (JSON [`crate::CallRecord`]).
const MIGRATION_25: &str = r#"
ALTER TABLE messages ADD COLUMN call TEXT;
"#;

/// Where each device was last reached (its relay and direct addresses), so
/// the app can connect again straight after starting instead of waiting for
/// a lookup. Only ever written from connections that worked.
const MIGRATION_26: &str = r#"
CREATE TABLE device_addrs (
    device  TEXT PRIMARY KEY,
    relay   TEXT,
    ips     TEXT NOT NULL DEFAULT '[]',
    at      INTEGER NOT NULL
);
"#;

/// Devices you removed from your account, so one that gets in touch again
/// isn't added back. Only linking it again brings it back.
const MIGRATION_27: &str = r#"
CREATE TABLE devices_removed (device TEXT PRIMARY KEY, at INTEGER NOT NULL);
"#;

/// Who sent each message held for a group you don't have yet, so one
/// sender can only hold so much.
const MIGRATION_28: &str = r#"
ALTER TABLE inbox_pending ADD COLUMN sender TEXT;
"#;

/// Deletes for everyone that arrived before their message, applied when
/// it does.
const MIGRATION_29: &str = r#"
CREATE TABLE early_deletes (
    message_id  TEXT PRIMARY KEY,
    chat_id     TEXT NOT NULL,
    by          TEXT NOT NULL,
    at          INTEGER NOT NULL
);
"#;

/// Notes from your own devices already read (a hash of each sealed note),
/// so one copied and sent again later is ignored.
const MIGRATION_30: &str = r#"
CREATE TABLE seen_notes (hash TEXT PRIMARY KEY, at INTEGER NOT NULL);
"#;

/// Friends of friends: vouches your friends gave you (to show who you both
/// know when you send a request), and who vouched for people who sent you
/// one.
const MIGRATION_31: &str = r#"
CREATE TABLE vouches (by TEXT PRIMARY KEY, at INTEGER NOT NULL, sig TEXT NOT NULL);
CREATE TABLE in_common (identity TEXT NOT NULL, friend TEXT NOT NULL, PRIMARY KEY (identity, friend));
"#;

/// Favourite GIFs, kept whole so they can be sent again later.
const MIGRATION_32: &str = r#"
CREATE TABLE gif_favorites (
    id         TEXT PRIMARY KEY,
    title      TEXT NOT NULL,
    width      INTEGER NOT NULL,
    height     INTEGER NOT NULL,
    data       BLOB NOT NULL,
    added_at   INTEGER NOT NULL
);
"#;

/// Name colours, yours and friends', by identity.
const MIGRATION_33: &str = r#"
CREATE TABLE name_colors (identity TEXT PRIMARY KEY, color TEXT NOT NULL);
"#;

/// Favourite GIFs reach your other devices: each one's copy sealed for
/// them (`blob`, a file id, and its size). One heard of from another device
/// has no `data` until its copy arrives.
const MIGRATION_34: &str = r#"
ALTER TABLE gif_favorites ADD COLUMN blob TEXT;
ALTER TABLE gif_favorites ADD COLUMN blob_size INTEGER;
"#;

/// Who each of your messages has reached and who has read it, person by
/// person: one row per person it was sent to, from when it was sent.
/// `stored_at` is when it reached their mailbox server, `delivered_at` one
/// of their devices, `read_at` their read receipt. Messages sent before
/// this step have no rows.
const MIGRATION_35: &str = r#"
CREATE TABLE message_receipts (
    message_id    TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    chat_id       TEXT NOT NULL,
    identity      TEXT NOT NULL,
    stored_at     INTEGER,
    delivered_at  INTEGER,
    read_at       INTEGER,
    PRIMARY KEY (message_id, identity)
);
CREATE INDEX message_receipts_unread ON message_receipts (chat_id, identity) WHERE read_at IS NULL;
"#;

/// When a second, different change of recovery words was seen for a key
/// that had already moved: someone with the old words may be pretending.
const MIGRATION_36: &str = r#"
ALTER TABLE retired_keys ADD COLUMN other_change_at INTEGER;
"#;

/// Who deleted a group you were in, so it says so instead of vanishing.
const MIGRATION_37: &str = r#"
ALTER TABLE chats ADD COLUMN deleted_by TEXT;
"#;

/// The communities you're in, on community servers: which server each is
/// on, its name (to show while the server is offline), a relay it was
/// reachable through, the community's own secret key if you made it, and
/// the last event you saw (for catching up).
const MIGRATION_38: &str = r#"
CREATE TABLE communities (
    id          TEXT PRIMARY KEY,
    server      TEXT NOT NULL,
    name        TEXT NOT NULL DEFAULT '',
    relay       TEXT,
    secret      BLOB,
    last_event  INTEGER NOT NULL DEFAULT 0,
    joined_at   INTEGER NOT NULL
);
"#;

/// Who is in each community you're in, as last read from its server, so
/// your privacy settings can tell someone from a shared community without
/// asking the server first.
const MIGRATION_39: &str = r#"
CREATE TABLE community_members (
    community_id TEXT NOT NULL,
    identity_id  TEXT NOT NULL,
    PRIMARY KEY (community_id, identity_id)
);
CREATE INDEX community_members_identity ON community_members (identity_id);
"#;

/// Receipts this device noted and hasn't told your other devices about yet
/// (`share`), so Message info shows the same times on all of them.
const MIGRATION_40: &str = r#"
ALTER TABLE message_receipts ADD COLUMN share INTEGER NOT NULL DEFAULT 0;
CREATE INDEX message_receipts_share ON message_receipts (share) WHERE share = 1;
"#;

/// Wallpapers: one per chat, and one for the home screen ("home"). A row
/// with no background was taken away, kept so an older change from another
/// of your devices doesn't bring it back.
const MIGRATION_41: &str = "
CREATE TABLE wallpapers (
    place       TEXT PRIMARY KEY,
    background  TEXT,
    dim         INTEGER NOT NULL DEFAULT 0,
    blur        INTEGER NOT NULL DEFAULT 0,
    changed_at  INTEGER NOT NULL
);
";

/// Channel messages that haven't reached their community server yet, in the
/// order you wrote them. `error` is why the server refused one; without it,
/// the message goes when the server answers again. `nonce` is the app's own
/// id for it, so sending twice never posts twice.
/// Also notes when people who aren't your friends now stopped being so (see
/// [`Store::note_not_friends`]).
const MIGRATION_42: &str = "
CREATE TABLE community_outbox (
    nonce        TEXT PRIMARY KEY,
    community_id TEXT NOT NULL,
    channel      TEXT NOT NULL,
    body         TEXT NOT NULL,
    reply_to     TEXT,
    files        TEXT NOT NULL DEFAULT '[]',
    mentions     TEXT NOT NULL DEFAULT '[]',
    sent_at      INTEGER NOT NULL,
    error        TEXT
);
INSERT OR IGNORE INTO meta (key, value)
    SELECT 'not_friends_since:' || identity_id, CAST(strftime('%s', 'now') AS INTEGER) * 1000 FROM contacts WHERE hidden = 1;
";

/// How each of your devices signed in (`signed_in`), whether it's still
/// waiting for you to say it was you (`is_new`), and whether this device has
/// heard from it (`met`: 0 for one only named by your record). Also devices
/// people took off their accounts, yours included: a certificate made up to
/// `at` is refused.
const MIGRATION_43: &str = "
ALTER TABLE my_devices ADD COLUMN signed_in TEXT;
ALTER TABLE my_devices ADD COLUMN is_new INTEGER NOT NULL DEFAULT 0;
ALTER TABLE my_devices ADD COLUMN met INTEGER NOT NULL DEFAULT 1;
CREATE TABLE device_removals (
    identity TEXT NOT NULL,
    device   TEXT NOT NULL,
    at       INTEGER NOT NULL,
    PRIMARY KEY (identity, device)
);
";

/// What each of your devices runs on (`platform`: "android", "windows",
/// "macos", "linux", "ios") and which version of selfchat, as it said.
const MIGRATION_44: &str = "
ALTER TABLE my_devices ADD COLUMN platform TEXT;
ALTER TABLE my_devices ADD COLUMN version TEXT;
";

/// Every step, in order: `MIGRATIONS[n - 1]` takes the database to version n.
const MIGRATIONS: [&str; SCHEMA_VERSION as usize] = [MIGRATION_1, MIGRATION_2, MIGRATION_3, MIGRATION_4, MIGRATION_5, MIGRATION_6, MIGRATION_7, MIGRATION_8, MIGRATION_9, MIGRATION_10, MIGRATION_11, MIGRATION_12, MIGRATION_13, MIGRATION_14, MIGRATION_15, MIGRATION_16, MIGRATION_17, MIGRATION_18, MIGRATION_19, MIGRATION_20, MIGRATION_21, MIGRATION_22, MIGRATION_23, MIGRATION_24, MIGRATION_25, MIGRATION_26, MIGRATION_27, MIGRATION_28, MIGRATION_29, MIGRATION_30, MIGRATION_31, MIGRATION_32, MIGRATION_33, MIGRATION_34, MIGRATION_35, MIGRATION_36, MIGRATION_37, MIGRATION_38, MIGRATION_39, MIGRATION_40, MIGRATION_41, MIGRATION_42, MIGRATION_43, MIGRATION_44];

/// Whether a step failed because something an earlier step makes isn't
/// there.
fn missing_earlier_step(e: &rusqlite::Error) -> bool {
    let msg = match e {
        rusqlite::Error::SqliteFailure(_, Some(msg)) | rusqlite::Error::SqlInputError { msg, .. } => msg,
        _ => return false,
    };
    msg.starts_with("no such table") || msg.starts_with("no such column")
}

/// Whether a step failed because what it adds is already there.
fn already_applied(e: &rusqlite::Error) -> bool {
    let msg = match e {
        rusqlite::Error::SqliteFailure(_, Some(msg)) | rusqlite::Error::SqlInputError { msg, .. } => msg,
        _ => return false,
    };
    msg.contains("already exists") || msg.starts_with("duplicate column name")
}

struct SchemaObject {
    kind: String,
    name: String,
    sql: String,
}

/// The database's tables, indexes and triggers, in the order they were made.
fn schema_objects(conn: &Connection) -> rusqlite::Result<Vec<SchemaObject>> {
    let mut st = conn.prepare(
        "SELECT type, name, sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY rowid",
    )?;
    let rows = st.query_map([], |r| Ok(SchemaObject { kind: r.get(0)?, name: r.get(1)?, sql: r.get(2)? }))?;
    rows.collect()
}

struct Column {
    name: String,
    kind: String,
    not_null: bool,
    default: Option<String>,
}

fn receipt_copy_from_row(r: &rusqlite::Row) -> rusqlite::Result<ReceiptCopy> {
    Ok(ReceiptCopy { message: r.get(0)?, identity: r.get(1)?, stored_at: r.get(2)?, delivered_at: r.get(3)?, read_at: r.get(4)? })
}

fn table_columns(conn: &Connection, table: &str) -> rusqlite::Result<Vec<Column>> {
    let mut st = conn.prepare("SELECT name, type, \"notnull\", dflt_value FROM pragma_table_info(?1)")?;
    let rows = st.query_map([table], |r| {
        Ok(Column { name: r.get(0)?, kind: r.get(1)?, not_null: r.get(2)?, default: r.get(3)? })
    })?;
    rows.collect()
}

/// Most early deletes kept; the oldest go first.
const MAX_EARLY_DELETES: i64 = 1_000;

/// Messages held for groups you don't have yet: at most this many, and
/// bytes, from one sender, and in all.
const HELD_PER_SENDER: i64 = 200;
const HELD_BYTES_PER_SENDER: i64 = 8 * 1024 * 1024;
const HELD_IN_ALL: i64 = 2_000;
/// One group's share, so one busy or hostile group can't hold back the rest.
const HELD_PER_GROUP: i64 = 500;
const HELD_BYTES_IN_ALL: i64 = 32 * 1024 * 1024;

/// Columns for [`message_from_row`], in order.
const MSG_COLS: &str = "id, chat_id, author_id, body, sent_at, status, reply_to, mentions, attachments, embed, \
                        forwarded, edited_at, author_device, deleted, call";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MyDeviceRow {
    pub device: String,
    pub name: String,
    pub added_at: i64,
    pub last_seen: Option<i64>,
    /// How it signed in, once it said.
    pub signed_in: Option<crate::SignInWay>,
    /// It signed in without you adding it, and you haven't said it was you.
    pub is_new: bool,
    /// What it runs on ("android", "windows", ...), once it said.
    pub platform: Option<String>,
    /// Which version of selfchat it has, once it said.
    pub version: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NodeRow {
    pub id: String,
    pub relay: Option<String>,
    pub added_at: i64,
    pub last_seen: Option<i64>,
    /// The name the mailbox last told us.
    pub name: Option<String>,
    /// What the mailbox can do (`Info.features`), once known.
    pub features: Vec<String>,
    /// The device of yours that added it, if known.
    pub added_by: Option<String>,
    /// For a built-in mailbox: the device of yours it runs on.
    pub builtin_device: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GroupRow {
    pub group_id: String,
    pub chat_id: String,
    pub creator: String,
    pub active: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OutboxRow {
    pub seq: i64,
    pub device: String,
    pub request: String,
    pub message_id: Option<String>,
    pub attempts: i64,
    pub next_try: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ContactRow {
    pub identity_id: String,
    pub name: String,
    pub color: String,
    pub devices: Vec<String>,
    pub added_at: i64,
    #[serde(default)]
    pub avatar: Option<String>,
    /// Their "About me".
    #[serde(default)]
    pub about: Option<String>,
    /// Their custom status.
    #[serde(default)]
    pub status: Option<crate::CustomStatus>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ChatRow {
    pub id: String,
    pub kind: String,
    pub title: Option<String>,
    pub created_at: i64,
    pub read_up_to: i64,
    pub members: Vec<String>,
}

/// An offer to hold mail: yours to a friend (`outgoing`) or theirs to you.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct OfferRow {
    pub id: String,
    pub outgoing: bool,
    pub identity: String,
    pub mailbox: String,
    pub relay: Option<String>,
    /// "pending", "accepted", "declined" or "stopped".
    pub state: String,
    /// Theirs, once they accepted yours.
    pub inbox: Option<String>,
    pub at: i64,
}

/// What a backup keeps about each chat beyond [`ChatRow`].
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct ChatExtras {
    pub id: String,
    /// Groups: the owner.
    pub creator: Option<String>,
    /// Groups: what others may do, as stored (JSON).
    pub grants: Option<String>,
    pub left_at: Option<i64>,
    pub closed_at: Option<i64>,
    pub muted_until: Option<i64>,
    pub cleared_up_to: i64,
    pub read_sent_up_to: i64,
    /// A group invite you haven't answered: who invited you.
    pub invited_by: Option<String>,
    /// You declined this group's invite.
    pub invite_declined_at: Option<i64>,
}

/// Where you stand with someone: friend or not, blocked, request declined.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct PersonState {
    pub identity: String,
    /// Off your friends list.
    pub hidden: bool,
    pub blocked_at: Option<i64>,
    pub declined_at: Option<i64>,
    pub ignored_at: Option<i64>,
}

/// Where one of your messages is for one person.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReceiptRow {
    pub identity: String,
    pub stored_at: Option<i64>,
    pub delivered_at: Option<i64>,
    pub read_at: Option<i64>,
}

/// A receipt with the message it's for, as your own devices tell each other
/// about it and as backups keep it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReceiptCopy {
    pub message: String,
    pub identity: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stored_at: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub delivered_at: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub read_at: Option<i64>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct MessageRow {
    pub id: String,
    pub chat_id: String,
    pub author_id: String,
    pub body: String,
    pub sent_at: i64,
    pub status: String,
    #[serde(default)]
    pub reply_to: Option<String>,
    #[serde(default)]
    pub mentions: Vec<String>,
    #[serde(default)]
    pub attachments: Vec<selfchat_proto::dm::Attachment>,
    #[serde(default)]
    pub embed: Option<selfchat_proto::dm::Embed>,
    #[serde(default)]
    pub forwarded: bool,
    #[serde(default)]
    pub edited_at: Option<i64>,
    /// The device that sent it, for fetching its files.
    #[serde(default)]
    pub author_device: Option<String>,
    /// Deleted for everyone: only "This message was deleted" is left.
    #[serde(default)]
    pub deleted: bool,
    /// A call that ended, shown in the chat instead of text.
    #[serde(default)]
    pub call: Option<crate::CallRecord>,
}

impl MessageRow {
    pub fn into_message(self, me: &str) -> Message {
        Message {
            mine: self.author_id == me,
            id: self.id,
            chat_id: self.chat_id,
            author_id: self.author_id,
            body: self.body,
            sent_at: self.sent_at,
            status: MessageStatus::parse(&self.status),
            reply_to: None,
            mentions: self.mentions,
            attachments: Vec::new(),
            embed: self.embed.map(Into::into),
            forwarded: self.forwarded,
            edited_at: self.edited_at,
            reactions: Vec::new(),
            pinned: false,
            deleted: self.deleted,
            call: self.call,
            media: crate::MediaRule::Show,
        }
    }
}

/// A wallpaper as it's kept: `None` once it's been taken away.
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WallpaperRow {
    pub place: String,
    pub wallpaper: Option<crate::Wallpaper>,
    pub changed_at: i64,
}

pub struct Store {
    conn: Connection,
}

impl Store {
    pub fn open(path: &Path, key: &[u8; 32]) -> Result<Self> {
        let conn = Connection::open(path)?;
        Self::init(conn, key)
    }

    #[cfg(test)]
    pub fn open_in_memory(key: &[u8; 32]) -> Result<Self> {
        Self::init(Connection::open_in_memory()?, key)
    }

    fn init(conn: Connection, key: &[u8; 32]) -> Result<Self> {
        // Raw key form: SQLCipher skips its own KDF because ours is random.
        // Cleared from memory once used, like the key itself.
        let hex_key = zeroize::Zeroizing::new(hex::encode(key));
        let pragma = zeroize::Zeroizing::new(format!("PRAGMA key = \"x'{}'\";", hex_key.as_str()));
        conn.execute_batch(&pragma)?;
        // Fails here, not later, if the key is wrong.
        conn.query_row("SELECT count(*) FROM sqlite_master", [], |_| Ok(()))?;
        conn.execute_batch("PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;")?;
        let store = Self { conn };
        store.migrate()?;
        Ok(store)
    }

    /// Brings the database up to [`SCHEMA_VERSION`], one step at a time.
    /// Each step runs in its own transaction and records its version as it
    /// finishes, so a step cut short is redone whole next time.
    fn migrate(&self) -> Result<()> {
        let version: i64 = self.conn.query_row("PRAGMA user_version", [], |r| r.get(0))?;
        for (i, sql) in MIGRATIONS.iter().enumerate().skip(version.max(0) as usize) {
            let step = i as i64 + 1;
            match self.take_step(sql, step) {
                // A build from another branch may have marked this database
                // past a step it never took (its own step with the same
                // number did something else), so this step can't find what
                // that one makes. Add what the steps before this one make,
                // then try once more.
                Err(e) if missing_earlier_step(&e) => {
                    self.repair_to(&MIGRATIONS[..i])?;
                    self.take_step(sql, step)?;
                }
                other => other?,
            }
        }
        // A database from a newer build keeps its version: lowering it
        // would make that build redo steps it already took.
        self.repair()
    }

    /// Adds any table, index, trigger or column this build expects but the
    /// database doesn't have. Version numbers alone can't be trusted: a
    /// build from another branch may have taken a step with the same number
    /// that did something else. So this compares the database with a fresh
    /// one built from [`MIGRATIONS`], and only ever adds; nothing is removed
    /// or changed. Usually there's nothing to add.
    fn repair(&self) -> Result<()> {
        self.repair_to(&MIGRATIONS)
    }

    /// One step in its own transaction, recording its version as it
    /// finishes, so a step cut short is redone whole next time.
    fn take_step(&self, sql: &str, step: i64) -> rusqlite::Result<()> {
        let tx = self.conn.unchecked_transaction()?;
        match tx.execute_batch(sql) {
            Ok(()) => {}
            // Builds before this one wrote their own version on every
            // start, so an older build could mark a newer database as
            // older. Its tables are all there; skip what already is.
            Err(e) if already_applied(&e) => {
                tx.rollback()?;
                return self.conn.execute_batch(&format!("PRAGMA user_version = {step};"));
            }
            Err(e) => return Err(e),
        }
        tx.execute_batch(&format!("PRAGMA user_version = {step};"))?;
        tx.commit()
    }

    /// [`Self::repair`], up to the schema `steps` make: what a database
    /// should have before the next step.
    fn repair_to(&self, steps: &[&str]) -> Result<()> {
        let want = Connection::open_in_memory()?;
        for sql in steps {
            want.execute_batch(sql)?;
        }
        let want_objects = schema_objects(&want)?;
        let have: std::collections::HashSet<String> =
            schema_objects(&self.conn)?.into_iter().map(|o| o.name).collect();
        // Tables a full-text index makes for itself: they come with it.
        let virtual_tables: Vec<&str> = want_objects
            .iter()
            .filter(|o| o.sql.starts_with("CREATE VIRTUAL TABLE"))
            .map(|o| o.name.as_str())
            .collect();
        let is_shadow = |name: &str| virtual_tables.iter().any(|v| name.starts_with(&format!("{v}_")));

        let tx = self.conn.unchecked_transaction()?;
        // In the order they were made, so tables come before their indexes.
        for o in &want_objects {
            if !have.contains(&o.name) && !is_shadow(&o.name) {
                tx.execute_batch(&o.sql)?;
            }
        }
        for o in want_objects.iter().filter(|o| o.kind == "table" && !is_shadow(&o.name)) {
            if o.sql.starts_with("CREATE VIRTUAL TABLE") {
                continue;
            }
            let have_cols: std::collections::HashSet<String> =
                table_columns(&tx, &o.name)?.into_iter().map(|c| c.name).collect();
            for c in table_columns(&want, &o.name)? {
                if have_cols.contains(&c.name) {
                    continue;
                }
                let mut sql = format!("ALTER TABLE \"{}\" ADD COLUMN \"{}\" {}", o.name, c.name, c.kind);
                if c.not_null {
                    sql.push_str(" NOT NULL");
                }
                if let Some(d) = &c.default {
                    sql.push_str(&format!(" DEFAULT {d}"));
                }
                tx.execute_batch(&sql)?;
            }
        }
        tx.commit()?;
        Ok(())
    }

    // Communities -------------------------------------------------------------

    /// The communities you're in, oldest first.
    pub fn communities(&self) -> Result<Vec<StoredCommunity>> {
        let mut stmt = self.conn.prepare("SELECT id, server, name, relay, last_event FROM communities ORDER BY joined_at, id")?;
        let rows = stmt.query_map([], |r| {
            Ok(StoredCommunity { id: r.get(0)?, server: r.get(1)?, name: r.get(2)?, relay: r.get(3)?, last_event: r.get(4)? })
        })?;
        rows.map(|r| r.map_err(Into::into)).collect()
    }

    /// The community's own secret key, kept for a community you made.
    pub fn community_secret(&self, id: &str) -> Result<Option<Vec<u8>>> {
        Ok(self.conn.query_row("SELECT secret FROM communities WHERE id = ?1", [id], |r| r.get(0)).optional()?.flatten())
    }

    /// Remembers a community you made or joined. Joining again keeps what's
    /// known and updates where it is.
    pub fn add_community(&self, c: &StoredCommunity, secret: Option<&[u8]>, now: i64) -> Result<()> {
        self.conn.execute(
            "INSERT INTO communities (id, server, name, relay, secret, last_event, joined_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
             ON CONFLICT (id) DO UPDATE SET server = excluded.server, name = excluded.name, relay = COALESCE(excluded.relay, relay),
             secret = COALESCE(secret, excluded.secret), last_event = MAX(last_event, excluded.last_event)",
            params![c.id, c.server, c.name, c.relay, secret, c.last_event, now],
        )?;
        Ok(())
    }

    pub fn remove_community(&self, id: &str) -> Result<()> {
        let tx = self.conn.unchecked_transaction()?;
        tx.execute("DELETE FROM communities WHERE id = ?1", [id])?;
        tx.execute("DELETE FROM community_members WHERE community_id = ?1", [id])?;
        tx.execute("DELETE FROM community_outbox WHERE community_id = ?1", [id])?;
        tx.commit()?;
        Ok(())
    }

    /// Keeps a channel message until its server has it. Sending one again
    /// keeps its place and tries once more.
    pub fn put_waiting(&self, m: &WaitingMessage) -> Result<()> {
        self.conn.execute(
            "INSERT INTO community_outbox (nonce, community_id, channel, body, reply_to, files, mentions, sent_at, error)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9) ON CONFLICT (nonce) DO UPDATE SET error = excluded.error",
            params![
                m.nonce,
                m.community,
                m.channel,
                m.body,
                m.reply_to,
                serde_json::to_string(&m.files)?,
                serde_json::to_string(&m.mentions)?,
                m.sent_at,
                m.error
            ],
        )?;
        Ok(())
    }

    /// The channel messages that haven't reached their server, oldest
    /// first: one channel's, or all of them.
    pub fn waiting_messages(&self, channel: Option<&str>) -> Result<Vec<WaitingMessage>> {
        let mut stmt = self.conn.prepare(
            "SELECT nonce, community_id, channel, body, reply_to, files, mentions, sent_at, error FROM community_outbox
             WHERE ?1 IS NULL OR channel = ?1 ORDER BY rowid",
        )?;
        let rows = stmt.query_map([channel], |r| {
            Ok(WaitingMessage {
                nonce: r.get(0)?,
                community: r.get(1)?,
                channel: r.get(2)?,
                body: r.get(3)?,
                reply_to: r.get(4)?,
                files: serde_json::from_str(&r.get::<_, String>(5)?).unwrap_or_default(),
                mentions: serde_json::from_str(&r.get::<_, String>(6)?).unwrap_or_default(),
                sent_at: r.get(7)?,
                error: r.get(8)?,
            })
        })?;
        rows.map(|r| r.map_err(Into::into)).collect()
    }

    /// Notes why the server refused a channel message, or clears it to try
    /// again. False when it isn't waiting any more.
    pub fn set_waiting_error(&self, nonce: &str, error: Option<&str>) -> Result<bool> {
        Ok(self.conn.execute("UPDATE community_outbox SET error = ?2 WHERE nonce = ?1", params![nonce, error])? > 0)
    }

    /// Its server has it, or you deleted it.
    pub fn delete_waiting(&self, nonce: &str) -> Result<bool> {
        Ok(self.conn.execute("DELETE FROM community_outbox WHERE nonce = ?1", [nonce])? > 0)
    }

    /// Who is in a community now, as its server says: replaces what was
    /// kept, in one step.
    pub fn set_community_members(&self, id: &str, members: &[String]) -> Result<()> {
        let tx = self.conn.unchecked_transaction()?;
        tx.execute("DELETE FROM community_members WHERE community_id = ?1", [id])?;
        {
            // A read that lands after you left keeps nothing.
            let mut stmt = tx.prepare(
                "INSERT OR IGNORE INTO community_members (community_id, identity_id)
                 SELECT ?1, ?2 WHERE EXISTS (SELECT 1 FROM communities WHERE id = ?1)",
            )?;
            for m in members {
                stmt.execute(params![id, m])?;
            }
        }
        tx.commit()?;
        Ok(())
    }

    /// Someone joined (`true`) or left one of your communities.
    pub fn set_community_member(&self, id: &str, identity: &str, member: bool) -> Result<()> {
        if member {
            self.conn.execute(
                "INSERT OR IGNORE INTO community_members (community_id, identity_id)
                 SELECT ?1, ?2 WHERE EXISTS (SELECT 1 FROM communities WHERE id = ?1)",
                params![id, identity],
            )?;
        } else {
            self.conn.execute("DELETE FROM community_members WHERE community_id = ?1 AND identity_id = ?2", params![id, identity])?;
        }
        Ok(())
    }

    /// The communities you share with someone, each with how many people
    /// are in it.
    pub fn shared_communities(&self, identity: &str) -> Result<Vec<(String, usize)>> {
        let mut stmt = self.conn.prepare(
            "SELECT m.community_id, (SELECT COUNT(*) FROM community_members a WHERE a.community_id = m.community_id)
             FROM community_members m JOIN communities c ON c.id = m.community_id
             WHERE m.identity_id = ?1 ORDER BY m.community_id",
        )?;
        let rows = stmt.query_map([identity], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)? as usize)))?;
        rows.map(|r| r.map_err(Into::into)).collect()
    }

    /// Moves a community's last seen event forward (never back). False when
    /// the event was already seen: a server replays everything after the
    /// oldest event any of your communities there has seen, so the others
    /// get some again.
    pub fn set_community_event(&self, id: &str, event: i64) -> Result<bool> {
        let moved = self.conn.execute(
            "UPDATE communities SET last_event = ?2 WHERE id = ?1 AND last_event < ?2",
            params![id, event],
        )?;
        if moved > 0 {
            return Ok(true);
        }
        // Not one of yours (yet): nothing to say it was seen.
        let known: bool = self.conn.query_row("SELECT EXISTS (SELECT 1 FROM communities WHERE id = ?1)", [id], |r| r.get(0))?;
        Ok(!known)
    }

    /// Keeps a community's name, to show while its server is offline.
    pub fn set_community_name(&self, id: &str, name: &str) -> Result<()> {
        self.conn.execute("UPDATE communities SET name = ?2 WHERE id = ?1", params![id, name])?;
        Ok(())
    }

    // Favourite GIFs --------------------------------------------------------

    pub fn gif_favorites(&self) -> Result<Vec<crate::GifInfo>> {
        let mut stmt = self.conn.prepare("SELECT id, title, width, height FROM gif_favorites WHERE length(data) > 0 ORDER BY added_at DESC, rowid DESC")?;
        let rows = stmt.query_map([], |r| Ok(crate::GifInfo { id: r.get(0)?, title: r.get(1)?, width: r.get(2)?, height: r.get(3)? }))?;
        rows.map(|r| r.map_err(Into::into)).collect()
    }

    /// Every favourite GIF that's here whole, for a backup: (GIF, the GIF
    /// itself, when it was starred).
    pub fn all_gif_favorites(&self) -> Result<Vec<(crate::GifInfo, Vec<u8>, i64)>> {
        let mut stmt = self.conn.prepare("SELECT id, title, width, height, data, added_at FROM gif_favorites WHERE length(data) > 0 ORDER BY added_at, rowid")?;
        let rows = stmt.query_map([], |r| {
            Ok((crate::GifInfo { id: r.get(0)?, title: r.get(1)?, width: r.get(2)?, height: r.get(3)? }, r.get(4)?, r.get(5)?))
        })?;
        Ok(rows.collect::<std::result::Result<_, _>>()?)
    }

    /// Adds a favourite, or keeps the one already there.
    pub fn add_gif_favorite(&self, gif: &crate::GifInfo, data: &[u8], now: i64) -> Result<()> {
        self.conn.execute(
            "INSERT OR IGNORE INTO gif_favorites (id, title, width, height, data, added_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![gif.id, gif.title, gif.width, gif.height, data, now],
        )?;
        Ok(())
    }

    pub fn remove_gif_favorite(&self, id: &str) -> Result<()> {
        self.conn.execute("DELETE FROM gif_favorites WHERE id = ?1", [id])?;
        Ok(())
    }

    pub fn gif_favorite_data(&self, id: &str) -> Result<Option<Vec<u8>>> {
        Ok(self.conn.query_row("SELECT data FROM gif_favorites WHERE id = ?1 AND length(data) > 0", [id], |r| r.get(0)).optional()?)
    }

    /// Every favourite GIF, arrived or not (for the limit on how many).
    pub fn gif_favorite_count(&self) -> Result<u32> {
        Ok(self.conn.query_row("SELECT COUNT(*) FROM gif_favorites", [], |r| r.get(0))?)
    }

    pub fn has_gif_favorite(&self, id: &str) -> Result<bool> {
        Ok(self.conn.query_row("SELECT 1 FROM gif_favorites WHERE id = ?1", [id], |_| Ok(())).optional()?.is_some())
    }

    /// Where a favourite GIF's sealed copy for your other devices is: its
    /// file id and size.
    pub fn set_gif_favorite_blob(&self, id: &str, blob: &str, size: u64) -> Result<()> {
        self.conn.execute("UPDATE gif_favorites SET blob = ?2, blob_size = ?3 WHERE id = ?1", params![id, blob, size as i64])?;
        Ok(())
    }

    /// A favourite another of your devices added, until its copy arrives.
    pub fn add_waiting_gif_favorite(&self, gif: &crate::GifInfo, blob: &str, size: u64, added_at: i64) -> Result<()> {
        self.conn.execute(
            "INSERT OR IGNORE INTO gif_favorites (id, title, width, height, data, added_at, blob, blob_size) VALUES (?1, ?2, ?3, ?4, X'', ?5, ?6, ?7)",
            params![gif.id, gif.title, gif.width, gif.height, added_at, blob, size as i64],
        )?;
        Ok(())
    }

    /// Favourites whose copy hasn't arrived: (file id, size).
    pub fn waiting_gif_favorites(&self) -> Result<Vec<(String, u64)>> {
        let mut stmt = self.conn.prepare("SELECT blob, blob_size FROM gif_favorites WHERE length(data) = 0 AND blob IS NOT NULL AND blob_size > 0")?;
        let rows = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)? as u64)))?;
        Ok(rows.collect::<std::result::Result<_, _>>()?)
    }

    /// A favourite's copy arrived: the GIF itself.
    pub fn fill_gif_favorite(&self, blob: &str, data: &[u8]) -> Result<bool> {
        Ok(self.conn.execute("UPDATE gif_favorites SET data = ?2 WHERE blob = ?1 AND length(data) = 0", params![blob, data])? > 0)
    }

    /// Whether a file is one of your favourite GIFs' copies.
    pub fn is_gif_favorite_blob(&self, blob: &str) -> Result<bool> {
        Ok(self.conn.query_row("SELECT 1 FROM gif_favorites WHERE blob = ?1", [blob], |_| Ok(())).optional()?.is_some())
    }

    pub fn gif_favorite_blob(&self, id: &str) -> Result<Option<String>> {
        Ok(self.conn.query_row("SELECT blob FROM gif_favorites WHERE id = ?1", [id], |r| r.get(0)).optional()?.flatten())
    }

    // Profile ---------------------------------------------------------------

    pub fn profile(&self) -> Result<Option<Profile>> {
        Ok(self
            .conn
            .query_row(
                "SELECT identity_id, name, color, recovery_saved, created_at, avatar, about, status,
                    (SELECT banner FROM banners WHERE banners.identity = profile.identity_id),
                    (SELECT color FROM name_colors WHERE name_colors.identity = profile.identity_id)
                 FROM profile WHERE id = 1",
                [],
                |r| {
                    Ok(Profile {
                        identity_id: r.get(0)?,
                        name: r.get(1)?,
                        color: r.get(2)?,
                        recovery_saved: r.get(3)?,
                        created_at: r.get(4)?,
                        avatar: r.get(5)?,
                        about: r.get(6)?,
                        status: status_from(r.get(7)?),
                        banner: r.get(8)?,
                        name_color: r.get(9)?,
                    })
                },
            )
            .optional()?)
    }

    /// Someone's banner (yours too), if they have one.
    pub fn banner(&self, identity: &str) -> Result<Option<String>> {
        Ok(self.conn.query_row("SELECT banner FROM banners WHERE identity = ?1", [identity], |r| r.get(0)).optional()?)
    }

    /// Sets someone's banner, or removes it (`None`).
    pub fn set_banner(&self, identity: &str, banner: Option<&str>) -> Result<()> {
        match banner {
            Some(b) => self.conn.execute(
                "INSERT INTO banners (identity, banner) VALUES (?1, ?2) ON CONFLICT(identity) DO UPDATE SET banner = ?2",
                params![identity, b],
            )?,
            None => self.conn.execute("DELETE FROM banners WHERE identity = ?1", [identity])?,
        };
        Ok(())
    }

    /// Every wallpaper, and the places one was taken away from.
    pub fn wallpapers(&self) -> Result<Vec<WallpaperRow>> {
        let mut stmt = self.conn.prepare("SELECT place, background, dim, blur, changed_at FROM wallpapers ORDER BY place")?;
        let rows = stmt.query_map([], |r| {
            let (background, dim, blur) = (r.get::<_, Option<String>>(1)?, r.get(2)?, r.get(3)?);
            Ok(WallpaperRow {
                place: r.get(0)?,
                wallpaper: background.map(|background| crate::Wallpaper { background, dim, blur }),
                changed_at: r.get(4)?,
            })
        })?;
        rows.map(|r| r.map_err(Into::into)).collect()
    }

    /// When a place's wallpaper last changed (ms); 0 if it never did.
    pub fn wallpaper_changed_at(&self, place: &str) -> Result<i64> {
        Ok(self
            .conn
            .query_row("SELECT changed_at FROM wallpapers WHERE place = ?1", [place], |r| r.get(0))
            .optional()?
            .unwrap_or(0))
    }

    pub fn put_wallpaper(&self, place: &str, wallpaper: Option<&crate::Wallpaper>, at: i64) -> Result<()> {
        self.conn.execute(
            "INSERT INTO wallpapers (place, background, dim, blur, changed_at) VALUES (?1, ?2, ?3, ?4, ?5)
             ON CONFLICT(place) DO UPDATE SET background = ?2, dim = ?3, blur = ?4, changed_at = ?5",
            params![place, wallpaper.map(|w| &w.background), wallpaper.map_or(0, |w| w.dim), wallpaper.map_or(0, |w| w.blur), at],
        )?;
        Ok(())
    }

    /// Someone's name colour (yours too), if they picked one.
    pub fn name_color(&self, identity: &str) -> Result<Option<String>> {
        Ok(self.conn.query_row("SELECT color FROM name_colors WHERE identity = ?1", [identity], |r| r.get(0)).optional()?)
    }

    /// Sets someone's name colour, or removes it (`None`).
    pub fn set_name_color(&self, identity: &str, color: Option<&str>) -> Result<()> {
        match color {
            Some(c) => self.conn.execute(
                "INSERT INTO name_colors (identity, color) VALUES (?1, ?2) ON CONFLICT(identity) DO UPDATE SET color = ?2",
                params![identity, c],
            )?,
            None => self.conn.execute("DELETE FROM name_colors WHERE identity = ?1", [identity])?,
        };
        Ok(())
    }

    pub fn put_profile(&self, p: &Profile) -> Result<()> {
        self.set_banner(&p.identity_id, p.banner.as_deref())?;
        self.set_name_color(&p.identity_id, p.name_color.as_deref())?;
        self.conn.execute(
            "INSERT INTO profile (id, identity_id, name, color, recovery_saved, created_at, avatar, about, status)
             VALUES (1, ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
             ON CONFLICT(id) DO UPDATE SET identity_id = ?1, name = ?2, color = ?3,
                recovery_saved = ?4, created_at = ?5, avatar = ?6, about = ?7, status = ?8",
            params![
                p.identity_id,
                p.name,
                p.color,
                p.recovery_saved,
                p.created_at,
                p.avatar,
                p.about,
                p.status.as_ref().map(serde_json::to_string).transpose()?
            ],
        )?;
        Ok(())
    }

    // Settings --------------------------------------------------------------

    pub fn settings(&self) -> Result<Settings> {
        let json: Option<String> = self
            .conn
            .query_row("SELECT json FROM settings WHERE id = 1", [], |r| r.get(0))
            .optional()?;
        Ok(match json {
            Some(j) => serde_json::from_str::<Settings>(&j)?.migrated(),
            None => Settings::default(),
        })
    }

    pub fn put_settings(&self, s: &Settings) -> Result<()> {
        // Settings from a backup or another device may still be in an old form.
        let s = s.clone().migrated();
        self.conn.execute(
            "INSERT INTO settings (id, json) VALUES (1, ?1)
             ON CONFLICT(id) DO UPDATE SET json = ?1",
            params![serde_json::to_string(&s)?],
        )?;
        Ok(())
    }

    // Contacts --------------------------------------------------------------

    pub fn contacts(&self) -> Result<Vec<ContactRow>> {
        let mut stmt = self.conn.prepare(
            "SELECT identity_id, name, color, devices, added_at, avatar, about, status FROM contacts ORDER BY name COLLATE NOCASE",
        )?;
        let rows = stmt.query_map([], contact_from_row)?;
        rows.map(|r| r.map_err(Into::into)).collect()
    }

    pub fn contact(&self, identity_id: &str) -> Result<Option<ContactRow>> {
        Ok(self
            .conn
            .query_row(
                "SELECT identity_id, name, color, devices, added_at, avatar, about, status FROM contacts WHERE identity_id = ?1",
                [identity_id],
                contact_from_row,
            )
            .optional()?)
    }

    pub fn put_contact(&self, c: &ContactRow) -> Result<()> {
        self.conn.execute(
            "INSERT INTO contacts (identity_id, name, color, devices, added_at, avatar)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)
             ON CONFLICT(identity_id) DO UPDATE SET name = ?2, devices = ?4, avatar = COALESCE(?6, avatar)",
            params![
                c.identity_id,
                c.name,
                c.color,
                serde_json::to_string(&c.devices)?,
                c.added_at,
                c.avatar
            ],
        )?;
        Ok(())
    }

    // Chats -----------------------------------------------------------------

    pub fn ensure_chat(&self, id: &str, kind: ChatKind, members: &[&str], now: i64) -> Result<()> {
        let kind = match kind {
            ChatKind::Direct => "direct",
            ChatKind::Group => "group",
        };
        self.conn.execute(
            "INSERT OR IGNORE INTO chats (id, kind, created_at) VALUES (?1, ?2, ?3)",
            params![id, kind, now],
        )?;
        for m in members {
            self.conn.execute(
                "INSERT OR IGNORE INTO chat_members (chat_id, identity_id) VALUES (?1, ?2)",
                params![id, m],
            )?;
        }
        Ok(())
    }

    pub fn chats(&self) -> Result<Vec<ChatRow>> {
        let mut stmt = self.conn.prepare(
            "SELECT c.id, c.kind, c.title, c.created_at, c.read_up_to
             FROM chats c
             LEFT JOIN messages m ON m.chat_id = c.id
             GROUP BY c.id
             ORDER BY COALESCE(MAX(m.sent_at), c.created_at) DESC",
        )?;
        let rows = stmt
            .query_map([], |r| {
                Ok(ChatRow {
                    id: r.get(0)?,
                    kind: r.get(1)?,
                    title: r.get(2)?,
                    created_at: r.get(3)?,
                    read_up_to: r.get(4)?,
                    members: Vec::new(),
                })
            })?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        rows.into_iter()
            .map(|mut c| {
                c.members = self.chat_members(&c.id)?;
                Ok(c)
            })
            .collect()
    }

    /// "direct" or "group", if the chat exists.
    pub fn chat_kind(&self, id: &str) -> Result<Option<String>> {
        Ok(self.conn.query_row("SELECT kind FROM chats WHERE id = ?1", [id], |r| r.get(0)).optional()?)
    }

    /// The direct chat that has `identity` in it, if any.
    pub fn direct_chat_of(&self, identity: &str) -> Result<Option<String>> {
        Ok(self
            .conn
            .query_row(
                "SELECT c.id FROM chats c JOIN chat_members m ON m.chat_id = c.id
                 WHERE c.kind = 'direct' AND m.identity_id = ?1 ORDER BY c.created_at LIMIT 1",
                [identity],
                |r| r.get(0),
            )
            .optional()?)
    }

    pub fn chat_exists(&self, id: &str) -> Result<bool> {
        Ok(self
            .conn
            .query_row("SELECT 1 FROM chats WHERE id = ?1", [id], |_| Ok(()))
            .optional()?
            .is_some())
    }

    pub fn chat_members(&self, chat_id: &str) -> Result<Vec<String>> {
        let mut stmt = self
            .conn
            .prepare("SELECT identity_id FROM chat_members WHERE chat_id = ?1")?;
        let rows = stmt.query_map([chat_id], |r| r.get(0))?;
        rows.map(|r| r.map_err(Into::into)).collect()
    }

    pub fn mark_read(&self, chat_id: &str, up_to: i64) -> Result<()> {
        self.conn.execute(
            "UPDATE chats SET read_up_to = MAX(read_up_to, ?2) WHERE id = ?1",
            params![chat_id, up_to],
        )?;
        Ok(())
    }

    /// Mutes a chat until then (ms), or unmutes it (`None`).
    pub fn set_chat_muted(&self, chat_id: &str, until: Option<i64>) -> Result<()> {
        self.conn.execute("UPDATE chats SET muted_until = ?2 WHERE id = ?1", params![chat_id, until])?;
        Ok(())
    }

    /// Until when a chat is muted, if it is.
    pub fn chat_muted_until(&self, chat_id: &str) -> Result<Option<i64>> {
        Ok(self
            .conn
            .query_row("SELECT muted_until FROM chats WHERE id = ?1", [chat_id], |r| r.get(0))
            .optional()?
            .flatten())
    }

    /// Closes a chat (`Some(when)`) or opens it again (`None`).
    pub fn set_chat_closed(&self, chat_id: &str, at: Option<i64>) -> Result<()> {
        self.conn.execute("UPDATE chats SET closed_at = ?2 WHERE id = ?1", params![chat_id, at])?;
        Ok(())
    }

    /// Closed, with nothing new since: kept off the chat list.
    pub fn chat_closed(&self, chat_id: &str) -> Result<bool> {
        Ok(self
            .conn
            .query_row(
                "SELECT 1 FROM chats c WHERE c.id = ?1 AND c.closed_at IS NOT NULL
                 AND COALESCE((SELECT MAX(sent_at) FROM messages WHERE chat_id = c.id), 0) <= c.closed_at",
                [chat_id],
                |_| Ok(()),
            )
            .optional()?
            .is_some())
    }

    /// Deletes a chat's messages sent up to `up_to`, with their reactions
    /// and pins, and keeps them from coming back. Returns the files those
    /// messages had that no other message uses.
    pub fn clear_chat(&self, chat_id: &str, up_to: i64) -> Result<Vec<String>> {
        self.transaction(|st| {
            let gone: Vec<MessageRow> = {
                let mut stmt = st.conn.prepare(&format!("SELECT {MSG_COLS} FROM messages WHERE chat_id = ?1 AND sent_at <= ?2"))?;
                let rows = stmt.query_map(params![chat_id, up_to], message_from_row)?;
                rows.collect::<std::result::Result<_, _>>()?
            };
            for m in &gone {
                st.conn.execute("DELETE FROM reactions WHERE message_id = ?1", [&m.id])?;
                st.conn.execute("DELETE FROM pins WHERE message_id = ?1", [&m.id])?;
            }
            st.conn.execute("DELETE FROM messages WHERE chat_id = ?1 AND sent_at <= ?2", params![chat_id, up_to])?;
            st.conn.execute(
                "UPDATE chats SET cleared_up_to = MAX(cleared_up_to, ?2) WHERE id = ?1",
                params![chat_id, up_to],
            )?;
            let mut files = Vec::new();
            for a in gone.iter().flat_map(|m| m.attachments.iter()) {
                let used: bool = st
                    .conn
                    .query_row("SELECT 1 FROM messages WHERE attachments LIKE ?1 LIMIT 1", [format!("%{}%", a.id)], |_| Ok(()))
                    .optional()?
                    .is_some();
                if !used && !files.contains(&a.id) {
                    files.push(a.id.clone());
                }
            }
            Ok(files)
        })
    }

    /// Deletes a message for everyone: its text, files and link preview go,
    /// with its pins and reactions; a row saying it was deleted stays.
    /// Returns its files.
    pub fn delete_for_everyone(&self, id: &str) -> Result<Vec<String>> {
        let files = self.message(id)?.map(|m| m.attachments.into_iter().map(|a| a.id).collect()).unwrap_or_default();
        self.conn.execute(
            "UPDATE messages SET deleted = 1, body = '', attachments = NULL, embed = NULL, mentions = NULL, reply_to = NULL
             WHERE id = ?1",
            [id],
        )?;
        self.conn.execute("DELETE FROM reactions WHERE message_id = ?1", [id])?;
        self.conn.execute("DELETE FROM pins WHERE message_id = ?1", [id])?;
        Ok(files)
    }

    /// Deletes a message from this device for good. Returns its files.
    pub fn delete_for_me(&self, id: &str) -> Result<Vec<String>> {
        let files = self.message(id)?.map(|m| m.attachments.into_iter().map(|a| a.id).collect()).unwrap_or_default();
        self.conn.execute("INSERT OR IGNORE INTO deleted_for_me (message_id) VALUES (?1)", [id])?;
        self.conn.execute("DELETE FROM messages WHERE id = ?1", [id])?;
        self.conn.execute("DELETE FROM reactions WHERE message_id = ?1", [id])?;
        self.conn.execute("DELETE FROM pins WHERE message_id = ?1", [id])?;
        self.conn.execute("DELETE FROM outbox WHERE message_id = ?1", [id])?;
        Ok(files)
    }

    /// Of these files, the ones no message uses any more.
    pub fn unused_files(&self, ids: Vec<String>) -> Result<Vec<String>> {
        let mut out = Vec::new();
        for id in ids {
            let used = self
                .conn
                .query_row("SELECT 1 FROM messages WHERE attachments LIKE ?1 LIMIT 1", [format!("%{id}%")], |_| Ok(()))
                .optional()?
                .is_some();
            if !used && !out.contains(&id) {
                out.push(id);
            }
        }
        Ok(out)
    }

    /// Messages matching every word of `query` (each as a word start) and
    /// everything `filter` asks for, newest first. With no words, a filter
    /// other than the chat must be set, or nothing is found.
    pub fn search(&self, query: &str, filter: &SearchFilter, limit: u32) -> Result<Vec<MessageRow>> {
        let words: Vec<String> = query
            .split(|c: char| !c.is_alphanumeric())
            .filter(|w| !w.is_empty())
            .take(12)
            .map(|w| format!("\"{w}\"*"))
            .collect();
        let narrowed = filter.from.is_some() || filter.has.is_some() || filter.mentions.is_some() || filter.before.is_some() || filter.after.is_some();
        if words.is_empty() && !narrowed {
            return Ok(Vec::new());
        }
        let cols = MSG_COLS.split(", ").map(|c| format!("m.{}", c.trim())).collect::<Vec<_>>().join(", ");
        let source = if words.is_empty() {
            "messages m WHERE m.deleted = 0 AND ?1 IS NULL"
        } else {
            "messages_fts f JOIN messages m ON m.rowid = f.rowid WHERE messages_fts MATCH ?1"
        };
        let has = filter.has.map(|h| match h {
            SearchHas::File => "file",
            SearchHas::Image => "image",
            SearchHas::Video => "video",
            SearchHas::Link => "link",
        });
        let mut stmt = self.conn.prepare(&format!(
            "SELECT {cols} FROM {source}
               AND (?2 IS NULL OR m.chat_id = ?2) AND (?3 IS NULL OR m.author_id = ?3)
               AND (?4 IS NULL
                 OR (?4 = 'file' AND m.attachments IS NOT NULL AND m.attachments != '[]')
                 OR (?4 IN ('image', 'video') AND EXISTS (SELECT 1 FROM json_each(COALESCE(m.attachments, '[]'))
                       WHERE json_extract(value, '$.mime') LIKE ?4 || '/%'))
                 OR (?4 = 'link' AND (m.embed IS NOT NULL OR m.body LIKE '%http://%' OR m.body LIKE '%https://%')))
               AND (?5 IS NULL OR EXISTS (SELECT 1 FROM json_each(COALESCE(m.mentions, '[]')) WHERE value = ?5))
               AND (?6 IS NULL OR m.sent_at < ?6) AND (?7 IS NULL OR m.sent_at >= ?7)
             ORDER BY m.sent_at DESC LIMIT ?8"
        ))?;
        let matching = (!words.is_empty()).then(|| words.join(" "));
        let rows = stmt.query_map(
            params![matching, filter.chat_id, filter.from, has, filter.mentions, filter.before, filter.after, limit],
            message_from_row,
        )?;
        rows.map(|r| r.map_err(Into::into)).collect()
    }

    /// Sets where reading got up to, even backwards (marking unread).
    pub fn set_read_up_to(&self, chat_id: &str, up_to: i64) -> Result<()> {
        self.conn.execute("UPDATE chats SET read_up_to = ?2 WHERE id = ?1", params![chat_id, up_to])?;
        Ok(())
    }

    pub fn unread_count(&self, chat_id: &str, me: &str) -> Result<u32> {
        Ok(self.conn.query_row(
            "SELECT count(*) FROM messages m JOIN chats c ON c.id = m.chat_id
             WHERE m.chat_id = ?1 AND m.author_id != ?2 AND m.sent_at > c.read_up_to",
            params![chat_id, me],
            |r| r.get(0),
        )?)
    }

    // Messages --------------------------------------------------------------

    pub fn put_message(&self, m: &MessageRow) -> Result<()> {
        self.conn.execute(
            "INSERT INTO messages (id, chat_id, author_id, body, sent_at, status, reply_to, mentions,
                attachments, embed, forwarded, edited_at, author_device, call)
             SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14
             WHERE ?5 > COALESCE((SELECT cleared_up_to FROM chats WHERE id = ?2), 0)
               AND NOT EXISTS (SELECT 1 FROM deleted_for_me WHERE message_id = ?1)
             ON CONFLICT(id) DO UPDATE SET status = ?6",
            message_params(m)?,
        )?;
        Ok(())
    }

    pub fn message(&self, id: &str) -> Result<Option<MessageRow>> {
        Ok(self
            .conn
            .query_row(&format!("SELECT {MSG_COLS} FROM messages WHERE id = ?1"), [id], message_from_row)
            .optional()?)
    }

    pub fn edit_message(&self, id: &str, body: &str, mentions: &[String], edited_at: i64) -> Result<()> {
        self.conn.execute(
            "UPDATE messages SET body = ?2, mentions = ?3, edited_at = ?4 WHERE id = ?1",
            params![id, body, json_list(mentions)?, edited_at],
        )?;
        Ok(())
    }

    pub fn set_embed(&self, id: &str, embed: &selfchat_proto::dm::Embed) -> Result<()> {
        self.conn
            .execute("UPDATE messages SET embed = ?2 WHERE id = ?1", params![id, serde_json::to_string(embed)?])?;
        Ok(())
    }

    /// Messages with files, newest first, for fetching the files.
    pub fn messages_with_files(&self, limit: u32) -> Result<Vec<MessageRow>> {
        let mut stmt = self.conn.prepare(&format!(
            "SELECT {MSG_COLS} FROM messages WHERE attachments IS NOT NULL AND attachments != '[]'
             ORDER BY sent_at DESC LIMIT ?1"
        ))?;
        let rows = stmt.query_map([limit], message_from_row)?;
        rows.map(|r| r.map_err(Into::into)).collect()
    }

    /// Whether any message carries a file with this id (to serve it).
    pub fn has_attachment(&self, blob_id: &str) -> Result<bool> {
        Ok(self
            .conn
            .query_row(
                "SELECT 1 FROM messages, json_each(messages.attachments) a
                 WHERE json_extract(a.value, '$.id') = ?1 LIMIT 1",
                [blob_id],
                |_| Ok(()),
            )
            .optional()?
            .is_some())
    }

    pub fn meta(&self, key: &str) -> Result<Option<String>> {
        Ok(self.conn.query_row("SELECT value FROM meta WHERE key = ?1", [key], |r| r.get(0)).optional()?)
    }

    pub fn delete_meta(&self, key: &str) -> Result<()> {
        self.conn.execute("DELETE FROM meta WHERE key = ?1", [key])?;
        Ok(())
    }

    pub fn set_meta(&self, key: &str, value: &str) -> Result<()> {
        self.conn.execute(
            "INSERT INTO meta (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = ?2",
            params![key, value],
        )?;
        Ok(())
    }

    // Friend recovery -------------------------------------------------------

    /// Keeps a friend's share (as JSON), replacing the one held before.
    pub fn put_held_share(&self, account: &str, share: &str, at: i64) -> Result<()> {
        self.conn.execute(
            "INSERT INTO recovery_held (account, share, at) VALUES (?1, ?2, ?3)
             ON CONFLICT(account) DO UPDATE SET share = ?2, at = ?3",
            params![account, share, at],
        )?;
        Ok(())
    }

    /// The share held for a friend, as JSON.
    pub fn held_share(&self, account: &str) -> Result<Option<String>> {
        Ok(self.conn.query_row("SELECT share FROM recovery_held WHERE account = ?1", [account], |r| r.get(0)).optional()?)
    }

    /// Every share held for friends: (account, share JSON, when), newest first.
    pub fn held_shares(&self) -> Result<Vec<(String, String, i64)>> {
        let mut stmt = self.conn.prepare("SELECT account, share, at FROM recovery_held ORDER BY at DESC")?;
        let rows = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?;
        rows.map(|r| r.map_err(Into::into)).collect()
    }

    pub fn drop_held_share(&self, account: &str) -> Result<()> {
        self.conn.execute("DELETE FROM recovery_held WHERE account = ?1", [account])?;
        Ok(())
    }

    // Friends of friends ------------------------------------------------------

    /// Keeps a friend's vouch for you, replacing an older one.
    pub fn put_vouch(&self, by: &str, at: i64, sig: &str) -> Result<()> {
        self.conn.execute(
            "INSERT INTO vouches (by, at, sig) VALUES (?1, ?2, ?3) ON CONFLICT(by) DO UPDATE SET at = ?2, sig = ?3 WHERE ?2 > at",
            params![by, at, sig],
        )?;
        Ok(())
    }

    /// Your vouches: (by, at, signature), newest first.
    pub fn vouches(&self) -> Result<Vec<(String, i64, String)>> {
        let mut stmt = self.conn.prepare("SELECT by, at, sig FROM vouches ORDER BY at DESC")?;
        let rows = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?;
        rows.map(|r| r.map_err(Into::into)).collect()
    }

    pub fn drop_vouch(&self, by: &str) -> Result<()> {
        self.conn.execute("DELETE FROM vouches WHERE by = ?1", [by])?;
        Ok(())
    }

    /// Who of your friends vouched for `identity`, from their request.
    pub fn set_in_common(&self, identity: &str, friends: &[String]) -> Result<()> {
        self.conn.execute("DELETE FROM in_common WHERE identity = ?1", [identity])?;
        for f in friends {
            self.conn.execute("INSERT OR IGNORE INTO in_common (identity, friend) VALUES (?1, ?2)", params![identity, f])?;
        }
        Ok(())
    }

    pub fn in_common(&self, identity: &str) -> Result<Vec<String>> {
        let mut stmt = self.conn.prepare("SELECT friend FROM in_common WHERE identity = ?1")?;
        let rows = stmt.query_map([identity], |r| r.get(0))?;
        rows.map(|r| r.map_err(Into::into)).collect()
    }

    // Replaced recovery words ------------------------------------------------

    /// Notes that `identity` moved to `moved_to`: nothing more is taken from it.
    pub fn retire_key(&self, identity: &str, moved_to: &str, at: i64) -> Result<()> {
        self.conn.execute(
            "INSERT INTO retired_keys (identity, moved_to, at) VALUES (?1, ?2, ?3) ON CONFLICT(identity) DO NOTHING",
            params![identity, moved_to, at],
        )?;
        Ok(())
    }

    /// A different change for a key that has already moved was seen. True
    /// the first time.
    pub fn note_other_key_change(&self, identity: &str, at: i64) -> Result<bool> {
        Ok(self.conn.execute(
            "UPDATE retired_keys SET other_change_at = ?2 WHERE identity = ?1 AND other_change_at IS NULL",
            params![identity, at],
        )? > 0)
    }

    /// When a second, different change of recovery words was seen for an
    /// old key that moved to `identity`, if one was.
    pub fn other_key_change_at(&self, identity: &str) -> Result<Option<i64>> {
        Ok(self
            .conn
            .query_row("SELECT MAX(other_change_at) FROM retired_keys WHERE moved_to = ?1", [identity], |r| r.get(0))
            .optional()?
            .flatten())
    }

    /// Where a retired key moved to, if it's retired.
    pub fn retired_key(&self, identity: &str) -> Result<Option<String>> {
        Ok(self.conn.query_row("SELECT moved_to FROM retired_keys WHERE identity = ?1", [identity], |r| r.get(0)).optional()?)
    }

    /// Someone (you, or a friend) replaced their recovery words: everything
    /// that named `old` names `new` now. The shares you kept for `old` are
    /// deleted, as they open only the old words.
    pub fn rename_identity(&self, old: &str, new: &str) -> Result<()> {
        self.transaction(|s| {
            let c = &s.conn;
            // Keys and lists where `new` may already be: keep one row.
            for (table, col) in [
                ("contacts", "identity_id"),
                ("chat_members", "identity_id"),
                ("pending_adds", "identity"),
                ("reactions", "identity"),
                ("blocked", "identity"),
                ("declined", "identity"),
                ("ignored", "identity"),
                ("banners", "identity"),
                ("name_colors", "identity"),
                ("vouches", "by"),
                ("in_common", "identity"),
                ("in_common", "friend"),
                ("device_removals", "identity"),
            ] {
                c.execute(&format!("UPDATE OR IGNORE {table} SET {col} = ?2 WHERE {col} = ?1"), params![old, new])?;
                c.execute(&format!("DELETE FROM {table} WHERE {col} = ?1"), params![old])?;
            }
            for (table, col) in [
                ("profile", "identity_id"),
                ("messages", "author_id"),
                ("chats", "creator"),
                ("chats", "invited_by"),
                ("groups", "creator"),
                ("pins", "pinned_by"),
                ("mailbox_offers", "identity"),
                ("retired_keys", "moved_to"),
            ] {
                c.execute(&format!("UPDATE {table} SET {col} = ?2 WHERE {col} = ?1"), params![old, new])?;
            }
            // Lists of people kept as JSON. Keys are 43 base64url characters,
            // so one never appears inside another.
            c.execute("UPDATE messages SET mentions = REPLACE(mentions, ?1, ?2) WHERE instr(mentions, ?1) > 0", params![old, new])?;
            c.execute("UPDATE chats SET grants = REPLACE(grants, ?1, ?2) WHERE instr(grants, ?1) > 0", params![old, new])?;
            c.execute("DELETE FROM recovery_held WHERE account = ?1", params![old])?;
            Ok(())
        })
    }

    /// Deletes a contact row and nothing else.
    pub fn forget_contact(&self, identity: &str) -> Result<()> {
        self.conn.execute("DELETE FROM contacts WHERE identity_id = ?1", [identity])?;
        Ok(())
    }

    /// When `identity` last replaced their recovery words, if they did.
    pub fn key_changed_at(&self, identity: &str) -> Result<Option<i64>> {
        Ok(self.conn.query_row("SELECT MAX(at) FROM retired_keys WHERE moved_to = ?1", [identity], |r| r.get(0)).optional()?.flatten())
    }

    /// Every retired key: (identity, moved to, when).
    pub fn retired_keys(&self) -> Result<Vec<(String, String, i64)>> {
        let mut stmt = self.conn.prepare("SELECT identity, moved_to, at FROM retired_keys")?;
        let rows = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?;
        rows.map(|r| r.map_err(Into::into)).collect()
    }

    pub fn uploaded_blobs(&self, node: &str) -> Result<Vec<String>> {
        let mut stmt = self.conn.prepare("SELECT blob_id FROM blob_uploads WHERE node_id = ?1")?;
        let rows = stmt.query_map([node], |r| r.get(0))?;
        rows.map(|r| r.map_err(Into::into)).collect()
    }

    pub fn mark_uploaded(&self, blob: &str, node: &str) -> Result<()> {
        self.conn
            .execute("INSERT OR IGNORE INTO blob_uploads (blob_id, node_id) VALUES (?1, ?2)", params![blob, node])?;
        Ok(())
    }

    /// Files you cleared: they don't download again by themselves.
    pub fn cleared_blobs(&self) -> Result<Vec<String>> {
        let mut stmt = self.conn.prepare("SELECT blob_id FROM cleared_blobs")?;
        let rows = stmt.query_map([], |r| r.get(0))?;
        rows.map(|r| r.map_err(Into::into)).collect()
    }

    pub fn set_cleared(&self, blob: &str, cleared: bool) -> Result<()> {
        if cleared {
            self.conn.execute("INSERT OR IGNORE INTO cleared_blobs (blob_id) VALUES (?1)", [blob])?;
        } else {
            self.conn.execute("DELETE FROM cleared_blobs WHERE blob_id = ?1", [blob])?;
        }
        Ok(())
    }

    // Reactions ---------------------------------------------------------------

    /// Different reactions on a message, and how many of them are `identity`'s.
    pub fn reaction_counts(&self, message_id: &str, identity: &str) -> Result<(usize, usize)> {
        Ok(self.conn.query_row(
            "SELECT COUNT(DISTINCT emoji), COUNT(CASE WHEN identity = ?2 THEN 1 END) FROM reactions WHERE message_id = ?1",
            params![message_id, identity],
            |r| Ok((r.get::<_, i64>(0)? as usize, r.get::<_, i64>(1)? as usize)),
        )?)
    }

    /// Records a note as read. False if it was read before. Notes older
    /// than `forget_before` are forgotten.
    pub fn note_seen(&self, hash: &str, now: i64, forget_before: i64) -> Result<bool> {
        self.conn.execute("DELETE FROM seen_notes WHERE at < ?1", [forget_before])?;
        Ok(self.conn.execute("INSERT OR IGNORE INTO seen_notes (hash, at) VALUES (?1, ?2)", params![hash, now])? == 1)
    }

    /// Keeps a delete for a message that hasn't arrived yet.
    pub fn keep_early_delete(&self, message_id: &str, chat_id: &str, by: &str, now: i64) -> Result<()> {
        self.conn.execute(
            "INSERT OR IGNORE INTO early_deletes (message_id, chat_id, by, at) VALUES (?1, ?2, ?3, ?4)",
            params![message_id, chat_id, by, now],
        )?;
        self.conn.execute(
            "DELETE FROM early_deletes WHERE message_id NOT IN
               (SELECT message_id FROM early_deletes ORDER BY at DESC LIMIT ?1)",
            [MAX_EARLY_DELETES],
        )?;
        Ok(())
    }

    /// The early delete for a message, if any: (chat, who deleted it).
    pub fn take_early_delete(&self, message_id: &str) -> Result<Option<(String, String)>> {
        let found: Option<(String, String)> = self
            .conn
            .query_row("SELECT chat_id, by FROM early_deletes WHERE message_id = ?1", [message_id], |r| Ok((r.get(0)?, r.get(1)?)))
            .optional()?;
        if found.is_some() {
            self.conn.execute("DELETE FROM early_deletes WHERE message_id = ?1", [message_id])?;
        }
        Ok(found)
    }

    pub fn set_reaction(&self, message_id: &str, identity: &str, emoji: &str, on: bool, now: i64) -> Result<()> {
        if on {
            self.conn.execute(
                "INSERT OR IGNORE INTO reactions (message_id, identity, emoji, at) VALUES (?1, ?2, ?3, ?4)",
                params![message_id, identity, emoji, now],
            )?;
        } else {
            self.conn.execute(
                "DELETE FROM reactions WHERE message_id = ?1 AND identity = ?2 AND emoji = ?3",
                params![message_id, identity, emoji],
            )?;
        }
        Ok(())
    }

    // Pins ------------------------------------------------------------------------

    pub fn set_pin(&self, chat_id: &str, message_id: &str, by: &str, on: bool, now: i64) -> Result<()> {
        if on {
            self.conn.execute(
                "INSERT INTO pins (message_id, chat_id, pinned_by, at) VALUES (?1, ?2, ?3, ?4)
                 ON CONFLICT(message_id) DO NOTHING",
                params![message_id, chat_id, by, now],
            )?;
        } else {
            self.conn.execute("DELETE FROM pins WHERE message_id = ?1", [message_id])?;
        }
        Ok(())
    }

    /// (message id, pinned by, when) in a chat, newest first.
    pub fn pins(&self, chat_id: &str) -> Result<Vec<(String, String, i64)>> {
        let mut stmt = self.conn.prepare("SELECT message_id, pinned_by, at FROM pins WHERE chat_id = ?1 ORDER BY at DESC")?;
        let rows = stmt.query_map([chat_id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?;
        rows.map(|r| r.map_err(Into::into)).collect()
    }

    /// Every pin: (chat, message, pinned by, when).
    pub fn all_pins(&self) -> Result<Vec<(String, String, String, i64)>> {
        let mut stmt = self.conn.prepare("SELECT chat_id, message_id, pinned_by, at FROM pins")?;
        let rows = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))?;
        rows.map(|r| r.map_err(Into::into)).collect()
    }

    pub fn is_pinned(&self, message_id: &str) -> Result<bool> {
        Ok(self.conn.query_row("SELECT 1 FROM pins WHERE message_id = ?1", [message_id], |_| Ok(())).optional()?.is_some())
    }

    /// (identity, emoji) for a message, oldest first.
    pub fn reactions(&self, message_id: &str) -> Result<Vec<(String, String)>> {
        let mut stmt =
            self.conn.prepare("SELECT identity, emoji FROM reactions WHERE message_id = ?1 ORDER BY at, rowid")?;
        let rows = stmt.query_map([message_id], |r| Ok((r.get(0)?, r.get(1)?)))?;
        rows.map(|r| r.map_err(Into::into)).collect()
    }

    // Mailboxes -----------------------------------------------------------------

    pub fn contact_mailboxes(&self, identity: &str) -> Result<Vec<selfchat_proto::record::MailboxEntry>> {
        let json: Option<String> = self
            .conn
            .query_row("SELECT mailboxes FROM contacts WHERE identity_id = ?1", [identity], |r| r.get(0))
            .optional()?
            .flatten();
        let pairs: Vec<(String, String)> = json.and_then(|j| serde_json::from_str(&j).ok()).unwrap_or_default();
        Ok(pairs.into_iter().map(|(inbox, mailbox)| selfchat_proto::record::MailboxEntry { inbox, mailbox }).collect())
    }

    pub fn set_contact_mailboxes(&self, identity: &str, list: &[selfchat_proto::record::MailboxEntry]) -> Result<()> {
        let pairs: Vec<(&str, &str)> = list.iter().map(|m| (m.inbox.as_str(), m.mailbox.as_str())).collect();
        self.conn.execute(
            "UPDATE contacts SET mailboxes = ?2 WHERE identity_id = ?1",
            params![identity, serde_json::to_string(&pairs)?],
        )?;
        Ok(())
    }

    pub fn offers(&self) -> Result<Vec<OfferRow>> {
        let mut stmt = self.conn.prepare("SELECT id, outgoing, identity, mailbox, relay, state, inbox, at FROM mailbox_offers ORDER BY rowid")?;
        let rows = stmt.query_map([], offer_from_row)?;
        rows.map(|r| r.map_err(Into::into)).collect()
    }

    pub fn offer(&self, id: &str) -> Result<Option<OfferRow>> {
        Ok(self
            .conn
            .query_row(
                "SELECT id, outgoing, identity, mailbox, relay, state, inbox, at FROM mailbox_offers WHERE id = ?1",
                [id],
                offer_from_row,
            )
            .optional()?)
    }

    pub fn put_offer(&self, o: &OfferRow) -> Result<()> {
        self.conn.execute(
            "INSERT OR REPLACE INTO mailbox_offers (id, outgoing, identity, mailbox, relay, state, inbox, at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            params![o.id, o.outgoing, o.identity, o.mailbox, o.relay, o.state, o.inbox, o.at],
        )?;
        Ok(())
    }

    pub fn set_offer_state(&self, id: &str, state: &str, inbox: Option<&str>) -> Result<()> {
        self.conn.execute(
            "UPDATE mailbox_offers SET state = ?2, inbox = COALESCE(?3, inbox) WHERE id = ?1",
            params![id, state, inbox],
        )?;
        Ok(())
    }

    /// Queues an owner command for one of your mailboxes, unless the same
    /// one is already waiting.
    pub fn queue_command(&self, node: &str, cmd: &selfchat_proto::mailbox::OwnerCommand) -> Result<()> {
        let json = serde_json::to_string(cmd)?;
        self.conn.execute(
            "INSERT INTO node_commands (node, command) SELECT ?1, ?2
             WHERE NOT EXISTS (SELECT 1 FROM node_commands WHERE node = ?1 AND command = ?2)",
            params![node, json],
        )?;
        Ok(())
    }

    pub fn queued_commands(&self) -> Result<Vec<(i64, String, selfchat_proto::mailbox::OwnerCommand)>> {
        let mut stmt = self.conn.prepare("SELECT seq, node, command FROM node_commands ORDER BY seq")?;
        let rows = stmt.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?)))?;
        let mut out = Vec::new();
        for row in rows {
            let (seq, node, json) = row?;
            match serde_json::from_str(&json) {
                Ok(cmd) => out.push((seq, node, cmd)),
                Err(_) => self.drop_command(seq)?,
            }
        }
        Ok(out)
    }

    pub fn drop_command(&self, seq: i64) -> Result<()> {
        self.conn.execute("DELETE FROM node_commands WHERE seq = ?1", [seq])?;
        Ok(())
    }

    /// Every reaction: (message, identity, emoji, when).
    pub fn all_reactions(&self) -> Result<Vec<(String, String, String, i64)>> {
        let mut stmt = self.conn.prepare("SELECT message_id, identity, emoji, at FROM reactions ORDER BY at, rowid")?;
        let rows = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))?;
        rows.map(|r| r.map_err(Into::into)).collect()
    }

    pub fn chat_extras(&self) -> Result<Vec<ChatExtras>> {
        let mut stmt = self.conn.prepare(
            "SELECT id, creator, grants, left_at, closed_at, muted_until, cleared_up_to, read_sent_up_to, invited_by,
                invite_declined_at FROM chats",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(ChatExtras {
                id: r.get(0)?,
                creator: r.get(1)?,
                grants: r.get(2)?,
                left_at: r.get(3)?,
                closed_at: r.get(4)?,
                muted_until: r.get(5)?,
                cleared_up_to: r.get(6)?,
                read_sent_up_to: r.get(7)?,
                invited_by: r.get(8)?,
                invite_declined_at: r.get(9)?,
            })
        })?;
        rows.map(|r| r.map_err(Into::into)).collect()
    }

    pub fn put_chat_extras(&self, e: &ChatExtras) -> Result<()> {
        self.conn.execute(
            "UPDATE chats SET creator = COALESCE(?2, creator), grants = COALESCE(?3, grants), left_at = ?4,
                closed_at = ?5, muted_until = ?6, cleared_up_to = MAX(cleared_up_to, ?7),
                read_sent_up_to = MAX(read_sent_up_to, ?8), invited_by = ?9, invite_declined_at = ?10
             WHERE id = ?1",
            params![
                e.id,
                e.creator,
                e.grants,
                e.left_at,
                e.closed_at,
                e.muted_until,
                e.cleared_up_to,
                e.read_sent_up_to,
                e.invited_by,
                e.invite_declined_at
            ],
        )?;
        Ok(())
    }

    /// Everyone you're not plainly friends with: off the list, blocked or declined.
    pub fn people_state(&self) -> Result<Vec<PersonState>> {
        let mut stmt = self.conn.prepare(
            "SELECT p.identity, COALESCE(c.hidden, 0), b.at, d.at, i.at FROM (
                SELECT identity_id AS identity FROM contacts WHERE hidden = 1
                UNION SELECT identity FROM blocked UNION SELECT identity FROM declined
                UNION SELECT identity FROM ignored) p
             LEFT JOIN contacts c ON c.identity_id = p.identity
             LEFT JOIN blocked b ON b.identity = p.identity
             LEFT JOIN declined d ON d.identity = p.identity
             LEFT JOIN ignored i ON i.identity = p.identity",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(PersonState {
                identity: r.get(0)?,
                hidden: r.get(1)?,
                blocked_at: r.get(2)?,
                declined_at: r.get(3)?,
                ignored_at: r.get(4)?,
            })
        })?;
        rows.map(|r| r.map_err(Into::into)).collect()
    }

    pub fn put_person_state(&self, p: &PersonState) -> Result<()> {
        self.set_contact_hidden(&p.identity, p.hidden)?;
        if p.hidden {
            self.note_not_friends(&p.identity, crate::now_ms())?;
        }
        if let Some(at) = p.blocked_at {
            self.set_blocked(&p.identity, true, at)?;
        }
        if let Some(at) = p.declined_at {
            self.set_declined(&p.identity, true, at)?;
        }
        if let Some(at) = p.ignored_at {
            self.set_ignored(&p.identity, true, at)?;
        }
        Ok(())
    }

    /// Messages deleted for you, so a late copy stays gone.
    pub fn deleted_for_me_ids(&self) -> Result<Vec<String>> {
        let mut stmt = self.conn.prepare("SELECT message_id FROM deleted_for_me")?;
        let rows = stmt.query_map([], |r| r.get(0))?;
        rows.map(|r| r.map_err(Into::into)).collect()
    }

    pub fn put_deleted_for_me(&self, id: &str) -> Result<()> {
        self.conn.execute("INSERT OR IGNORE INTO deleted_for_me (message_id) VALUES (?1)", [id])?;
        Ok(())
    }

    /// Hides a friend from the friends list (their chats stay).
    pub fn set_contact_hidden(&self, identity: &str, hidden: bool) -> Result<()> {
        self.conn.execute("UPDATE contacts SET hidden = ?2 WHERE identity_id = ?1", params![identity, hidden])?;
        Ok(())
    }

    /// They're not your friend from `now` on. Messages you wrote them before
    /// say nothing about whether you want to hear from them.
    pub fn note_not_friends(&self, identity: &str, now: i64) -> Result<()> {
        self.set_meta(&format!("not_friends_since:{identity}"), &now.to_string())
    }

    /// Whether you wrote to someone in a chat since they stopped being your
    /// friend (or at all, if they never were).
    pub fn wrote_as_not_friends(&self, chat_id: &str, me: &str, them: &str) -> Result<bool> {
        let since: i64 = self.meta(&format!("not_friends_since:{them}"))?.and_then(|v| v.parse().ok()).unwrap_or(0);
        Ok(self
            .conn
            .query_row(
                "SELECT 1 FROM messages WHERE chat_id = ?1 AND author_id = ?2 AND sent_at > ?3 LIMIT 1",
                params![chat_id, me, since],
                |_| Ok(()),
            )
            .optional()?
            .is_some())
    }

    pub fn is_contact_hidden(&self, identity: &str) -> Result<bool> {
        Ok(self
            .conn
            .query_row("SELECT hidden FROM contacts WHERE identity_id = ?1", [identity], |r| r.get::<_, bool>(0))
            .optional()?
            .unwrap_or(true))
    }

    // Requests ----------------------------------------------------------------------

    pub fn set_declined(&self, identity: &str, on: bool, now: i64) -> Result<()> {
        if on {
            self.conn.execute(
                "INSERT INTO declined (identity, at) VALUES (?1, ?2) ON CONFLICT(identity) DO NOTHING",
                params![identity, now],
            )?;
        } else {
            self.conn.execute("DELETE FROM declined WHERE identity = ?1", [identity])?;
        }
        Ok(())
    }

    pub fn is_declined(&self, identity: &str) -> Result<bool> {
        Ok(self.conn.query_row("SELECT 1 FROM declined WHERE identity = ?1", [identity], |_| Ok(())).optional()?.is_some())
    }

    /// Whether `author` has written anything in a chat.
    pub fn has_message_from(&self, chat_id: &str, author: &str) -> Result<bool> {
        Ok(self
            .conn
            .query_row("SELECT 1 FROM messages WHERE chat_id = ?1 AND author_id = ?2 LIMIT 1", [chat_id, author], |_| Ok(()))
            .optional()?
            .is_some())
    }

    /// How many messages `author` has in a chat.
    pub fn count_messages_from(&self, chat_id: &str, author: &str) -> Result<u32> {
        Ok(self.conn.query_row(
            "SELECT count(*) FROM messages WHERE chat_id = ?1 AND author_id = ?2",
            [chat_id, author],
            |r| r.get(0),
        )?)
    }

    /// How many messages a chat has.
    pub fn count_messages(&self, chat_id: &str) -> Result<u32> {
        Ok(self.conn.query_row("SELECT count(*) FROM messages WHERE chat_id = ?1", [chat_id], |r| r.get(0))?)
    }

    /// When `author` first wrote in a chat.
    pub fn first_message_from(&self, chat_id: &str, author: &str) -> Result<Option<i64>> {
        Ok(self.conn.query_row(
            "SELECT MIN(sent_at) FROM messages WHERE chat_id = ?1 AND author_id = ?2",
            [chat_id, author],
            |r| r.get(0),
        )?)
    }

    // Group invites -----------------------------------------------------------------

    /// Marks a group as an invite waiting for you (`Some(inviter)`), or answered.
    pub fn set_chat_invite(&self, chat_id: &str, invited_by: Option<&str>) -> Result<()> {
        self.conn.execute("UPDATE chats SET invited_by = ?2 WHERE id = ?1", params![chat_id, invited_by])?;
        Ok(())
    }

    /// Who invited you, while the invite waits for an answer.
    pub fn chat_invite(&self, chat_id: &str) -> Result<Option<String>> {
        Ok(self
            .conn
            .query_row("SELECT invited_by FROM chats WHERE id = ?1", [chat_id], |r| r.get(0))
            .optional()?
            .flatten())
    }

    /// Invites waiting for an answer: (chat, when it came), oldest first.
    pub fn pending_invites(&self) -> Result<Vec<(String, i64)>> {
        let mut stmt = self
            .conn
            .prepare("SELECT id, created_at FROM chats WHERE invited_by IS NOT NULL ORDER BY created_at")?;
        let rows = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?;
        rows.map(|r| r.map_err(Into::into)).collect()
    }

    /// Marks a group's invite as declined (`Some(when)`), or not.
    pub fn set_invite_declined(&self, chat_id: &str, at: Option<i64>) -> Result<()> {
        self.conn.execute("UPDATE chats SET invite_declined_at = ?2 WHERE id = ?1", params![chat_id, at])?;
        Ok(())
    }

    pub fn invite_declined(&self, chat_id: &str) -> Result<bool> {
        Ok(self
            .conn
            .query_row("SELECT invite_declined_at FROM chats WHERE id = ?1", [chat_id], |r| r.get::<_, Option<i64>>(0))
            .optional()?
            .flatten()
            .is_some())
    }

    // Ignoring ----------------------------------------------------------------------

    pub fn set_ignored(&self, identity: &str, on: bool, now: i64) -> Result<()> {
        if on {
            self.conn.execute(
                "INSERT INTO ignored (identity, at) VALUES (?1, ?2) ON CONFLICT(identity) DO NOTHING",
                params![identity, now],
            )?;
        } else {
            self.conn.execute("DELETE FROM ignored WHERE identity = ?1", [identity])?;
        }
        Ok(())
    }

    pub fn is_ignored(&self, identity: &str) -> Result<bool> {
        Ok(self.conn.query_row("SELECT 1 FROM ignored WHERE identity = ?1", [identity], |_| Ok(())).optional()?.is_some())
    }

    /// Ignored people, most recent first.
    pub fn ignored(&self) -> Result<Vec<String>> {
        let mut stmt = self.conn.prepare("SELECT identity FROM ignored ORDER BY at DESC")?;
        let rows = stmt.query_map([], |r| r.get(0))?;
        rows.map(|r| r.map_err(Into::into)).collect()
    }

    /// Whether you share a group with someone.
    pub fn shares_group(&self, identity: &str) -> Result<bool> {
        Ok(self
            .conn
            .query_row(
                "SELECT 1 FROM chat_members m JOIN chats c ON c.id = m.chat_id
                 WHERE m.identity_id = ?1 AND c.kind = 'group' AND c.left_at IS NULL
                   AND c.invited_by IS NULL AND c.invite_declined_at IS NULL LIMIT 1",
                [identity],
                |_| Ok(()),
            )
            .optional()?
            .is_some())
    }

    // Blocking ----------------------------------------------------------------------

    pub fn set_blocked(&self, identity: &str, on: bool, now: i64) -> Result<()> {
        if on {
            self.conn.execute(
                "INSERT INTO blocked (identity, at) VALUES (?1, ?2) ON CONFLICT(identity) DO NOTHING",
                params![identity, now],
            )?;
        } else {
            self.conn.execute("DELETE FROM blocked WHERE identity = ?1", [identity])?;
        }
        Ok(())
    }

    pub fn is_blocked(&self, identity: &str) -> Result<bool> {
        Ok(self.conn.query_row("SELECT 1 FROM blocked WHERE identity = ?1", [identity], |_| Ok(())).optional()?.is_some())
    }

    /// Blocked people, most recent first.
    pub fn blocked(&self) -> Result<Vec<String>> {
        let mut stmt = self.conn.prepare("SELECT identity FROM blocked ORDER BY at DESC")?;
        let rows = stmt.query_map([], |r| r.get(0))?;
        rows.map(|r| r.map_err(Into::into)).collect()
    }

    pub fn hidden_contacts(&self) -> Result<Vec<String>> {
        let mut stmt = self.conn.prepare("SELECT identity_id FROM contacts WHERE hidden = 1")?;
        let rows = stmt.query_map([], |r| r.get(0))?;
        rows.map(|r| r.map_err(Into::into)).collect()
    }

    pub fn set_status(&self, id: &str, status: MessageStatus) -> Result<()> {
        self.conn.execute(
            "UPDATE messages SET status = ?2 WHERE id = ?1",
            params![id, status.as_str()],
        )?;
        Ok(())
    }

    /// Newest `limit` messages before `before` (exclusive), oldest first.
    pub fn messages(&self, chat_id: &str, before: Option<i64>, limit: u32) -> Result<Vec<MessageRow>> {
        let mut stmt = self.conn.prepare(
            &format!("SELECT {MSG_COLS} FROM messages
             WHERE chat_id = ?1 AND sent_at < ?2
             ORDER BY sent_at DESC, id DESC LIMIT ?3"),
        )?;
        let mut rows = stmt
            .query_map(params![chat_id, before.unwrap_or(i64::MAX), limit], message_from_row)?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        rows.reverse();
        Ok(rows)
    }

    pub fn last_message(&self, chat_id: &str) -> Result<Option<MessageRow>> {
        Ok(self.messages(chat_id, None, 1)?.pop())
    }

    pub fn all_messages(&self) -> Result<Vec<MessageRow>> {
        let mut stmt = self.conn.prepare(
            &format!("SELECT {MSG_COLS} FROM messages ORDER BY sent_at"),
        )?;
        let rows = stmt.query_map([], message_from_row)?;
        rows.map(|r| r.map_err(Into::into)).collect()
    }

    /// How many rows have changed since the database was opened: when it
    /// hasn't moved, nothing has.
    pub fn total_changes(&self) -> Result<i64> {
        Ok(self.conn.query_row("SELECT total_changes()", [], |r| r.get(0))?)
    }

    /// Runs `f` inside one transaction.
    pub fn transaction<T>(&self, f: impl FnOnce(&Self) -> Result<T>) -> Result<T> {
        self.conn.execute_batch("BEGIN")?;
        match f(self) {
            Ok(v) => {
                self.conn.execute_batch("COMMIT")?;
                Ok(v)
            }
            Err(e) => {
                let _ = self.conn.execute_batch("ROLLBACK");
                Err(e)
            }
        }
    }
}

impl Store {
    // Mailbox servers -----------------------------------------------------------

    // Your devices ----------------------------------------------------------

    pub fn my_devices(&self) -> Result<Vec<MyDeviceRow>> {
        let mut stmt =
            self.conn.prepare("SELECT device, name, added_at, last_seen, signed_in, is_new, platform, version FROM my_devices WHERE met = 1 ORDER BY added_at")?;
        let rows = stmt.query_map([], |r| {
            Ok(MyDeviceRow {
                device: r.get(0)?,
                name: r.get(1)?,
                added_at: r.get(2)?,
                last_seen: r.get(3)?,
                signed_in: r.get::<_, Option<String>>(4)?.and_then(|h| crate::SignInWay::parse(&h)),
                is_new: r.get(5)?,
                platform: r.get(6)?,
                version: r.get(7)?,
            })
        })?;
        rows.map(|r| r.map_err(Into::into)).collect()
    }

    pub fn put_my_device(&self, device: &str, name: &str, now: i64) -> Result<()> {
        self.conn.execute(
            "INSERT INTO my_devices (device, name, added_at) VALUES (?1, ?2, ?3)
             ON CONFLICT(device) DO UPDATE SET name = ?2, met = 1",
            params![device, name, now],
        )?;
        Ok(())
    }

    /// Remembers a device your record names as yours, before hearing from
    /// it. True if it wasn't known yet.
    pub fn note_my_device(&self, device: &str, now: i64) -> Result<bool> {
        Ok(self.conn.execute("INSERT OR IGNORE INTO my_devices (device, name, added_at, met) VALUES (?1, '', ?2, 0)", params![device, now])? > 0)
    }

    /// When and how one of your devices signed in.
    pub fn set_my_device_sign_in(&self, device: &str, at: i64, way: Option<crate::SignInWay>) -> Result<()> {
        self.conn.execute(
            "UPDATE my_devices SET added_at = ?2, signed_in = COALESCE(?3, signed_in) WHERE device = ?1",
            params![device, at, way.map(crate::SignInWay::as_str)],
        )?;
        Ok(())
    }

    /// What one of your devices runs on and its version of selfchat, as it
    /// said. A missing value keeps the one known.
    pub fn set_my_device_about(&self, device: &str, platform: Option<&str>, version: Option<&str>) -> Result<()> {
        self.conn.execute(
            "UPDATE my_devices SET platform = COALESCE(?2, platform), version = COALESCE(?3, version) WHERE device = ?1",
            params![device, platform, version],
        )?;
        Ok(())
    }

    /// Whether one of your devices waits for you to say it was you.
    pub fn set_my_device_new(&self, device: &str, new: bool) -> Result<()> {
        self.conn.execute("UPDATE my_devices SET is_new = ?2 WHERE device = ?1", params![device, new])?;
        Ok(())
    }

    /// Like [`Self::is_my_device`], and also true for one that only your
    /// record names so far.
    pub fn may_be_my_device(&self, device: &str) -> Result<bool> {
        Ok(self.conn.query_row("SELECT 1 FROM my_devices WHERE device = ?1", [device], |_| Ok(())).optional()?.is_some())
    }

    pub fn is_my_device(&self, device: &str) -> Result<bool> {
        Ok(self
            .conn
            .query_row("SELECT 1 FROM my_devices WHERE device = ?1 AND met = 1", [device], |_| Ok(()))
            .optional()?
            .is_some())
    }

    pub fn my_device_seen(&self, device: &str, now: i64) -> Result<()> {
        self.conn.execute("UPDATE my_devices SET last_seen = ?2 WHERE device = ?1", params![device, now])?;
        Ok(())
    }

    /// Takes one of your devices off the list, with the notes still
    /// waiting for it: those are for devices on your account.
    pub fn remove_my_device(&self, device: &str) -> Result<()> {
        self.conn.execute("DELETE FROM outbox WHERE device = ?1 AND message_id IS NULL", [device])?;
        self.conn.execute("DELETE FROM my_devices WHERE device = ?1", [device])?;
        Ok(())
    }

    /// Records a device as removed from your account (keeps the earliest time).
    pub fn mark_device_removed(&self, device: &str, at: i64) -> Result<()> {
        self.conn.execute(
            "INSERT INTO devices_removed (device, at) VALUES (?1, ?2) ON CONFLICT(device) DO NOTHING",
            params![device, at],
        )?;
        Ok(())
    }

    /// A device you linked again is no longer removed.
    pub fn unmark_device_removed(&self, device: &str) -> Result<()> {
        self.conn.execute("DELETE FROM devices_removed WHERE device = ?1", [device])?;
        Ok(())
    }

    pub fn is_device_removed(&self, device: &str) -> Result<bool> {
        Ok(self
            .conn
            .query_row("SELECT 1 FROM devices_removed WHERE device = ?1", [device], |_| Ok(()))
            .optional()?
            .is_some())
    }

    pub fn removed_devices(&self) -> Result<Vec<String>> {
        let mut stmt = self.conn.prepare("SELECT device FROM devices_removed ORDER BY at")?;
        let rows = stmt.query_map([], |r| r.get(0))?;
        rows.map(|r| r.map_err(Into::into)).collect()
    }

    /// Notes that `identity` took `device` off their account at `at`. True
    /// if that's news.
    pub fn put_device_removal(&self, identity: &str, device: &str, at: i64) -> Result<bool> {
        Ok(self.conn.execute(
            "INSERT INTO device_removals (identity, device, at) VALUES (?1, ?2, ?3)
             ON CONFLICT(identity, device) DO UPDATE SET at = ?3 WHERE ?3 > at",
            params![identity, device, at],
        )? > 0)
    }

    /// When `identity` took `device` off their account, if they did.
    pub fn device_removal(&self, identity: &str, device: &str) -> Result<Option<i64>> {
        Ok(self
            .conn
            .query_row("SELECT at FROM device_removals WHERE identity = ?1 AND device = ?2", [identity, device], |r| r.get(0))
            .optional()?)
    }

    /// `device` is on `identity`'s account again.
    pub fn forget_device_removal(&self, identity: &str, device: &str) -> Result<()> {
        self.conn.execute("DELETE FROM device_removals WHERE identity = ?1 AND device = ?2", [identity, device])?;
        Ok(())
    }

    /// The devices `identity` took off their account and when, newest first.
    pub fn device_removals(&self, identity: &str) -> Result<Vec<(String, i64)>> {
        let mut stmt = self.conn.prepare("SELECT device, at FROM device_removals WHERE identity = ?1 ORDER BY at DESC, device")?;
        let rows = stmt.query_map([identity], |r| Ok((r.get(0)?, r.get(1)?)))?;
        rows.map(|r| r.map_err(Into::into)).collect()
    }

    /// Every removal: (identity, device, when).
    pub fn all_device_removals(&self) -> Result<Vec<(String, String, i64)>> {
        let mut stmt = self.conn.prepare("SELECT identity, device, at FROM device_removals")?;
        let rows = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?;
        rows.map(|r| r.map_err(Into::into)).collect()
    }

    /// Keeps only the newest `keep` of someone's removals, so they can't
    /// fill this device.
    pub fn trim_device_removals(&self, identity: &str, keep: usize) -> Result<()> {
        self.conn.execute(
            "DELETE FROM device_removals WHERE identity = ?1 AND device NOT IN
             (SELECT device FROM device_removals WHERE identity = ?1 ORDER BY at DESC, device LIMIT ?2)",
            params![identity, keep as i64],
        )?;
        Ok(())
    }

    /// Set on a newly linked device until another device adds it to the chat.
    pub fn awaiting_welcome(&self, chat_id: &str) -> Result<Option<i64>> {
        Ok(self
            .conn
            .query_row("SELECT awaiting_welcome FROM chats WHERE id = ?1", [chat_id], |r| r.get(0))
            .optional()?
            .flatten())
    }

    pub fn set_awaiting_welcome(&self, chat_id: &str, since: Option<i64>) -> Result<()> {
        self.conn.execute("UPDATE chats SET awaiting_welcome = ?2 WHERE id = ?1", params![chat_id, since])?;
        Ok(())
    }

    pub fn nodes(&self) -> Result<Vec<NodeRow>> {
        let mut stmt = self
            .conn
            .prepare("SELECT id, relay, added_at, last_seen, name, features, added_by, builtin_device FROM nodes ORDER BY added_at")?;
        let rows = stmt.query_map([], |r| {
            let features: Option<String> = r.get(5)?;
            Ok(NodeRow {
                id: r.get(0)?,
                relay: r.get(1)?,
                added_at: r.get(2)?,
                last_seen: r.get(3)?,
                name: r.get(4)?,
                features: features.and_then(|f| serde_json::from_str(&f).ok()).unwrap_or_default(),
                added_by: r.get(6)?,
                builtin_device: r.get(7)?,
            })
        })?;
        rows.map(|r| r.map_err(Into::into)).collect()
    }

    pub fn add_node(&self, id: &str, relay: Option<&str>, now: i64) -> Result<()> {
        self.conn.execute(
            "INSERT INTO nodes (id, relay, added_at, last_seen) VALUES (?1, ?2, ?3, ?3)
             ON CONFLICT(id) DO UPDATE SET relay = COALESCE(?2, relay), last_seen = ?3",
            params![id, relay, now],
        )?;
        Ok(())
    }

    pub fn remove_node(&self, id: &str) -> Result<()> {
        self.conn.execute("DELETE FROM nodes WHERE id = ?1", [id])?;
        Ok(())
    }

    /// A mailbox added at `at` (ms) by `by`, from this device or another of
    /// yours. Keeps what's already known; fills in what isn't.
    pub fn put_node(&self, id: &str, relay: Option<&str>, at: i64, by: Option<&str>, builtin_device: Option<&str>) -> Result<()> {
        self.conn.execute(
            "INSERT INTO nodes (id, relay, added_at, last_seen, added_by, builtin_device) VALUES (?1, ?2, ?3, NULL, ?4, ?5)
             ON CONFLICT(id) DO UPDATE SET relay = COALESCE(?2, relay), added_by = COALESCE(added_by, ?4),
                 builtin_device = COALESCE(?5, builtin_device)",
            params![id, relay, at, by, builtin_device],
        )?;
        self.conn.execute("DELETE FROM nodes_removed WHERE id = ?1 AND at < ?2", params![id, at])?;
        Ok(())
    }

    pub fn set_node_builtin(&self, id: &str, device: &str) -> Result<()> {
        self.conn.execute("UPDATE nodes SET builtin_device = ?2 WHERE id = ?1", params![id, device])?;
        Ok(())
    }

    pub fn set_node_added_by(&self, id: &str, device: &str) -> Result<()> {
        self.conn.execute("UPDATE nodes SET added_by = ?2 WHERE id = ?1 AND added_by IS NULL", params![id, device])?;
        Ok(())
    }

    /// When a mailbox was removed, if it was.
    pub fn node_removed_at(&self, id: &str) -> Result<Option<i64>> {
        Ok(self.conn.query_row("SELECT at FROM nodes_removed WHERE id = ?1", [id], |r| r.get(0)).optional()?)
    }

    /// Remembers a mailbox was removed at `at` (the latest removal wins).
    pub fn mark_node_removed(&self, id: &str, at: i64) -> Result<()> {
        self.conn.execute(
            "INSERT INTO nodes_removed (id, at) VALUES (?1, ?2) ON CONFLICT(id) DO UPDATE SET at = MAX(at, ?2)",
            params![id, at],
        )?;
        Ok(())
    }

    /// Mailboxes removed, and when.
    pub fn removed_nodes(&self) -> Result<Vec<(String, i64)>> {
        let mut stmt = self.conn.prepare("SELECT id, at FROM nodes_removed")?;
        let rows = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?;
        rows.map(|r| r.map_err(Into::into)).collect()
    }

    /// What a mailbox said about itself: its name, and its features when
    /// known (None keeps the last ones).
    /// What a mailbox can do, leaving its name as it is.
    pub fn set_node_features(&self, id: &str, features: &[String]) -> Result<()> {
        self.conn.execute("UPDATE nodes SET features = ?2 WHERE id = ?1", params![id, serde_json::to_string(features)?])?;
        Ok(())
    }

    /// A mailbox's name (None: it has none) and, if given, its features.
    pub fn set_node_info(&self, id: &str, name: Option<&str>, features: Option<&[String]>) -> Result<()> {
        self.conn.execute("UPDATE nodes SET name = ?2 WHERE id = ?1", params![id, name])?;
        if let Some(f) = features {
            self.conn.execute("UPDATE nodes SET features = ?2 WHERE id = ?1", params![id, serde_json::to_string(f)?])?;
        }
        Ok(())
    }

    pub fn node_seen(&self, id: &str, now: i64) -> Result<()> {
        self.conn.execute("UPDATE nodes SET last_seen = ?2 WHERE id = ?1", params![id, now])?;
        Ok(())
    }

    /// A friend's mailbox servers, from their identity record.
    pub fn contact_nodes(&self, identity: &str) -> Result<Vec<String>> {
        let json: Option<String> = self
            .conn
            .query_row("SELECT nodes FROM contacts WHERE identity_id = ?1", [identity], |r| r.get(0))
            .optional()?;
        Ok(json.and_then(|j| serde_json::from_str(&j).ok()).unwrap_or_default())
    }

    pub fn set_contact_nodes(&self, identity: &str, nodes: &[String]) -> Result<()> {
        self.conn.execute(
            "UPDATE contacts SET nodes = ?2 WHERE identity_id = ?1",
            params![identity, serde_json::to_string(nodes)?],
        )?;
        Ok(())
    }

    /// The friend a device belongs to.
    pub fn identity_of_device(&self, device: &str) -> Result<Option<String>> {
        Ok(self
            .conn
            .query_row(
                "SELECT c.identity_id FROM contacts c, json_each(c.devices) d WHERE d.value = ?1",
                [device],
                |r| r.get(0),
            )
            .optional()?)
    }

    // MLS state ----------------------------------------------------------------

    pub fn mls_state(&self) -> Result<Option<Vec<u8>>> {
        Ok(self
            .conn
            .query_row("SELECT blob FROM mls_state WHERE id = 1", [], |r| r.get(0))
            .optional()?)
    }

    pub fn put_mls_state(&self, blob: &[u8]) -> Result<()> {
        self.conn.execute(
            "INSERT INTO mls_state (id, blob) VALUES (1, ?1) ON CONFLICT(id) DO UPDATE SET blob = ?1",
            params![blob],
        )?;
        Ok(())
    }

    // Groups -------------------------------------------------------------------

    pub fn put_group(&self, g: &GroupRow, now: i64) -> Result<()> {
        self.conn.execute(
            "INSERT INTO groups (group_id, chat_id, creator, active, created_at) VALUES (?1, ?2, ?3, ?4, ?5)
             ON CONFLICT(group_id) DO UPDATE SET active = ?4",
            params![g.group_id, g.chat_id, g.creator, g.active, now],
        )?;
        Ok(())
    }

    fn group_from_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<GroupRow> {
        Ok(GroupRow {
            group_id: r.get(0)?,
            chat_id: r.get(1)?,
            creator: r.get(2)?,
            active: r.get(3)?,
        })
    }

    pub fn group(&self, group_id: &str) -> Result<Option<GroupRow>> {
        Ok(self
            .conn
            .query_row(
                "SELECT group_id, chat_id, creator, active FROM groups WHERE group_id = ?1",
                [group_id],
                Self::group_from_row,
            )
            .optional()?)
    }

    /// Every chat's group that sends, for changes that reach all chats.
    pub fn active_groups(&self) -> Result<Vec<GroupRow>> {
        let mut stmt = self.conn.prepare("SELECT group_id, chat_id, creator, active FROM groups WHERE active = 1")?;
        let rows = stmt.query_map([], Self::group_from_row)?;
        rows.map(|r| r.map_err(Into::into)).collect()
    }

    pub fn active_group(&self, chat_id: &str) -> Result<Option<GroupRow>> {
        Ok(self
            .conn
            .query_row(
                "SELECT group_id, chat_id, creator, active FROM groups WHERE chat_id = ?1 AND active = 1",
                [chat_id],
                Self::group_from_row,
            )
            .optional()?)
    }

    /// Stops every group of a chat sending; returns their ids.
    pub fn deactivate_groups(&self, chat_id: &str) -> Result<Vec<String>> {
        let mut stmt = self.conn.prepare("SELECT group_id FROM groups WHERE chat_id = ?1")?;
        let ids = stmt.query_map([chat_id], |r| r.get::<_, String>(0))?.collect::<std::result::Result<Vec<_>, _>>()?;
        self.conn.execute("UPDATE groups SET active = 0 WHERE chat_id = ?1", [chat_id])?;
        Ok(ids)
    }

    /// Makes `group_id` the one group this chat sends through.
    pub fn set_active_group(&self, chat_id: &str, group_id: &str) -> Result<()> {
        self.conn.execute(
            "UPDATE groups SET active = (group_id = ?2) WHERE chat_id = ?1",
            params![chat_id, group_id],
        )?;
        Ok(())
    }

    // Chats --------------------------------------------------------------------

    pub fn set_chat_title(&self, chat_id: &str, title: Option<&str>) -> Result<()> {
        self.conn
            .execute("UPDATE chats SET title = ?2 WHERE id = ?1", params![chat_id, title])?;
        Ok(())
    }

    /// A group from before owners, for tests.
    #[cfg(test)]
    pub fn clear_chat_creator(&self, chat_id: &str) -> Result<()> {
        self.conn.execute("UPDATE chats SET creator = NULL WHERE id = ?1", [chat_id])?;
        Ok(())
    }

    pub fn set_chat_creator(&self, chat_id: &str, creator: &str) -> Result<()> {
        self.conn.execute(
            "UPDATE chats SET creator = COALESCE(creator, ?2) WHERE id = ?1",
            params![chat_id, creator],
        )?;
        Ok(())
    }

    pub fn chat_grants(&self, chat_id: &str) -> Result<Vec<selfchat_proto::dm::Grant>> {
        let json: Option<String> = self
            .conn
            .query_row("SELECT grants FROM chats WHERE id = ?1", [chat_id], |r| r.get(0))
            .optional()?
            .flatten();
        Ok(json.and_then(|j| serde_json::from_str(&j).ok()).unwrap_or_default())
    }

    pub fn set_chat_grants(&self, chat_id: &str, grants: &[selfchat_proto::dm::Grant]) -> Result<()> {
        self.conn
            .execute("UPDATE chats SET grants = ?2 WHERE id = ?1", params![chat_id, json_list(grants)?])?;
        Ok(())
    }

    /// Hands a group to a new owner, replacing the old one.
    pub fn set_chat_owner(&self, chat_id: &str, owner: &str) -> Result<()> {
        self.conn.execute("UPDATE chats SET creator = ?2 WHERE id = ?1", params![chat_id, owner])?;
        Ok(())
    }

    pub fn set_chat_deleted_by(&self, chat_id: &str, identity: Option<&str>) -> Result<()> {
        self.conn
            .execute("UPDATE chats SET deleted_by = ?2 WHERE id = ?1", params![chat_id, identity])?;
        Ok(())
    }

    pub fn chat_deleted_by(&self, chat_id: &str) -> Result<Option<String>> {
        Ok(self
            .conn
            .query_row("SELECT deleted_by FROM chats WHERE id = ?1", [chat_id], |r| r.get(0))
            .optional()?
            .flatten())
    }

    pub fn chat_creator(&self, chat_id: &str) -> Result<Option<String>> {
        Ok(self
            .conn
            .query_row("SELECT creator FROM chats WHERE id = ?1", [chat_id], |r| r.get(0))
            .optional()?
            .flatten())
    }

    /// Whether someone else started a direct chat with you since then (ms).
    pub fn direct_chat_started_since(&self, me: &str, since: i64) -> Result<bool> {
        Ok(self
            .conn
            .query_row(
                "SELECT 1 FROM chats WHERE kind = 'direct' AND created_at >= ?2 AND creator IS NOT NULL AND creator <> ?1 LIMIT 1",
                params![me, since],
                |_| Ok(()),
            )
            .optional()?
            .is_some())
    }

    pub fn set_chat_left(&self, chat_id: &str, at: Option<i64>) -> Result<()> {
        self.conn
            .execute("UPDATE chats SET left_at = ?2 WHERE id = ?1", params![chat_id, at])?;
        Ok(())
    }

    pub fn chat_left_at(&self, chat_id: &str) -> Result<Option<i64>> {
        Ok(self
            .conn
            .query_row("SELECT left_at FROM chats WHERE id = ?1", [chat_id], |r| r.get(0))
            .optional()?
            .flatten())
    }

    pub fn remove_chat_member(&self, chat_id: &str, identity: &str) -> Result<()> {
        self.conn.execute(
            "DELETE FROM chat_members WHERE chat_id = ?1 AND identity_id = ?2",
            params![chat_id, identity],
        )?;
        Ok(())
    }

    /// The latest time this device told the chat it had read up to.
    pub fn read_sent_up_to(&self, chat_id: &str) -> Result<i64> {
        Ok(self
            .conn
            .query_row("SELECT read_sent_up_to FROM chats WHERE id = ?1", [chat_id], |r| r.get(0))
            .optional()?
            .unwrap_or(0))
    }

    pub fn set_read_sent_up_to(&self, chat_id: &str, up_to: i64) -> Result<()> {
        self.conn.execute(
            "UPDATE chats SET read_sent_up_to = MAX(read_sent_up_to, ?2) WHERE id = ?1",
            params![chat_id, up_to],
        )?;
        Ok(())
    }

    /// Newest message in the chat that someone else sent.
    pub fn latest_incoming(&self, chat_id: &str, me: &str) -> Result<i64> {
        Ok(self.conn.query_row(
            "SELECT COALESCE(MAX(sent_at), 0) FROM messages WHERE chat_id = ?1 AND author_id != ?2",
            params![chat_id, me],
            |r| r.get(0),
        )?)
    }

    /// `avatar`: None leaves the picture as it is; Some("") removes it.
    /// A friend's "About me" (`Some(None)` clears it) and custom status
    /// (`Some(None)` clears it); `None` leaves each as it is.
    pub fn update_contact_extras(
        &self,
        identity: &str,
        about: Option<Option<&str>>,
        status: Option<Option<&crate::CustomStatus>>,
    ) -> Result<()> {
        if let Some(a) = about {
            self.conn.execute("UPDATE contacts SET about = ?2 WHERE identity_id = ?1", params![identity, a])?;
        }
        if let Some(st) = status {
            let json = st.map(serde_json::to_string).transpose()?;
            self.conn.execute("UPDATE contacts SET status = ?2 WHERE identity_id = ?1", params![identity, json])?;
        }
        Ok(())
    }

    pub fn update_contact_profile(&self, identity: &str, name: &str, color: &str, avatar: Option<&str>) -> Result<()> {
        self.conn.execute(
            "UPDATE contacts SET name = ?2, color = ?3 WHERE identity_id = ?1",
            params![identity, name, color],
        )?;
        if let Some(a) = avatar {
            let a = (!a.is_empty()).then_some(a);
            self.conn
                .execute("UPDATE contacts SET avatar = ?2 WHERE identity_id = ?1", params![identity, a])?;
        }
        Ok(())
    }

    // Pending adds -----------------------------------------------------------

    pub fn add_pending(&self, chat_id: &str, identity: &str) -> Result<()> {
        self.conn.execute(
            "INSERT OR IGNORE INTO pending_adds (chat_id, identity) VALUES (?1, ?2)",
            params![chat_id, identity],
        )?;
        Ok(())
    }

    pub fn remove_pending(&self, chat_id: &str, identity: &str) -> Result<()> {
        self.conn.execute(
            "DELETE FROM pending_adds WHERE chat_id = ?1 AND identity = ?2",
            params![chat_id, identity],
        )?;
        Ok(())
    }

    /// Every (chat, identity) waiting to be added, oldest chats first.
    pub fn pending_adds(&self) -> Result<Vec<(String, String)>> {
        let mut stmt = self.conn.prepare(
            "SELECT p.chat_id, p.identity FROM pending_adds p JOIN chats c ON c.id = p.chat_id
             WHERE c.left_at IS NULL ORDER BY c.created_at",
        )?;
        let rows = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?;
        rows.map(|r| r.map_err(Into::into)).collect()
    }

    // Messages -----------------------------------------------------------------

    /// Your messages in a chat that haven't been encrypted yet, oldest first.
    pub fn unqueued(&self, chat_id: &str, me: &str) -> Result<Vec<MessageRow>> {
        let mut stmt = self.conn.prepare(
            &format!("SELECT {MSG_COLS} FROM messages
             WHERE chat_id = ?1 AND author_id = ?2 AND queued = 0 AND status = 'waiting' ORDER BY sent_at, id"),
        )?;
        let rows = stmt.query_map(params![chat_id, me], message_from_row)?;
        rows.map(|r| r.map_err(Into::into)).collect()
    }

    pub fn set_queued(&self, id: &str) -> Result<()> {
        self.conn.execute("UPDATE messages SET queued = 1 WHERE id = ?1", [id])?;
        Ok(())
    }

    /// Stores a message from someone else. False if it was already here.
    pub fn insert_incoming(&self, m: &MessageRow) -> Result<bool> {
        let n = self.conn.execute(
            "INSERT OR IGNORE INTO messages (id, chat_id, author_id, body, sent_at, status, reply_to, mentions,
                attachments, embed, forwarded, edited_at, author_device, call, queued)
             SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, 1
             WHERE ?5 > COALESCE((SELECT cleared_up_to FROM chats WHERE id = ?2), 0)
               AND NOT EXISTS (SELECT 1 FROM deleted_for_me WHERE message_id = ?1)",
            message_params(m)?,
        )?;
        Ok(n == 1)
    }

    /// `reader` has read your messages up to `up_to`: records it for each
    /// of them, and marks read the ones everyone has now read (or, for
    /// messages from before receipts were kept per person, any of them).
    /// Returns how many receipts or messages changed.
    pub fn mark_mine_read(&self, chat_id: &str, me: &str, reader: &str, up_to: i64, at: i64) -> Result<usize> {
        let receipts = self.conn.execute(
            "UPDATE message_receipts SET read_at = ?4, delivered_at = COALESCE(delivered_at, ?4), share = 1
             WHERE chat_id = ?1 AND identity = ?2 AND read_at IS NULL
               AND EXISTS (SELECT 1 FROM messages m
                           WHERE m.id = message_receipts.message_id AND m.author_id = ?5 AND m.sent_at <= ?3)",
            params![chat_id, reader, up_to, at, me],
        )?;
        let messages = self.conn.execute(
            "UPDATE messages SET status = 'read'
             WHERE chat_id = ?1 AND author_id = ?2 AND sent_at <= ?3 AND status IN ('waiting', 'stored', 'delivered')
               AND NOT EXISTS (SELECT 1 FROM message_receipts r WHERE r.message_id = messages.id AND r.read_at IS NULL)",
            params![chat_id, me, up_to],
        )?;
        Ok(receipts + messages)
    }

    /// Starts keeping who one of your messages reached: one row for each
    /// person it's going to.
    pub fn add_receipts(&self, message_id: &str, chat_id: &str, people: &[String]) -> Result<()> {
        let mut stmt = self.conn.prepare(
            "INSERT OR IGNORE INTO message_receipts (message_id, chat_id, identity) VALUES (?1, ?2, ?3)",
        )?;
        for p in people {
            stmt.execute(params![message_id, chat_id, p])?;
        }
        Ok(())
    }

    /// One of `identity`'s devices has the message (`stored`: it's on their
    /// mailbox server). Only the first time counts. True if it changed.
    pub fn mark_receipt(&self, message_id: &str, identity: &str, stored: bool, at: i64) -> Result<bool> {
        let sql = if stored {
            "UPDATE message_receipts SET stored_at = ?3, share = 1
             WHERE message_id = ?1 AND identity = ?2 AND stored_at IS NULL AND delivered_at IS NULL"
        } else {
            "UPDATE message_receipts SET delivered_at = ?3, share = 1
             WHERE message_id = ?1 AND identity = ?2 AND delivered_at IS NULL"
        };
        Ok(self.conn.execute(sql, params![message_id, identity, at])? > 0)
    }

    /// Who one of your messages has reached and read, person by person.
    /// Empty for messages from before this was kept.
    pub fn receipts(&self, message_id: &str) -> Result<Vec<ReceiptRow>> {
        let mut stmt = self.conn.prepare(
            "SELECT identity, stored_at, delivered_at, read_at FROM message_receipts WHERE message_id = ?1",
        )?;
        let rows = stmt.query_map([message_id], |r| {
            Ok(ReceiptRow { identity: r.get(0)?, stored_at: r.get(1)?, delivered_at: r.get(2)?, read_at: r.get(3)? })
        })?;
        rows.map(|r| r.map_err(Into::into)).collect()
    }

    /// Up to `limit` receipts your other devices haven't been told about,
    /// which then count as told.
    pub fn take_receipts_to_share(&self, limit: u32) -> Result<Vec<ReceiptCopy>> {
        // The order doesn't matter: each is merged on its own.
        let mut stmt = self.conn.prepare(
            "UPDATE message_receipts SET share = 0
             WHERE rowid IN (SELECT rowid FROM message_receipts WHERE share = 1 LIMIT ?1)
             RETURNING message_id, identity, stored_at, delivered_at, read_at",
        )?;
        let rows = stmt.query_map([limit], receipt_copy_from_row)?;
        rows.map(|r| r.map_err(Into::into)).collect()
    }

    /// Every receipt that says something, for a backup.
    pub fn all_receipts(&self) -> Result<Vec<ReceiptCopy>> {
        let mut stmt = self.conn.prepare(
            "SELECT message_id, identity, stored_at, delivered_at, read_at FROM message_receipts ORDER BY message_id, identity",
        )?;
        let rows = stmt.query_map([], receipt_copy_from_row)?;
        rows.map(|r| r.map_err(Into::into)).collect()
    }

    /// Takes in a receipt another of your devices noted. Each time kept is
    /// the earliest any device saw, so whatever order they tell each other
    /// in, they all end with the same. Only for messages of yours (`me`)
    /// that are here. True if anything changed.
    pub fn merge_receipt(&self, me: &str, r: &ReceiptCopy) -> Result<bool> {
        fn earliest(c: &str) -> String {
            format!("COALESCE(min({c}, excluded.{c}), {c}, excluded.{c})")
        }
        let (stored, delivered, read) = (earliest("stored_at"), earliest("delivered_at"), earliest("read_at"));
        let changed = self.conn.execute(
            &format!(
                "INSERT INTO message_receipts (message_id, chat_id, identity, stored_at, delivered_at, read_at)
                 SELECT id, chat_id, ?2, ?3, ?4, ?5 FROM messages WHERE id = ?1 AND author_id = ?6
                 ON CONFLICT (message_id, identity) DO UPDATE
                 SET stored_at = {stored}, delivered_at = {delivered}, read_at = {read}
                 WHERE stored_at IS NOT {stored} OR delivered_at IS NOT {delivered} OR read_at IS NOT {read}"
            ),
            params![r.message, r.identity, r.stored_at, r.delivered_at, r.read_at, me],
        )? > 0;
        if changed && r.read_at.is_some() {
            // The last person's read receipt may be this one.
            self.conn.execute(
                "UPDATE messages SET status = 'read'
                 WHERE id = ?1 AND status IN ('waiting', 'stored', 'delivered')
                   AND NOT EXISTS (SELECT 1 FROM message_receipts WHERE message_id = ?1 AND read_at IS NULL)",
                [&r.message],
            )?;
        }
        Ok(changed)
    }

    pub fn message_chat(&self, id: &str) -> Result<Option<String>> {
        Ok(self
            .conn
            .query_row("SELECT chat_id FROM messages WHERE id = ?1", [id], |r| r.get(0))
            .optional()?)
    }

    pub fn message_status(&self, id: &str) -> Result<Option<String>> {
        Ok(self
            .conn
            .query_row("SELECT status FROM messages WHERE id = ?1", [id], |r| r.get(0))
            .optional()?)
    }

    // Outbox -------------------------------------------------------------------

    /// Devices with something waiting in the outbox.
    pub fn outbox_devices(&self) -> Result<Vec<String>> {
        let mut stmt = self.conn.prepare("SELECT DISTINCT device FROM outbox")?;
        let rows = stmt.query_map([], |r| r.get(0))?;
        rows.map(|r| r.map_err(Into::into)).collect()
    }

    /// Every waiting request, oldest first (tests).
    #[cfg(test)]
    pub fn outbox_rows(&self) -> Result<Vec<String>> {
        let mut stmt = self.conn.prepare("SELECT request FROM outbox ORDER BY seq")?;
        let rows = stmt.query_map([], |r| r.get(0))?;
        rows.map(|r| r.map_err(Into::into)).collect()
    }

    pub fn enqueue(&self, device: &str, request: &str, message_id: Option<&str>, now: i64) -> Result<()> {
        self.conn.execute(
            "INSERT INTO outbox (device, request, message_id, created_at) VALUES (?1, ?2, ?3, ?4)",
            params![device, request, message_id, now],
        )?;
        Ok(())
    }

    /// The oldest waiting request for each device whose turn has come.
    pub fn outbox_heads(&self, now: i64) -> Result<Vec<OutboxRow>> {
        let mut stmt = self.conn.prepare(
            "SELECT o.seq, o.device, o.request, o.message_id, o.attempts, o.next_try FROM outbox o
             WHERE o.seq = (SELECT MIN(seq) FROM outbox WHERE device = o.device) AND o.next_try <= ?1",
        )?;
        let rows = stmt.query_map([now], outbox_from_row)?;
        rows.map(|r| r.map_err(Into::into)).collect()
    }

    pub fn outbox_head(&self, device: &str) -> Result<Option<OutboxRow>> {
        Ok(self
            .conn
            .query_row(
                "SELECT seq, device, request, message_id, attempts, next_try FROM outbox
                 WHERE device = ?1 ORDER BY seq LIMIT 1",
                [device],
                outbox_from_row,
            )
            .optional()?)
    }

    pub fn outbox_delete(&self, seq: i64) -> Result<()> {
        self.conn.execute("DELETE FROM outbox WHERE seq = ?1", [seq])?;
        Ok(())
    }

    pub fn outbox_retry_later(&self, seq: i64, attempts: i64, next_try: i64) -> Result<()> {
        self.conn.execute(
            "UPDATE outbox SET attempts = ?2, next_try = ?3 WHERE seq = ?1",
            params![seq, attempts, next_try],
        )?;
        Ok(())
    }

    /// Lets a device's queue run now, e.g. because it just got in touch.
    pub fn outbox_wake(&self, device: &str) -> Result<()> {
        self.conn.execute("UPDATE outbox SET next_try = 0 WHERE device = ?1", [device])?;
        Ok(())
    }

    /// Someone has received this message.
    pub fn mark_reached(&self, message_id: &str) -> Result<()> {
        self.conn.execute("UPDATE messages SET reached = 1 WHERE id = ?1", [message_id])?;
        Ok(())
    }

    /// Your messages sent before `before` that nobody has received become
    /// failed, and stop being tried. Returns the chats that changed.
    pub fn expire_unsent(&self, me: &str, before: i64) -> Result<Vec<String>> {
        let mut stmt = self.conn.prepare(
            "SELECT id, chat_id FROM messages
             WHERE author_id = ?1 AND status = 'waiting' AND reached = 0 AND sent_at < ?2",
        )?;
        let rows: Vec<(String, String)> =
            stmt.query_map(params![me, before], |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<std::result::Result<_, _>>()?;
        let mut chats = Vec::new();
        for (id, chat) in rows {
            self.conn.execute("DELETE FROM outbox WHERE message_id = ?1", [&id])?;
            self.conn.execute("UPDATE messages SET status = 'failed' WHERE id = ?1", [&id])?;
            if !chats.contains(&chat) {
                chats.push(chat);
            }
        }
        Ok(chats)
    }

    /// Gets a failed message ready to go again, as if sent now.
    pub fn reset_for_resend(&self, message_id: &str, now: i64) -> Result<()> {
        self.conn.execute("DELETE FROM outbox WHERE message_id = ?1", [message_id])?;
        self.conn.execute(
            "UPDATE messages SET status = 'waiting', queued = 0, reached = 0, sent_at = ?2 WHERE id = ?1",
            params![message_id, now],
        )?;
        Ok(())
    }

    /// The devices a message hasn't reached yet.
    pub fn outbox_devices_for_message(&self, message_id: &str) -> Result<Vec<String>> {
        let mut stmt = self.conn.prepare("SELECT DISTINCT device FROM outbox WHERE message_id = ?1")?;
        let rows = stmt.query_map([message_id], |r| r.get(0))?;
        Ok(rows.collect::<std::result::Result<_, _>>()?)
    }

    pub fn outbox_len(&self) -> Result<i64> {
        Ok(self.conn.query_row("SELECT count(*) FROM outbox", [], |r| r.get(0))?)
    }

    // Device addresses -------------------------------------------------------

    /// Where a device was last reached. False if it's the same as already
    /// saved (and saved recently), so nothing was written. Reached without
    /// its relay, the relay known before is kept: it's the way there from
    /// another network.
    pub fn put_device_addr(&self, device: &str, relay: Option<&str>, ips: &[String], at: i64) -> Result<bool> {
        let ips = serde_json::to_string(ips)?;
        let same: Option<(Option<String>, String, i64)> = self
            .conn
            .query_row("SELECT relay, ips, at FROM device_addrs WHERE device = ?1", [device], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
            .optional()?;
        // Unchanged and saved within the hour: leave it.
        if same.is_some_and(|(r, i, t)| (relay.is_none() || r.as_deref() == relay) && i == ips && at - t < 60 * 60 * 1000) {
            return Ok(false);
        }
        self.conn.execute(
            "INSERT INTO device_addrs (device, relay, ips, at) VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT(device) DO UPDATE SET relay = COALESCE(excluded.relay, relay), ips = excluded.ips, at = excluded.at",
            params![device, relay, ips, at],
        )?;
        Ok(true)
    }

    /// Where one device was last reached, whenever that was: (relay, direct addresses).
    pub fn device_addr(&self, device: &str) -> Result<Option<(Option<String>, Vec<String>)>> {
        let row: Option<(Option<String>, String)> = self
            .conn
            .query_row("SELECT relay, ips FROM device_addrs WHERE device = ?1", [device], |r| Ok((r.get(0)?, r.get(1)?)))
            .optional()?;
        Ok(row.map(|(relay, ips)| (relay, serde_json::from_str(&ips).unwrap_or_default())))
    }

    /// Devices reached since `since` (ms): (device, relay, direct addresses).
    pub fn device_addrs(&self, since: i64) -> Result<Vec<KnownAddr>> {
        let mut stmt = self.conn.prepare("SELECT device, relay, ips FROM device_addrs WHERE at >= ?1")?;
        let rows = stmt.query_map([since], |r| Ok((r.get::<_, String>(0)?, r.get::<_, Option<String>>(1)?, r.get::<_, String>(2)?)))?;
        let mut out = Vec::new();
        for row in rows {
            let (device, relay, ips) = row?;
            out.push((device, relay, serde_json::from_str(&ips).unwrap_or_default()));
        }
        Ok(out)
    }

    // Inbox pending ----------------------------------------------------------

    /// Keeps a message for a group you don't have yet, from `sender` (an
    /// identity). False if that sender, or everyone together, already has
    /// as much held as allowed: it isn't kept.
    pub fn hold_for_later(&self, group_id: &str, sender: &str, message: &[u8], now: i64) -> Result<bool> {
        let (n, bytes): (i64, i64) = self.conn.query_row(
            "SELECT COUNT(*), COALESCE(SUM(length(message)), 0) FROM inbox_pending WHERE sender = ?1",
            [sender],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?;
        let (all, all_bytes): (i64, i64) = self.conn.query_row(
            "SELECT COUNT(*), COALESCE(SUM(length(message)), 0) FROM inbox_pending",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?;
        let in_group: i64 = self.conn.query_row("SELECT COUNT(*) FROM inbox_pending WHERE group_id = ?1", [group_id], |r| r.get(0))?;
        let size = message.len() as i64;
        if n >= HELD_PER_SENDER
            || in_group >= HELD_PER_GROUP
            || bytes + size > HELD_BYTES_PER_SENDER
            || all >= HELD_IN_ALL
            || all_bytes + size > HELD_BYTES_IN_ALL
        {
            return Ok(false);
        }
        self.conn.execute(
            "INSERT INTO inbox_pending (group_id, message, received_at, sender) VALUES (?1, ?2, ?3, ?4)",
            params![group_id, message, now, sender],
        )?;
        Ok(true)
    }

    /// Messages held for a group: (seq, sender, message).
    pub fn held(&self, group_id: &str) -> Result<Vec<(i64, String, Vec<u8>)>> {
        let mut stmt = self
            .conn
            .prepare("SELECT seq, COALESCE(sender, ''), message FROM inbox_pending WHERE group_id = ?1 ORDER BY seq")?;
        let rows = stmt.query_map([group_id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?;
        rows.map(|r| r.map_err(Into::into)).collect()
    }

    pub fn release_held(&self, seq: i64) -> Result<()> {
        self.conn.execute("DELETE FROM inbox_pending WHERE seq = ?1", [seq])?;
        Ok(())
    }

    /// Drops held messages older than `before` that never became readable.
    pub fn expire_held(&self, before: i64) -> Result<usize> {
        Ok(self
            .conn
            .execute("DELETE FROM inbox_pending WHERE received_at < ?1", [before])?)
    }
}

fn outbox_from_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<OutboxRow> {
    Ok(OutboxRow {
        seq: r.get(0)?,
        device: r.get(1)?,
        request: r.get(2)?,
        message_id: r.get(3)?,
        attempts: r.get(4)?,
        next_try: r.get(5)?,
    })
}

fn contact_from_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<ContactRow> {
    let devices: String = r.get(3)?;
    Ok(ContactRow {
        identity_id: r.get(0)?,
        name: r.get(1)?,
        color: r.get(2)?,
        devices: serde_json::from_str(&devices).unwrap_or_default(),
        added_at: r.get(4)?,
        avatar: r.get(5)?,
        about: r.get(6)?,
        status: status_from(r.get(7)?),
    })
}

/// A custom status saved as JSON.
fn status_from(json: Option<String>) -> Option<crate::CustomStatus> {
    json.and_then(|j| serde_json::from_str(&j).ok())
}

fn message_from_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<MessageRow> {
    fn json<T: serde::de::DeserializeOwned + Default>(v: Option<String>) -> T {
        v.and_then(|j| serde_json::from_str(&j).ok()).unwrap_or_default()
    }
    Ok(MessageRow {
        id: r.get(0)?,
        chat_id: r.get(1)?,
        author_id: r.get(2)?,
        body: r.get(3)?,
        sent_at: r.get(4)?,
        status: r.get(5)?,
        reply_to: r.get(6)?,
        mentions: json(r.get(7)?),
        attachments: json(r.get(8)?),
        embed: r.get::<_, Option<String>>(9)?.and_then(|j| serde_json::from_str(&j).ok()),
        forwarded: r.get(10)?,
        edited_at: r.get(11)?,
        author_device: r.get(12)?,
        deleted: r.get(13)?,
        call: r.get::<_, Option<String>>(14)?.and_then(|j| serde_json::from_str(&j).ok()),
    })
}

fn offer_from_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<OfferRow> {
    Ok(OfferRow {
        id: r.get(0)?,
        outgoing: r.get(1)?,
        identity: r.get(2)?,
        mailbox: r.get(3)?,
        relay: r.get(4)?,
        state: r.get(5)?,
        inbox: r.get(6)?,
        at: r.get(7)?,
    })
}

fn json_list<T: Serialize>(v: &[T]) -> Result<Option<String>> {
    Ok(if v.is_empty() { None } else { Some(serde_json::to_string(v)?) })
}

fn message_params(m: &MessageRow) -> Result<impl rusqlite::Params> {
    Ok((
        m.id.clone(),
        m.chat_id.clone(),
        m.author_id.clone(),
        m.body.clone(),
        m.sent_at,
        m.status.clone(),
        m.reply_to.clone(),
        json_list(&m.mentions)?,
        json_list(&m.attachments)?,
        m.embed.as_ref().map(serde_json::to_string).transpose()?,
        m.forwarded,
        m.edited_at,
        m.author_device.clone(),
        m.call.as_ref().map(serde_json::to_string).transpose()?,
    ))
}

#[cfg(test)]
mod tests {

    #[test]
    fn each_group_gets_its_own_share_of_held_messages() {
        let store = Store::open_in_memory(&random_key()).unwrap();
        let held = |group: &str, sender: &str| store.hold_for_later(group, sender, b"x", 1).unwrap();
        let mut kept = 0;
        for sender in ["a", "b", "c"] {
            kept += (0..200).filter(|_| held("busy", sender)).count();
        }
        assert_eq!(kept, super::HELD_PER_GROUP as usize, "one group stops at its share");
        assert!(held("quiet", "d"), "another group still gets its messages held");
    }
    use super::*;
    use crate::crypto::random_key;

    #[test]
    fn wrong_key_cannot_open_the_file() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("chat.db");
        let key = random_key();
        {
            let s = Store::open(&path, &key).unwrap();
            s.put_settings(&Settings::default()).unwrap();
        }
        assert!(Store::open(&path, &random_key()).is_err());
        assert!(Store::open(&path, &key).is_ok());
        // Plaintext must not appear in the file.
        let raw = std::fs::read(&path).unwrap();
        assert!(!raw.windows(15).any(|w| w == b"SQLite format 3"));
    }

    /// Every table and its columns, to compare two databases.
    fn shape(conn: &Connection) -> Vec<(String, Vec<String>)> {
        schema_objects(conn)
            .unwrap()
            .into_iter()
            .map(|o| {
                let mut cols: Vec<String> = table_columns(conn, &o.name).unwrap().into_iter().map(|c| c.name).collect();
                cols.sort();
                (format!("{} {}", o.kind, o.name), cols)
            })
            .collect::<std::collections::BTreeMap<_, _>>()
            .into_iter()
            .collect()
    }

    #[test]
    fn adds_what_a_step_from_another_branch_left_out() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("chat.db");
        let key = random_key();
        {
            // A build whose step 20 added a different column, then a build
            // that took steps 21 and on, but never the real step 20.
            let conn = Connection::open(&path).unwrap();
            conn.execute_batch(&format!("PRAGMA key = \"x'{}'\";", hex::encode(&key))).unwrap();
            for sql in &MIGRATIONS[..19] {
                conn.execute_batch(sql).unwrap();
            }
            for sql in &MIGRATIONS[20..] {
                conn.execute_batch(sql).unwrap();
            }
            conn.execute_batch(&format!("DROP TABLE vouches; PRAGMA user_version = {SCHEMA_VERSION};")).unwrap();
        }
        let s = Store::open(&path, &key).unwrap();
        let fresh = Store::open_in_memory(&random_key()).unwrap();
        assert_eq!(shape(&s.conn), shape(&fresh.conn));
    }

    /// A build from another branch whose step 32 made something else left
    /// a database marked as version 33 without `gif_favorites`. Step 34
    /// alters that table, so it used to fail with "no such table:
    /// gif_favorites" and the app couldn't start. A step that fails on
    /// something an earlier step should have made gets it back, then runs.
    #[test]
    fn a_step_finds_what_an_earlier_step_should_have_made() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("chat.db");
        let key = random_key();
        {
            let conn = Connection::open(&path).unwrap();
            conn.execute_batch(&format!("PRAGMA key = \"x'{}'\";", hex::encode(&key))).unwrap();
            for sql in &MIGRATIONS[..31] {
                conn.execute_batch(sql).unwrap();
            }
            // That branch's own step 32, then the real step 33.
            conn.execute_batch("CREATE TABLE something_else (id TEXT PRIMARY KEY);").unwrap();
            conn.execute_batch(MIGRATIONS[32]).unwrap();
            conn.execute_batch("PRAGMA user_version = 33;").unwrap();
        }
        let s = Store::open(&path, &key).unwrap();
        assert!(s.gif_favorites().unwrap().is_empty());
        let v: i64 = s.conn.query_row("PRAGMA user_version", [], |r| r.get(0)).unwrap();
        assert_eq!(v, SCHEMA_VERSION);
        // Nothing of that branch's is taken away.
        let kept: i64 = s.conn.query_row("SELECT COUNT(*) FROM sqlite_master WHERE name = 'something_else'", [], |r| r.get(0)).unwrap();
        assert_eq!(kept, 1);
    }

    /// A database from every version there has been upgrades to exactly
    /// what a new one has. A schema change that isn't a new step at the end
    /// of [`MIGRATIONS`] fails here.
    #[test]
    fn every_old_version_upgrades_to_the_whole_schema() {
        let fresh = Store::open_in_memory(&random_key()).unwrap();
        let want = shape(&fresh.conn);
        for version in 0..SCHEMA_VERSION as usize {
            let dir = tempfile::tempdir().unwrap();
            let path = dir.path().join("chat.db");
            let key = random_key();
            {
                let conn = Connection::open(&path).unwrap();
                conn.execute_batch(&format!("PRAGMA key = \"x'{}'\";", hex::encode(&key))).unwrap();
                for sql in &MIGRATIONS[..version] {
                    conn.execute_batch(sql).unwrap();
                }
                conn.execute_batch(&format!("PRAGMA user_version = {version};")).unwrap();
            }
            let s = Store::open(&path, &key).unwrap();
            assert_eq!(shape(&s.conn), want, "upgrading from version {version}");
            let v: i64 = s.conn.query_row("PRAGMA user_version", [], |r| r.get(0)).unwrap();
            assert_eq!(v, SCHEMA_VERSION, "from version {version}");
        }
    }

    /// The database a build from another branch left: marked up to date but
    /// without the column group invites need ("no such column: invited_by").
    #[test]
    fn a_missing_column_comes_back() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("chat.db");
        let key = random_key();
        {
            let s = Store::open(&path, &key).unwrap();
            s.conn.execute_batch("ALTER TABLE chats DROP COLUMN invited_by;").unwrap();
        }
        let s = Store::open(&path, &key).unwrap();
        assert!(s.pending_invites().is_ok(), "reading invites works again");
        let fresh = Store::open_in_memory(&random_key()).unwrap();
        assert_eq!(shape(&s.conn), shape(&fresh.conn));
    }

    #[test]
    fn opens_a_database_an_older_build_marked_as_older() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("chat.db");
        let key = random_key();
        {
            let s = Store::open(&path, &key).unwrap();
            s.put_settings(&Settings::default()).unwrap();
            // What a build at version 20 used to do on start.
            s.conn.execute_batch("PRAGMA user_version = 20;").unwrap();
        }
        let s = Store::open(&path, &key).unwrap();
        let v: i64 = s.conn.query_row("PRAGMA user_version", [], |r| r.get(0)).unwrap();
        assert_eq!(v, SCHEMA_VERSION);
        assert!(s.settings().is_ok());
    }

    #[test]
    fn a_newer_database_keeps_its_version() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("chat.db");
        let key = random_key();
        {
            let s = Store::open(&path, &key).unwrap();
            s.conn.execute_batch(&format!("PRAGMA user_version = {};", SCHEMA_VERSION + 1)).unwrap();
        }
        let s = Store::open(&path, &key).unwrap();
        let v: i64 = s.conn.query_row("PRAGMA user_version", [], |r| r.get(0)).unwrap();
        assert_eq!(v, SCHEMA_VERSION + 1);
    }

    /// Settings as an older version saved them, with the "Search GIFs
    /// directly" switch.
    fn save_old_settings(s: &Store, gifs_direct: bool) {
        s.conn
            .execute(
                "INSERT INTO settings (id, json) VALUES (1, ?1) ON CONFLICT(id) DO UPDATE SET json = ?1",
                params![format!(r#"{{"theme":"paper","gifsDirect":{gifs_direct}}}"#)],
            )
            .unwrap();
    }

    #[test]
    fn the_gif_switch_carries_over_to_the_gif_search_choice() {
        use crate::types::{GifSearch, Theme};
        let s = Store::open_in_memory(&random_key()).unwrap();
        save_old_settings(&s, true);
        assert_eq!(s.settings().unwrap().gifs_search, GifSearch::MailboxFirst, "on: mailbox server first, then directly");
        save_old_settings(&s, false);
        assert_eq!(s.settings().unwrap().gifs_search, GifSearch::Mailbox, "off: through a mailbox server");
        // Everything else still reads.
        assert_eq!(s.settings().unwrap().theme, Theme::Paper);
    }

    #[test]
    fn the_gif_search_choice_is_kept_and_the_old_switch_is_dropped() {
        use crate::types::GifSearch;
        let s = Store::open_in_memory(&random_key()).unwrap();
        // Nothing saved yet: through a mailbox server.
        assert_eq!(s.settings().unwrap().gifs_search, GifSearch::Mailbox);
        let mut settings = Settings::default();
        settings.gifs_search = GifSearch::Direct;
        s.put_settings(&settings).unwrap();
        assert_eq!(s.settings().unwrap().gifs_search, GifSearch::Direct);
        let json: String = s.conn.query_row("SELECT json FROM settings WHERE id = 1", [], |r| r.get(0)).unwrap();
        assert!(json.contains(r#""gifsSearch":"direct""#), "{json}");
        assert!(!json.contains("gifsDirect"), "{json}");
        // An old copy (a backup, another device) written over it is brought up to date.
        let old: Settings = serde_json::from_str(r#"{"gifsDirect":true}"#).unwrap();
        s.put_settings(&old).unwrap();
        assert_eq!(s.settings().unwrap().gifs_search, GifSearch::MailboxFirst);
    }

    #[test]
    fn where_a_device_was_reached_is_remembered() {
        let s = Store::open_in_memory(&random_key()).unwrap();
        let hour = 60 * 60 * 1000;
        let ips = vec!["192.168.1.20:4433".to_owned()];
        assert!(s.put_device_addr("home-server", Some("https://relay.example/"), &ips, 1_000).unwrap());
        // The same again soon after: nothing written.
        assert!(!s.put_device_addr("home-server", Some("https://relay.example/"), &ips, 2_000).unwrap());
        // It moved: saved at once. Unchanged for an hour: refreshed.
        assert!(s.put_device_addr("home-server", Some("https://relay.example/"), &["10.0.0.5:4433".to_owned()], 3_000).unwrap());
        assert!(s.put_device_addr("home-server", Some("https://relay.example/"), &["10.0.0.5:4433".to_owned()], 3_000 + hour).unwrap());
        let known = s.device_addrs(0).unwrap();
        assert_eq!(known, vec![("home-server".to_owned(), Some("https://relay.example/".to_owned()), vec!["10.0.0.5:4433".to_owned()])]);
        // Reached directly, without its relay: the relay is kept.
        assert!(s.put_device_addr("home-server", None, &["10.0.0.6:4433".to_owned()], 3_500 + hour).unwrap());
        assert_eq!(s.device_addr("home-server").unwrap(), Some((Some("https://relay.example/".to_owned()), vec!["10.0.0.6:4433".to_owned()])));
        // Old addresses aren't handed out.
        assert!(s.device_addrs(4_000 + hour).unwrap().is_empty());
    }

    #[test]
    fn a_message_is_read_once_everyone_has_read_it() {
        let s = Store::open_in_memory(&random_key()).unwrap();
        s.ensure_chat("g", ChatKind::Group, &["me", "bob", "carol"], 0).unwrap();
        let mine = |id: &str, at: i64| MessageRow {
            id: id.into(),
            chat_id: "g".into(),
            author_id: "me".into(),
            body: "hi".into(),
            sent_at: at,
            status: "delivered".into(),
            ..Default::default()
        };
        // From before receipts were kept: anyone's read receipt marks it read.
        s.put_message(&mine("old", 1)).unwrap();
        s.put_message(&mine("new", 2)).unwrap();
        s.add_receipts("new", "g", &["bob".into(), "carol".into()]).unwrap();
        assert!(s.mark_receipt("new", "bob", true, 5).unwrap());
        assert!(s.mark_receipt("new", "bob", false, 6).unwrap(), "on their device after their mailbox server");
        assert!(!s.mark_receipt("new", "bob", false, 7).unwrap(), "only the first device counts");
        assert!(!s.mark_receipt("new", "bob", true, 8).unwrap());

        s.mark_mine_read("g", "me", "bob", 2, 10).unwrap();
        assert_eq!(s.message_status("old").unwrap().as_deref(), Some("read"));
        assert_eq!(s.message_status("new").unwrap().as_deref(), Some("delivered"), "Carol hasn't read it");
        let bob = s.receipts("new").unwrap().into_iter().find(|r| r.identity == "bob").unwrap();
        assert_eq!((bob.stored_at, bob.delivered_at, bob.read_at), (Some(5), Some(6), Some(10)));

        s.mark_mine_read("g", "me", "carol", 2, 11).unwrap();
        assert_eq!(s.message_status("new").unwrap().as_deref(), Some("read"));
        let carol = s.receipts("new").unwrap().into_iter().find(|r| r.identity == "carol").unwrap();
        assert_eq!((carol.delivered_at, carol.read_at), (Some(11), Some(11)), "reading it means it arrived");
        // A later receipt doesn't move the time.
        s.mark_mine_read("g", "me", "carol", 3, 20).unwrap();
        assert_eq!(s.receipts("new").unwrap().into_iter().find(|r| r.identity == "carol").unwrap().read_at, Some(11));
    }

    #[test]
    fn receipts_from_two_devices_end_up_the_same_in_any_order() {
        let device = || {
            let s = Store::open_in_memory(&random_key()).unwrap();
            s.ensure_chat("g", ChatKind::Group, &["me", "bob", "carol"], 0).unwrap();
            for (id, author) in [("mine", "me"), ("theirs", "bob")] {
                s.put_message(&MessageRow {
                    id: id.into(),
                    chat_id: "g".into(),
                    author_id: author.into(),
                    body: "hi".into(),
                    sent_at: 1,
                    status: "delivered".into(),
                    ..Default::default()
                })
                .unwrap();
            }
            s.add_receipts("mine", "g", &["bob".into(), "carol".into()]).unwrap();
            s
        };
        let times = |s: &Store| {
            let mut r = s.receipts("mine").unwrap();
            r.sort_by(|a, b| a.identity.cmp(&b.identity));
            r.into_iter().map(|r| (r.stored_at, r.delivered_at, r.read_at)).collect::<Vec<_>>()
        };
        // The laptop sent it, so it alone hears about delivery. Both hear
        // Bob read it, at slightly different times.
        let (laptop, phone) = (device(), device());
        assert!(laptop.take_receipts_to_share(10).unwrap().is_empty(), "nothing to say yet");
        laptop.mark_receipt("mine", "carol", true, 3).unwrap();
        laptop.mark_receipt("mine", "bob", false, 5).unwrap();
        laptop.mark_mine_read("g", "me", "bob", 1, 12).unwrap();
        phone.mark_mine_read("g", "me", "bob", 1, 10).unwrap();

        let from_laptop = laptop.take_receipts_to_share(10).unwrap();
        let from_phone = phone.take_receipts_to_share(10).unwrap();
        assert_eq!((from_laptop.len(), from_phone.len()), (2, 1));
        assert!(laptop.take_receipts_to_share(10).unwrap().is_empty(), "each is told once");
        for r in from_laptop.iter().rev() {
            assert!(phone.merge_receipt("me", r).unwrap());
            assert!(!phone.merge_receipt("me", r).unwrap(), "the same again changes nothing");
        }
        for r in &from_phone {
            assert!(laptop.merge_receipt("me", r).unwrap());
        }
        assert_eq!(times(&laptop), vec![(None, Some(5), Some(10)), (Some(3), None, None)]);
        assert_eq!(times(&phone), times(&laptop));
        assert!(phone.take_receipts_to_share(10).unwrap().is_empty(), "what another device said isn't passed on");

        // The last one to read it marks it read, also when only told.
        assert_eq!(phone.message_status("mine").unwrap().as_deref(), Some("delivered"));
        let carol = ReceiptCopy { message: "mine".into(), identity: "carol".into(), stored_at: None, delivered_at: Some(20), read_at: Some(20) };
        assert!(phone.merge_receipt("me", &carol).unwrap());
        assert_eq!(phone.message_status("mine").unwrap().as_deref(), Some("read"));

        // Not for other people's messages, or ones that aren't here.
        assert!(!phone.merge_receipt("me", &ReceiptCopy { message: "theirs".into(), ..carol.clone() }).unwrap());
        assert!(!phone.merge_receipt("me", &ReceiptCopy { message: "gone".into(), ..carol }).unwrap());
    }

    #[test]
    fn messages_page_oldest_first() {
        let s = Store::open_in_memory(&random_key()).unwrap();
        s.ensure_chat("c", ChatKind::Direct, &["me", "you"], 0).unwrap();
        for i in 0..5 {
            s.put_message(&MessageRow {
                id: format!("m{i}"),
                chat_id: "c".into(),
                author_id: if i % 2 == 0 { "me" } else { "you" }.into(),
                body: format!("hi {i}"),
                sent_at: i,
                status: "waiting".into(),
                ..Default::default()
            })
            .unwrap();
        }
        let page = s.messages("c", Some(4), 2).unwrap();
        assert_eq!(page.iter().map(|m| m.sent_at).collect::<Vec<_>>(), vec![2, 3]);
        assert_eq!(s.unread_count("c", "me").unwrap(), 2);
        s.mark_read("c", 4).unwrap();
        assert_eq!(s.unread_count("c", "me").unwrap(), 0);
        // Search finds whole words and word starts, in this chat or from one person.
        let any = SearchFilter::default();
        let only = |chat: Option<&str>, from: Option<&str>| SearchFilter { chat_id: chat.map(Into::into), from: from.map(Into::into), ..Default::default() };
        assert_eq!(s.search("hi 3", &any, 10).unwrap().len(), 1);
        assert_eq!(s.search("h", &only(Some("c"), Some("you")), 10).unwrap().len(), 2);
        assert!(s.search("hi", &only(Some("elsewhere"), None), 10).unwrap().is_empty());
        let files = SearchFilter { has: Some(SearchHas::File), ..Default::default() };
        assert!(s.search("hi", &files, 10).unwrap().is_empty());
        assert!(s.search("  \"*  ", &any, 10).unwrap().is_empty());
        // Filters work without words, but a chat alone finds nothing.
        assert_eq!(s.search("", &only(Some("c"), Some("you")), 10).unwrap().len(), 2);
        assert!(s.search("", &only(Some("c"), None), 10).unwrap().is_empty());
        let dates = SearchFilter { after: Some(1), before: Some(3), ..Default::default() };
        assert_eq!(s.search("", &dates, 10).unwrap().iter().map(|m| m.sent_at).collect::<Vec<_>>(), vec![2, 1]);
        let links = SearchFilter { has: Some(SearchHas::Link), ..Default::default() };
        assert!(s.search("", &links, 10).unwrap().is_empty());
        // Deleted messages drop out.
        s.delete_for_everyone("m3").unwrap();
        assert!(s.search("hi 3", &any, 10).unwrap().is_empty());
        // Marking unread from the message sent at 3 brings back just that one.
        s.set_read_up_to("c", 2).unwrap();
        assert_eq!(s.unread_count("c", "me").unwrap(), 1);
        // Reading never goes backwards by itself.
        s.mark_read("c", 1).unwrap();
        assert_eq!(s.unread_count("c", "me").unwrap(), 1);
    }

    #[test]
    fn replayed_community_events_and_late_member_lists() {
        let s = Store::open_in_memory(&random_key()).unwrap();
        let c = StoredCommunity { id: "c1".into(), server: "srv".into(), name: "Hikes".into(), relay: None, last_event: 0 };
        s.add_community(&c, None, 1).unwrap();
        // New events count once; a replay of one already seen doesn't.
        assert!(s.set_community_event("c1", 5).unwrap());
        assert!(!s.set_community_event("c1", 5).unwrap());
        assert!(!s.set_community_event("c1", 3).unwrap());
        assert!(s.set_community_event("c1", 6).unwrap());
        assert_eq!(s.communities().unwrap()[0].last_event, 6);
        // A community not kept here: nothing says it was seen.
        assert!(s.set_community_event("other", 1).unwrap());

        s.set_community_members("c1", &["bob".into()]).unwrap();
        assert_eq!(s.shared_communities("bob").unwrap().len(), 1);
        s.remove_community("c1").unwrap();
        // A read that answers after you left keeps nothing.
        s.set_community_members("c1", &["bob".into()]).unwrap();
        s.set_community_member("c1", "carol", true).unwrap();
        let rows: i64 = s.conn.query_row("SELECT COUNT(*) FROM community_members", [], |r| r.get(0)).unwrap();
        assert_eq!(rows, 0);
    }

    #[test]
    fn channel_messages_wait_in_order_until_sent() {
        let s = Store::open_in_memory(&random_key()).unwrap();
        let c = StoredCommunity { id: "c1".into(), server: "srv".into(), name: "Hikes".into(), relay: None, last_event: 0 };
        s.add_community(&c, None, 1).unwrap();
        let m = |nonce: &str, channel: &str| WaitingMessage {
            nonce: nonce.into(),
            community: "c1".into(),
            channel: channel.into(),
            body: format!("Message {nonce}"),
            reply_to: None,
            files: vec![crate::OutgoingFile { path: Some("a.png".into()), data: None, name: None, mime: None, width: Some(2), height: None, thumb: None }],
            mentions: vec!["bob".into()],
            sent_at: 5,
            error: None,
        };
        for (n, channel) in [("z", "general"), ("a", "general"), ("m", "trips")] {
            s.put_waiting(&m(n, channel)).unwrap();
        }
        assert_eq!(s.waiting_messages(Some("general")).unwrap(), vec![m("z", "general"), m("a", "general")]);
        // Refused, then sent again: it keeps its place.
        assert!(s.set_waiting_error("z", Some("Slow mode is on.")).unwrap());
        assert_eq!(s.waiting_messages(None).unwrap()[0].error.as_deref(), Some("Slow mode is on."));
        s.put_waiting(&m("z", "general")).unwrap();
        assert_eq!(s.waiting_messages(None).unwrap().iter().map(|w| w.nonce.as_str()).collect::<Vec<_>>(), ["z", "a", "m"]);
        assert!(s.delete_waiting("z").unwrap() && !s.delete_waiting("z").unwrap());
        assert!(!s.set_waiting_error("z", None).unwrap(), "a deleted message doesn't come back");
        // Leaving the community takes what's left with it.
        s.remove_community("c1").unwrap();
        assert!(s.waiting_messages(None).unwrap().is_empty());
    }
}
