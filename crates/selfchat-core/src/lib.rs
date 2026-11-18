//! selfchat-core: the app's engine.
//!
//! The UI only renders; everything here runs natively. Built so far
//! (phase 1, milestone 1 groundwork):
//!
//! - identity from 24 recovery words, per-device keys certified by it
//! - signed friend links (also shown as QR codes)
//! - the SQLCipher store for contacts, chats and messages, with an outbox
//! - encrypted backup files locked with the recovery words
//!
//! Still to come in milestone 1: iroh connections with Mainline DHT and mDNS
//! lookup, and MLS (OpenMLS) groups so messages actually leave the outbox.

pub mod backup;
pub mod crypto;
pub mod error;
pub mod friend_link;
pub mod identity;
pub mod secrets;
pub mod store;
pub mod types;

use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use zeroize::{Zeroize, ZeroizeOnDrop, Zeroizing};

pub use error::{Error, Result};
use identity::{safety_code, DeviceKey, Identity, IdentityId, RecoveryWords};
use secrets::SecretStore;
use store::{ContactRow, MessageRow, Store};
pub use types::*;

const DB_FILE: &str = "selfchat.db";
const MAX_MESSAGE_CHARS: usize = 16_000;
const MAX_NAME_CHARS: usize = 64;

/// Avatar colours, picked for contacts from their key so every app agrees.
pub const AVATAR_COLORS: &[&str] = &[
    "#c8f542", "#42d6f5", "#f5a742", "#b98cff", "#ff7aa8", "#5cf2a6", "#f5e642", "#7aa2ff",
];

#[derive(Serialize, Deserialize, Zeroize, ZeroizeOnDrop)]
struct DeviceSecrets {
    words: String,
    device_key: String,
    db_key: String,
}

struct Session {
    words: RecoveryWords,
    identity: Identity,
    device: DeviceKey,
    store: Store,
}

impl Session {
    fn me(&self) -> String {
        self.identity.id().encode()
    }

    fn profile(&self) -> Result<Profile> {
        self.store.profile()?.ok_or(Error::NoAccount)
    }
}

pub struct Core {
    data_dir: PathBuf,
    secrets: Box<dyn SecretStore>,
    session: Mutex<Option<Session>>,
}

pub fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn clean_name(name: &str) -> String {
    let n: String = name.trim().chars().take(MAX_NAME_CHARS).collect();
    if n.is_empty() {
        "Me".into()
    } else {
        n
    }
}

fn color_for(id: &IdentityId) -> String {
    AVATAR_COLORS[id.0[0] as usize % AVATAR_COLORS.len()].to_string()
}

/// Both sides of a DM compute the same chat id.
fn direct_chat_id(a: &str, b: &str) -> String {
    let (lo, hi) = if a <= b { (a, b) } else { (b, a) };
    let mut h = blake3::Hasher::new_derive_key("selfchat/direct-chat-id/v1");
    h.update(lo.as_bytes());
    h.update(b"\n");
    h.update(hi.as_bytes());
    hex::encode(&h.finalize().as_bytes()[..16])
}

impl Core {
    /// Opens the engine. If this device already has an account, it is
    /// unlocked from the OS key store.
    pub fn open(data_dir: impl Into<PathBuf>, secrets: Box<dyn SecretStore>) -> Result<Self> {
        let data_dir = data_dir.into();
        std::fs::create_dir_all(&data_dir)?;
        let core = Self {
            data_dir,
            secrets,
            session: Mutex::new(None),
        };
        if let Some(raw) = core.secrets.get()? {
            let s: DeviceSecrets = serde_json::from_str(&raw)?;
            *core.lock() = Some(core.unlock(&s)?);
        }
        Ok(core)
    }

    fn lock(&self) -> MutexGuard<'_, Option<Session>> {
        self.session.lock().unwrap_or_else(|p| p.into_inner())
    }

    fn with<T>(&self, f: impl FnOnce(&Session) -> Result<T>) -> Result<T> {
        let guard = self.lock();
        let s = guard.as_ref().ok_or(Error::NoAccount)?;
        f(s)
    }

    fn unlock(&self, s: &DeviceSecrets) -> Result<Session> {
        let words = RecoveryWords::parse(&s.words)?;
        let device_key: Zeroizing<[u8; 32]> = Zeroizing::new(
            hex::decode(&s.device_key)
                .ok()
                .and_then(|b| b.try_into().ok())
                .ok_or(Error::Crypto)?,
        );
        let db_key: Zeroizing<[u8; 32]> = Zeroizing::new(
            hex::decode(&s.db_key)
                .ok()
                .and_then(|b| b.try_into().ok())
                .ok_or(Error::Crypto)?,
        );
        Ok(Session {
            identity: words.identity(),
            device: DeviceKey::from_bytes(&device_key),
            store: Store::open(&self.data_dir.join(DB_FILE), &db_key)?,
            words,
        })
    }

    /// Starts a fresh device session for `words`, replacing any local data
    /// that has no profile yet.
    fn start_session(&self, words: RecoveryWords) -> Result<Session> {
        let device = DeviceKey::generate();
        let db_key = crypto::random_key();
        let db_path = self.data_dir.join(DB_FILE);
        for ext in ["", "-wal", "-shm"] {
            let p = PathBuf::from(format!("{}{ext}", db_path.display()));
            if p.exists() {
                std::fs::remove_file(p)?;
            }
        }
        let secrets = DeviceSecrets {
            words: words.phrase().to_string(),
            device_key: hex::encode(*device.to_bytes()),
            db_key: hex::encode(*db_key),
        };
        let session = Session {
            identity: words.identity(),
            store: Store::open(&db_path, &db_key)?,
            device,
            words,
        };
        self.secrets.set(&serde_json::to_string(&secrets)?)?;
        Ok(session)
    }

    fn ensure_no_account(&self) -> Result<()> {
        if let Some(s) = self.lock().as_ref() {
            if s.store.profile()?.is_some() {
                return Err(Error::AccountExists);
            }
        }
        Ok(())
    }

    // Account ---------------------------------------------------------------

    pub fn state(&self) -> Result<AppState> {
        let guard = self.lock();
        Ok(match guard.as_ref() {
            Some(s) => AppState {
                profile: s.store.profile()?,
                settings: s.store.settings()?,
            },
            None => AppState {
                profile: None,
                settings: Settings::default(),
            },
        })
    }

    /// First run: makes keys and recovery words.
    pub fn create_account(&self, name: &str, color: &str) -> Result<NewAccount> {
        self.ensure_no_account()?;
        let words = RecoveryWords::generate();
        let session = self.start_session(words)?;
        let profile = Profile {
            identity_id: session.me(),
            name: clean_name(name),
            color: color.to_owned(),
            recovery_saved: false,
            created_at: now_ms(),
        };
        session.store.put_profile(&profile)?;
        session.store.put_settings(&Settings::default())?;
        let words = session.words.words();
        *self.lock() = Some(session);
        Ok(NewAccount { profile, words })
    }

    /// Restores an account from its recovery words, optionally with history
    /// from a backup file.
    pub fn restore_account(
        &self,
        words: &str,
        name: &str,
        color: &str,
        backup_file: Option<&Path>,
    ) -> Result<Profile> {
        self.ensure_no_account()?;
        let words = RecoveryWords::parse(words)?;
        let data = match backup_file {
            Some(p) => {
                let data = backup::read(p, &words)?;
                if data.profile.identity_id != words.identity().id().encode() {
                    return Err(Error::BackupLocked);
                }
                Some(data)
            }
            None => None,
        };
        let session = self.start_session(words)?;
        match data {
            Some(d) => d.apply(&session.store)?,
            None => {
                session.store.put_profile(&Profile {
                    identity_id: session.me(),
                    name: clean_name(name),
                    color: color.to_owned(),
                    // They just typed the words in, so they have them.
                    recovery_saved: true,
                    created_at: now_ms(),
                })?;
                session.store.put_settings(&Settings::default())?;
            }
        }
        let profile = session.profile()?;
        *self.lock() = Some(session);
        Ok(profile)
    }

    pub fn recovery_words(&self) -> Result<Vec<String>> {
        self.with(|s| Ok(s.words.words()))
    }

    /// Writes the recovery words to a plain text file the user chose, for
    /// "Save as a file". The file is not encrypted: it is the key.
    pub fn save_recovery_words(&self, path: &Path) -> Result<()> {
        self.with(|s| {
            let mut text = String::from(
                "selfchat recovery words\n\n\
                 Keep this somewhere safe and private. These words are the only way back\n\
                 into your account, and anyone who has them can open it.\n\n",
            );
            for (i, w) in s.words.words().iter().enumerate() {
                text.push_str(&format!("{:>2}. {w}\n", i + 1));
            }
            let text = Zeroizing::new(text);
            std::fs::write(path, text.as_bytes())?;
            Ok(())
        })
    }

    pub fn confirm_recovery_saved(&self) -> Result<Profile> {
        self.with(|s| {
            let mut p = s.profile()?;
            p.recovery_saved = true;
            s.store.put_profile(&p)?;
            Ok(p)
        })
    }

    pub fn update_profile(&self, name: &str, color: &str) -> Result<Profile> {
        self.with(|s| {
            let mut p = s.profile()?;
            p.name = clean_name(name);
            p.color = color.to_owned();
            s.store.put_profile(&p)?;
            Ok(p)
        })
    }

    pub fn update_settings(&self, settings: Settings) -> Result<Settings> {
        self.with(|s| {
            s.store.put_settings(&settings)?;
            Ok(settings)
        })
    }

    /// The identity key and this device's certificate, for "Show details".
    pub fn device_certificate(&self) -> Result<identity::DeviceCert> {
        self.with(|s| Ok(s.identity.certify(&s.device, s.profile()?.created_at)))
    }

    // Friends ---------------------------------------------------------------

    pub fn friend_link(&self) -> Result<String> {
        self.with(|s| {
            let p = s.profile()?;
            Ok(friend_link::encode(&s.identity, &s.device, &p.name, now_ms()))
        })
    }

    /// Adds a friend from their link and opens the DM with them.
    pub fn add_friend(&self, link: &str) -> Result<ChatSummary> {
        let link = friend_link::decode(link)?;
        self.with(|s| {
            let me = s.me();
            let them = link.identity.encode();
            if them == me {
                return Err(Error::OwnFriendLink);
            }
            let now = now_ms();
            let mut row = s.store.contact(&them)?.unwrap_or(ContactRow {
                identity_id: them.clone(),
                name: link.name.clone(),
                color: color_for(&link.identity),
                devices: Vec::new(),
                added_at: now,
            });
            row.name = link.name.clone();
            let dev = link.device.encode();
            if !row.devices.contains(&dev) {
                row.devices.push(dev);
            }
            let chat_id = direct_chat_id(&me, &them);
            s.store.transaction(|st| {
                st.put_contact(&row)?;
                st.ensure_chat(&chat_id, ChatKind::Direct, &[&me, &them], now)
            })?;
            self.summary(s, &chat_id)
        })
    }

    pub fn contacts(&self) -> Result<Vec<Contact>> {
        self.with(|s| {
            let me = s.identity.id();
            s.store
                .contacts()?
                .into_iter()
                .map(|c| Ok(to_contact(&me, c)))
                .collect()
        })
    }

    // Chats -----------------------------------------------------------------

    fn summary(&self, s: &Session, chat_id: &str) -> Result<ChatSummary> {
        let me_id = s.identity.id();
        let me = me_id.encode();
        let chat = s
            .store
            .chats()?
            .into_iter()
            .find(|c| c.id == chat_id)
            .ok_or(Error::UnknownChat)?;
        let members = chat
            .members
            .iter()
            .filter(|m| **m != me)
            .filter_map(|m| s.store.contact(m).transpose())
            .map(|c| c.map(|c| to_contact(&me_id, c)))
            .collect::<Result<Vec<_>>>()?;
        let kind = if chat.kind == "group" { ChatKind::Group } else { ChatKind::Direct };
        let title = chat.title.clone().unwrap_or_else(|| {
            members
                .iter()
                .map(|m| m.name.as_str())
                .collect::<Vec<_>>()
                .join(", ")
        });
        Ok(ChatSummary {
            id: chat.id.clone(),
            kind,
            title,
            members,
            last_message: s.store.last_message(&chat.id)?.map(|m| m.into_message(&me)),
            unread: s.store.unread_count(&chat.id, &me)?,
        })
    }

    pub fn chats(&self) -> Result<Vec<ChatSummary>> {
        self.with(|s| {
            s.store
                .chats()?
                .iter()
                .map(|c| self.summary(s, &c.id))
                .collect()
        })
    }

    pub fn messages(&self, chat_id: &str, before: Option<i64>, limit: u32) -> Result<Vec<Message>> {
        self.with(|s| {
            if !s.store.chat_exists(chat_id)? {
                return Err(Error::UnknownChat);
            }
            let me = s.me();
            Ok(s.store
                .messages(chat_id, before, limit.clamp(1, 500))?
                .into_iter()
                .map(|m| m.into_message(&me))
                .collect())
        })
    }

    /// Saves the message to the outbox. It shows "Waiting" until the
    /// transport delivers it.
    pub fn send_message(&self, chat_id: &str, body: &str) -> Result<Message> {
        let body = body.trim();
        if body.is_empty() {
            return Err(Error::EmptyMessage);
        }
        let body: String = body.chars().take(MAX_MESSAGE_CHARS).collect();
        self.with(|s| {
            if !s.store.chat_exists(chat_id)? {
                return Err(Error::UnknownChat);
            }
            let me = s.me();
            let row = MessageRow {
                id: uuid::Uuid::new_v4().to_string(),
                chat_id: chat_id.to_owned(),
                author_id: me.clone(),
                body,
                sent_at: now_ms(),
                status: MessageStatus::Waiting.as_str().into(),
            };
            s.store.put_message(&row)?;
            s.store.mark_read(chat_id, row.sent_at)?;
            Ok(row.into_message(&me))
        })
    }

    pub fn mark_read(&self, chat_id: &str) -> Result<()> {
        self.with(|s| s.store.mark_read(chat_id, now_ms()))
    }

    // Connection check -------------------------------------------------------

    pub fn connection_check(&self) -> Result<Vec<CheckItem>> {
        self.with(|s| {
            let settings = s.store.settings()?;
            let not_yet = |id: &str, label: &str, detail: &str| CheckItem {
                id: id.into(),
                label: label.into(),
                state: CheckState::NotYet,
                detail: detail.into(),
                fix: None,
            };
            Ok(vec![
                CheckItem {
                    id: "keys".into(),
                    label: "Your account is on this device".into(),
                    state: CheckState::Ok,
                    detail: "Your keys are in this device's secure storage.".into(),
                    fix: None,
                },
                not_yet(
                    "reach",
                    "Friends can reach you",
                    "Direct connections arrive in the next update. Messages wait in your outbox until then.",
                ),
                not_yet("calls", "Calls work", "Calls arrive in a later update."),
                if settings.personal_node {
                    not_yet(
                        "node",
                        "Personal node is online",
                        "Running a personal node on this PC arrives in a later update.",
                    )
                } else {
                    CheckItem {
                        id: "node".into(),
                        label: "Personal node".into(),
                        state: CheckState::Warning,
                        detail: "Without one, messages wait until you and your friend are both online.".into(),
                        fix: Some("Set one up".into()),
                    }
                },
            ])
        })
    }

    // Backups ----------------------------------------------------------------

    pub fn export_backup(&self, path: &Path) -> Result<()> {
        self.with(|s| backup::write(path, &s.words, &backup::BackupData::collect(&s.store)?))
    }
}

fn to_contact(me: &IdentityId, c: ContactRow) -> Contact {
    let them = IdentityId::decode(&c.identity_id);
    Contact {
        safety_code: them.map(|t| safety_code(me, &t)).unwrap_or_default(),
        identity_id: c.identity_id,
        name: c.name,
        color: c.color,
        added_at: c.added_at,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use secrets::MemorySecrets;
    use std::sync::Arc;

    /// Lets a test reopen a Core with the same secrets, like an app restart.
    #[derive(Clone, Default)]
    struct Shared(Arc<MemorySecrets>);
    impl SecretStore for Shared {
        fn get(&self) -> Result<Option<Zeroizing<String>>> {
            self.0.get()
        }
        fn set(&self, v: &str) -> Result<()> {
            self.0.set(v)
        }
        fn delete(&self) -> Result<()> {
            self.0.delete()
        }
    }

    fn core(dir: &Path) -> (Core, Shared) {
        let secrets = Shared::default();
        (Core::open(dir, Box::new(secrets.clone())).unwrap(), secrets)
    }

    #[test]
    fn first_run_then_restart_keeps_everything() {
        let dir = tempfile::tempdir().unwrap();
        let (core, secrets) = core(dir.path());
        assert!(core.state().unwrap().profile.is_none());
        let acct = core.create_account("  Adam ", "#c8f542").unwrap();
        assert_eq!(acct.profile.name, "Adam");
        assert_eq!(acct.words.len(), 24);
        assert!(!acct.profile.recovery_saved);
        assert!(matches!(core.create_account("x", "#fff"), Err(Error::AccountExists)));
        core.confirm_recovery_saved().unwrap();
        drop(core);

        let again = Core::open(dir.path(), Box::new(secrets)).unwrap();
        let p = again.state().unwrap().profile.unwrap();
        assert_eq!(p.identity_id, acct.profile.identity_id);
        assert!(p.recovery_saved);
    }

    #[test]
    fn add_friend_and_send() {
        let (a_dir, b_dir) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let (a, _) = core(a_dir.path());
        let (b, _) = core(b_dir.path());
        a.create_account("Adam", "#c8f542").unwrap();
        b.create_account("Thando", "#42d6f5").unwrap();

        assert!(matches!(a.add_friend(&a.friend_link().unwrap()), Err(Error::OwnFriendLink)));
        let chat_a = a.add_friend(&b.friend_link().unwrap()).unwrap();
        let chat_b = b.add_friend(&a.friend_link().unwrap()).unwrap();
        assert_eq!(chat_a.id, chat_b.id, "both sides agree on the DM id");
        assert_eq!(chat_a.title, "Thando");
        assert_eq!(
            chat_a.members[0].safety_code,
            chat_b.members[0].safety_code,
            "both sides see the same safety code"
        );

        let m = a.send_message(&chat_a.id, " hello ").unwrap();
        assert_eq!(m.body, "hello");
        assert!(m.mine);
        assert_eq!(m.status, MessageStatus::Waiting);
        assert!(matches!(a.send_message(&chat_a.id, "   "), Err(Error::EmptyMessage)));
        assert!(matches!(a.send_message("nope", "hi"), Err(Error::UnknownChat)));
        let chats = a.chats().unwrap();
        assert_eq!(chats[0].last_message.as_ref().unwrap().id, m.id);
        assert_eq!(a.messages(&chat_a.id, None, 50).unwrap().len(), 1);
    }

    #[test]
    fn backup_restores_on_a_new_device() {
        let (dir, dir2) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let (a, _) = core(dir.path());
        let (b, _) = core(dir2.path());
        let acct = a.create_account("Adam", "#c8f542").unwrap();
        b.create_account("Thando", "#42d6f5").unwrap();
        let chat = a.add_friend(&b.friend_link().unwrap()).unwrap();
        a.send_message(&chat.id, "remember me").unwrap();
        let file = dir.path().join("my.selfchat-backup");
        a.export_backup(&file).unwrap();

        // Wrong words cannot open it.
        let other = RecoveryWords::generate().phrase();
        let fresh_dir = tempfile::tempdir().unwrap();
        let (fresh, _) = core(fresh_dir.path());
        assert!(matches!(
            fresh.restore_account(&other, "x", "#fff", Some(&file)),
            Err(Error::BackupLocked)
        ));

        let new_dir = tempfile::tempdir().unwrap();
        let (restored, _) = core(new_dir.path());
        let p = restored
            .restore_account(&acct.words.join(" "), "ignored", "#fff", Some(&file))
            .unwrap();
        assert_eq!(p.identity_id, acct.profile.identity_id);
        assert_eq!(p.name, "Adam");
        let msgs = restored.messages(&chat.id, None, 10).unwrap();
        assert_eq!(msgs[0].body, "remember me");
        assert!(msgs[0].mine);
    }

    #[test]
    fn restore_without_backup_gives_same_identity() {
        let (d1, d2) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let (a, _) = core(d1.path());
        let acct = a.create_account("Adam", "#c8f542").unwrap();
        let (b, _) = core(d2.path());
        let p = b
            .restore_account(&acct.words.join(" "), "Adam", "#c8f542", None)
            .unwrap();
        assert_eq!(p.identity_id, acct.profile.identity_id);
        assert!(p.recovery_saved);
    }
}
