//! Signing in to Google Drive and OneDrive with an app you registered
//! yourself: selfchat ships no client IDs. OAuth 2.0 authorization code with
//! PKCE and a redirect back to this computer ([`super::loopback`]), then
//! access tokens made from the lasting sign-in (the refresh token) as they're
//! needed.
//!
//! The client ID, secret and sign-in are kept in this device's OS key store
//! and nowhere else, like the keys of other backup storage.

use std::sync::Arc;
use std::time::{Duration, Instant};

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine as _;
use rand::rngs::OsRng;
use rand::RngCore as _;
use reqwest::header::CONTENT_TYPE;
use reqwest::redirect::Policy;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use zeroize::{Zeroize, ZeroizeOnDrop, Zeroizing};

use super::http::{self, Answer, Service, MAX_ANSWER, RETRY_WAIT};
use crate::secrets::SecretStore;
use crate::{now_ms, Error, Result};

/// The only part of a Google Drive selfchat asks for: its own hidden folder.
const DRIVE_SCOPE: &str = "https://www.googleapis.com/auth/drive.appdata";
/// The only part of a OneDrive selfchat asks for: its own app folder, and
/// staying signed in.
const ONEDRIVE_SCOPE: &str = "Files.ReadWrite.AppFolder offline_access";
/// How long a Google sign-in lasts while your Google project is in Testing.
const TESTING_MS: i64 = 7 * 24 * 60 * 60 * 1000;
/// Room for clocks that disagree a little.
const SLACK_MS: i64 = 12 * 60 * 60 * 1000;
/// A new access token is made this long before the old one runs out.
const EARLY: Duration = Duration::from_secs(60);

/// Whose account you sign in with.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Account {
    Google,
    Microsoft,
}

/// Where an account is signed in to and its storage reached.
#[derive(Debug, Clone)]
pub(super) struct Endpoints {
    /// The sign-in page.
    pub authorize: String,
    pub token: String,
    /// The Drive or Microsoft Graph API.
    pub api: String,
    /// Where Drive uploads go.
    pub upload: String,
}

impl Account {
    /// The company, in messages.
    pub(super) fn name(self) -> &'static str {
        match self {
            Self::Google => "Google",
            Self::Microsoft => "Microsoft",
        }
    }

    pub(super) fn endpoints(self) -> Endpoints {
        match self {
            Self::Google => Endpoints {
                authorize: "https://accounts.google.com/o/oauth2/v2/auth".into(),
                token: "https://oauth2.googleapis.com/token".into(),
                api: "https://www.googleapis.com/drive/v3".into(),
                upload: "https://www.googleapis.com/upload/drive/v3".into(),
            },
            // "common" takes personal and work or school accounts, when your
            // app registration allows both.
            Self::Microsoft => Endpoints {
                authorize: "https://login.microsoftonline.com/common/oauth2/v2.0/authorize".into(),
                token: "https://login.microsoftonline.com/common/oauth2/v2.0/token".into(),
                api: "https://graph.microsoft.com/v1.0".into(),
                upload: "https://graph.microsoft.com/v1.0".into(),
            },
        }
    }

    fn scope(self) -> &'static str {
        match self {
            Self::Google => DRIVE_SCOPE,
            Self::Microsoft => ONEDRIVE_SCOPE,
        }
    }

    /// The address the sign-in page sends you back to, on `port`. Google
    /// takes the loopback number; Microsoft takes any port of the registered
    /// `http://localhost`.
    pub(super) fn redirect(self, port: u16) -> String {
        match self {
            Self::Google => format!("http://127.0.0.1:{port}"),
            Self::Microsoft => format!("http://localhost:{port}"),
        }
    }
}

/// Your own app's client ID, and for Google its client secret (Google
/// doesn't treat a desktop app's as secret, but it stays in the key store
/// all the same).
#[derive(Clone, Default, Serialize, Deserialize, Zeroize, ZeroizeOnDrop)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct SignInClient {
    pub client_id: String,
    /// Empty for Microsoft, which has none.
    pub client_secret: String,
}

impl std::fmt::Debug for SignInClient {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("SignInClient(hidden)")
    }
}

impl SignInClient {
    /// Tidied and checked: what to sign in with.
    pub(super) fn checked(&self, account: Account) -> Result<Self> {
        let id = self.client_id.trim();
        let secret = self.client_secret.trim();
        let plain = |s: &str| !s.is_empty() && s.len() <= 256 && s.bytes().all(|b| b.is_ascii_graphic());
        let wrong = |m: &str| Error::Protocol(m.into());
        match account {
            Account::Google => {
                if !plain(id) || !id.ends_with(".apps.googleusercontent.com") {
                    return Err(wrong("Paste the client ID from your Google project. It ends in .apps.googleusercontent.com."));
                }
                if !plain(secret) {
                    return Err(wrong("Paste the client secret too, without spaces."));
                }
                Ok(Self { client_id: id.into(), client_secret: secret.into() })
            }
            Account::Microsoft => {
                if id.len() != 36 || uuid::Uuid::parse_str(id).is_err() {
                    return Err(wrong(
                        "Paste the Application (client) ID from your app registration, like 00000000-0000-0000-0000-000000000000.",
                    ));
                }
                Ok(Self { client_id: id.into(), client_secret: String::new() })
            }
        }
    }
}

/// What this device keeps in its key store for storage you sign in to.
#[derive(Clone, Default, PartialEq, Serialize, Deserialize, Zeroize, ZeroizeOnDrop)]
#[serde(rename_all = "camelCase")]
pub(super) struct SignInKeys {
    pub client_id: String,
    #[serde(default)]
    pub client_secret: String,
    /// The lasting sign-in. Empty once you're signed out.
    #[serde(default)]
    pub refresh_token: String,
    #[serde(default)]
    pub signed_in_at: i64,
    /// When the sign-in last worked.
    #[serde(default)]
    pub used_at: i64,
    /// When the account said the sign-in runs out, if it did.
    #[serde(default)]
    pub expires_at: Option<i64>,
    /// New for every sign-in, so a late renewal can't bring an old one back.
    #[serde(default)]
    pub session: String,
    /// The account ended the sign-in: it has to be done again.
    #[serde(default)]
    pub ended: bool,
}

impl std::fmt::Debug for SignInKeys {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("SignInKeys(hidden)")
    }
}

impl SignInKeys {
    pub(super) fn signed_in(&self) -> bool {
        !self.refresh_token.is_empty()
    }

    pub(super) fn client(&self) -> SignInClient {
        SignInClient { client_id: self.client_id.clone(), client_secret: self.client_secret.clone() }
    }

    /// Takes the sign-in off, keeping the client ID and secret.
    pub(super) fn sign_out(&mut self) {
        self.refresh_token.zeroize();
        self.expires_at = None;
        self.ended = false;
        self.session = uuid::Uuid::new_v4().simple().to_string();
    }
}

// The key store ---------------------------------------------------------------

/// How much of a sign-in goes in one key store entry: Windows holds at most
/// 1280 characters in one, and a sign-in can be longer.
const PIECE: usize = 1000;
const MAX_PIECES: usize = 12;

/// The entry for the rest, and which of two places its sign-in is in.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Stored {
    #[serde(flatten)]
    keys: SignInKeys,
    #[serde(default)]
    place: u8,
    #[serde(default)]
    pieces: usize,
}

fn piece_entry(entry: &str, place: u8, i: usize) -> String {
    format!("{entry}-signin-{place}-{i}")
}

fn read_stored(secrets: &dyn SecretStore, entry: &str) -> Result<Option<Stored>> {
    Ok(secrets.entry(entry).get()?.and_then(|raw| serde_json::from_str(&raw).ok()))
}

/// The sign-in kept under `entry`.
pub(super) fn load_keys(secrets: &dyn SecretStore, entry: &str) -> Result<Option<SignInKeys>> {
    let Some(stored) = read_stored(secrets, entry)? else { return Ok(None) };
    let mut keys = stored.keys.clone();
    let mut token = Zeroizing::new(String::new());
    for i in 0..stored.pieces.min(MAX_PIECES) {
        match secrets.entry(&piece_entry(entry, stored.place, i)).get()? {
            Some(piece) => token.push_str(&piece),
            // Part of it is gone: signed out, with the client ID still here.
            None => {
                token.zeroize();
                break;
            }
        }
    }
    keys.refresh_token = token.to_string();
    Ok(Some(keys))
}

/// Keeps a sign-in under `entry`. The new one is written beside the old,
/// which goes once the new one is whole.
pub(super) fn save_keys(secrets: &dyn SecretStore, entry: &str, keys: &SignInKeys) -> Result<()> {
    let old = read_stored(secrets, entry)?.map(|s| (s.place, s.pieces));
    let place = old.map_or(0, |(place, _)| 1 - place.min(1));
    // Client IDs, secrets and sign-ins are plain ASCII.
    let pieces: Vec<&[u8]> = keys.refresh_token.as_bytes().chunks(PIECE).collect();
    if pieces.len() > MAX_PIECES || !keys.refresh_token.is_ascii() {
        return Err(Error::KeyStorage("the sign-in is too long to keep".into()));
    }
    for (i, piece) in pieces.iter().enumerate() {
        let piece = std::str::from_utf8(piece).map_err(|_| Error::KeyStorage("the sign-in can't be kept".into()))?;
        secrets.entry(&piece_entry(entry, place, i)).set(piece)?;
    }
    let mut rest = keys.clone();
    rest.refresh_token.zeroize();
    let stored = Stored { keys: rest, place, pieces: pieces.len() };
    let raw = Zeroizing::new(serde_json::to_string(&stored)?);
    secrets.entry(entry).set(&raw)?;
    if let Some((place, pieces)) = old {
        for i in 0..pieces.min(MAX_PIECES) {
            secrets.entry(&piece_entry(entry, place, i)).delete()?;
        }
    }
    Ok(())
}

/// Takes everything kept under `entry` out of the key store.
pub(super) fn delete_keys(secrets: &dyn SecretStore, entry: &str) -> Result<()> {
    if let Some(stored) = read_stored(secrets, entry)? {
        for i in 0..stored.pieces.min(MAX_PIECES) {
            secrets.entry(&piece_entry(entry, stored.place, i)).delete()?;
        }
    }
    secrets.entry(entry).delete()
}

// PKCE, state and the sign-in page ---------------------------------------------

/// 32 random bytes as text that can go in an address.
pub(super) fn random_token() -> String {
    let mut bytes = Zeroizing::new([0u8; 32]);
    OsRng.fill_bytes(bytes.as_mut());
    URL_SAFE_NO_PAD.encode(bytes.as_ref())
}

/// What the sign-in page is shown for a PKCE verifier (S256).
pub(super) fn challenge(verifier: &str) -> String {
    URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()))
}

/// The page to open in the browser.
pub(super) fn authorize_url(
    account: Account,
    endpoints: &Endpoints,
    client_id: &str,
    redirect: &str,
    state: &str,
    challenge: &str,
) -> Result<String> {
    let mut url = url::Url::parse(&endpoints.authorize).map_err(|_| Error::Protocol("Couldn't make the sign-in page.".into()))?;
    {
        let mut query = url.query_pairs_mut();
        query
            .append_pair("client_id", client_id)
            .append_pair("redirect_uri", redirect)
            .append_pair("response_type", "code")
            .append_pair("scope", account.scope())
            .append_pair("state", state)
            .append_pair("code_challenge", challenge)
            .append_pair("code_challenge_method", "S256");
        match account {
            // A lasting sign-in, every time you sign in.
            Account::Google => query.append_pair("access_type", "offline").append_pair("prompt", "consent"),
            // Ask which account, rather than taking the browser's.
            Account::Microsoft => query.append_pair("response_mode", "query").append_pair("prompt", "select_account"),
        };
    }
    Ok(url.into())
}

// Tokens ------------------------------------------------------------------------

/// Requests to an account's token address.
struct TokenWords(Account);

impl Service for TokenWords {
    fn unreachable(&self, timed_out: bool) -> Error {
        let name = self.0.name();
        Error::Network(if timed_out {
            format!("{name} took too long to answer.")
        } else {
            format!("Couldn't reach {name}. Check your connection.")
        })
    }

    fn too_big(&self) -> Error {
        self.unreadable()
    }

    fn unreadable(&self) -> Error {
        Error::Network(format!("{} gave an answer selfchat couldn't read.", self.0.name()))
    }
}

#[derive(Deserialize, Zeroize, ZeroizeOnDrop)]
pub(super) struct Tokens {
    pub access_token: String,
    /// Seconds.
    #[serde(default)]
    pub expires_in: u64,
    #[serde(default)]
    pub refresh_token: Option<String>,
    #[serde(default)]
    pub scope: Option<String>,
    /// Seconds, when the lasting sign-in runs out.
    #[serde(default)]
    pub refresh_token_expires_in: Option<u64>,
}

#[derive(Default, Deserialize)]
#[serde(default)]
struct Refusal {
    error: String,
    error_description: String,
}

pub(super) enum TokenError {
    /// The account said no.
    Refused { error: String, description: String },
    /// Couldn't ask.
    Failed(Error),
}

async fn request_token(
    account: Account,
    http: &reqwest::Client,
    endpoints: &Endpoints,
    wait: Duration,
    form: &[(&str, &str)],
) -> std::result::Result<Tokens, TokenError> {
    // Made in one go: it can't be held while waiting for the answer.
    let body = {
        let mut body = url::form_urlencoded::Serializer::new(String::new());
        body.extend_pairs(form);
        // Google needs the scope only on the sign-in page.
        if account == Account::Microsoft {
            body.append_pair("scope", account.scope());
        }
        Zeroizing::new(body.finish())
    };
    let words = TokenWords(account);
    let request = || {
        http.post(&endpoints.token).header(CONTENT_TYPE, "application/x-www-form-urlencoded").body(body.as_bytes().to_vec())
    };
    let answer: Answer = http::send(&words, wait, request, MAX_ANSWER).await.map_err(TokenError::Failed)?;
    let body = Zeroizing::new(answer.body);
    if (200..300).contains(&answer.status) {
        return serde_json::from_slice::<Tokens>(&body)
            .ok()
            .filter(|t| !t.access_token.is_empty())
            .ok_or_else(|| TokenError::Failed(words.unreadable()));
    }
    let refusal: Refusal = serde_json::from_slice(&body).unwrap_or_default();
    if refusal.error.is_empty() || answer.status >= 500 || answer.status == 429 {
        let message = format!("{} had a problem (error {}). Try again in a moment.", account.name(), answer.status);
        return Err(TokenError::Failed(Error::Network(message)));
    }
    Err(TokenError::Refused { error: refusal.error, description: refusal.error_description })
}

/// What to do about the mistakes people make setting their app up.
fn setup_mistake(account: Account, error: &str, description: &str) -> Option<&'static str> {
    let has = |code: &str| description.contains(code);
    match account {
        Account::Google => match error {
            "invalid_client" | "deleted_client" | "unauthorized_client" => {
                Some("Google doesn't know that client ID and secret. Check both, and that the client is a Desktop app.")
            }
            "admin_policy_enforced" | "org_internal" => {
                Some("This Google account isn't allowed to use your app. Check the consent screen in your Google project.")
            }
            _ => None,
        },
        Account::Microsoft => {
            if has("AADSTS700016") || has("AADSTS900023") {
                Some("Microsoft doesn't know that Application (client) ID. Check it.")
            } else if has("AADSTS9002331") || has("AADSTS50194") || has("AADSTS50020") {
                Some(
                    "Your app registration doesn't allow this account. Under Supported account types, choose any \
                     organizational directory and personal Microsoft accounts.",
                )
            } else if has("AADSTS7000218") || has("AADSTS50011") || has("AADSTS9002327") {
                Some(
                    "In your app registration, add http://localhost under Mobile and desktop applications and turn on \
                     Allow public client flows.",
                )
            } else if has("AADSTS90094") {
                // Not AADSTS65001: that's also what taking access back says.
                Some("Your organization needs an administrator to allow your app.")
            } else if error == "unauthorized_client" {
                Some("Microsoft won't let that app sign you in. Check the Application (client) ID and your app registration.")
            } else {
                None
            }
        }
    }
}

/// Only what's safe to show of an error name from outside.
fn short(error: &str) -> String {
    error.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '_').take(48).collect()
}

/// Why the sign-in page sent you back without letting selfchat in.
pub(super) fn refused_on_page(account: Account, error: &str, description: &str) -> Error {
    let message = match setup_mistake(account, error, description) {
        Some(m) => m.to_owned(),
        None if error == "access_denied" => "selfchat wasn't allowed in. Sign in again and allow it.".to_owned(),
        None => format!("{} didn't sign you in ({}). Try again.", account.name(), short(error)),
    };
    Error::Protocol(message)
}

/// Trades the code the sign-in page sent back for a sign-in.
#[allow(clippy::too_many_arguments)]
pub(super) async fn exchange_code(
    account: Account,
    http: &reqwest::Client,
    endpoints: &Endpoints,
    wait: Duration,
    client: &SignInClient,
    code: &str,
    verifier: &str,
    redirect: &str,
) -> Result<(SignInKeys, Tokens)> {
    let mut form = vec![
        ("client_id", client.client_id.as_str()),
        ("grant_type", "authorization_code"),
        ("code", code),
        ("code_verifier", verifier),
        ("redirect_uri", redirect),
    ];
    if account == Account::Google {
        form.push(("client_secret", client.client_secret.as_str()));
    }
    let tokens = request_token(account, http, endpoints, wait, &form).await.map_err(|e| match e {
        TokenError::Failed(e) => e,
        TokenError::Refused { error, description } => Error::Protocol(match setup_mistake(account, &error, &description) {
            Some(m) => m.to_owned(),
            None => format!("That sign-in didn't work ({}). Try again.", short(&error)),
        }),
    })?;
    // Google lets each part of what's asked for be unticked.
    if account == Account::Google && tokens.scope.as_deref().is_some_and(|s| !s.split(' ').any(|s| s == DRIVE_SCOPE)) {
        return Err(Error::Protocol("selfchat needs its own folder in your Drive. Sign in again and allow it.".into()));
    }
    let Some(refresh_token) = tokens.refresh_token.clone().filter(|t| !t.is_empty()) else {
        return Err(Error::Protocol(match account {
            Account::Google => "Google didn't give a lasting sign-in. Check the client is a Desktop app, then try again.".into(),
            Account::Microsoft => "Microsoft didn't give a lasting sign-in. Add the offline_access permission, then try again.".into(),
        }));
    };
    let now = now_ms();
    let keys = SignInKeys {
        client_id: client.client_id.clone(),
        client_secret: client.client_secret.clone(),
        refresh_token,
        signed_in_at: now,
        used_at: now,
        expires_at: runs_out(now, tokens.refresh_token_expires_in),
        session: uuid::Uuid::new_v4().simple().to_string(),
        ended: false,
    };
    Ok((keys, tokens))
}

fn runs_out(now: i64, seconds: Option<u64>) -> Option<i64> {
    seconds.map(|s| now.saturating_add(i64::try_from(s.saturating_mul(1000)).unwrap_or(i64::MAX)))
}

/// What to say when an account ends a sign-in that worked before.
pub(super) fn signed_out_message(account: Account, keys: &SignInKeys, now: i64) -> String {
    // A project still in Testing signs you out after seven days.
    let ran_out = keys.expires_at.is_some_and(|at| at - keys.signed_in_at <= TESTING_MS + SLACK_MS && now >= at - SLACK_MS);
    let after_a_week = now - keys.signed_in_at >= TESTING_MS - SLACK_MS && keys.used_at <= keys.signed_in_at + TESTING_MS + SLACK_MS;
    if account == Account::Google && (ran_out || after_a_week) {
        "Google signed selfchat out after 7 days, as it does while your Google project is in Testing. Choose Publish app in \
         your Google project, then Sign in again."
            .into()
    } else {
        format!("{} signed selfchat out. Sign in again.", account.name())
    }
}

/// One signed-in account: gives access tokens, making new ones as they're
/// needed.
pub(super) struct SignedIn {
    pub account: Account,
    pub endpoints: Endpoints,
    http: reqwest::Client,
    wait: Duration,
    state: tokio::sync::Mutex<State>,
    /// Keeps the sign-in after it changed.
    keep: Box<dyn Fn(&SignInKeys) + Send + Sync>,
}

struct State {
    keys: SignInKeys,
    /// The access token and when to stop using it.
    access: Option<(Zeroizing<String>, Instant)>,
}

fn lasting(tokens: &Tokens) -> (Zeroizing<String>, Instant) {
    let seconds = if tokens.expires_in == 0 { 3600 } else { tokens.expires_in.min(24 * 3600) };
    let until = Instant::now() + Duration::from_secs(seconds).saturating_sub(EARLY);
    (Zeroizing::new(tokens.access_token.clone()), until)
}

impl SignedIn {
    pub(super) fn new(
        account: Account,
        endpoints: Endpoints,
        keys: SignInKeys,
        keep: impl Fn(&SignInKeys) + Send + Sync + 'static,
    ) -> Result<Self> {
        Ok(Self {
            account,
            endpoints,
            // A token request carries secrets: it goes nowhere else.
            http: http::client(Policy::none())?,
            wait: RETRY_WAIT,
            state: tokio::sync::Mutex::new(State { keys, access: None }),
            keep: Box::new(keep),
        })
    }

    /// With the access token that came with the sign-in.
    pub(super) fn with_access(mut self, tokens: &Tokens) -> Self {
        self.state.get_mut().access = Some(lasting(tokens));
        self
    }

    /// Shorter waits, for tests.
    #[cfg(test)]
    pub(super) fn tuned(mut self, wait: Duration) -> Self {
        self.wait = wait;
        self
    }

    /// The sign-in as it is now.
    pub(super) async fn keys(&self) -> SignInKeys {
        self.state.lock().await.keys.clone()
    }

    /// An access token: the one at hand, or a new one when it ran out or was
    /// `refused`.
    pub(super) async fn token(&self, refused: Option<&str>) -> Result<Zeroizing<String>> {
        let mut state = self.state.lock().await;
        if let Some((token, until)) = &state.access {
            if Instant::now() < *until && refused != Some(token.as_str()) {
                return Ok(token.clone());
            }
        }
        state.access = None;
        let account = self.account;
        if !state.keys.signed_in() {
            return Err(Error::Network(if state.keys.ended {
                signed_out_message(account, &state.keys, now_ms())
            } else {
                "Sign in on this device first.".into()
            }));
        }
        let keys = state.keys.clone();
        let mut form = vec![
            ("client_id", keys.client_id.as_str()),
            ("grant_type", "refresh_token"),
            ("refresh_token", keys.refresh_token.as_str()),
        ];
        if account == Account::Google {
            form.push(("client_secret", keys.client_secret.as_str()));
        }
        match request_token(account, &self.http, &self.endpoints, self.wait, &form).await {
            Ok(tokens) => {
                let access = lasting(&tokens);
                let token = access.0.clone();
                state.access = Some(access);
                let now = now_ms();
                // Microsoft gives a new lasting sign-in each time.
                let renewed = tokens.refresh_token.clone().filter(|t| !t.is_empty() && *t != state.keys.refresh_token);
                // Noting each use needn't write to the key store every time.
                if renewed.is_some() || now - state.keys.used_at >= 60 * 60 * 1000 {
                    if let Some(renewed) = renewed {
                        state.keys.refresh_token = renewed;
                    }
                    state.keys.used_at = now;
                    if let Some(at) = runs_out(now, tokens.refresh_token_expires_in) {
                        state.keys.expires_at = Some(at);
                    }
                    (self.keep)(&state.keys);
                }
                Ok(token)
            }
            Err(TokenError::Failed(e)) => Err(e),
            Err(TokenError::Refused { error, description }) => {
                let over = matches!(error.as_str(), "invalid_grant" | "interaction_required" | "consent_required");
                let message = match setup_mistake(account, &error, &description) {
                    Some(mistake) => format!("{mistake} Then sign in again."),
                    None if over => signed_out_message(account, &state.keys, now_ms()),
                    None => {
                        return Err(Error::Network(format!(
                            "{} refused to renew the sign-in ({}).",
                            account.name(),
                            short(&error)
                        )))
                    }
                };
                // Over: not tried again until you sign in again.
                state.keys.ended = true;
                state.keys.refresh_token.zeroize();
                (self.keep)(&state.keys);
                Err(Error::Network(message))
            }
        }
    }
}

/// Requests to the storage of a signed-in account.
pub(super) struct Remote {
    pub signed: Arc<SignedIn>,
    /// Follows no redirects: a request with the sign-in goes only where it's
    /// sent, and Drive answers "carry on" with one.
    pub api: reqwest::Client,
    /// Follows redirects, for downloads.
    pub download: reqwest::Client,
    pub wait: Duration,
}

impl Remote {
    pub(super) fn new(signed: Arc<SignedIn>) -> Result<Self> {
        Ok(Self { signed, api: http::client(Policy::none())?, download: http::client(Policy::limited(5))?, wait: RETRY_WAIT })
    }

    /// Sends a request with the access token, and once more with a new one if
    /// that's turned down.
    pub(super) async fn send<S: Service>(
        &self,
        service: &S,
        request: impl Fn(&str) -> reqwest::RequestBuilder + Send + Sync,
        max: u64,
    ) -> Result<Answer> {
        let token = self.signed.token(None).await?;
        let answer = http::send(service, self.wait, || request(token.as_str()), max).await?;
        if answer.status != 401 {
            return Ok(answer);
        }
        let token = self.signed.token(Some(token.as_str())).await?;
        http::send(service, self.wait, || request(token.as_str()), max).await
    }
}

/// Whether an address the storage gave can be used: as safe as the one it
/// came from.
pub(super) fn safe_address(address: &str, from: &str) -> bool {
    let (Ok(address), Ok(from)) = (url::Url::parse(address), url::Url::parse(from)) else { return false };
    address.scheme() == "https" || address.scheme() == from.scheme()
}

/// Whether an address is on the same server as `from`, so it may be given
/// the sign-in.
pub(super) fn same_server(address: &str, from: &str) -> bool {
    let (Ok(address), Ok(from)) = (url::Url::parse(address), url::Url::parse(from)) else { return false };
    address.origin() == from.origin()
}

#[cfg(test)]
mod tests {
    use super::*;

    const DAY_MS: i64 = 24 * 60 * 60 * 1000;

    #[test]
    fn pkce_follows_the_standard() {
        // The worked example in RFC 7636, appendix B.
        assert_eq!(challenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"), "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
        let (a, b) = (random_token(), random_token());
        assert_ne!(a, b);
        // A verifier must be 43 to 128 characters from the unreserved set.
        assert_eq!(a.len(), 43);
        assert!(a.bytes().all(|c| c.is_ascii_alphanumeric() || b"-_".contains(&c)), "{a}");
    }

    fn query(url: &str) -> std::collections::HashMap<String, String> {
        url::Url::parse(url).unwrap().query_pairs().into_owned().collect()
    }

    #[test]
    fn the_google_sign_in_page_asks_for_the_app_folder_only() {
        let redirect = Account::Google.redirect(4321);
        assert_eq!(redirect, "http://127.0.0.1:4321");
        let url = authorize_url(Account::Google, &Account::Google.endpoints(), "id 1&2", &redirect, "st", "ch").unwrap();
        assert!(url.starts_with("https://accounts.google.com/o/oauth2/v2/auth?"), "{url}");
        let q = query(&url);
        assert_eq!(q["client_id"], "id 1&2", "escaped");
        assert_eq!(q["redirect_uri"], redirect);
        assert_eq!(q["scope"], "https://www.googleapis.com/auth/drive.appdata");
        assert_eq!((q["response_type"].as_str(), q["code_challenge_method"].as_str()), ("code", "S256"));
        assert_eq!((q["state"].as_str(), q["code_challenge"].as_str()), ("st", "ch"));
        assert_eq!((q["access_type"].as_str(), q["prompt"].as_str()), ("offline", "consent"));
        assert!(!url.contains("client_secret"));
    }

    #[test]
    fn the_microsoft_sign_in_page_takes_any_account_and_localhost() {
        let redirect = Account::Microsoft.redirect(50000);
        assert_eq!(redirect, "http://localhost:50000");
        let url = authorize_url(Account::Microsoft, &Account::Microsoft.endpoints(), "id", &redirect, "st", "ch").unwrap();
        assert!(url.starts_with("https://login.microsoftonline.com/common/oauth2/v2.0/authorize?"), "{url}");
        let q = query(&url);
        assert_eq!(q["scope"], "Files.ReadWrite.AppFolder offline_access");
        assert_eq!(q["redirect_uri"], redirect);
        assert_eq!((q["response_type"].as_str(), q["response_mode"].as_str()), ("code", "query"));
        assert_eq!(q["code_challenge_method"], "S256");
    }

    #[test]
    fn client_ids_are_checked_before_the_browser_opens() {
        let client = |id: &str, secret: &str| SignInClient { client_id: id.into(), client_secret: secret.into() };
        let google = client(" 123-abc.apps.googleusercontent.com ", " GOCSPX-x ").checked(Account::Google).unwrap();
        assert_eq!((google.client_id.as_str(), google.client_secret.as_str()), ("123-abc.apps.googleusercontent.com", "GOCSPX-x"));
        for (id, secret) in [("", "x"), ("123", "x"), ("a b.apps.googleusercontent.com", "x"), ("1.apps.googleusercontent.com", "")] {
            assert!(client(id, secret).checked(Account::Google).is_err(), "{id:?} {secret:?}");
        }
        let id = "00000000-1111-2222-3333-444444444444";
        let microsoft = client(id, "ignored").checked(Account::Microsoft).unwrap();
        assert_eq!((microsoft.client_id.as_str(), microsoft.client_secret.as_str()), (id, ""));
        for id in ["", "not-an-id", "00000000111122223333444444444444"] {
            assert!(client(id, "").checked(Account::Microsoft).is_err(), "{id:?}");
        }
        assert!(!format!("{:?}", client("a", "very-secret")).contains("very-secret"));
    }

    #[test]
    fn a_google_sign_out_after_a_week_says_to_publish_the_app() {
        let start = 1_795_000_000_000;
        // A sign-in made at `start`, then changed.
        let keys_with = |change: &dyn Fn(&mut SignInKeys)| {
            let mut keys = SignInKeys::default();
            keys.signed_in_at = start;
            keys.used_at = start + 6 * DAY_MS;
            change(&mut keys);
            keys
        };
        let keys = keys_with(&|_| {});
        let say = |keys: &SignInKeys, after: i64| signed_out_message(Account::Google, keys, start + after);
        assert!(say(&keys, 7 * DAY_MS).contains("Publish app"));
        assert!(say(&keys, 20 * DAY_MS).contains("Publish app"), "noticed later, after the computer was off");
        assert_eq!(say(&keys, 3 * DAY_MS), "Google signed selfchat out. Sign in again.", "too soon: you did it");
        let long = keys_with(&|k| k.used_at = start + 30 * DAY_MS);
        assert!(!say(&long, 31 * DAY_MS).contains("Publish app"), "it outlived a week, so the app is published");
        // Google said it would run out.
        let said = keys_with(&|k| k.expires_at = Some(start + 7 * DAY_MS));
        assert!(say(&said, 7 * DAY_MS - 1000).contains("Publish app"));
        assert_eq!(signed_out_message(Account::Microsoft, &keys, start + 8 * DAY_MS), "Microsoft signed selfchat out. Sign in again.");
    }

    #[test]
    fn only_safe_addresses_are_used() {
        let base = "https://graph.microsoft.com/v1.0";
        assert!(safe_address("https://upload.example.com/abc", base));
        assert!(!safe_address("http://upload.example.com/abc", base));
        assert!(!safe_address("file:///etc/passwd", base));
        assert!(same_server("https://graph.microsoft.com/v1.0/next", base));
        assert!(!same_server("https://graph.example.com/v1.0/next", base));
        assert!(!same_server("http://graph.microsoft.com/v1.0/next", base));
    }

    #[test]
    fn setup_mistakes_say_what_to_change() {
        let page = |account, error, description| refused_on_page(account, error, description).to_string();
        assert!(page(Account::Google, "access_denied", "").contains("allow it"));
        assert!(page(Account::Microsoft, "invalid_request", "AADSTS9002331: use consumers").contains("Supported account types"));
        assert!(page(Account::Microsoft, "invalid_client", "AADSTS7000218: no secret").contains("Allow public client flows"));
        assert!(page(Account::Microsoft, "x", "AADSTS700016: unknown app").contains("Application (client) ID"));
        assert_eq!(page(Account::Google, "<b>odd</b>", ""), "Google didn't sign you in (boddb). Try again.");
    }

    #[test]
    fn a_long_sign_in_is_kept_in_pieces_the_key_store_can_hold() {
        let secrets = crate::tests::Shared::default();
        let long = "r".repeat(3500);
        let mut keys = SignInKeys::default();
        (keys.client_id, keys.refresh_token, keys.session) = ("id".into(), long.clone(), "s".into());
        save_keys(&secrets, "backup-storage-onedrive", &keys).unwrap();
        for name in secrets.names() {
            let entry = secrets.entry(name.trim_start_matches('/'));
            assert!(entry.get().unwrap().unwrap().len() <= 1280, "{name}");
        }
        assert_eq!(secrets.names().len(), 5, "{:?}", secrets.names());
        assert!(load_keys(&secrets, "backup-storage-onedrive").unwrap().unwrap() == keys);
        // A shorter one leaves nothing of the old one behind.
        let mut short = keys.clone();
        short.refresh_token = "short".into();
        save_keys(&secrets, "backup-storage-onedrive", &short).unwrap();
        assert_eq!(secrets.names().len(), 2, "{:?}", secrets.names());
        assert!(load_keys(&secrets, "backup-storage-onedrive").unwrap().unwrap() == short);
        let mut out = short.clone();
        out.sign_out();
        save_keys(&secrets, "backup-storage-onedrive", &out).unwrap();
        assert_eq!(secrets.names().len(), 1);
        let kept = load_keys(&secrets, "backup-storage-onedrive").unwrap().unwrap();
        assert!(!kept.signed_in() && kept.client_id == "id");
        save_keys(&secrets, "backup-storage-onedrive", &keys).unwrap();
        delete_keys(&secrets, "backup-storage-onedrive").unwrap();
        assert!(secrets.names().is_empty(), "{:?}", secrets.names());
    }
}
