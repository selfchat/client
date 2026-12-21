//! selfchat-core: the app's engine.
//!
//! The UI only renders; everything here runs natively.
//!
//! - identity from 24 recovery words, per-device keys certified by it
//!   (formats from `selfchat-proto`)
//! - signed friend links (also shown as QR codes)
//! - the SQLCipher store for contacts, chats, messages and MLS state
//! - MLS (OpenMLS) for 1:1 and group chats, every device a member ([`mls`])
//! - delivery over iroh, found through the Mainline DHT and mDNS ([`net`])
//! - encrypted backups locked with the recovery words, kept in files, on
//!   mailbox servers and in storage you add (`backup_storage`)

pub mod audio;
pub mod backup;
mod backup_storage;
mod calls;
mod cleanup;
pub mod communities;
pub mod crypto;
mod devices;
mod connection_check;
mod files;
mod game;
mod gif_key;
mod groups;
mod invites;
mod first;
mod formatting;
mod lock;
pub mod preview;
mod rich;
pub mod error;
mod messaging;
mod people;
mod recovery;
mod keys;
mod vouches;
pub mod wake;
pub use recovery::{FriendRecovery, HelpCheck, RecoveryFriend};
pub use backup_storage::{
    find_storage_backups, BackupSchedule, BackupSignIn, BackupStorage, BackupStorageKind, FoundBackup, S3Keys, S3Location,
    S3Provider, SignInClient, StorageSignIn, DEFAULT_KEEP,
};
mod tidy;
mod mail;
mod mailboxes;
mod mailbox_sync;
mod siblings;
pub use mailboxes::{HeldFor, MailboxOfferInfo};
mod open_sign_up;
mod own;
mod wallpaper;
pub use people::SEND_TIMEOUT_MS;
pub use lock::AppLock;
pub use cleanup::FileCleanup;
pub use invites::{MAX_INVITE_MESSAGES, MAX_PENDING_REQUESTS, MAX_REQUEST_MESSAGES};
pub mod mls;
pub mod net;
pub mod secrets;
pub mod store;
pub mod types;
mod words_guard;

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use zeroize::{Zeroize, ZeroizeOnDrop, Zeroizing};

pub use error::{Error, Result};
pub use formatting::plain_text;
pub use selfchat_proto::{friend_link, identity};
use identity::{safety_code, DeviceCert, DeviceKey, Identity, IdentityId, RecoveryWords};
use secrets::SecretStore;
use store::{ContactRow, Store};
pub use types::*;
pub use devices::{this_device_name, AddDeviceSetup};
pub use files::{BlobWant, MAX_FILE_BYTES};

const DB_FILE: &str = "selfchat.db";
pub(crate) const MAX_MESSAGE_CHARS: usize = 16_000;
const MAX_NAME_CHARS: usize = 64;
const MAX_TITLE_CHARS: usize = 80;
/// What a friend is called until their name arrives.
const NEW_FRIEND: &str = "New friend";

/// Avatar colours, picked for contacts from their key so every app agrees.
pub const AVATAR_COLORS: &[&str] = &[
    "#c8f542", "#42d6f5", "#f5a742", "#b98cff", "#ff7aa8", "#5cf2a6", "#f5e642", "#7aa2ff",
];

#[derive(Serialize, Deserialize, Zeroize, ZeroizeOnDrop)]
struct DeviceSecrets {
    words: String,
    device_key: String,
    db_key: String,
    /// When this device's key was made, for its certificate.
    #[serde(default)]
    device_created: i64,
    /// The words you replaced, kept for a while so mail sent to the old
    /// key still opens and the old key's record can say where you moved.
    #[serde(default)]
    retired_words: Option<String>,
}

struct Session {
    words: RecoveryWords,
    /// The words before you last replaced them (see [`keys`]).
    retired: Option<RecoveryWords>,
    identity: Identity,
    device: DeviceKey,
    /// This device's certificate, signed by the identity.
    cert: DeviceCert,
    store: Store,
    mls: mls::Mls,
}

impl Session {
    fn me(&self) -> String {
        self.identity.id().encode()
    }

    fn my_device(&self) -> String {
        self.device.public().encode()
    }

    fn profile(&self) -> Result<Profile> {
        self.store.profile()?.ok_or(Error::NoAccount)
    }

    /// Saves OpenMLS state after it changes.
    fn save_mls(&self) -> Result<()> {
        self.store.put_mls_state(&self.mls.snapshot())
    }
}

type EventSink = Arc<dyn Fn(CoreEvent) + Send + Sync>;
type WakeHook = Arc<dyn Fn() + Send + Sync>;

pub struct Core {
    data_dir: PathBuf,
    secrets: Box<dyn SecretStore>,
    session: Mutex<Option<Session>>,
    /// Held from checking that there's no account until the new one is in
    /// place, so two setups (create, restore, link) cannot overlap: the second
    /// would delete the first's database and overwrite its keys.
    setup: Mutex<()>,
    events: Mutex<Option<EventSink>>,
    wake: Mutex<Option<WakeHook>>,
    network: Mutex<NetworkStatus>,
    /// This device's home relay, for friend links.
    relay_url: Mutex<Option<String>>,
    /// (device, relay URL) hints from friend links, for the network layer.
    hints: Mutex<Vec<(String, String)>>,
    /// Friends whose devices to look up on the DHT right away.
    lookups: Mutex<Vec<String>>,
    /// Key packages handed out this hour: by who asked, and in all.
    key_packages_given: Mutex<KeyPackageLimit>,
    /// Friends' presence and when it expires.
    presence: Mutex<std::collections::HashMap<String, (Presence, i64)>>,
    /// The game you're playing, and friends'.
    pub(crate) games: game::Games,
    /// No input in the app for a while: shows as Away.
    idle: Mutex<bool>,
    /// (chat, friend) → until when they count as typing.
    typing: Mutex<std::collections::HashMap<(String, String), i64>>,
    /// Group calls going on, by chat: the newest word on each.
    group_calls: Mutex<std::collections::HashMap<String, calls::GroupCallState>>,
    /// Friends whose status is known: they told us, or their devices have
    /// been tried. Everyone else shows as Checking.
    checked: Mutex<std::collections::HashSet<String>>,
    /// Backups going on and asked for, and backup storage keys already read.
    backups: Mutex<backup_storage::Live>,
    /// The identity record changed and should be published again.
    republish: std::sync::atomic::AtomicBool,
    /// Mailboxes another device of yours added, to check they accept this one.
    mailbox_checks: Mutex<Vec<String>>,
    /// Offers to friends should be brought up to date.
    resync_offers: std::sync::atomic::AtomicBool,
    /// Files being fetched now.
    fetching: Mutex<std::collections::HashSet<String>>,
    /// New recovery words from another of your devices, to switch to once
    /// the request that brought them is handled.
    pending_switch: Mutex<Option<(RecoveryWords, selfchat_proto::key_change::KeyChange)>>,
    /// The account whose words friends' help just rebuilt, so signing in
    /// with them is noted as that.
    helped: Mutex<Option<String>>,
    /// Large files you asked to download.
    wanted: Mutex<std::collections::HashSet<String>>,
    /// Files that should be here and aren't yet, as the fetching last
    /// counted them (for "Bringing your files to this device").
    files_left: std::sync::atomic::AtomicU32,
    /// While a woken app collects mail without a screen: the incoming
    /// messages so far, for its notifications (see [`wake`]).
    incoming_tap: Mutex<Option<Vec<CoreEvent>>>,
}

/// A friend counts as typing for this long after their last signal.
const TYPING_FOR_MS: i64 = 6_000;

pub fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// Key packages are made on request, each stored until used, so asking
/// for them without end would fill the database and slow the app. Each
/// hour: friends and your own devices may have 60 each, anyone else 5
/// each, and everyone else together 100.
#[derive(Default)]
pub(crate) struct KeyPackageLimit {
    hour: i64,
    by: std::collections::HashMap<String, u32>,
    strangers: u32,
}

impl KeyPackageLimit {
    const PER_FRIEND: u32 = 60;
    const PER_STRANGER: u32 = 5;
    const ALL_STRANGERS: u32 = 100;

    /// Whether `who` may have another key package now, counting it if so.
    pub(crate) fn take(&mut self, who: &str, friend: bool, now: i64) -> bool {
        let hour = now / 3_600_000;
        if hour != self.hour {
            *self = Self { hour, ..Self::default() };
        }
        let n = self.by.entry(who.to_owned()).or_default();
        let ok = if friend { *n < Self::PER_FRIEND } else { *n < Self::PER_STRANGER && self.strangers < Self::ALL_STRANGERS };
        if ok {
            *n += 1;
            if !friend {
                self.strangers += 1;
            }
        }
        ok
    }
}

/// A colour someone sent: only `#rrggbb`, so nothing else reaches styles.
pub(crate) fn clean_color(color: &str) -> Option<String> {
    let c = color.trim();
    (c.len() == 7 && c.starts_with('#') && c[1..].bytes().all(|b| b.is_ascii_hexdigit())).then(|| c.to_ascii_lowercase())
}

/// A name as shown: trimmed, without control or invisible characters (so
/// nobody can look like someone else in a group), and not too long.
fn clean_name(name: &str) -> String {
    let visible: String = name.chars().filter(|c| !c.is_control() && !rich::is_invisible(*c)).collect();
    let n: String = visible.trim().chars().take(MAX_NAME_CHARS).collect();
    if n.is_empty() {
        "Me".into()
    } else {
        n
    }
}

fn color_for(id: &IdentityId) -> String {
    AVATAR_COLORS[id.0[0] as usize % AVATAR_COLORS.len()].to_string()
}

/// Both sides of a DM compute the same chat id. After someone replaces
/// their recovery words the chat keeps the id it had: find it with
/// [`Core::direct_chat_with`].
fn direct_chat_id(a: &str, b: &str) -> String {
    let (lo, hi) = if a <= b { (a, b) } else { (b, a) };
    let mut h = blake3::Hasher::new_derive_key("selfchat/direct-chat-id/v1");
    h.update(lo.as_bytes());
    h.update(b"\n");
    h.update(hi.as_bytes());
    hex::encode(&h.finalize().as_bytes()[..16])
}

fn key32(hex_str: &str) -> Result<Zeroizing<[u8; 32]>> {
    Ok(Zeroizing::new(
        hex::decode(hex_str)
            .ok()
            .and_then(|b| b.try_into().ok())
            .ok_or(Error::Crypto)?,
    ))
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
            setup: Mutex::new(()),
            events: Mutex::new(None),
            wake: Mutex::new(None),
            network: Mutex::new(NetworkStatus::default()),
            relay_url: Mutex::new(None),
            hints: Mutex::new(Vec::new()),
            lookups: Mutex::new(Vec::new()),
            key_packages_given: Mutex::new(KeyPackageLimit::default()),
            presence: Mutex::new(std::collections::HashMap::new()),
            games: game::Games::default(),
            idle: Mutex::new(false),
            typing: Mutex::new(std::collections::HashMap::new()),
            group_calls: Mutex::new(std::collections::HashMap::new()),
            checked: Mutex::new(std::collections::HashSet::new()),
            backups: Mutex::default(),
            republish: std::sync::atomic::AtomicBool::new(false),
            mailbox_checks: Mutex::new(Vec::new()),
            resync_offers: std::sync::atomic::AtomicBool::new(false),
            fetching: Mutex::new(std::collections::HashSet::new()),
            pending_switch: Mutex::new(None),
            helped: Mutex::new(None),
            wanted: Mutex::new(std::collections::HashSet::new()),
            files_left: std::sync::atomic::AtomicU32::new(0),
            incoming_tap: Mutex::new(None),
        };
        if let Some(raw) = core.secrets.get()? {
            let s: DeviceSecrets = serde_json::from_str(&raw)?;
            let session = core.unlock(&s)?;
            // A failed notice must never keep someone out of their account.
            if let Err(e) = core.announce_update(&session) {
                tracing::debug!(error = %e, "couldn't announce the app update");
            }
            *core.lock() = Some(session);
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

    /// Where the UI hears about changes.
    pub fn set_event_sink(&self, sink: impl Fn(CoreEvent) + Send + Sync + 'static) {
        *self.events.lock().unwrap_or_else(|p| p.into_inner()) = Some(Arc::new(sink));
    }

    fn emit(&self, event: CoreEvent) {
        if matches!(event, CoreEvent::Incoming { .. }) {
            if let Some(tap) = self.incoming_tap.lock().unwrap_or_else(|p| p.into_inner()).as_mut() {
                tap.push(event.clone());
            }
        }
        let sink = self.events.lock().unwrap_or_else(|p| p.into_inner()).clone();
        if let Some(sink) = sink {
            sink(event);
        }
    }

    /// Lets the network layer know there is something new to send.
    pub(crate) fn set_wake_hook(&self, hook: impl Fn() + Send + Sync + 'static) {
        *self.wake.lock().unwrap_or_else(|p| p.into_inner()) = Some(Arc::new(hook));
    }

    /// Asks the network, if it's running, to look for mail and work to do now.
    pub fn nudge(&self) {
        self.wake();
    }

    fn wake(&self) {
        let hook = self.wake.lock().unwrap_or_else(|p| p.into_inner()).clone();
        if let Some(hook) = hook {
            hook();
        }
    }

    pub fn network_status(&self) -> NetworkStatus {
        self.network.lock().unwrap_or_else(|p| p.into_inner()).clone()
    }

    pub(crate) fn update_network(&self, f: impl FnOnce(&mut NetworkStatus)) {
        let changed = {
            let mut status = self.network.lock().unwrap_or_else(|p| p.into_inner());
            let before = status.clone();
            f(&mut status);
            *status != before
        };
        if changed {
            self.emit(CoreEvent::Network);
        }
    }

    fn unlock(&self, s: &DeviceSecrets) -> Result<Session> {
        let words = RecoveryWords::parse(&s.words)?;
        let retired = s.retired_words.as_deref().and_then(|w| RecoveryWords::parse(w).ok());
        let device = DeviceKey::from_bytes(&*key32(&s.device_key)?);
        let store = Store::open(&self.data_dir.join(DB_FILE), &*key32(&s.db_key)?)?;
        let identity = words.identity();
        let cert = identity.certify(&device, s.device_created);
        let mls = mls::Mls::new(&device, &cert, store.mls_state()?.as_deref())?;
        Ok(Session {
            identity,
            device,
            cert,
            store,
            mls,
            words,
            retired,
        })
    }

    /// Starts a fresh device session for `words`, replacing any local data
    /// that has no profile yet.
    fn start_session(&self, words: RecoveryWords) -> Result<Session> {
        self.start_session_with(words, DeviceKey::generate())
    }

    /// Like [`Self::start_session`], with a given device key (a linked
    /// device keeps the key it used for the link).
    fn start_session_with(&self, words: RecoveryWords, device: DeviceKey) -> Result<Session> {
        let db_key = crypto::random_key();
        let db_path = self.data_dir.join(DB_FILE);
        for ext in ["", "-wal", "-shm"] {
            let p = PathBuf::from(format!("{}{ext}", db_path.display()));
            if p.exists() {
                std::fs::remove_file(p)?;
            }
        }
        let device_created = now_ms();
        let secrets = DeviceSecrets {
            words: words.phrase().to_string(),
            device_key: hex::encode(*device.to_bytes()),
            db_key: hex::encode(*db_key),
            device_created,
            retired_words: None,
        };
        let identity = words.identity();
        let cert = identity.certify(&device, device_created);
        let mls = mls::Mls::new(&device, &cert, None)?;
        let session = Session {
            identity,
            store: Store::open(&db_path, &db_key)?,
            device,
            cert,
            mls,
            words,
            retired: None,
        };
        self.secrets.set(&serde_json::to_string(&secrets)?)?;
        Ok(session)
    }

    /// Starts an account setup: one at a time, and only while there is no
    /// account. Keep the guard until the session is installed.
    fn begin_setup(&self) -> Result<MutexGuard<'_, ()>> {
        let guard = self.setup.lock().unwrap_or_else(|p| p.into_inner());
        self.ensure_no_account()?;
        Ok(guard)
    }

    fn ensure_no_account(&self) -> Result<()> {
        if let Some(s) = self.lock().as_ref() {
            if s.store.profile()?.is_some() {
                return Err(Error::AccountExists);
            }
        }
        Ok(())
    }

    /// True once this device has an account, so networking can start.
    pub fn has_account(&self) -> bool {
        self.with(|s| Ok(s.store.profile()?.is_some())).unwrap_or(false)
    }

    // Account ---------------------------------------------------------------

    pub fn state(&self) -> Result<AppState> {
        let guard = self.lock();
        Ok(match guard.as_ref() {
            Some(s) => AppState {
                profile: s.store.profile()?.map(|mut p| {
                    p.status = p.status.filter(status_live);
                    p
                }),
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
        let _setup = self.begin_setup()?;
        let words = RecoveryWords::generate();
        let session = self.start_session(words)?;
        let profile = Profile {
            identity_id: session.me(),
            name: clean_name(name),
            color: color.to_owned(),
            recovery_saved: false,
            created_at: now_ms(),
            avatar: None,
            about: None,
            status: None,
            banner: None,
            name_color: None,
        };
        session.store.put_profile(&profile)?;
        session.store.put_settings(&Settings::default())?;
        Self::note_signed_in(&session, SignInWay::Created)?;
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
            Some(p) => Some(backup::read(p, &words)?),
            None => None,
        };
        self.restore_with(words, data, name, color)
    }

    /// Restores an account from its recovery words and a backup fetched
    /// from a mailbox server (see [`net::fetch_backup`]).
    pub fn restore_from_backup_bytes(&self, words: &str, backup: &[u8]) -> Result<Profile> {
        self.ensure_no_account()?;
        let words = RecoveryWords::parse(words)?;
        let data = backup::open(backup, &words)?;
        self.restore_with(words, Some(data), "", "")
    }

    fn restore_with(&self, words: RecoveryWords, data: Option<backup::BackupData>, name: &str, color: &str) -> Result<Profile> {
        let _setup = self.begin_setup()?;
        if data.as_ref().is_some_and(|d| d.profile.identity_id != words.identity().id().encode()) {
            return Err(Error::BackupLocked);
        }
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
                    avatar: None,
                    about: None,
                    status: None,
                    banner: None,
                    name_color: None,
                })?;
                session.store.put_settings(&Settings::default())?;
            }
        }
        let helped = self.helped.lock().unwrap_or_else(|p| p.into_inner()).take();
        Self::note_signed_in(&session, if helped == Some(session.me()) { SignInWay::Friends } else { SignInWay::Words })?;
        let profile = session.profile()?;
        *self.lock() = Some(session);
        Ok(profile)
    }

    /// Friends' help rebuilt these words: the sign-in that follows is noted
    /// as theirs.
    pub fn note_friends_helped(&self, words: &[String]) {
        let id = RecoveryWords::parse(&words.join(" ")).ok().map(|w| w.identity().id().encode());
        *self.helped.lock().unwrap_or_else(|p| p.into_inner()) = id;
    }

    /// Your direct chat with `friend`, if there is one: the id both sides
    /// computed when it started, or (after either of you replaced your
    /// recovery words) the one it kept.
    pub(crate) fn direct_chat_with(&self, s: &Session, friend: &str) -> Result<Option<String>> {
        let derived = direct_chat_id(&s.me(), friend);
        if s.store.chat_exists(&derived)? {
            return Ok(Some(derived));
        }
        s.store.direct_chat_of(friend)
    }

    /// Whether `chat_id` is your direct chat with `friend`.
    pub(crate) fn is_direct_with(&self, s: &Session, chat_id: &str, friend: &str) -> Result<bool> {
        Ok(s.store.chat_kind(chat_id)?.as_deref() == Some("direct") && s.store.chat_members(chat_id)?.iter().any(|m| m == friend))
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

    /// Changes your name and colour, and tells every chat.
    pub fn update_profile(&self, name: &str, color: &str) -> Result<Profile> {
        self.keep_words_safe(name)?;
        let profile = self.with(|s| {
            let mut p = s.profile()?;
            p.name = clean_name(name);
            p.color = color.to_owned();
            s.store.put_profile(&p)?;
            self.broadcast_profile(s, &p)?;
            Ok(p)
        })?;
        self.wake();
        Ok(profile)
    }

    /// Sets or removes your profile picture, and tells every chat.
    /// `avatar` is a `data:image/png|jpeg|webp;base64,` URL; the app makes
    /// a small square one before calling this.
    pub fn set_avatar(&self, avatar: Option<String>) -> Result<Profile> {
        if let Some(a) = &avatar {
            if !valid_avatar(a) {
                return Err(Error::Protocol("That picture can't be used. Try a smaller PNG, JPEG or WebP.".into()));
            }
        }
        let profile = self.with(|s| {
            let mut p = s.profile()?;
            p.avatar = avatar;
            s.store.put_profile(&p)?;
            self.broadcast_profile(s, &p)?;
            Ok(p)
        })?;
        self.wake();
        Ok(profile)
    }

    /// Sets your profile banner (None removes it) and tells every chat.
    pub fn set_banner(&self, banner: Option<String>) -> Result<Profile> {
        if let Some(b) = &banner {
            if selfchat_proto::dm::Banner::parse(b).is_none() {
                return Err(Error::Protocol("That banner can't be used. Try a smaller picture.".into()));
            }
        }
        let profile = self.with(|s| {
            let mut p = s.profile()?;
            p.banner = banner;
            s.store.put_profile(&p)?;
            self.broadcast_profile(s, &p)?;
            Ok(p)
        })?;
        self.wake();
        Ok(profile)
    }

    /// Sets your name colour (None goes back to the usual text colour) and
    /// tells every chat.
    pub fn set_name_color(&self, color: Option<String>) -> Result<Profile> {
        let color = color.filter(|c| !c.is_empty());
        if color.as_deref().is_some_and(|c| !selfchat_proto::dm::name_color(c)) {
            return Err(Error::Protocol("That colour can't be used.".into()));
        }
        let profile = self.with(|s| {
            let mut p = s.profile()?;
            p.name_color = color;
            s.store.put_profile(&p)?;
            self.broadcast_profile(s, &p)?;
            Ok(p)
        })?;
        self.wake();
        Ok(profile)
    }

    /// Sets your "About me" ("" clears it) and tells every chat.
    pub fn set_about(&self, about: &str) -> Result<Profile> {
        self.keep_words_safe(about)?;
        let about = about.trim();
        if about.chars().count() > selfchat_proto::dm::MAX_ABOUT_CHARS {
            return Err(Error::Protocol(format!("Keep it to {} characters or fewer.", selfchat_proto::dm::MAX_ABOUT_CHARS)));
        }
        let profile = self.with(|s| {
            let mut p = s.profile()?;
            p.about = (!about.is_empty()).then(|| about.to_owned());
            s.store.put_profile(&p)?;
            self.broadcast_profile(s, &p)?;
            Ok(p)
        })?;
        self.wake();
        Ok(profile)
    }

    /// Sets your custom status, or clears it (None), and tells every chat.
    pub fn set_custom_status(&self, status: Option<crate::CustomStatus>) -> Result<Profile> {
        self.keep_words_safe(status.as_ref().map_or("", |s| &s.text))?;
        let status = match status {
            Some(mut st) => {
                st.text = st.text.trim().to_owned();
                if st.text.chars().count() > selfchat_proto::dm::MAX_STATUS_CHARS {
                    return Err(Error::Protocol(format!(
                        "Keep it to {} characters or fewer.",
                        selfchat_proto::dm::MAX_STATUS_CHARS
                    )));
                }
                st.emoji = st.emoji.filter(|e| !e.trim().is_empty() && e.chars().count() <= 16);
                status_live(&st).then_some(st)
            }
            None => None,
        };
        let profile = self.with(|s| {
            let mut p = s.profile()?;
            p.status = status;
            s.store.put_profile(&p)?;
            self.broadcast_profile(s, &p)?;
            Ok(p)
        })?;
        self.wake();
        Ok(profile)
    }

    pub fn update_settings(&self, mut settings: Settings) -> Result<Settings> {
        settings.privacy = settings.privacy.normalized();
        self.with(|s| {
            let before = s.store.settings()?;
            s.store.put_settings(&settings)?;
            // "Hold messages for my friends" and privacy follow you to your other devices.
            if before.hold != settings.hold {
                self.hold_changed(s, &settings.hold)?;
            }
            if before.privacy != settings.privacy {
                self.privacy_changed(s, &settings.privacy)?;
            }
            if before.community_rail != settings.community_rail {
                self.rail_changed(s, &settings.community_rail)?;
            }
            Ok(settings)
        })
    }

    /// This device's certificate, for "Show details".
    pub fn device_certificate(&self) -> Result<DeviceCert> {
        self.with(|s| Ok(s.cert.clone()))
    }

    // Friends ---------------------------------------------------------------

    /// What to publish under your friend code: your link and username,
    /// signed by your identity key for this code.
    pub fn friend_code_record(&self, code: &str, expires_at: i64) -> Result<Vec<String>> {
        let link = self.friend_link()?.full;
        self.with(|s| {
            let name = s.profile()?.name;
            Ok(selfchat_proto::friend_code::record(&link, &name, expires_at, &s.identity, code))
        })
    }

    /// What to publish under a friend's code once you've added them with it:
    /// that it's used, signed by you for this code.
    pub(crate) fn friend_code_used_record(&self, code: &str) -> Result<Vec<String>> {
        self.with(|s| Ok(selfchat_proto::friend_code::used_record_by(&s.identity, code, now_ms())))
    }

    /// Whether the person who marked your friend code used has really asked
    /// to be your friend (or is one). A marker from an older app doesn't say
    /// who (`None`): then anyone who asked since the code was made counts.
    pub(crate) fn asked_to_be_your_friend(&self, identity: Option<&str>, since: i64) -> Result<bool> {
        self.with(|s| {
            let me = s.me();
            let Some(them) = identity else { return s.store.direct_chat_started_since(&me, since) };
            if them == me || s.store.is_blocked(them)? || s.store.is_declined(them)? {
                return Ok(false);
            }
            let asked = s.store.chat_creator(&direct_chat_id(&me, them))?.as_deref() == Some(them);
            Ok(asked || !s.store.is_contact_hidden(them)?)
        })
    }

    /// Your friend link: the short form to show, and the same link with
    /// connection hints to copy or put in the QR code.
    pub fn friend_link(&self) -> Result<FriendLinks> {
        let relay = self.relay_url.lock().unwrap_or_else(|p| p.into_inner()).clone();
        self.with(|s| {
            let id = s.identity.id();
            // Every link carries the current invite token ("Reset my link"
            // changes it).
            let token = Self::my_invite_token(s)?;
            Ok(FriendLinks {
                short: friend_link::with_invite(&friend_link::encode_short(&id), &token),
                full: friend_link::with_invite(&friend_link::encode_hinted(&id, &s.device.public(), relay.as_deref()), &token),
            })
        })
    }

    pub(crate) fn set_relay_url(&self, url: Option<String>) {
        *self.relay_url.lock().unwrap_or_else(|p| p.into_inner()) = url;
    }

    /// Relay hints from friend links added since the last call.
    pub(crate) fn take_hints(&self) -> Vec<(String, String)> {
        std::mem::take(&mut *self.hints.lock().unwrap_or_else(|p| p.into_inner()))
    }

    /// Saves where a device was just reached, for connecting again quickly
    /// after the app starts.
    /// Whether a friend's identity record with this sequence number is at
    /// least as new as any seen before; remembers it if so.
    pub(crate) fn record_is_newest(&self, identity: &str, seq: i64) -> Result<bool> {
        self.with(|s| {
            let key = format!("record_seq:{identity}");
            let seen: i64 = s.store.meta(&key)?.and_then(|v| v.parse().ok()).unwrap_or(i64::MIN);
            if seq < seen {
                return Ok(false);
            }
            s.store.set_meta(&key, &seq.to_string())?;
            Ok(true)
        })
    }

    pub(crate) fn remember_device_addr(&self, device: &str, relay: Option<&str>, ips: &[String]) -> Result<()> {
        self.with(|s| s.store.put_device_addr(device, relay, ips, now_ms()).map(|_| ()))
    }

    /// Where devices were last reached, in the last `max_age_ms`.
    pub(crate) fn known_device_addrs(&self, max_age_ms: i64) -> Result<Vec<store::KnownAddr>> {
        self.with(|s| s.store.device_addrs(now_ms() - max_age_ms))
    }

    /// Friends to look up on the DHT now, added since the last call.
    pub(crate) fn take_lookups(&self) -> Vec<String> {
        std::mem::take(&mut *self.lookups.lock().unwrap_or_else(|p| p.into_inner()))
    }

    /// Adds a friend from their link and opens the DM with them. Encryption
    /// is set up as soon as their device answers.
    pub fn add_friend(&self, link: &str) -> Result<ChatSummary> {
        let link = friend_link::decode(link)?;
        let summary = self.with(|s| {
            let me = s.me();
            let them = link.identity.encode();
            if them == me {
                return Err(Error::OwnFriendLink);
            }
            Self::remember_invite(s, &them, link.invite.as_deref())?;
            let now = now_ms();
            // Short links have no name: it arrives, authenticated, when the
            // chat is set up.
            let mut row = s.store.contact(&them)?.unwrap_or(ContactRow {
                identity_id: them.clone(),
                name: link.name.as_deref().map(clean_name).unwrap_or_else(|| NEW_FRIEND.into()),
                color: color_for(&link.identity),
                devices: Vec::new(),
                added_at: now,
                avatar: None,
                about: None,
                status: None,
            });
            if let Some(name) = &link.name {
                row.name = clean_name(name);
            }
            if let Some(dev) = link.device.map(|d| d.encode()) {
                if !row.devices.contains(&dev) && !s.store.is_device_removed(&dev)? {
                    row.devices.push(dev.clone());
                }
                if let Some(relay) = &link.relay {
                    self.hints.lock().unwrap_or_else(|p| p.into_inner()).push((dev, relay.clone()));
                }
            }
            // Always look them up: they may have more devices than the link names.
            self.lookups.lock().unwrap_or_else(|p| p.into_inner()).push(them.clone());
            let chat_id = direct_chat_id(&me, &them);
            s.store.transaction(|st| {
                st.put_contact(&row)?;
                st.set_contact_hidden(&them, false)?;
                st.ensure_chat(&chat_id, ChatKind::Direct, &[&me, &them], now)
            })?;
            self.accept_invites_from(s, &them)?;
            self.summary(s, &chat_id)
        })?;
        self.emit(CoreEvent::Chats);
        self.wake();
        Ok(summary)
    }

    fn with_presence(&self, mut c: Contact) -> Contact {
        let now = now_ms();
        c.presence = self
            .presence
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .get(&c.identity_id)
            .filter(|(_, until)| *until > now)
            .map(|(p, _)| *p)
            .unwrap_or_else(|| {
                let known = self.checked.lock().unwrap_or_else(|p| p.into_inner()).contains(&c.identity_id);
                if known {
                    Presence::Offline
                } else {
                    Presence::Checking
                }
            });
        c.game = match c.presence {
            Presence::Offline | Presence::Checking => None,
            _ => self.games.of(&c.identity_id, now),
        };
        c
    }

    /// Marks friends' status as known (their devices have been tried).
    pub(crate) fn mark_checked(&self, identities: impl IntoIterator<Item = String>) {
        let changed = {
            let mut c = self.checked.lock().unwrap_or_else(|p| p.into_inner());
            // Every one goes in; any new one is a change.
            let mut changed = false;
            for i in identities {
                changed |= c.insert(i);
            }
            changed
        };
        if changed {
            self.emit(CoreEvent::Chats);
        }
    }

    /// A friend started or stopped typing in a chat.
    pub(crate) fn set_typing_from(&self, chat_id: &str, identity: &str, typing: bool) {
        let key = (chat_id.to_owned(), identity.to_owned());
        let now = now_ms();
        let changed = {
            let mut map = self.typing.lock().unwrap_or_else(|p| p.into_inner());
            let was = map.get(&key).is_some_and(|t| *t > now);
            if typing {
                map.insert(key, now + TYPING_FOR_MS);
            } else {
                map.remove(&key);
            }
            map.retain(|_, t| *t > now);
            was != typing
        };
        if changed {
            self.emit(CoreEvent::Typing { chat_id: chat_id.to_owned() });
        }
    }

    /// Names of the friends typing in a chat right now.
    pub fn typing_in(&self, chat_id: &str) -> Result<Vec<String>> {
        // "Show when I'm typing" off: you don't see others typing either.
        if !self.with(|s| Ok(s.store.settings()?.privacy.show_typing))? {
            return Ok(Vec::new());
        }
        let now = now_ms();
        let ids: Vec<String> = self
            .typing
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .iter()
            .filter(|((c, _), t)| c == chat_id && **t > now)
            .map(|((_, i), _)| i.clone())
            .collect();
        self.with(|s| {
            let mut names = Vec::new();
            for id in ids {
                if let Some(c) = s.store.contact(&id)? {
                    names.push(c.name);
                }
            }
            names.sort();
            Ok(names)
        })
    }

    /// A friend moved to a new key: their status goes with them.
    pub(crate) fn move_presence(&self, old: &str, new: &str) {
        let mut map = self.presence.lock().unwrap_or_else(|p| p.into_inner());
        if let Some(v) = map.remove(old) {
            map.insert(new.to_owned(), v);
        }
        self.games.moved(old, new);
    }

    /// Records a friend's presence for `ttl_secs`, and the game the device
    /// that sent it is playing.
    pub(crate) fn set_presence(&self, identity: &str, device: &str, presence: Presence, game: Option<GameActivity>, ttl_secs: u32) {
        self.checked.lock().unwrap_or_else(|p| p.into_inner()).insert(identity.to_owned());
        let until = now_ms() + i64::from(ttl_secs.min(3600)) * 1000;
        let game = self.games.heard(identity, device, game, until);
        let changed = self
            .presence
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .insert(identity.to_owned(), (presence, until))
            .map(|(p, _)| p)
            != Some(presence);
        if changed || game {
            self.emit(CoreEvent::Chats);
        }
    }

    /// Your status, as friends should see it.
    pub fn my_presence(&self) -> Presence {
        let settings = self.with(|s| s.store.settings()).unwrap_or_default();
        let status = match settings.status_until {
            Some(until) if until <= now_ms() => UserStatus::Online,
            _ => settings.status,
        };
        let idle = *self.idle.lock().unwrap_or_else(|p| p.into_inner());
        // "Show when I'm online: nobody": you show as offline, and Away
        // doesn't apply.
        if settings.privacy.online_to == crate::OnlineTo::Nobody {
            return Presence::Offline;
        }
        match status {
            UserStatus::Online if idle => Presence::Away,
            UserStatus::Online => Presence::Online,
            UserStatus::Away => Presence::Away,
            UserStatus::DoNotDisturb => Presence::Busy,
            UserStatus::Invisible => Presence::Offline,
        }
    }

    /// Sets your status, optionally until a time.
    pub fn set_status(&self, status: UserStatus, until: Option<i64>) -> Result<Settings> {
        let settings = self.with(|s| {
            let mut settings = s.store.settings()?;
            settings.status = status;
            settings.status_until = until.filter(|_| status != UserStatus::Online);
            s.store.put_settings(&settings)?;
            Ok(settings)
        })?;
        self.emit(CoreEvent::Network);
        self.wake();
        Ok(settings)
    }

    /// The app has had no input for a while (or has again).
    pub fn set_idle(&self, idle: bool) {
        let changed = {
            let mut i = self.idle.lock().unwrap_or_else(|p| p.into_inner());
            std::mem::replace(&mut *i, idle) != idle
        };
        if changed {
            self.emit(CoreEvent::Network);
            self.wake();
        }
    }

    /// Your friends, without the ones you removed.
    pub fn contacts(&self) -> Result<Vec<Contact>> {
        self.with(|s| {
            let me = s.identity.id();
            let hidden = s.store.hidden_contacts()?;
            s.store
                .contacts()?
                .into_iter()
                .filter(|c| !hidden.contains(&c.identity_id))
                .map(|c| {
                    let mut c = self.with_presence(to_contact(&me, c));
                    c.banner = s.store.banner(&c.identity_id)?;
                    c.name_color = s.store.name_color(&c.identity_id)?;
                    c.key_changed_at = s.store.key_changed_at(&c.identity_id)?;
                    c.other_key_change_at = s.store.other_key_change_at(&c.identity_id)?;
                    c.friends_in_common = s.store.in_common(&c.identity_id)?;
                    Ok(c)
                })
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
            .map(|c| c.and_then(|c| Self::with_flags(s, self.with_presence(to_contact(&me_id, c)))))
            .collect::<Result<Vec<_>>>()?;
        let kind = if chat.kind == "group" { ChatKind::Group } else { ChatKind::Direct };
        let title = chat.title.clone().unwrap_or_else(|| {
            members
                .iter()
                .map(|m| m.name.as_str())
                .collect::<Vec<_>>()
                .join(", ")
        });
        let my_device = s.my_device();
        let ready = match s.store.active_group(&chat.id)? {
            Some(g) => {
                let gid = hex::decode(&g.group_id).unwrap_or_default();
                s.mls.members(&gid)?.iter().any(|c| c.device != my_device)
            }
            None => false,
        };
        Ok(ChatSummary {
            id: chat.id.clone(),
            kind,
            title,
            members,
            last_message: s.store.last_message(&chat.id)?.map(|m| m.into_message(&me)),
            // Requests and invites never count as unread.
            unread: if self.is_quiet(s, &chat.id)? { 0 } else { s.store.unread_count(&chat.id, &me)? },
            read_up_to: chat.read_up_to,
            ready,
            left: s.store.chat_left_at(&chat.id)?.is_some(),
            deleted_by: if kind == ChatKind::Group { s.store.chat_deleted_by(&chat.id)? } else { None },
            owner: if kind == ChatKind::Group { s.store.chat_creator(&chat.id)? } else { None },
            grants: s.store.chat_grants(&chat.id)?.into_iter().map(Into::into).collect(),
            rights: groups::rights(s, &chat.id, &me)?,
            request: kind == ChatKind::Direct && self.is_request(s, &chat.id)?,
            invited_by: if kind == ChatKind::Group { s.store.chat_invite(&chat.id)? } else { None },
            closed: s.store.chat_closed(&chat.id)?,
            muted_until: s.store.chat_muted_until(&chat.id)?.filter(|t| *t > now_ms()),
            group_call: if kind == ChatKind::Group { self.group_call_info(&chat.id) } else { None },
        })
    }

    /// Your chats, without requests and group invites you declined.
    pub fn chats(&self) -> Result<Vec<ChatSummary>> {
        self.with(|s| {
            let mut out = Vec::new();
            for c in s.store.chats()? {
                let declined = if c.kind == "group" {
                    s.store.invite_declined(&c.id)?
                } else {
                    self.declined_in_direct(s, &c.id)?
                };
                if declined {
                    continue;
                }
                out.push(self.summary(s, &c.id)?);
            }
            Ok(out)
        })
    }

    pub fn messages(&self, chat_id: &str, before: Option<i64>, limit: u32) -> Result<Vec<Message>> {
        self.with(|s| {
            if !s.store.chat_exists(chat_id)? {
                return Err(Error::UnknownChat);
            }
            self.enrich(s, s.store.messages(chat_id, before, limit.clamp(1, 500))?)
        })
    }

    /// Saves the message and sends it. It shows "Waiting" until a device of
    /// each friend in the chat has it.
    pub fn send_message(&self, chat_id: &str, body: &str) -> Result<Message> {
        self.send_message_with(chat_id, body, SendOptions::default())
    }

    /// Marks the chat read here, and tells the others you've read it.
    pub fn mark_read(&self, chat_id: &str) -> Result<()> {
        self.with(|s| {
            s.store.mark_read(chat_id, now_ms())?;
            self.send_read_receipt(s, chat_id)
        })?;
        self.wake();
        Ok(())
    }

    /// Marks a chat unread again from this message on, on this device only.
    /// Without a message, from its newest message from someone else.
    pub fn mark_unread(&self, chat_id: &str, message_id: Option<&str>) -> Result<()> {
        self.with(|s| {
            if !s.store.chat_exists(chat_id)? {
                return Err(Error::UnknownChat);
            }
            let me = s.me();
            let from = match message_id {
                Some(id) => s.store.message(id)?.filter(|m| m.chat_id == chat_id).map(|m| m.sent_at),
                None => s.store.messages(chat_id, None, 500)?.iter().rev().find(|m| m.author_id != me).map(|m| m.sent_at),
            };
            if let Some(at) = from {
                s.store.set_read_up_to(chat_id, at - 1)?;
            }
            Ok(())
        })?;
        self.emit(CoreEvent::Chats);
        Ok(())
    }

    // Connection check -------------------------------------------------------

    pub fn connection_check(&self) -> Result<Vec<CheckItem>> {
        let net = self.network_status();
        self.with(|s| {
            let mailboxes = s.store.nodes()?;
            let builtin = crate::types::BUILTIN_MAILBOX_HERE && s.store.settings()?.builtin_mailbox;
            Ok(crate::connection_check::check_items(&net, &mailboxes, builtin, now_ms()))
        })
    }

    // Backups ----------------------------------------------------------------

    pub fn export_backup(&self, path: &Path) -> Result<()> {
        self.with(|s| backup::write(path, &s.words, &backup::BackupData::collect(&s.store)?))
    }

    /// A backup for a mailbox server or backup storage, locked with your
    /// recovery words like a backup file.
    pub fn sealed_backup(&self) -> Result<Vec<u8>> {
        self.with(|s| backup::seal(&s.words, &backup::BackupData::collect(&s.store)?))
    }

    /// When your last backup reached one of your mailboxes from this device.
    pub fn last_mailbox_backup(&self) -> Result<Option<i64>> {
        self.with(|s| Ok(s.store.meta("last_mailbox_backup")?.and_then(|v| v.parse().ok())))
    }
}

/// A profile picture we'll store and show: a small base64 image data URL.
pub(crate) fn valid_avatar(a: &str) -> bool {
    a.len() <= selfchat_proto::dm::MAX_AVATAR_BYTES
        && ["data:image/png;base64,", "data:image/jpeg;base64,", "data:image/webp;base64,"]
            .iter()
            .any(|p| a.starts_with(p) && a[p.len()..].bytes().all(|b| b.is_ascii_alphanumeric() || b"+/=".contains(&b)))
}

/// The first group of the safety code between two people.
pub(crate) fn safety_start(a: &IdentityId, b: &IdentityId) -> String {
    safety_code(a, b).split(' ').next().unwrap_or_default().to_owned()
}

fn to_contact(me: &IdentityId, c: ContactRow) -> Contact {
    let them = IdentityId::decode(&c.identity_id);
    Contact {
        presence: Presence::Offline,
        game: None,
        safety_code: them.map(|t| safety_code(me, &t)).unwrap_or_default(),
        friend: true,
        blocked: false,
        ignored: false,
        identity_id: c.identity_id,
        name: c.name,
        color: c.color,
        avatar: c.avatar,
        about: c.about,
        status: c.status.filter(status_live),
        banner: None,
        name_color: None,
        added_at: c.added_at,
        key_changed_at: None,
        other_key_change_at: None,
        friends_in_common: Vec::new(),
    }
}

/// A custom status that hasn't ended.
pub(crate) fn status_live(st: &crate::CustomStatus) -> bool {
    st.until.is_none_or(|t| t > now_ms()) && !(st.text.is_empty() && st.emoji.is_none())
}

#[cfg(test)]
mod tests {

    #[test]
    fn key_packages_are_handed_out_within_limits() {
        let mut l = super::KeyPackageLimit::default();
        let hour = 3_600_000;
        assert!((0..5).all(|_| l.take("stranger", false, hour)));
        assert!(!l.take("stranger", false, hour), "five an hour for someone you don't know");
        assert!((0..60).all(|_| l.take("friend", true, hour)));
        assert!(!l.take("friend", true, hour));
        // Many strangers together stop at a hundred.
        let given = (0..200).filter(|i| l.take(&format!("s{i}"), false, hour)).count();
        assert_eq!(given, 95);
        // A new hour starts again.
        assert!(l.take("stranger", false, 2 * hour));
    }

    #[test]
    fn only_plain_colours_are_taken() {
        assert_eq!(super::clean_color("#C8F542").as_deref(), Some("#c8f542"));
        for bad in ["red", "#fff", "#12345g", "#123456;background:url(x)", ""] {
            assert_eq!(super::clean_color(bad), None, "{bad}");
        }
    }

    #[test]
    fn names_lose_invisible_characters() {
        assert_eq!(super::clean_name(" Bo\u{200B}b\u{202E} "), "Bob");
        assert_eq!(super::clean_name("\u{2066}\u{2069}"), "Me");
    }
    use super::*;
    use secrets::MemorySecrets;

    /// Lets a test reopen a Core with the same secrets, like an app restart.
    #[derive(Clone, Default)]
    pub(crate) struct Shared(Arc<MemorySecrets>);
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
        fn entry(&self, name: &str) -> Box<dyn SecretStore> {
            self.0.entry(name)
        }
    }

    impl Shared {
        /// The names of the key store entries in use.
        pub(crate) fn names(&self) -> Vec<String> {
            self.0.names()
        }
    }

    pub(crate) fn core(dir: &Path) -> (Core, Shared) {
        let secrets = Shared::default();
        (Core::open(dir, Box::new(secrets.clone())).unwrap(), secrets)
    }

    #[test]
    fn first_run_then_restart_keeps_everything() {
        let dir = tempfile::tempdir().unwrap();
        let (core, secrets) = core(dir.path());
        assert!(core.state().unwrap().profile.is_none());
        let acct = core.create_account("  Alice ", "#c8f542").unwrap();
        assert_eq!(acct.profile.name, "Alice");
        assert_eq!(acct.words.len(), 24);
        assert!(!acct.profile.recovery_saved);
        assert!(matches!(core.create_account("x", "#fff"), Err(Error::AccountExists)));
        core.confirm_recovery_saved().unwrap();
        let cert = core.device_certificate().unwrap();
        drop(core);

        let again = Core::open(dir.path(), Box::new(secrets)).unwrap();
        let p = again.state().unwrap().profile.unwrap();
        assert_eq!(p.identity_id, acct.profile.identity_id);
        assert!(p.recovery_saved);
        assert_eq!(again.device_certificate().unwrap(), cert, "certificate is stable");
    }

    #[test]
    fn add_friend_and_queue_a_message() {
        let (a_dir, b_dir) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let (a, _) = core(a_dir.path());
        let (b, _) = core(b_dir.path());
        a.create_account("Alice", "#c8f542").unwrap();
        b.create_account("Bob", "#42d6f5").unwrap();

        assert!(matches!(a.add_friend(&a.friend_link().unwrap().short), Err(Error::OwnFriendLink)));
        let links = b.friend_link().unwrap();
        assert!(links.short.len() < 90, "short link is short, with its invite token: {}", links.short);
        let chat_a = a.add_friend(&links.short).unwrap();
        let chat_b = b.add_friend(&a.friend_link().unwrap().full).unwrap();
        assert_eq!(chat_a.id, chat_b.id, "both sides agree on the DM id");
        assert_eq!(chat_a.title, "New friend", "the name comes later, authenticated");
        assert!(!chat_a.ready, "no encryption until Bob's device answers");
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
    fn unsent_messages_fail_after_a_while_and_can_be_resent() {
        let (dir, dir2) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let (a, _) = core(dir.path());
        let (b, _) = core(dir2.path());
        a.create_account("Alice", "#c8f542").unwrap();
        b.create_account("Bob", "#42d6f5").unwrap();
        let chat = a.add_friend(&b.friend_link().unwrap().full).unwrap();
        let m = a.send_message(&chat.id, "anyone?").unwrap();
        let status = || a.messages(&chat.id, None, 10).unwrap()[0].status;
        a.expire_unsent_at(m.sent_at + 1000);
        assert_eq!(status(), MessageStatus::Waiting);
        a.expire_unsent_at(m.sent_at + SEND_TIMEOUT_MS + 1000);
        assert_eq!(status(), MessageStatus::Failed);
        a.resend(&m.id).unwrap();
        assert_eq!(status(), MessageStatus::Waiting);
    }

    #[test]
    fn backup_restores_on_a_new_device() {
        let (dir, dir2) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let (a, _) = core(dir.path());
        let (b, _) = core(dir2.path());
        let acct = a.create_account("Alice", "#c8f542").unwrap();
        b.create_account("Bob", "#42d6f5").unwrap();
        let chat = a.add_friend(&b.friend_link().unwrap().full).unwrap();
        let kept = a.send_message(&chat.id, "remember me").unwrap();
        a.pin(&kept.id, true).unwrap();
        // A community Alice made, on a server (any endpoint id will do).
        let server = b.devices().unwrap()[0].id.clone();
        let club = store::StoredCommunity { id: "club".into(), server, name: "Book club".into(), relay: None, last_event: 7 };
        a.remember_community(&club, Some(&[7u8; 32])).unwrap();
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
        assert_eq!(p.name, "Alice");
        let msgs = restored.messages(&chat.id, None, 10).unwrap();
        assert_eq!(msgs[0].body, "remember me");
        assert!(msgs[0].mine);
        assert!(msgs[0].pinned);
        assert_eq!(restored.pinned(&chat.id).unwrap().len(), 1);
        // In the same communities, with the community's own key.
        assert_eq!(restored.known_communities().unwrap(), vec![club]);
        let key = restored.with(|s| s.store.community_secret("club")).unwrap();
        assert_eq!(key, Some(vec![7u8; 32]));
    }

    #[test]
    fn a_backup_brings_everything_back() {
        let dirs: Vec<_> = (0..5).map(|_| tempfile::tempdir().unwrap()).collect();
        let (a, _) = core(dirs[0].path());
        let acct = a.create_account("Alice", "#c8f542").unwrap();
        let mut friends = Vec::new();
        for (i, name) in ["Bob", "Carol", "Dave"].iter().enumerate() {
            let (f, _) = core(dirs[i + 1].path());
            f.create_account(name, "#42d6f5").unwrap();
            a.add_friend(&f.friend_link().unwrap().full).unwrap();
            friends.push(f.state().unwrap().profile.unwrap().identity_id);
        }
        let (bob, carol, dave) = (&friends[0], &friends[1], &friends[2]);
        let direct = a.chats().unwrap().into_iter().find(|c| c.members.iter().any(|m| m.identity_id == *bob)).unwrap();
        let m = a.send_message(&direct.id, "first try").unwrap();
        a.edit_message(&m.id, "second try", vec![]).unwrap();
        a.react(&m.id, "👍", true).unwrap();
        a.mute_chat(&direct.id, Some(crate::types::MUTED_FOREVER)).unwrap();
        let group = a.create_group_chat("Trip", &[bob.clone(), carol.clone()]).unwrap();
        a.set_group_grant(&group.id, GroupGrant { identity: bob.clone(), add_people: true, remove_people: false, edit_group: true, delete_group: false })
            .unwrap();
        a.close_chat(&group.id, true).unwrap();
        a.block(carol).unwrap();
        a.decline_request(dave).unwrap();
        let gif = |id: &str| GifInfo { id: id.into(), title: format!("GIF {id}"), width: 200, height: 150 };
        a.add_gif_favorite(gif("one"), b"GIF89a one").unwrap();
        a.add_gif_favorite(gif("two"), b"GIF89a two").unwrap();
        let file = dirs[0].path().join("all.selfchat-backup");
        a.export_backup(&file).unwrap();

        let restored_dir = tempfile::tempdir().unwrap();
        let (r, _) = core(restored_dir.path());
        r.restore_account(&acct.words.join(" "), "x", "#fff", Some(&file)).unwrap();
        let msg = &r.messages(&direct.id, None, 10).unwrap()[0];
        assert_eq!(msg.body, "second try");
        assert!(msg.edited_at.is_some());
        assert_eq!(msg.reactions.len(), 1);
        let chats = r.chats().unwrap();
        let summary = |id: &str| chats.iter().find(|c| c.id == id).unwrap().clone();
        assert_eq!(summary(&direct.id).muted_until, Some(crate::types::MUTED_FOREVER));
        let g = summary(&group.id);
        assert!(g.closed);
        assert_eq!(g.owner.as_deref(), Some(acct.profile.identity_id.as_str()));
        assert!(g.grants.iter().any(|x| x.identity == *bob && x.add_people && x.edit_group));
        assert_eq!(r.blocked_people().unwrap().iter().map(|c| c.identity_id.clone()).collect::<Vec<_>>(), vec![carol.clone()]);
        // Favourite GIFs, whole and in the same order.
        assert_eq!(r.gif_favorites().unwrap(), a.gif_favorites().unwrap());
        assert_eq!(r.gif_favorite_data("two").unwrap().as_deref(), Some(&b"GIF89a two"[..]));
        r.with(|s| {
            assert!(s.store.is_declined(dave)?);
            Ok(())
        })
        .unwrap();
        // The original and the restore agree on every chat.
        let before = a.chats().unwrap();
        for c in &before {
            let after = summary(&c.id);
            assert_eq!((c.unread, c.read_up_to, c.closed, c.muted_until, &c.owner), (after.unread, after.read_up_to, after.closed, after.muted_until, &after.owner));
        }
    }


    /// Two setups at once (a double click, or a restore while a link
    /// finishes) must not both run: the second would delete the first's
    /// database and overwrite its keys, so the app couldn't open next time.
    #[test]
    fn two_account_setups_at_once_leave_one_working_account() {
        let dir = tempfile::tempdir().unwrap();
        let (c, secrets) = core(dir.path());
        let barrier = std::sync::Barrier::new(2);
        let results: Vec<Result<NewAccount>> = std::thread::scope(|sc| {
            let run = |name: &'static str| {
                let (c, barrier) = (&c, &barrier);
                sc.spawn(move || {
                    barrier.wait();
                    c.create_account(name, "#c8f542")
                })
            };
            let (a, b) = (run("Alice"), run("Bob"));
            vec![a.join().unwrap(), b.join().unwrap()]
        });
        assert_eq!(results.iter().filter(|r| r.is_ok()).count(), 1);
        assert!(results.iter().any(|r| matches!(r, Err(Error::AccountExists))));
        let kept = results.into_iter().find_map(|r| r.ok()).unwrap();
        drop(c);
        let reopened = Core::open(dir.path(), Box::new(secrets)).unwrap();
        assert_eq!(reopened.state().unwrap().profile.unwrap().identity_id, kept.profile.identity_id);
    }
    #[test]
    fn restore_without_backup_gives_same_identity() {
        let (d1, d2) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let (a, _) = core(d1.path());
        let acct = a.create_account("Alice", "#c8f542").unwrap();
        let (b, _) = core(d2.path());
        let p = b
            .restore_account(&acct.words.join(" "), "Alice", "#c8f542", None)
            .unwrap();
        assert_eq!(p.identity_id, acct.profile.identity_id);
        assert!(p.recovery_saved);
    }
}
