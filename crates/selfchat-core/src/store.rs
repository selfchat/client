//! The local database: SQLite encrypted with SQLCipher, one file per device.
//! The key is random per device and lives in the OS key store, never on disk.

use std::path::Path;

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

use crate::error::Result;
use crate::types::{ChatKind, Message, MessageStatus, Profile, Settings};

const SCHEMA_VERSION: i64 = 1;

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

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ContactRow {
    pub identity_id: String,
    pub name: String,
    pub color: String,
    pub devices: Vec<String>,
    pub added_at: i64,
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

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct MessageRow {
    pub id: String,
    pub chat_id: String,
    pub author_id: String,
    pub body: String,
    pub sent_at: i64,
    pub status: String,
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
        }
    }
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
        conn.execute_batch(&format!("PRAGMA key = \"x'{}'\";", hex::encode(key)))?;
        // Fails here, not later, if the key is wrong.
        conn.query_row("SELECT count(*) FROM sqlite_master", [], |_| Ok(()))?;
        conn.execute_batch("PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;")?;
        let store = Self { conn };
        store.migrate()?;
        Ok(store)
    }

    fn migrate(&self) -> Result<()> {
        let version: i64 = self.conn.query_row("PRAGMA user_version", [], |r| r.get(0))?;
        if version < 1 {
            self.conn.execute_batch(MIGRATION_1)?;
        }
        self.conn
            .execute_batch(&format!("PRAGMA user_version = {SCHEMA_VERSION};"))?;
        Ok(())
    }

    // Profile ---------------------------------------------------------------

    pub fn profile(&self) -> Result<Option<Profile>> {
        Ok(self
            .conn
            .query_row(
                "SELECT identity_id, name, color, recovery_saved, created_at FROM profile WHERE id = 1",
                [],
                |r| {
                    Ok(Profile {
                        identity_id: r.get(0)?,
                        name: r.get(1)?,
                        color: r.get(2)?,
                        recovery_saved: r.get(3)?,
                        created_at: r.get(4)?,
                    })
                },
            )
            .optional()?)
    }

    pub fn put_profile(&self, p: &Profile) -> Result<()> {
        self.conn.execute(
            "INSERT INTO profile (id, identity_id, name, color, recovery_saved, created_at)
             VALUES (1, ?1, ?2, ?3, ?4, ?5)
             ON CONFLICT(id) DO UPDATE SET identity_id = ?1, name = ?2, color = ?3,
                recovery_saved = ?4, created_at = ?5",
            params![p.identity_id, p.name, p.color, p.recovery_saved, p.created_at],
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
            Some(j) => serde_json::from_str(&j)?,
            None => Settings::default(),
        })
    }

    pub fn put_settings(&self, s: &Settings) -> Result<()> {
        self.conn.execute(
            "INSERT INTO settings (id, json) VALUES (1, ?1)
             ON CONFLICT(id) DO UPDATE SET json = ?1",
            params![serde_json::to_string(s)?],
        )?;
        Ok(())
    }

    // Contacts --------------------------------------------------------------

    pub fn contacts(&self) -> Result<Vec<ContactRow>> {
        let mut stmt = self.conn.prepare(
            "SELECT identity_id, name, color, devices, added_at FROM contacts ORDER BY name COLLATE NOCASE",
        )?;
        let rows = stmt.query_map([], contact_from_row)?;
        rows.map(|r| r.map_err(Into::into)).collect()
    }

    pub fn contact(&self, identity_id: &str) -> Result<Option<ContactRow>> {
        Ok(self
            .conn
            .query_row(
                "SELECT identity_id, name, color, devices, added_at FROM contacts WHERE identity_id = ?1",
                [identity_id],
                contact_from_row,
            )
            .optional()?)
    }

    pub fn put_contact(&self, c: &ContactRow) -> Result<()> {
        self.conn.execute(
            "INSERT INTO contacts (identity_id, name, color, devices, added_at)
             VALUES (?1, ?2, ?3, ?4, ?5)
             ON CONFLICT(identity_id) DO UPDATE SET name = ?2, devices = ?4",
            params![
                c.identity_id,
                c.name,
                c.color,
                serde_json::to_string(&c.devices)?,
                c.added_at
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
            "INSERT INTO messages (id, chat_id, author_id, body, sent_at, status)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)
             ON CONFLICT(id) DO UPDATE SET status = ?6",
            params![m.id, m.chat_id, m.author_id, m.body, m.sent_at, m.status],
        )?;
        Ok(())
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
            "SELECT id, chat_id, author_id, body, sent_at, status FROM messages
             WHERE chat_id = ?1 AND sent_at < ?2
             ORDER BY sent_at DESC, id DESC LIMIT ?3",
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
            "SELECT id, chat_id, author_id, body, sent_at, status FROM messages ORDER BY sent_at",
        )?;
        let rows = stmt.query_map([], message_from_row)?;
        rows.map(|r| r.map_err(Into::into)).collect()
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

fn contact_from_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<ContactRow> {
    let devices: String = r.get(3)?;
    Ok(ContactRow {
        identity_id: r.get(0)?,
        name: r.get(1)?,
        color: r.get(2)?,
        devices: serde_json::from_str(&devices).unwrap_or_default(),
        added_at: r.get(4)?,
    })
}

fn message_from_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<MessageRow> {
    Ok(MessageRow {
        id: r.get(0)?,
        chat_id: r.get(1)?,
        author_id: r.get(2)?,
        body: r.get(3)?,
        sent_at: r.get(4)?,
        status: r.get(5)?,
    })
}

#[cfg(test)]
mod tests {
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
            })
            .unwrap();
        }
        let page = s.messages("c", Some(4), 2).unwrap();
        assert_eq!(page.iter().map(|m| m.sent_at).collect::<Vec<_>>(), vec![2, 3]);
        assert_eq!(s.unread_count("c", "me").unwrap(), 2);
        s.mark_read("c", 4).unwrap();
        assert_eq!(s.unread_count("c", "me").unwrap(), 0);
    }
}
