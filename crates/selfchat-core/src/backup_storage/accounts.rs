//! Storage you sign in to (Google Drive and OneDrive): signing in with your
//! own app in the browser, adding it, Disconnect, and restoring from it.
//!
//! A sign-in is started ([`Core::start_backup_sign_in`] gives the page to
//! open), then finished once the browser comes back
//! ([`Core::finish_backup_sign_in`]). For storage you already have, it's kept
//! right away; otherwise it waits in memory to be added
//! ([`Core::add_signed_in_storage`]) or restored from. One goes on at a time.
//!
//! The client ID, secret and sign-in are in this device's key store only,
//! like the keys of other storage, so your other devices ask for the client ID
//! and secret and sign in themselves.

use std::sync::Arc;
use std::time::Duration;

use reqwest::redirect::Policy;
use serde::{Deserialize, Serialize};
use tokio::sync::Notify;
use zeroize::Zeroizing;

use super::loopback::{Loopback, Redirect};
use super::signin::{self, Account, Endpoints, SignInClient, SignInKeys, SignedIn};
use super::*;

/// How long you have to sign in in the browser.
const SIGN_IN_TIMEOUT: Duration = Duration::from_secs(15 * 60);

/// A sign-in waiting for you in the browser.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct BackupSignIn {
    /// What to finish, cancel or use it by.
    pub id: String,
    /// The sign-in page to open.
    pub url: String,
}

/// How this device stands with storage you sign in to.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct StorageSignIn {
    pub signed_in: bool,
    /// The account ended the sign-in: "Sign in again".
    pub ended: bool,
    /// The client ID typed on this device, if one was. The secret stays in
    /// the key store.
    pub client_id: Option<String>,
}

/// The sign-in going on, or done and waiting to be used.
pub(super) struct Pending {
    id: String,
    kind: BackupStorageKind,
    /// The storage it's for, when it's one you already have.
    storage: Option<String>,
    cancel: Arc<Notify>,
    step: Step,
}

impl Pending {
    /// Stops waiting for the browser.
    pub(super) fn cancel(&self) {
        self.cancel.notify_one();
    }
}

enum Step {
    /// Started: the browser hasn't been waited for yet.
    Started(Box<Flow>),
    Waiting,
    /// Signed in, to add or to restore from.
    SignedIn(SignInKeys),
}

/// What it takes to finish a sign-in.
struct Flow {
    account: Account,
    endpoints: Endpoints,
    client: SignInClient,
    loopback: Loopback,
    state: String,
    verifier: Zeroizing<String>,
}

impl Flow {
    /// Waits for the browser, trades its code for a sign-in, checks the
    /// app's folder can be reached, and tells the tab how it went.
    async fn finish(self) -> Result<SignInKeys> {
        let redirect_uri = self.account.redirect(self.loopback.port());
        let (redirect, tab) = self.loopback.wait(&self.state, SIGN_IN_TIMEOUT).await?;
        let signed_in = match redirect {
            Redirect::Refused { error, description } => Err(signin::refused_on_page(self.account, &error, &description)),
            Redirect::Code(code) => {
                let (account, endpoints, client) = (self.account, self.endpoints, self.client);
                trade(account, endpoints, &client, &code, &self.verifier, &redirect_uri).await
            }
        };
        tab.show(signed_in.is_ok()).await;
        signed_in
    }
}

async fn trade(
    account: Account,
    endpoints: Endpoints,
    client: &SignInClient,
    code: &str,
    verifier: &str,
    redirect: &str,
) -> Result<SignInKeys> {
    let http = http::client(Policy::none())?;
    let (keys, tokens) =
        signin::exchange_code(account, &http, &endpoints, http::RETRY_WAIT, client, code, verifier, redirect).await?;
    // Reaching the folder now finds a Drive API that's off, a permission
    // that's missing or an account without a OneDrive.
    let signed = Arc::new(SignedIn::new(account, endpoints, keys, |_| {})?.with_access(&tokens));
    match account {
        Account::Google => DriveBackend::new(signed.clone(), "")?.check().await?,
        Account::Microsoft => OneDriveBackend::new(signed.clone(), "")?.check().await?,
    }
    Ok(signed.keys().await)
}

/// The client to sign in with: what was typed, with the secret kept here
/// when the same client ID was typed without one.
fn chosen_client(typed: Option<SignInClient>, saved: Option<SignInKeys>) -> Result<SignInClient> {
    let saved = saved.filter(|k| !k.client_id.is_empty());
    match (typed, saved) {
        (Some(mut typed), Some(saved)) if typed.client_secret.trim().is_empty() && typed.client_id.trim() == saved.client_id => {
            typed.client_secret = saved.client_secret.clone();
            Ok(typed)
        }
        (Some(typed), _) => Ok(typed),
        (None, Some(saved)) => Ok(saved.client()),
        (None, None) => Err(Error::Protocol("Paste your client ID first.".into())),
    }
}

fn over() -> Error {
    Error::Protocol("That sign-in is over. Choose Sign in again.".into())
}

fn cancelled() -> Error {
    Error::Protocol("Sign-in cancelled.".into())
}

impl Core {
    fn account_endpoints(&self, account: Account) -> Endpoints {
        #[cfg(test)]
        if let Some(fake) = &self.live().endpoints {
            return match account {
                Account::Google => fake.0.clone(),
                Account::Microsoft => fake.1.clone(),
            };
        }
        account.endpoints()
    }

    /// Points sign-ins at stand-ins for Google and Microsoft.
    #[cfg(test)]
    pub(super) fn use_endpoints(&self, google: Endpoints, microsoft: Endpoints) {
        self.live().endpoints = Some(Box::new((google, microsoft)));
    }

    /// The sign-in kept on this device for a storage, from the key store.
    pub(super) fn sign_in_keys(&self, id: &str) -> Result<Option<SignInKeys>> {
        if let Some(keys) = self.live().sign_ins.get(id) {
            return Ok(keys.clone());
        }
        let writes = self.live().key_writes.clone();
        let _held = writes.lock().unwrap_or_else(|p| p.into_inner());
        let keys = signin::load_keys(self.secrets.as_ref(), &keys_entry(id))?;
        self.live().sign_ins.insert(id.to_owned(), keys.clone());
        Ok(keys)
    }

    /// Writes a sign-in to the key store. The caller holds `key_writes`.
    fn write_sign_in(&self, id: &str, keys: &SignInKeys) -> Result<()> {
        // Forgotten first: if writing fails, the key store is read again.
        self.live().sign_ins.remove(id);
        signin::save_keys(self.secrets.as_ref(), &keys_entry(id), keys)?;
        self.live().sign_ins.insert(id.to_owned(), Some(keys.clone()));
        Ok(())
    }

    fn save_sign_in(&self, id: &str, keys: &SignInKeys) -> Result<()> {
        let writes = self.live().key_writes.clone();
        let _held = writes.lock().unwrap_or_else(|p| p.into_inner());
        self.write_sign_in(id, keys)
    }

    /// Keeps a sign-in that was renewed or ended while it was used, unless
    /// it's been taken off or replaced since.
    fn keep_sign_in(&self, id: &str, keys: &SignInKeys) {
        let writes = self.live().key_writes.clone();
        let _held = writes.lock().unwrap_or_else(|p| p.into_inner());
        let current = signin::load_keys(self.secrets.as_ref(), &keys_entry(id));
        if !matches!(current, Ok(Some(c)) if c.session == keys.session && c.signed_in()) {
            return;
        }
        if let Err(e) = self.write_sign_in(id, keys) {
            tracing::warn!(error = %e, "couldn't keep a backup storage's sign-in");
        }
    }

    /// The signed-in account of a storage on this device, which keeps what
    /// changes about the sign-in while it's used.
    pub(super) fn signed_in_account(self: &Arc<Self>, id: &str, account: Account) -> Result<Arc<SignedIn>> {
        let keys = self
            .sign_in_keys(id)?
            .filter(SignInKeys::signed_in)
            .ok_or_else(|| Error::Protocol("Sign in on this device first.".into()))?;
        let (core, storage) = (self.clone(), id.to_owned());
        let signed = SignedIn::new(account, self.account_endpoints(account), keys, move |keys| core.keep_sign_in(&storage, keys))?;
        Ok(Arc::new(signed))
    }

    /// Starts signing in to Google Drive or OneDrive. `client` is your own
    /// app's; leave it out to use the one typed on this device before.
    /// `storage` is the storage to sign in to, or none to add or restore.
    /// Open the page it gives, then [`Core::finish_backup_sign_in`].
    pub async fn start_backup_sign_in(
        &self,
        kind: BackupStorageKind,
        client: Option<SignInClient>,
        storage: Option<String>,
    ) -> Result<BackupSignIn> {
        let account = kind.account().ok_or_else(gone)?;
        let saved = match &storage {
            Some(id) => {
                if self.storage_kind(id)? != kind {
                    return Err(gone());
                }
                self.sign_in_keys(id)?
            }
            None => None,
        };
        let client = chosen_client(client, saved)?.checked(account)?;
        let loopback = Loopback::bind(account).await?;
        let (state, verifier) = (signin::random_token(), Zeroizing::new(signin::random_token()));
        let endpoints = self.account_endpoints(account);
        let url = signin::authorize_url(
            account,
            &endpoints,
            &client.client_id,
            &account.redirect(loopback.port()),
            &state,
            &signin::challenge(&verifier),
        )?;
        let id = uuid::Uuid::new_v4().simple().to_string();
        let flow = Flow { account, endpoints, client, loopback, state, verifier };
        let pending = Pending { id: id.clone(), kind, storage, cancel: Arc::default(), step: Step::Started(Box::new(flow)) };
        let old = self.live().signing_in.replace(pending);
        if let Some(old) = old {
            old.cancel();
        }
        Ok(BackupSignIn { id, url })
    }

    /// Waits for you to sign in in the browser.
    pub async fn finish_backup_sign_in(&self, sign_in: &str) -> Result<()> {
        let (flow, cancel) = {
            let mut live = self.live();
            let pending = live.signing_in.as_mut().filter(|p| p.id == sign_in).ok_or_else(over)?;
            match std::mem::replace(&mut pending.step, Step::Waiting) {
                Step::Started(flow) => (flow, pending.cancel.clone()),
                other => {
                    pending.step = other;
                    return Err(over());
                }
            }
        };
        let result = tokio::select! {
            biased;
            _ = cancel.notified() => Err(cancelled()),
            result = flow.finish() => result,
        };
        let keys = match result {
            Ok(keys) => keys,
            Err(e) => {
                self.cancel_backup_sign_in(sign_in);
                return Err(e);
            }
        };
        let storage = {
            let mut live = self.live();
            // Cancelled or replaced meanwhile: nothing is kept.
            let pending = live.signing_in.as_mut().filter(|p| p.id == sign_in).ok_or_else(cancelled)?;
            match pending.storage.clone() {
                Some(storage) => storage,
                None => {
                    pending.step = Step::SignedIn(keys);
                    return Ok(());
                }
            }
        };
        let kept = self.keep_new_sign_in(&storage, &keys);
        self.cancel_backup_sign_in(sign_in);
        kept
    }

    /// A new sign-in to storage you already have.
    fn keep_new_sign_in(&self, id: &str, keys: &SignInKeys) -> Result<()> {
        self.storage_kind(id)?;
        self.save_sign_in(id, keys)?;
        self.with(|s| {
            update_state(s, id, |st| {
                st.error = None;
                st.failures = 0;
                st.retry_at = None;
            })
        })?;
        self.emit(CoreEvent::Backups);
        self.wake();
        Ok(())
    }

    /// Gives up on a sign-in, or forgets one that wasn't used.
    pub fn cancel_backup_sign_in(&self, sign_in: &str) {
        let mut live = self.live();
        if live.signing_in.as_ref().is_some_and(|p| p.id == sign_in) {
            if let Some(pending) = live.signing_in.take() {
                pending.cancel();
            }
        }
    }

    /// A finished sign-in that's waiting to be used.
    fn finished_sign_in(&self, sign_in: &str) -> Result<(BackupStorageKind, SignInKeys)> {
        let live = self.live();
        match live.signing_in.as_ref().filter(|p| p.id == sign_in && p.storage.is_none()) {
            Some(Pending { kind, step: Step::SignedIn(keys), .. }) => Ok((*kind, keys.clone())),
            _ => Err(over()),
        }
    }

    /// Adds the storage a sign-in was for, keeping it in this device's key
    /// store.
    pub fn add_signed_in_storage(&self, sign_in: &str, schedule: BackupSchedule, keep: u32) -> Result<String> {
        let (kind, keys) = self.finished_sign_in(sign_in)?;
        let (id, target) = kind.signed_in_storage().ok_or_else(gone)?;
        self.with(|s| {
            if record_of(s, id)?.is_some() {
                return Err(Error::Protocol("That's in your backup storage already. Choose Sign in on it.".into()));
            }
            room_for_more(&records(&s.store)?)
        })?;
        // The sign-in first: a storage never shows without it here.
        self.save_sign_in(id, &keys)?;
        let saved = self.with(|s| {
            let record = StorageRecord {
                id: id.to_owned(),
                target,
                schedule: schedule.normalized(),
                keep: schedule::clamp_keep(keep),
                mailbox_keep: None,
                added_at: now_ms(),
                changed_at: 0,
            };
            self.change_record(s, record)
        });
        if let Err(e) = saved {
            self.delete_storage_keys(id);
            return Err(e);
        }
        self.cancel_backup_sign_in(sign_in);
        self.emit(CoreEvent::Backups);
        self.wake();
        Ok(id.to_owned())
    }

    /// "Disconnect": takes the sign-in off this device. The client ID and
    /// secret stay for signing in again, your other devices stay signed in,
    /// and the backups stay where they are.
    pub fn disconnect_backup_storage(&self, id: &str) -> Result<()> {
        if self.storage_kind(id)?.account().is_none() {
            return Err(gone());
        }
        {
            let mut live = self.live();
            if live.signing_in.as_ref().is_some_and(|p| p.storage.as_deref() == Some(id)) {
                if let Some(pending) = live.signing_in.take() {
                    pending.cancel();
                }
            }
        }
        {
            let writes = self.live().key_writes.clone();
            let _held = writes.lock().unwrap_or_else(|p| p.into_inner());
            if let Some(mut keys) = signin::load_keys(self.secrets.as_ref(), &keys_entry(id))? {
                keys.sign_out();
                self.write_sign_in(id, &keys)?;
            }
        }
        self.with(|s| {
            update_state(s, id, |st| {
                st.error = None;
                st.failures = 0;
                st.retry_at = None;
            })
        })?;
        self.emit(CoreEvent::Backups);
        Ok(())
    }

    /// The account folder in the storage a finished sign-in is for.
    fn signed_in_folder(&self, sign_in: &str, words: &RecoveryWords) -> Result<(BackupStorageKind, Arc<SignedIn>, AddedStorage)> {
        let (kind, keys) = self.finished_sign_in(sign_in)?;
        let account = kind.account().ok_or_else(gone)?;
        // What changes is read back afterwards.
        let signed = Arc::new(SignedIn::new(account, self.account_endpoints(account), keys, |_| {})?);
        let storage = Access::SignedIn(signed.clone()).open(&account_folder(words))?;
        Ok((kind, signed, storage))
    }

    /// Keeps what changed about a sign-in that's still waiting.
    async fn note_sign_in(&self, sign_in: &str, signed: &SignedIn) {
        let keys = signed.keys().await;
        if let Some(pending) = self.live().signing_in.as_mut().filter(|p| p.id == sign_in) {
            pending.step = Step::SignedIn(keys);
        }
    }

    /// On a new device: the backups for these words in the storage signed in
    /// to, newest first.
    pub async fn find_signed_in_backups(&self, words: &str, sign_in: &str) -> Result<Vec<FoundBackup>> {
        let words = RecoveryWords::parse(words)?;
        let (_, signed, storage) = self.signed_in_folder(sign_in, &words)?;
        let found = backend::backups(&storage).await;
        self.note_sign_in(sign_in, &signed).await;
        found
    }

    /// Restores an account on a new device from a backup in the storage signed
    /// in to, and sets that storage up here.
    pub async fn restore_from_signed_in(&self, words: &str, sign_in: &str, name: &str) -> Result<Profile> {
        self.ensure_no_account()?;
        let parsed = RecoveryWords::parse(words)?;
        let (kind, signed, storage) = self.signed_in_folder(sign_in, &parsed)?;
        let restored = self.restore_from(words, &storage, name).await;
        self.note_sign_in(sign_in, &signed).await;
        let (profile, holding) = restored?;
        // The account is back whether or not this part works.
        if let Err(e) = self.keep_restored_sign_in(kind, &signed.keys().await, holding) {
            tracing::warn!(error = %e, "restored, but couldn't set the backup storage up");
        }
        self.cancel_backup_sign_in(sign_in);
        self.emit(CoreEvent::Profile);
        self.emit(CoreEvent::Chats);
        Ok(profile)
    }

    /// After a restore: the storage it came from, signed in. The backup may
    /// already know it.
    fn keep_restored_sign_in(&self, kind: BackupStorageKind, keys: &SignInKeys, holding: Holding) -> Result<()> {
        let (id, target) = kind.signed_in_storage().ok_or_else(gone)?;
        self.save_sign_in(id, keys)?;
        self.with(|s| {
            if record_of(s, id)?.is_none() {
                let record = StorageRecord {
                    id: id.to_owned(),
                    target,
                    schedule: BackupSchedule::default(),
                    keep: DEFAULT_KEEP,
                    mailbox_keep: None,
                    added_at: now_ms(),
                    changed_at: 0,
                };
                self.change_record(s, record)?;
            }
            Ok(())
        })?;
        self.note_holding(id, holding)?;
        self.wake();
        Ok(())
    }
}
