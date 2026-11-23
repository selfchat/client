//! Freeing space: deleting files others sent you from this device, picked
//! by hand or on a schedule (older than a while, optionally only big ones).
//! Only this device's copy goes; the file can be downloaded again while
//! someone still has it. Files you sent and files in pinned messages stay.

use std::collections::{HashMap, HashSet};

use serde::{Deserialize, Serialize};

use crate::{now_ms, Core, CoreEvent, Result};

/// Meta key.
const KEY: &str = "file_cleanup";
const DAY_MS: i64 = 24 * 60 * 60 * 1000;

/// Cleaning up files on this device by itself.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase", default)]
pub struct FileCleanup {
    /// Delete received files older than this many days; 0 never.
    pub older_than_days: u32,
    /// Only files at least this big (bytes); 0 any size.
    pub min_bytes: u64,
    /// When it last ran (ms), and what it freed.
    pub last_run: i64,
    pub last_freed: u64,
}

impl Core {
    /// How files are cleaned up on this device.
    pub fn file_cleanup(&self) -> Result<FileCleanup> {
        self.with(|s| Ok(s.store.meta(KEY)?.and_then(|j| serde_json::from_str(&j).ok()).unwrap_or_default()))
    }

    /// Changes the schedule; the next check runs it.
    pub fn set_file_cleanup(&self, older_than_days: u32, min_bytes: u64) -> Result<FileCleanup> {
        let mut c = self.file_cleanup()?;
        c.older_than_days = older_than_days.min(3650);
        c.min_bytes = min_bytes;
        c.last_run = 0;
        self.with(|s| s.store.set_meta(KEY, &serde_json::to_string(&c)?))?;
        Ok(c)
    }

    /// Runs the schedule when it's on and a day has passed since it last
    /// ran (or now, with `force`). Returns the bytes freed.
    pub fn clean_up_files(&self, force: bool) -> Result<u64> {
        let mut c = self.file_cleanup()?;
        let now = now_ms();
        if c.older_than_days == 0 || (!force && now - c.last_run < DAY_MS) {
            return Ok(0);
        }
        let before = now - i64::from(c.older_than_days) * DAY_MS;
        let freed = self.remove_received(|sent_at, size| sent_at < before && size >= c.min_bytes, None)?;
        c.last_run = now;
        c.last_freed = freed;
        self.with(|s| s.store.set_meta(KEY, &serde_json::to_string(&c)?))?;
        Ok(freed)
    }

    /// Deletes these files from this device (attachment ids). Files you sent
    /// and files in pinned messages are skipped. Returns the bytes freed.
    pub fn remove_files(&self, attachment_ids: &[String]) -> Result<u64> {
        let only: HashSet<&str> = attachment_ids.iter().map(String::as_str).collect();
        self.remove_received(|_, _| true, Some(&only))
    }

    /// Deletes every file others sent you from this device.
    pub fn clear_received_files(&self) -> Result<u64> {
        self.remove_received(|_, _| true, None)
    }

    /// Deletes received files on this device that `pick` chooses (by the
    /// message's time and the file's size), within `only` when given.
    fn remove_received(&self, pick: impl Fn(i64, u64) -> bool, only: Option<&HashSet<&str>>) -> Result<u64> {
        let picked: HashMap<String, String> = self.with(|s| {
            let me = s.me();
            let rows = s.store.messages_with_files(u32::MAX)?;
            let pinned: HashSet<String> = s.store.all_pins()?.into_iter().map(|(_, m, _, _)| m).collect();
            // A file you sent, or one that's pinned anywhere, stays.
            let keep: HashSet<&str> = rows
                .iter()
                .filter(|r| r.author_id == me || pinned.contains(&r.id))
                .flat_map(|r| r.attachments.iter().map(|a| a.id.as_str()))
                .collect();
            Ok(rows
                .iter()
                .filter(|r| r.author_id != me)
                .flat_map(|r| r.attachments.iter().map(move |a| (r, a)))
                .filter(|(r, a)| {
                    !keep.contains(a.id.as_str()) && only.is_none_or(|o| o.contains(a.id.as_str())) && pick(r.sent_at, a.size)
                })
                .map(|(r, a)| (a.id.clone(), r.chat_id.clone()))
                .collect())
        })?;
        let mut freed = 0;
        let mut chats = HashSet::new();
        for (id, chat) in &picked {
            if !self.has_blob(id) {
                continue;
            }
            self.with(|s| s.store.set_cleared(id, true))?;
            freed += self.remove_blob_counting(id);
            chats.insert(chat.clone());
        }
        for chat_id in chats {
            self.emit(CoreEvent::Messages { chat_id });
        }
        self.emit(CoreEvent::Chats);
        Ok(freed)
    }
}

#[cfg(test)]
mod tests {
    use base64::Engine;

    use crate::tests::core;
    use crate::{OutgoingFile, SendOptions};

    fn file(text: &str) -> OutgoingFile {
        OutgoingFile {
            data: Some(base64::engine::general_purpose::STANDARD.encode(text)),
            name: Some("notes.txt".into()),
            path: None,
            mime: None,
            width: None,
            height: None,
            thumb: None,
        }
    }

    #[test]
    fn only_picked_received_files_go_and_sent_ones_stay() {
        let (dir, dir2) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let (a, _) = core(dir.path());
        let (b, _) = core(dir2.path());
        a.create_account("Alice", "#c8f542").unwrap();
        b.create_account("Bob", "#42d6f5").unwrap();
        let chat = a.add_friend(&b.friend_link().unwrap().full).unwrap();
        let mine = a.send_message_with(&chat.id, "", SendOptions { files: vec![file("tent, torch")], ..Default::default() }).unwrap();
        let id = mine.attachments[0].id.clone();
        // Your own file is never removed, by hand or on a schedule.
        assert_eq!(a.remove_files(std::slice::from_ref(&id)).unwrap(), 0);
        a.set_file_cleanup(7, 0).unwrap();
        assert_eq!(a.clean_up_files(true).unwrap(), 0);
        assert!(a.has_blob(&id));
        let c = a.file_cleanup().unwrap();
        assert_eq!(c.older_than_days, 7);
        assert!(c.last_run > 0);
        // Ran today: it waits a day unless asked.
        assert_eq!(a.clean_up_files(false).unwrap(), 0);
    }
}
