use std::path::PathBuf;
use std::sync::Arc;

use selfchat_proto::community::{Ban, OverrideTarget, Permission, PictureKind, Report};
use selfchat_core::net::{DeviceCodeListener, DeviceCodeState, NetConfig};
use selfchat_core::preview::LinkPreview;
use selfchat_core::{
    AppState, BackupSchedule, BackupSignIn, BackupStorage, BackupStorageKind, ChatSummary, CheckItem, Contact, Core,
    DeviceInfo, EmbedInfo, FoundBackup, FriendLinks, GroupGrant, Mailbox, Message, MessageInfo, NetworkStatus, NewAccount, OutgoingFile,
    PinnedMessage, Profile, S3Keys, S3Location, SendOptions, Settings, SignInClient, UserStatus,
};
use serde::Serialize;
use tauri::{AppHandle, Manager, State};

use crate::{ensure_network, mailbox, HelpState, LinkSession, NetState, OfferSession};

/// What the UI gets when a command fails: a plain-words message it can show.
#[derive(Debug, Serialize, specta::Type)]
pub struct CommandError {
    pub message: String,
}

impl From<selfchat_core::Error> for CommandError {
    fn from(e: selfchat_core::Error) -> Self {
        Self { message: e.to_string() }
    }
}

type R<T> = Result<T, CommandError>;
type CoreState<'a> = State<'a, Arc<Core>>;

#[tauri::command]
#[specta::specta]
pub async fn get_state(core: CoreState<'_>) -> R<AppState> {
    Ok(core.state()?)
}

#[tauri::command]
#[specta::specta]
pub async fn create_account(app: AppHandle, core: CoreState<'_>, name: String, color: String) -> R<NewAccount> {
    let account = core.create_account(&name, &color)?;
    ensure_network(&app).await;
    Ok(account)
}

#[tauri::command]
#[specta::specta]
pub async fn restore_account(
    app: AppHandle,
    core: CoreState<'_>,
    words: String,
    name: String,
    color: String,
    backup_path: Option<String>,
    picked: State<'_, crate::files::Picked>,
) -> R<Profile> {
    if backup_path.as_deref().is_some_and(|p| !picked.has(p)) {
        return Err(not_picked());
    }
    let path = backup_path.map(PathBuf::from);
    let profile = core.restore_account(&words, &name, &color, path.as_deref())?;
    ensure_network(&app).await;
    Ok(profile)
}

#[tauri::command]
#[specta::specta]
pub async fn recovery_words(core: CoreState<'_>) -> R<Vec<String>> {
    Ok(core.recovery_words()?)
}

#[tauri::command]
#[specta::specta]
pub async fn save_recovery_words(app: AppHandle, core: CoreState<'_>, picked: State<'_, crate::files::Picked>, path: String) -> R<()> {
    if !picked.take(&path) {
        return Err(not_picked());
    }
    let to = SaveTo::new(&app, path)?;
    core.save_recovery_words(to.file())?;
    to.finish().await
}

/// Copies the recovery words, and clears them from the clipboard after a
/// minute.
#[tauri::command]
#[specta::specta]
pub async fn copy_recovery_words(app: AppHandle, core: CoreState<'_>) -> R<()> {
    let words = core.recovery_words()?.join(" ");
    crate::clipboard::copy_secret(&app, words).map_err(|message| CommandError { message })
}

/// Whether `text` holds your recovery words, checked on this device, so a
/// box you paste them into can refuse them.
#[tauri::command]
#[specta::specta]
pub async fn gives_away_words(core: CoreState<'_>, text: String) -> R<bool> {
    Ok(core.gives_away_words(&text))
}

#[tauri::command]
#[specta::specta]
pub async fn confirm_recovery_saved(core: CoreState<'_>) -> R<Profile> {
    Ok(core.confirm_recovery_saved()?)
}

#[tauri::command]
#[specta::specta]
pub async fn update_profile(core: CoreState<'_>, name: String, color: String) -> R<Profile> {
    Ok(core.update_profile(&name, &color)?)
}

#[tauri::command]
#[specta::specta]
pub async fn update_settings(core: CoreState<'_>, settings: Settings) -> R<Settings> {
    let saved = core.update_settings(settings)?;
    // A phone starts or stops its background connection, and Google's push.
    crate::wake::sync_connection();
    Ok(saved)
}

#[tauri::command]
#[specta::specta]
pub async fn friend_link(core: CoreState<'_>) -> R<FriendLinks> {
    Ok(core.friend_link()?)
}

/// "Reset my link": older links and QR codes stop working for new friend
/// requests. Returns the new links.
#[tauri::command]
#[specta::specta]
pub async fn reset_friend_link(core: CoreState<'_>) -> R<FriendLinks> {
    Ok(core.reset_friend_link()?)
}

#[tauri::command]
#[specta::specta]
pub async fn add_friend(core: CoreState<'_>, link: String) -> R<ChatSummary> {
    Ok(core.add_friend(&link)?)
}

#[tauri::command]
#[specta::specta]
pub async fn list_contacts(core: CoreState<'_>) -> R<Vec<Contact>> {
    Ok(core.contacts()?)
}

#[tauri::command]
#[specta::specta]
pub async fn list_chats(core: CoreState<'_>) -> R<Vec<ChatSummary>> {
    Ok(core.chats()?)
}

#[tauri::command]
#[specta::specta]
pub async fn list_messages(core: CoreState<'_>, chat_id: String, before: Option<i64>, limit: u32) -> R<Vec<Message>> {
    Ok(core.messages(&chat_id, before, limit)?)
}

#[tauri::command]
#[specta::specta]
pub async fn send_message(
    core: CoreState<'_>,
    staged: State<'_, crate::files::Staged>,
    chat_id: String,
    body: String,
    options: SendOptions,
) -> R<Message> {
    // Files go only from paths you picked or dropped (staged); the rest
    // come as data.
    if options.files.iter().filter_map(|f| f.path.as_deref()).any(|p| !staged.holds(p)) {
        return Err(not_picked());
    }
    let core = core.inner().clone();
    // Files are read and encrypted here, off the UI thread.
    tauri::async_runtime::spawn_blocking(move || core.send_message_with(&chat_id, &body, options))
        .await
        .map_err(|e| CommandError { message: e.to_string() })?
        .map_err(Into::into)
}

#[tauri::command]
#[specta::specta]
pub async fn mark_read(core: CoreState<'_>, chat_id: String) -> R<()> {
    Ok(core.mark_read(&chat_id)?)
}

/// Marks a chat unread from a message on (or its newest from someone else), on this device.
#[tauri::command]
#[specta::specta]
pub async fn mark_unread(core: CoreState<'_>, chat_id: String, message_id: Option<String>) -> R<()> {
    Ok(core.mark_unread(&chat_id, message_id.as_deref())?)
}

/// Finds messages on this device, newest first.
#[tauri::command]
#[specta::specta]
pub async fn search_messages(
    core: CoreState<'_>,
    query: String,
    filter: selfchat_core::SearchFilter,
) -> R<Vec<selfchat_core::Message>> {
    Ok(core.search_messages(&query, &filter, 50)?)
}

/// Deletes a message from your devices, or for everyone.
#[tauri::command]
#[specta::specta]
pub async fn delete_message(core: CoreState<'_>, message_id: String, for_everyone: bool) -> R<()> {
    Ok(core.delete_message(&message_id, for_everyone)?)
}

/// Mutes a chat until `until` (ms), or unmutes it (`None`).
#[tauri::command]
#[specta::specta]
pub async fn mute_chat(core: CoreState<'_>, chat_id: String, until: Option<i64>) -> R<()> {
    Ok(core.mute_chat(&chat_id, until)?)
}

/// Flashes the taskbar button (bounces the Dock icon) for a new message.
#[tauri::command]
#[specta::specta]
pub async fn request_attention(app: tauri::AppHandle) -> R<()> {
    crate::tray::request_attention(&app);
    Ok(())
}

/// Brings the window to the front, also from the tray (a notification was clicked).
#[tauri::command]
#[specta::specta]
pub async fn show_window(app: tauri::AppHandle) -> R<()> {
    crate::tray::show_main(&app);
    Ok(())
}

/// Shows the unread count on the tray icon and the taskbar or dock.
#[tauri::command]
#[specta::specta]
pub async fn set_unread_badge(app: tauri::AppHandle, count: u32) -> R<()> {
    crate::tray::set_unread(&app, count);
    Ok(())
}

/// Closes a chat, or opens it again. Nothing is deleted.
#[tauri::command]
#[specta::specta]
pub async fn close_chat(core: CoreState<'_>, chat_id: String, closed: bool) -> R<()> {
    Ok(core.close_chat(&chat_id, closed)?)
}

/// Deletes a chat's messages and files from this device, or only those sent before `before` (ms).
#[tauri::command]
#[specta::specta]
pub async fn clear_chat(core: CoreState<'_>, chat_id: String, before: Option<i64>) -> R<()> {
    Ok(core.clear_chat(&chat_id, before)?)
}

#[tauri::command]
#[specta::specta]
pub async fn create_group_chat(core: CoreState<'_>, title: String, members: Vec<String>) -> R<ChatSummary> {
    Ok(core.create_group_chat(&title, &members)?)
}

#[tauri::command]
#[specta::specta]
pub async fn add_to_group(core: CoreState<'_>, chat_id: String, identity: String) -> R<ChatSummary> {
    Ok(core.add_to_group(&chat_id, &identity)?)
}

#[tauri::command]
#[specta::specta]
pub async fn remove_from_group(core: CoreState<'_>, chat_id: String, identity: String) -> R<ChatSummary> {
    Ok(core.remove_from_group(&chat_id, &identity)?)
}

#[tauri::command]
#[specta::specta]
pub async fn delete_group(core: CoreState<'_>, chat_id: String) -> R<()> {
    Ok(core.delete_group(&chat_id)?)
}

#[tauri::command]
#[specta::specta]
pub async fn leave_group(core: CoreState<'_>, chat_id: String) -> R<()> {
    Ok(core.leave_group(&chat_id)?)
}

#[tauri::command]
#[specta::specta]
pub async fn forget_group(core: CoreState<'_>, chat_id: String) -> R<()> {
    Ok(core.forget_group(&chat_id)?)
}

#[tauri::command]
#[specta::specta]
pub async fn rename_group(core: CoreState<'_>, chat_id: String, title: String) -> R<ChatSummary> {
    Ok(core.rename_group(&chat_id, &title)?)
}

#[tauri::command]
#[specta::specta]
pub async fn network_status(core: CoreState<'_>) -> R<NetworkStatus> {
    Ok(core.network_status())
}

#[tauri::command]
#[specta::specta]
pub async fn connection_check(core: CoreState<'_>) -> R<Vec<CheckItem>> {
    Ok(core.connection_check()?)
}

#[tauri::command]
#[specta::specta]
pub async fn export_backup(app: AppHandle, core: CoreState<'_>, picked: State<'_, crate::files::Picked>, path: String) -> R<()> {
    if !picked.take(&path) {
        return Err(not_picked());
    }
    let to = SaveTo::new(&app, path)?;
    core.export_backup(to.file())?;
    to.finish().await
}

#[tauri::command]
#[specta::specta]
pub async fn list_mailboxes(core: CoreState<'_>) -> R<Vec<Mailbox>> {
    Ok(core.mailboxes()?)
}

/// Pairs with a mailbox server from the link `selfchat-server pair` shows.
#[tauri::command]
#[specta::specta]
pub async fn pair_mailbox_server(app: AppHandle, link: String) -> R<Vec<Mailbox>> {
    running_net(&app).await?.pair_mailbox_server(&link).await?;
    let core = app.state::<Arc<Core>>();
    Ok(core.mailboxes()?)
}

#[tauri::command]
#[specta::specta]
pub async fn remove_mailbox(app: AppHandle, id: String) -> R<Vec<Mailbox>> {
    let core = app.state::<Arc<Core>>().inner().clone();
    // Nothing of yours is left waiting on selfchat's once you've turned it
    // off. Your own server keeps what it holds.
    if selfchat_core::selfchat_mailbox_id().as_deref() == Some(id.as_str()) {
        let net = app.state::<NetState>().0.lock().await.clone();
        if let Some(net) = net {
            let _ = tokio::time::timeout(std::time::Duration::from_secs(10), net.leave_selfchat_mailbox(&id)).await;
        }
    }
    core.remove_node(&id)?;
    Ok(core.mailboxes()?)
}

/// Whether this version knows selfchat's own mailbox server, so the app can
/// offer it.
#[tauri::command]
#[specta::specta]
pub async fn selfchat_mailbox_available() -> R<bool> {
    Ok(selfchat_core::selfchat_mailbox_id().is_some())
}

/// Joins selfchat's own mailbox server.
#[tauri::command]
#[specta::specta]
pub async fn join_selfchat_mailbox(app: AppHandle) -> R<Vec<Mailbox>> {
    running_net(&app).await?.join_selfchat_mailbox().await?;
    let core = app.state::<Arc<Core>>();
    Ok(core.mailboxes()?)
}

/// Networking, started if it wasn't.
async fn running_net(app: &AppHandle) -> Result<Arc<selfchat_core::net::Net>, CommandError> {
    ensure_network(app).await;
    let net = app.state::<NetState>().0.lock().await.clone();
    net.ok_or_else(|| CommandError { message: "Networking hasn't started yet. Try again in a moment.".into() })
}

/// Starts setting up a server with a command to paste: the token to put in
/// it. The same token until a server uses it or it's cancelled.
#[tauri::command]
#[specta::specta]
pub async fn start_mailbox_setup(app: AppHandle) -> R<selfchat_core::MailboxSetup> {
    Ok(running_net(&app).await?.start_setup()?)
}

/// Stops waiting for a server to set up.
#[tauri::command]
#[specta::specta]
pub async fn cancel_mailbox_setup(app: AppHandle) -> R<()> {
    Ok(running_net(&app).await?.cancel_setup()?)
}

/// How setting up a server is going.
#[tauri::command]
#[specta::specta]
pub async fn mailbox_setup_state(app: AppHandle) -> R<selfchat_core::MailboxSetupState> {
    let net = app.state::<NetState>().0.lock().await.clone();
    Ok(net.map(|n| n.setup_state()).unwrap_or_default())
}

/// One of your mailboxes: what it is, how it's reached and what it holds.
#[tauri::command]
#[specta::specta]
pub async fn mailbox_details(app: AppHandle, id: String) -> R<selfchat_core::MailboxDetails> {
    Ok(running_net(&app).await?.mailbox_details(&id).await?)
}

/// Names one of your mailboxes (or clears the name with null).
#[tauri::command]
#[specta::specta]
pub async fn rename_mailbox(core: CoreState<'_>, id: String, name: Option<String>) -> R<Vec<Mailbox>> {
    core.rename_mailbox(&id, name.as_deref())?;
    Ok(core.mailboxes()?)
}

/// Tells one of your mailboxes to forget one of your devices.
#[tauri::command]
#[specta::specta]
pub async fn forget_mailbox_device(core: CoreState<'_>, node: String, device: String) -> R<()> {
    Ok(core.forget_mailbox_device(&node, &device)?)
}

/// Sets your status, optionally until a time (milliseconds since the epoch).
#[tauri::command]
#[specta::specta]
pub async fn set_status(core: CoreState<'_>, status: UserStatus, until: Option<i64>) -> R<Settings> {
    Ok(core.set_status(status, until)?)
}

/// The app has had no input for a while, or has again.
#[tauri::command]
#[specta::specta]
pub async fn set_idle(core: CoreState<'_>, idle: bool) -> R<()> {
    core.set_idle(idle);
    Ok(())
}

/// The game running on this computer, for your friends and communities to
/// see, and who it's hidden from. Nothing when you stopped playing.
#[tauri::command]
#[specta::specta]
pub async fn set_game(
    core: CoreState<'_>,
    game: Option<selfchat_core::GameActivity>,
    hide_from_friends: bool,
    hidden_in: Vec<String>,
) -> R<()> {
    core.set_game(game, hide_from_friends, hidden_in);
    Ok(())
}

// Your devices ------------------------------------------------------------------

fn not_started() -> CommandError {
    CommandError { message: "Networking hasn't started yet. Try again in a moment.".into() }
}

/// Where linking this device is up to.
#[derive(Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct DeviceCodeStatus {
    /// "waiting", "receiving", "done", "failed" or "idle" (not linking).
    pub state: String,
    /// The code to type on your other device.
    pub code: Option<String>,
    /// Why it failed.
    pub message: Option<String>,
}

fn status_of(listener: Option<&DeviceCodeListener>) -> DeviceCodeStatus {
    let Some(l) = listener else {
        return DeviceCodeStatus { state: "idle".into(), code: None, message: None };
    };
    let (state, message) = match l.state() {
        DeviceCodeState::Waiting => ("waiting", None),
        DeviceCodeState::Receiving => ("receiving", None),
        DeviceCodeState::Done => ("done", None),
        DeviceCodeState::Failed(m) => ("failed", Some(m)),
    };
    DeviceCodeStatus { state: state.into(), code: Some(l.code.clone()), message }
}

/// On a new device: shows a code and waits for one of your other devices
/// to send the account. With `code` (scanned from your other device's
/// screen), waits under that code instead of making one.
#[tauri::command]
#[specta::specta]
pub async fn start_device_code(app: AppHandle, code: Option<String>) -> R<DeviceCodeStatus> {
    let core = app.state::<Arc<Core>>().inner().clone();
    if core.has_account() {
        return Err(CommandError { message: "This device already has an account.".into() });
    }
    let session = app.state::<LinkSession>();
    let mut slot = session.0.lock().await;
    if let Some(old) = slot.take() {
        old.stop().await;
    }
    let listener = DeviceCodeListener::start_with(core, NetConfig::default(), code.as_deref()).await?;
    let status = status_of(Some(&listener));
    *slot = Some(listener);
    drop(slot);
    // When the account arrives, close the link and start networking.
    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        loop {
            tokio::time::sleep(std::time::Duration::from_millis(300)).await;
            let session = handle.state::<LinkSession>();
            let mut slot = session.0.lock().await;
            let Some(l) = slot.as_ref() else { return };
            if l.state() == DeviceCodeState::Done {
                if let Some(l) = slot.take() {
                    l.stop().await;
                }
                drop(slot);
                ensure_network(&handle).await;
                return;
            }
        }
    });
    Ok(status)
}

#[tauri::command]
#[specta::specta]
pub async fn device_code_status(app: AppHandle) -> R<DeviceCodeStatus> {
    let session = app.state::<LinkSession>();
    let slot = session.0.lock().await;
    // While a code is showing, its listener says when it's done: the account
    // arrives a moment before the other device has the answer.
    if slot.is_none() && app.state::<Arc<Core>>().has_account() {
        return Ok(DeviceCodeStatus { state: "done".into(), code: None, message: None });
    }
    Ok(status_of(slot.as_ref()))
}

#[tauri::command]
#[specta::specta]
pub async fn cancel_device_code(app: AppHandle) -> R<()> {
    let session = app.state::<LinkSession>();
    if let Some(l) = session.0.lock().await.take() {
        l.stop().await;
    }
    Ok(())
}

/// On a device with the account: sends it to the new device showing `code`.
/// Returns the new device's name.
#[tauri::command]
#[specta::specta]
pub async fn add_device(app: AppHandle, code: String) -> R<String> {
    ensure_network(&app).await;
    let net = app.state::<NetState>().0.lock().await.clone().ok_or_else(not_started)?;
    Ok(net.add_device(&code).await?)
}

/// A code this device showed for a new device to scan, and the search for
/// that device running in the background.
pub struct DeviceOffer {
    code: String,
    task: tauri::async_runtime::JoinHandle<()>,
    result: Arc<std::sync::Mutex<Option<Result<String, String>>>>,
}

/// Where adding a device by its scanning your code is up to.
#[derive(Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct DeviceOfferStatus {
    /// "waiting", "done", "failed" or "idle" (no code showing).
    pub state: String,
    /// The code to show, as text and as a QR code.
    pub code: Option<String>,
    /// The new device's name, once it's added.
    pub name: Option<String>,
    /// Why it failed.
    pub message: Option<String>,
}

/// On a device with the account: makes a code to show (as a QR code) and
/// keeps looking for a new device that scans it, for as long as a code
/// lasts. Replaces any code showing before.
#[tauri::command]
#[specta::specta]
pub async fn offer_device_code(app: AppHandle) -> R<DeviceOfferStatus> {
    ensure_network(&app).await;
    let net = app.state::<NetState>().0.lock().await.clone().ok_or_else(not_started)?;
    let session = app.state::<OfferSession>();
    let mut slot = session.0.lock().await;
    if let Some(old) = slot.take() {
        old.task.abort();
    }
    let code = selfchat_proto::link::new_code();
    let result = Arc::new(std::sync::Mutex::new(None));
    let task = {
        let (code, result) = (code.clone(), result.clone());
        tauri::async_runtime::spawn(async move {
            let lasts = std::time::Duration::from_secs(selfchat_proto::link::CODE_TTL_SECS.into());
            let r = net.add_device_within(&code, lasts).await.map_err(|e| match e {
                selfchat_core::Error::Protocol(m) if m.starts_with("Couldn't find") => {
                    "No new device scanned the code in time. Show a new one.".to_owned()
                }
                e => CommandError::from(e).message,
            });
            *result.lock().expect("offer lock") = Some(r);
        })
    };
    let status = DeviceOfferStatus { state: "waiting".into(), code: Some(code.clone()), name: None, message: None };
    *slot = Some(DeviceOffer { code, task, result });
    Ok(status)
}

#[tauri::command]
#[specta::specta]
pub async fn device_offer_status(app: AppHandle) -> R<DeviceOfferStatus> {
    let session = app.state::<OfferSession>();
    let slot = session.0.lock().await;
    let Some(offer) = slot.as_ref() else {
        return Ok(DeviceOfferStatus { state: "idle".into(), code: None, name: None, message: None });
    };
    let code = Some(offer.code.clone());
    let result = offer.result.lock().expect("offer lock").clone();
    Ok(match result {
        None => DeviceOfferStatus { state: "waiting".into(), code, name: None, message: None },
        Some(Ok(name)) => DeviceOfferStatus { state: "done".into(), code, name: Some(name), message: None },
        Some(Err(m)) => DeviceOfferStatus { state: "failed".into(), code, name: None, message: Some(m) },
    })
}

/// Stops showing the code: a new device scanning it now finds nobody.
#[tauri::command]
#[specta::specta]
pub async fn cancel_device_offer(app: AppHandle) -> R<()> {
    if let Some(offer) = app.state::<OfferSession>().0.lock().await.take() {
        offer.task.abort();
    }
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub async fn list_devices(core: CoreState<'_>) -> R<Vec<DeviceInfo>> {
    Ok(core.devices()?)
}

/// How many files in messages are still on their way to this device.
#[tauri::command]
#[specta::specta]
pub async fn files_left(core: CoreState<'_>) -> R<u32> {
    Ok(core.files_left())
}

/// Renames one of your devices, on all of them. An empty name gives this
/// device back the system's name.
#[tauri::command]
#[specta::specta]
pub async fn rename_device(core: CoreState<'_>, id: String, name: String) -> R<Vec<DeviceInfo>> {
    Ok(core.rename_device(&id, &name)?)
}

/// "It was me": stops asking about a device that just signed in.
#[tauri::command]
#[specta::specta]
pub async fn confirm_device(core: CoreState<'_>, id: String) -> R<Vec<DeviceInfo>> {
    Ok(core.confirm_device(&id)?)
}

#[tauri::command]
#[specta::specta]
pub async fn remove_device(app: AppHandle, id: String) -> R<Vec<DeviceInfo>> {
    let core = app.state::<Arc<Core>>().inner().clone();
    core.remove_device(&id)?;
    if let Some(net) = app.state::<NetState>().0.lock().await.clone() {
        net.republish().await;
    }
    Ok(core.devices()?)
}

/// Turns the built-in mailbox on or off.
#[tauri::command]
#[specta::specta]
pub async fn set_mailbox(app: AppHandle, on: bool) -> R<Settings> {
    let core = app.state::<Arc<Core>>().inner().clone();
    let mut settings = core.state()?.settings;
    settings.builtin_mailbox = on;
    let settings = core.update_settings(settings)?;
    ensure_network(&app).await;
    mailbox::sync(&app).await;
    Ok(settings)
}

// Typing --------------------------------------------------------------------------

/// Tells the chat you're typing, or stopped. Best effort: never queued.
#[tauri::command]
#[specta::specta]
pub async fn set_typing(app: AppHandle, chat_id: String, typing: bool) -> R<()> {
    if let Some(net) = app.state::<NetState>().0.lock().await.clone() {
        net.send_typing(&chat_id, typing);
    }
    Ok(())
}

/// Names of the friends typing in a chat right now.
#[tauri::command]
#[specta::specta]
pub async fn typing_in(core: CoreState<'_>, chat_id: String) -> R<Vec<String>> {
    Ok(core.typing_in(&chat_id)?)
}

/// Before restarting to update: open the window when the new version
/// starts, even if this one started hidden with the computer.
#[tauri::command]
#[specta::specta]
pub async fn show_after_update(app: AppHandle) -> R<()> {
    let dir = app.path().app_data_dir().map_err(|e| CommandError::from(selfchat_core::Error::Protocol(e.to_string())))?;
    let _ = std::fs::create_dir_all(&dir);
    std::fs::write(dir.join(crate::tray::SHOW_AFTER_UPDATE), b"1").map_err(|e| CommandError::from(selfchat_core::Error::Protocol(e.to_string())))?;
    Ok(())
}

/// The app lock on this device.
#[tauri::command]
#[specta::specta]
pub async fn app_lock(core: CoreState<'_>) -> R<selfchat_core::AppLock> {
    Ok(core.app_lock()?)
}

/// Sets a PIN and turns the app lock on, or turns it off (`None`).
#[tauri::command]
#[specta::specta]
pub async fn set_app_lock_pin(core: CoreState<'_>, pin: Option<String>, current: Option<String>) -> R<selfchat_core::AppLock> {
    Ok(core.set_app_lock_pin(pin.as_deref(), current.as_deref())?)
}

/// When the app lock comes on, and whether to offer the computer's own unlock.
#[tauri::command]
#[specta::specta]
pub async fn set_app_lock_options(
    core: CoreState<'_>,
    after_min: u32,
    hello: bool,
    on_network_change: bool,
) -> R<selfchat_core::AppLock> {
    Ok(core.set_app_lock_options(after_min, hello, on_network_change)?)
}

/// Whether a PIN opens the app lock.
#[tauri::command]
#[specta::specta]
pub async fn check_app_lock_pin(core: CoreState<'_>, pin: String) -> R<bool> {
    Ok(core.check_app_lock_pin(&pin)?)
}

/// What the computer's own unlock is called on screen ("Windows Hello",
/// "Touch ID", ...), or None when it has none the app lock can use.
#[tauri::command]
#[specta::specta]
pub async fn system_unlock() -> Option<String> {
    tauri::async_runtime::spawn_blocking(crate::hello::name).await.ok().flatten()
}

/// Asks the computer's own unlock to open the app. True when it's you.
#[tauri::command]
#[specta::specta]
pub async fn system_unlock_verify(app: AppHandle) -> bool {
    #[cfg(windows)]
    let hwnd = app.get_webview_window("main").and_then(|w| w.hwnd().ok()).map(|h| h.0 as isize).unwrap_or(0);
    #[cfg(not(windows))]
    let hwnd = {
        let _ = &app;
        0
    };
    tauri::async_runtime::spawn_blocking(move || crate::hello::verify(hwnd, "Open selfchat"))
        .await
        .unwrap_or(false)
}

/// Sets or removes your profile picture (a small `data:image/...` URL).
#[tauri::command]
#[specta::specta]
pub async fn set_avatar(core: CoreState<'_>, avatar: Option<String>) -> R<Profile> {
    Ok(core.set_avatar(avatar)?)
}

/// Sets or removes your profile banner (a colour, a gradient or a picture).
#[tauri::command]
#[specta::specta]
pub async fn set_banner(core: CoreState<'_>, banner: Option<String>) -> R<Profile> {
    Ok(core.set_banner(banner)?)
}

/// The wallpapers you've set, for chats and the home screen ("home").
#[tauri::command]
#[specta::specta]
pub async fn wallpapers(core: CoreState<'_>) -> R<Vec<selfchat_core::PlacedWallpaper>> {
    Ok(core.wallpapers()?)
}

/// Sets a chat's wallpaper, or the home screen's ("home"); None takes it away.
#[tauri::command]
#[specta::specta]
pub async fn set_wallpaper(core: CoreState<'_>, place: String, wallpaper: Option<selfchat_core::Wallpaper>) -> R<()> {
    Ok(core.set_wallpaper(&place, wallpaper)?)
}

/// Sets your name colour (`#rrggbb`), or goes back to the usual one (None).
#[tauri::command]
#[specta::specta]
pub async fn set_name_color(core: CoreState<'_>, color: Option<String>) -> R<Profile> {
    Ok(core.set_name_color(color)?)
}

/// Sets your "About me" ("" clears it).
#[tauri::command]
#[specta::specta]
pub async fn set_about(core: CoreState<'_>, about: String) -> R<Profile> {
    Ok(core.set_about(&about)?)
}

/// Sets your custom status, or clears it with null.
#[tauri::command]
#[specta::specta]
pub async fn set_custom_status(core: CoreState<'_>, status: Option<selfchat_core::CustomStatus>) -> R<Profile> {
    Ok(core.set_custom_status(status)?)
}

// Messages: edits, reactions, forwarding, files, previews ------------------------------

#[tauri::command]
#[specta::specta]
pub async fn edit_message(core: CoreState<'_>, message_id: String, body: String, mentions: Vec<String>) -> R<Message> {
    Ok(core.edit_message(&message_id, &body, mentions)?)
}

/// Adds (`on`) or removes your reaction.
#[tauri::command]
#[specta::specta]
pub async fn react(core: CoreState<'_>, message_id: String, emoji: String, on: bool) -> R<()> {
    Ok(core.react(&message_id, &emoji, on)?)
}

/// Pins (`on`) or unpins a message for everyone in the chat.
#[tauri::command]
#[specta::specta]
pub async fn pin_message(core: CoreState<'_>, message_id: String, on: bool) -> R<()> {
    Ok(core.pin(&message_id, on)?)
}

/// A chat's pinned messages, newest pin first.
#[tauri::command]
#[specta::specta]
pub async fn pinned_messages(core: CoreState<'_>, chat_id: String) -> R<Vec<PinnedMessage>> {
    Ok(core.pinned(&chat_id)?)
}

/// Who one of your messages has reached and who has read it.
#[tauri::command]
#[specta::specta]
pub async fn message_info(core: CoreState<'_>, message_id: String) -> R<MessageInfo> {
    Ok(core.message_info(&message_id)?)
}

#[tauri::command]
#[specta::specta]
pub async fn forward_message(core: CoreState<'_>, message_id: String, to_chat: String) -> R<Message> {
    Ok(core.forward_message(&message_id, &to_chat)?)
}

/// Fetches a preview of a link (from this device only). None if the page
/// has nothing to show.
#[tauri::command]
#[specta::specta]
pub async fn link_preview(url: String) -> R<Option<LinkPreview>> {
    match selfchat_core::preview::link_preview(&url).await {
        Ok(p) if p.title.is_some() || p.image.is_some() || p.video.is_some() || p.is_video_file => Ok(Some(p)),
        Ok(_) => Ok(None),
        Err(e) => {
            tracing::debug!(error = %e, "no link preview");
            Ok(None)
        }
    }
}

/// Downloads a video link (an .mp4 or the like) to send as a file, so
/// friends watch it without contacting the site. Returns its path, or
/// nothing when the link isn't a video file. Old downloads are cleared.
#[tauri::command]
#[specta::specta]
pub async fn download_link_video(app: AppHandle, url: String) -> R<Option<String>> {
    let dir = app.path().app_cache_dir().map_err(|e| CommandError { message: e.to_string() })?.join("link-videos");
    // Sent ones are copied into selfchat's own encrypted files; these can go.
    if let Ok(entries) = std::fs::read_dir(&dir) {
        for e in entries.flatten() {
            let old = e.metadata().and_then(|m| m.modified()).is_ok_and(|t| t.elapsed().unwrap_or_default().as_secs() > 60 * 60);
            if old {
                let _ = std::fs::remove_file(e.path());
            }
        }
    }
    let path = selfchat_core::preview::download_video(&url, &dir, selfchat_core::MAX_FILE_BYTES).await?;
    Ok(path.map(|p| p.to_string_lossy().into_owned()))
}

/// Attaches a (shrunk) preview to one of your messages.
#[tauri::command]
#[specta::specta]
pub async fn set_embed(core: CoreState<'_>, message_id: String, embed: EmbedInfo) -> R<()> {
    Ok(core.set_embed(&message_id, embed)?)
}

/// Attaches a (shrunk) preview to one of your channel messages.
#[tauri::command]
#[specta::specta]
pub async fn set_community_embed(app: AppHandle, community_id: String, message_id: String, embed: EmbedInfo) -> R<()> {
    Ok(running_net(&app).await?.set_community_embed(&community_id, &message_id, embed).await?)
}

#[tauri::command]
#[specta::specta]
pub async fn save_attachment(
    app: AppHandle,
    core: CoreState<'_>,
    picked: State<'_, crate::files::Picked>,
    message_id: String,
    attachment_id: String,
    path: String,
) -> R<()> {
    if !picked.take(&path) {
        return Err(not_picked());
    }
    let to = SaveTo::new(&app, path)?;
    // Not a file in a chat: one in a community channel, perhaps.
    if let Err(e) = core.save_attachment(&message_id, &attachment_id, to.file()) {
        match app.state::<NetState>().0.lock().await.clone() {
            Some(net) if net.is_community_file(&attachment_id) => net.save_community_file(&attachment_id, to.file()).await?,
            _ => return Err(e.into()),
        }
    }
    to.finish().await
}

/// Downloads a large file that doesn't download by itself.
#[tauri::command]
#[specta::specta]
pub async fn download_attachment(core: CoreState<'_>, attachment_id: String) -> R<()> {
    core.download_attachment(&attachment_id);
    Ok(())
}

/// Takes someone off your friends list; your chats with them stay.
#[tauri::command]
#[specta::specta]
pub async fn remove_friend(core: CoreState<'_>, identity: String) -> R<Vec<Contact>> {
    core.remove_friend(&identity)?;
    Ok(core.contacts()?)
}

/// Hands a group to another member, who becomes its owner. Only the owner can.
#[tauri::command]
#[specta::specta]
pub async fn transfer_group(core: CoreState<'_>, chat_id: String, identity: String) -> R<ChatSummary> {
    Ok(core.transfer_group(&chat_id, &identity)?)
}

/// Changes what a member of a group may do. Only the owner can.
#[tauri::command]
#[specta::specta]
pub async fn set_group_grant(core: CoreState<'_>, chat_id: String, grant: GroupGrant) -> R<ChatSummary> {
    Ok(core.set_group_grant(&chat_id, grant)?)
}

// Files before sending, and storage -----------------------------------------------------

/// Registers files you picked or dropped so the UI can preview them
/// (localfile://localhost/<token>).
#[tauri::command]
#[specta::specta]
pub async fn stage_files(
    staged: State<'_, crate::files::Staged>,
    picked: State<'_, crate::files::Picked>,
    paths: Vec<String>,
) -> R<Vec<crate::files::StagedFile>> {
    Ok(crate::files::stage(&staged, &picked, paths))
}

/// Where a save goes: the file you picked, or on Android a file in the cache
/// that's then copied to the place you picked, which only Android can write to.
struct SaveTo {
    #[cfg(not(target_os = "android"))]
    path: PathBuf,
    #[cfg(target_os = "android")]
    saving: crate::phone::Saving,
}

impl SaveTo {
    #[cfg(not(target_os = "android"))]
    fn new(_app: &AppHandle, path: String) -> R<Self> {
        Ok(Self { path: PathBuf::from(path) })
    }

    #[cfg(target_os = "android")]
    fn new(app: &AppHandle, path: String) -> R<Self> {
        let failed = |e: String| CommandError { message: e };
        let cache = app.path().app_cache_dir().map_err(|e| failed(e.to_string()))?;
        Ok(Self { saving: crate::phone::Saving::new(&cache, &path).map_err(|e| failed(e.to_string()))? })
    }

    fn file(&self) -> &std::path::Path {
        #[cfg(not(target_os = "android"))]
        return &self.path;
        #[cfg(target_os = "android")]
        self.saving.file()
    }

    async fn finish(self) -> R<()> {
        #[cfg(target_os = "android")]
        tauri::async_runtime::spawn_blocking(move || self.saving.finish())
            .await
            .unwrap_or_else(|_| Err("Couldn't save there. Try another place.".into()))
            .map_err(|message| CommandError { message })?;
        Ok(())
    }
}

/// What a save dialog is for: its title, the name it suggests and the kind
/// of file.
#[derive(Debug, serde::Deserialize, specta::Type)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum SaveFor {
    /// A file from a message, under its name.
    Attachment { name: String },
    RecoveryWords,
    /// A backup, named for today (`YYYY-MM-DD`).
    Backup { today: String },
}

/// Asks where to save, and remembers the answer for the one save it's for.
#[tauri::command]
#[specta::specta]
pub async fn pick_save_path(app: AppHandle, picked: State<'_, crate::files::Picked>, what: SaveFor) -> R<Option<String>> {
    use tauri_plugin_dialog::DialogExt;
    let dialog = app.dialog().file();
    let dialog = match &what {
        SaveFor::Attachment { name } => dialog.set_title("Save file").set_file_name(name),
        SaveFor::RecoveryWords => dialog
            .set_title("Save your recovery words")
            .set_file_name("selfchat-recovery-words.txt")
            .add_filter("Text", &["txt"]),
        SaveFor::Backup { today } => dialog
            .set_title("Save a backup")
            .set_file_name(format!("selfchat-backup-{today}.selfchat"))
            .add_filter("selfchat backup", &["selfchat"]),
    };
    let (tx, rx) = tokio::sync::oneshot::channel();
    dialog.save_file(move |p| {
        let _ = tx.send(p.map(|p| p.to_string()));
    });
    let path = rx.await.ok().flatten();
    picked.add(path.clone());
    Ok(path)
}

/// Asks for files to send, or (`backup`) one backup file to restore from,
/// and remembers the answer. The window gets the keyboard back afterwards:
/// some systems leave it with nothing focused once the dialog closes.
#[tauri::command]
#[specta::specta]
pub async fn pick_open_paths(
    app: AppHandle,
    window: tauri::WebviewWindow,
    picked: State<'_, crate::files::Picked>,
    backup: bool,
) -> R<Vec<String>> {
    use tauri_plugin_dialog::DialogExt;
    let (tx, rx) = tokio::sync::oneshot::channel();
    if backup {
        app.dialog().file().set_title("Choose a backup file").add_filter("selfchat backup", &["selfchat"]).pick_file(move |p| {
            let _ = tx.send(p.map(|p| vec![p.to_string()]));
        });
    } else {
        app.dialog().file().set_title("Send files").pick_files(move |p| {
            let _ = tx.send(p.map(|ps| ps.into_iter().map(|p| p.to_string()).collect()));
        });
    }
    let paths: Vec<String> = rx.await.ok().flatten().unwrap_or_default();
    let _ = window.set_focus();
    // Android gives addresses only it can open: work on copies of the files.
    #[cfg(target_os = "android")]
    let paths = {
        let wanted = paths.len();
        let copies: Vec<String> = tauri::async_runtime::spawn_blocking(move || {
            paths.iter().filter_map(|p| if crate::phone::is_address(p) { crate::phone::import_file(p) } else { Some(p.clone()) }).collect()
        })
        .await
        .unwrap_or_default();
        if copies.is_empty() && wanted > 0 {
            return Err(CommandError { message: "Couldn't open that file. Try copying it to this phone first.".into() });
        }
        copies
    };
    picked.add(paths.clone());
    Ok(paths)
}

/// A path you didn't choose in a dialog this app opened.
fn not_picked() -> CommandError {
    CommandError { message: "Choose the file again.".into() }
}

#[tauri::command]
#[specta::specta]
pub async fn storage_info(core: CoreState<'_>) -> R<selfchat_core::StorageInfo> {
    Ok(core.storage_info()?)
}

/// Deletes files others sent you; returns the bytes freed.
#[tauri::command]
#[specta::specta]
pub async fn clear_received_files(core: CoreState<'_>) -> R<u64> {
    Ok(core.clear_received_files()?)
}

/// Deletes these files from this device (files you sent and pinned ones
/// stay); returns the bytes freed.
#[tauri::command]
#[specta::specta]
pub async fn remove_files(core: CoreState<'_>, attachment_ids: Vec<String>) -> R<u64> {
    Ok(core.remove_files(&attachment_ids)?)
}

/// How old received files are cleaned up on this device.
#[tauri::command]
#[specta::specta]
pub async fn file_cleanup(core: CoreState<'_>) -> R<selfchat_core::FileCleanup> {
    Ok(core.file_cleanup()?)
}

/// Sets the clean-up (0 days for never) and runs it now; returns it after.
#[tauri::command]
#[specta::specta]
pub async fn set_file_cleanup(core: CoreState<'_>, older_than_days: u32, min_bytes: u64) -> R<selfchat_core::FileCleanup> {
    core.set_file_cleanup(older_than_days, min_bytes)?;
    core.clean_up_files(true)?;
    Ok(core.file_cleanup()?)
}

// Holding mail for friends ---------------------------------------------------------------

/// Offers to and from friends to hold mail, newest first.
#[tauri::command]
#[specta::specta]
pub async fn mailbox_offers(core: CoreState<'_>) -> R<Vec<selfchat_core::MailboxOfferInfo>> {
    Ok(core.mailbox_offers()?)
}

/// Accepts or declines a friend's offer to hold your mail.
#[tauri::command]
#[specta::specta]
pub async fn answer_mailbox_offer(core: CoreState<'_>, offer_id: String, accept: bool) -> R<()> {
    Ok(core.answer_mailbox_offer(&offer_id, accept)?)
}

/// Stops letting a friend hold your mail.
#[tauri::command]
#[specta::specta]
pub async fn stop_friend_holding_mine(core: CoreState<'_>, identity: String) -> R<()> {
    Ok(core.stop_friend_holding_mine(&identity)?)
}

/// Applies "Hold messages for my friends" after its settings change.
#[tauri::command]
#[specta::specta]
pub async fn sync_mailbox_offers(core: CoreState<'_>) -> R<()> {
    Ok(core.sync_mailbox_offers()?)
}

/// Deletes what your mailboxes hold for a friend.
#[tauri::command]
#[specta::specta]
pub async fn clear_held_for(core: CoreState<'_>, identity: String) -> R<()> {
    Ok(core.clear_held_for(&identity)?)
}

/// What your mailboxes hold, and for whom.
#[tauri::command]
#[specta::specta]
pub async fn held_for(app: AppHandle) -> R<Vec<selfchat_core::HeldFor>> {
    let net = app.state::<NetState>().0.lock().await.clone();
    Ok(match net {
        Some(net) => net.held_for().await,
        None => Vec::new(),
    })
}

// Leaving this device -------------------------------------------------------------------

/// Removes selfchat from this device: tells your other devices this one is
/// leaving (waiting up to 10 seconds for that to go), then deletes the
/// account's data, files, built-in mailbox and key-store entries here, and
/// restarts at the start screen. Your other devices and recovery words keep
/// the account.
#[tauri::command]
#[specta::specta]
pub async fn remove_from_this_device(app: AppHandle) -> R<()> {
    let core = app.state::<Arc<Core>>().inner().clone();
    if core.has_account() && core.announce_leaving().is_ok() {
        let started = std::time::Instant::now();
        while !core.leaving_sent() && started.elapsed() < std::time::Duration::from_secs(10) {
            tokio::time::sleep(std::time::Duration::from_millis(250)).await;
        }
    }
    if let Some(net) = app.state::<NetState>().0.lock().await.take() {
        net.shutdown().await;
    }
    if let Err(e) = app.state::<mailbox::Mailbox>().erase().await {
        tracing::warn!(error = %e, "couldn't delete the built-in mailbox");
    }
    core.erase_this_device()?;
    app.restart();
}

// GIFs ----------------------------------------------------------------------------------

/// The GIF services to search with from this device: your own GIF keys
/// (Settings › Files; with both, searches ask both). The app carries no
/// key of its own: without one, GIFs go through a mailbox server or a GIF
/// relay, which hold theirs.
pub(crate) fn gif_services(core: &Core) -> Vec<selfchat_gifs::GifService> {
    use selfchat_core::GifKeyService;
    core.gif_keys()
        .unwrap_or_default()
        .into_iter()
        .map(|(service, key)| match service {
            GifKeyService::Klipy => selfchat_gifs::GifService::klipy(key.as_str()),
            GifKeyService::Giphy => selfchat_gifs::GifService::giphy(key.as_str()),
        })
        .collect()
}

/// GIF search from this device, made again when the keys change (it
/// remembers what it found, so it's kept between searches).
fn direct_gifs(core: &Core) -> Option<Arc<selfchat_gifs::Gifs>> {
    type Held = (Vec<(selfchat_gifs::GifProvider, String)>, Arc<selfchat_gifs::Gifs>);
    static GIFS: std::sync::Mutex<Option<Held>> = std::sync::Mutex::new(None);
    let services = gif_services(core);
    if services.is_empty() {
        return None;
    }
    let which: Vec<_> = services.iter().map(|s| (s.provider, s.key.clone())).collect();
    let mut held = GIFS.lock().unwrap_or_else(|p| p.into_inner());
    if let Some((w, g)) = held.as_ref() {
        if *w == which {
            return Some(g.clone());
        }
    }
    let gifs = Arc::new(selfchat_gifs::Gifs::with(services));
    *held = Some((which, gifs.clone()));
    Some(gifs)
}

/// Where GIF searches go now, as you chose in Settings › Files: a mailbox
/// server (yours, then a friend's), then a GIF relay (selfchat's or your
/// own), then directly with your own key, for the ways you allowed.
enum GifWay {
    Server(Arc<selfchat_core::net::Net>, selfchat_core::net::GifRoute),
    Direct(Arc<selfchat_gifs::Gifs>),
}

async fn gif_way(app: &AppHandle) -> Option<GifWay> {
    use selfchat_core::GifStep;
    let core = app.state::<Arc<Core>>().inner().clone();
    let choice = core.state().map(|s| s.settings.gifs_search).unwrap_or_default();
    for step in choice.steps() {
        match step {
            GifStep::Server => {
                let net = app.state::<NetState>().0.lock().await.clone();
                if let Some(net) = net {
                    if let Some(route) = net.gif_route().await {
                        return Some(GifWay::Server(net, route));
                    }
                }
            }
            GifStep::Relay => {
                let Some(address) = core.state().ok().and_then(|s| s.settings.gif_relay_address()) else { continue };
                let net = app.state::<NetState>().0.lock().await.clone();
                if let Some(net) = net {
                    if let Some(route) = net.gif_relay_route(&address).await {
                        return Some(GifWay::Server(net, route));
                    }
                }
            }
            GifStep::Direct => {
                if let Some(gifs) = direct_gifs(&core) {
                    return Some(GifWay::Direct(gifs));
                }
            }
        }
    }
    None
}

fn no_gifs() -> CommandError {
    CommandError { message: "GIF search isn't set up yet.".into() }
}

/// How GIF search works right now: through your mailbox server, a
/// friend's, a GIF relay, directly, or not yet.
#[tauri::command]
#[specta::specta]
pub async fn gif_status(app: AppHandle) -> R<selfchat_core::GifStatus> {
    use selfchat_core::net::GifRoute;
    let core = app.state::<Arc<Core>>().inner().clone();
    let relay = core.state().map(|s| s.settings.gif_relay).unwrap_or_default();
    let (route, friend) = match gif_way(&app).await {
        Some(GifWay::Server(_, GifRoute::Own { .. })) => ("own", None),
        Some(GifWay::Server(_, GifRoute::Friend { friend, .. })) => ("friend", Some(friend)),
        Some(GifWay::Server(_, GifRoute::Relay { .. })) if relay == selfchat_core::GifRelayChoice::Own => ("ownRelay", None),
        Some(GifWay::Server(_, GifRoute::Relay { .. })) => ("relay", None),
        Some(GifWay::Direct(_)) => ("direct", None),
        None => ("none", None),
    };
    Ok(selfchat_core::GifStatus {
        route: route.into(),
        friend,
        direct_available: !gif_services(&core).is_empty(),
        selfchat_relay: selfchat_core::selfchat_gif_relay().is_some(),
    })
}

/// Checks your own GIF relay answers and searches GIFs, then searches
/// through it (Settings › Files › Your own GIF relay).
#[tauri::command]
#[specta::specta]
pub async fn set_own_gif_relay(app: AppHandle, address: String) -> R<()> {
    let address = address.trim().to_owned();
    let net = app.state::<NetState>().0.lock().await.clone().ok_or_else(|| CommandError { message: "selfchat isn't connected yet. Try again in a moment.".into() })?;
    net.check_gif_relay(&address).await?;
    let core = app.state::<Arc<Core>>().inner().clone();
    let mut settings = core.state()?.settings;
    settings.gif_relay = selfchat_core::GifRelayChoice::Own;
    settings.gif_relay_address = Some(address);
    core.update_settings(settings)?;
    Ok(())
}

/// Which version your own GIF relay runs; None when you haven't set one.
#[tauri::command]
#[specta::specta]
pub async fn gif_relay_version(app: AppHandle) -> R<Option<selfchat_core::VersionStatus>> {
    let settings = app.state::<Arc<Core>>().state()?.settings;
    let Some(address) = settings.gif_relay_address.filter(|_| settings.gif_relay == selfchat_core::GifRelayChoice::Own) else { return Ok(None) };
    Ok(Some(running_net(&app).await?.gif_relay_version(&address).await?))
}

/// Which services you have your own GIF key for on this device.
#[tauri::command]
#[specta::specta]
pub async fn gif_key_services(core: CoreState<'_>) -> R<Vec<selfchat_core::GifKeyService>> {
    Ok(core.gif_key_services()?)
}

/// Checks a GIF key with the service, keeps it in this device's key store,
/// and gives it to the built-in mailbox.
#[tauri::command]
#[specta::specta]
pub async fn set_gif_key(app: AppHandle, service: selfchat_core::GifKeyService, key: String) -> R<()> {
    use selfchat_core::GifKeyService;
    let key = key.trim().to_owned();
    let (name, test) = match service {
        GifKeyService::Klipy => ("KLIPY", selfchat_gifs::GifService::klipy(key.clone())),
        GifKeyService::Giphy => ("GIPHY", selfchat_gifs::GifService::giphy(key.clone())),
    };
    let found = selfchat_gifs::Gifs::new(test).search("", 1).await;
    if found.is_err() {
        return Err(CommandError { message: format!("{name} didn't accept that key. Check you copied all of it.") });
    }
    let core = app.state::<Arc<Core>>().inner().clone();
    core.set_gif_key(service, &key)?;
    crate::mailbox::restart(&app).await;
    Ok(())
}

/// Forgets one service's GIF key on this device.
#[tauri::command]
#[specta::specta]
pub async fn remove_gif_key(app: AppHandle, service: selfchat_core::GifKeyService) -> R<()> {
    let core = app.state::<Arc<Core>>().inner().clone();
    core.remove_gif_key(service)?;
    crate::mailbox::restart(&app).await;
    Ok(())
}

/// Your favourite GIFs, newest first.
#[tauri::command]
#[specta::specta]
pub async fn gif_favorites(core: CoreState<'_>) -> R<Vec<selfchat_core::GifInfo>> {
    Ok(core.gif_favorites()?)
}

/// Stars a GIF from the picker: `data` is the whole GIF as a data URL, as
/// `gif_data` gave it.
#[tauri::command]
#[specta::specta]
pub async fn add_gif_favorite(core: CoreState<'_>, gif: selfchat_core::GifInfo, data: String) -> R<()> {
    let b64 = data.split_once(',').map_or(data.as_str(), |(_, b)| b);
    let bytes = selfchat_proto::dm::decode_bytes(b64).map_err(|_| CommandError { message: "That GIF couldn't be read.".into() })?;
    Ok(core.add_gif_favorite(gif, &bytes)?)
}

#[tauri::command]
#[specta::specta]
pub async fn remove_gif_favorite(core: CoreState<'_>, id: String) -> R<()> {
    Ok(core.remove_gif_favorite(&id)?)
}

/// A favourite GIF as a data URL, to show or send.
#[tauri::command]
#[specta::specta]
pub async fn gif_favorite_data(core: CoreState<'_>, id: String) -> R<String> {
    let bytes = core.gif_favorite_data(&id)?.ok_or_else(|| CommandError { message: "That GIF isn't a favourite any more.".into() })?;
    let mime = if bytes.starts_with(b"RIFF") { "image/webp" } else { "image/gif" };
    Ok(format!("data:{mime};base64,{}", selfchat_proto::dm::encode_bytes(&bytes)))
}

/// GIFs matching `query`, or trending ones when it's empty.
#[tauri::command]
#[specta::specta]
pub async fn gif_search(app: AppHandle, query: String, page: u32) -> R<selfchat_core::GifPage> {
    match gif_way(&app).await.ok_or_else(no_gifs)? {
        GifWay::Server(net, route) => Ok(net.gif_search(&route, &query, page).await?),
        GifWay::Direct(gifs) => {
            let (found, next) = gifs.search(&query, page).await.map_err(|e| CommandError { message: e.to_string() })?;
            Ok(selfchat_core::GifPage {
                gifs: found.into_iter().map(|g| selfchat_core::GifInfo { id: g.id, title: g.title, width: g.width, height: g.height }).collect(),
                next,
            })
        }
    }
}

/// A GIF's bytes: a favourite on this device, or one from the last
/// searches (the small preview, or the whole GIF).
async fn gif_bytes(app: &AppHandle, id: &str, kind: GifKind) -> R<Vec<u8>> {
    if kind == GifKind::Favorite {
        let core = app.state::<Arc<Core>>().inner().clone();
        return core.gif_favorite_data(id)?.ok_or_else(|| CommandError { message: "That GIF isn't a favourite any more.".into() });
    }
    let preview = kind == GifKind::Preview;
    Ok(match gif_way(app).await.ok_or_else(no_gifs)? {
        GifWay::Server(net, route) => net.gif_bytes(&route, id, preview).await?,
        GifWay::Direct(gifs) => {
            let mut bytes = Vec::new();
            loop {
                let (part, total) = gifs
                    .part(id, preview, bytes.len() as u64, 512 * 1024)
                    .await
                    .map_err(|e| CommandError { message: e.to_string() })?;
                bytes.extend_from_slice(&part);
                if part.is_empty() || bytes.len() as u64 >= total {
                    break bytes;
                }
            }
        }
    })
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum GifKind {
    Favorite,
    Preview,
    Full,
}

/// GIFs for the picker, as plain images: gif://localhost/fav/<id>,
/// /preview/<id> or /full/<id> (http://gif.localhost/... on Windows). The
/// webview loads and caches them itself, so no copy of the GIF sits in
/// the page's memory as text.
pub(crate) async fn gif_response(app: &AppHandle, request: &tauri::http::Request<Vec<u8>>) -> tauri::http::Response<Vec<u8>> {
    use tauri::http::{header, Response, StatusCode};
    let mut parts = request.uri().path().trim_start_matches('/').splitn(2, '/');
    let kind = match parts.next() {
        Some("fav") => GifKind::Favorite,
        Some("preview") => GifKind::Preview,
        Some("full") => GifKind::Full,
        _ => return Response::builder().status(StatusCode::NOT_FOUND).body(Vec::new()).expect("response"),
    };
    let id = parts.next().map(percent_decode).unwrap_or_default();
    let bytes = if id.is_empty() { Err(no_gifs()) } else { gif_bytes(app, &id, kind).await };
    match bytes {
        Ok(bytes) => {
            let mime = if bytes.starts_with(b"RIFF") { "image/webp" } else if bytes.starts_with(b"\x89PNG") { "image/png" } else { "image/gif" };
            Response::builder()
                .header(header::CONTENT_TYPE, mime)
                .header("X-Content-Type-Options", "nosniff")
                // Favourites change only by id; search results are kept by
                // the service for a while.
                .header(header::CACHE_CONTROL, "private, max-age=3600")
                .body(bytes)
                .expect("response")
        }
        Err(_) => Response::builder().status(StatusCode::NOT_FOUND).body(Vec::new()).expect("response"),
    }
}

fn percent_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' && i + 2 < b.len() {
            if let Some(v) = s.get(i + 1..i + 3).and_then(|h| u8::from_str_radix(h, 16).ok()) {
                out.push(v);
                i += 3;
                continue;
            }
        }
        out.push(b[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// A GIF from the last searches as a data URL: the small preview, or the
/// whole GIF to send.
#[tauri::command]
#[specta::specta]
pub async fn gif_data(app: AppHandle, id: String, preview: bool) -> R<String> {
    let bytes = gif_bytes(&app, &id, if preview { GifKind::Preview } else { GifKind::Full }).await?;
    Ok(format!("data:image/gif;base64,{}", selfchat_proto::dm::encode_bytes(&bytes)))
}

/// Lets the friends one of your mailboxes holds mail for search GIFs
/// through it, or stops it.
#[tauri::command]
#[specta::specta]
pub async fn share_mailbox_gifs(core: CoreState<'_>, id: String, on: bool) -> R<()> {
    Ok(core.share_mailbox_gifs(&id, on)?)
}

/// Whether one of your mailbox servers copies your other servers (and they it).
#[tauri::command]
#[specta::specta]
pub async fn mailbox_copies(core: CoreState<'_>, id: String) -> R<bool> {
    Ok(core.mailbox_copies(&id)?)
}

/// Turns copying between one mailbox server and your others on or off.
#[tauri::command]
#[specta::specta]
pub async fn set_mailbox_copies(core: CoreState<'_>, id: String, on: bool) -> R<()> {
    Ok(core.set_mailbox_copies(&id, on)?)
}

// Backups: your mailboxes, and storage you add ------------------------------------------

/// Your backup storage, and how each is doing.
#[tauri::command]
#[specta::specta]
pub async fn backup_storages(core: CoreState<'_>) -> R<Vec<BackupStorage>> {
    Ok(core.backup_storages()?)
}

/// "Back up now", for one storage or (null) all of them.
#[tauri::command]
#[specta::specta]
pub async fn back_up_now(core: CoreState<'_>, storage: Option<String>) -> R<()> {
    match storage {
        Some(id) => core.back_up_to(&id)?,
        None => core.back_up_now(),
    }
    Ok(())
}

/// "Test connection".
#[tauri::command]
#[specta::specta]
pub async fn test_backup_storage(core: CoreState<'_>, location: S3Location, keys: S3Keys) -> R<()> {
    Ok(core.test_backup_storage(location, keys).await?)
}

/// Adds S3-compatible storage, once the connection works.
#[tauri::command]
#[specta::specta]
pub async fn add_backup_storage(
    core: CoreState<'_>,
    location: S3Location,
    keys: S3Keys,
    schedule: BackupSchedule,
    keep: u32,
) -> R<String> {
    core.test_backup_storage(location.clone(), keys.clone()).await?;
    Ok(core.add_backup_storage(location, keys, schedule, keep)?)
}

/// When to back up to a storage, and (for storage you added) how many backups to keep.
#[tauri::command]
#[specta::specta]
pub async fn set_backup_schedule(core: CoreState<'_>, id: String, schedule: BackupSchedule, keep: Option<u32>) -> R<()> {
    Ok(core.set_backup_schedule(&id, schedule, keep)?)
}

/// Keys for a storage on this device, once they work.
#[tauri::command]
#[specta::specta]
pub async fn set_backup_keys(core: CoreState<'_>, id: String, keys: S3Keys) -> R<()> {
    let location = core.backup_location(&id)?;
    core.test_backup_storage(location, keys.clone()).await?;
    Ok(core.set_backup_keys(&id, keys)?)
}

/// Takes storage off your devices; the backups in it stay.
#[tauri::command]
#[specta::specta]
pub async fn remove_backup_storage(core: CoreState<'_>, id: String) -> R<()> {
    Ok(core.remove_backup_storage(&id)?)
}

/// Starts signing in to Google Drive or OneDrive with your own app, and gives
/// the page to open. Without a client, the one typed on this device before;
/// `storage` is the storage to sign in to, or null to add or restore.
#[tauri::command]
#[specta::specta]
pub async fn start_backup_sign_in(
    core: CoreState<'_>,
    kind: BackupStorageKind,
    client: Option<SignInClient>,
    storage: Option<String>,
) -> R<BackupSignIn> {
    Ok(core.start_backup_sign_in(kind, client, storage).await?)
}

/// Waits for you to sign in in the browser.
#[tauri::command]
#[specta::specta]
pub async fn finish_backup_sign_in(core: CoreState<'_>, sign_in: String) -> R<()> {
    Ok(core.finish_backup_sign_in(&sign_in).await?)
}

/// Stops waiting for a sign-in, or forgets one that wasn't used.
#[tauri::command]
#[specta::specta]
pub async fn cancel_backup_sign_in(core: CoreState<'_>, sign_in: String) -> R<()> {
    core.cancel_backup_sign_in(&sign_in);
    Ok(())
}

/// Adds the storage a sign-in was for.
#[tauri::command]
#[specta::specta]
pub async fn add_signed_in_storage(core: CoreState<'_>, sign_in: String, schedule: BackupSchedule, keep: u32) -> R<String> {
    Ok(core.add_signed_in_storage(&sign_in, schedule, keep)?)
}

/// "Disconnect": takes the sign-in off this device; the backups stay.
#[tauri::command]
#[specta::specta]
pub async fn disconnect_backup_storage(core: CoreState<'_>, id: String) -> R<()> {
    Ok(core.disconnect_backup_storage(&id)?)
}

/// On a new device: the backups for these words in the storage signed in to,
/// newest first.
#[tauri::command]
#[specta::specta]
pub async fn find_signed_in_backups(core: CoreState<'_>, words: String, sign_in: String) -> R<Vec<FoundBackup>> {
    Ok(core.find_signed_in_backups(&words, &sign_in).await?)
}

/// On a new device: restores from one of them, and sets the storage up here.
#[tauri::command]
#[specta::specta]
pub async fn restore_from_signed_in(app: AppHandle, words: String, sign_in: String, backup: String) -> R<Profile> {
    let core = app.state::<Arc<Core>>().inner().clone();
    let profile = core.restore_from_signed_in(&words, &sign_in, &backup).await?;
    ensure_network(&app).await;
    Ok(profile)
}

/// On a new device: the backups for these words in storage, newest first.
#[tauri::command]
#[specta::specta]
pub async fn find_storage_backups(words: String, location: S3Location, keys: S3Keys) -> R<Vec<FoundBackup>> {
    Ok(selfchat_core::find_storage_backups(&words, location, keys).await?)
}

/// On a new device: restores from one of them, and sets the storage up here.
#[tauri::command]
#[specta::specta]
pub async fn restore_from_storage(
    app: AppHandle,
    words: String,
    location: S3Location,
    keys: S3Keys,
    backup: String,
) -> R<Profile> {
    let core = app.state::<Arc<Core>>().inner().clone();
    let profile = core.restore_from_storage(&words, location, keys, &backup).await?;
    ensure_network(&app).await;
    Ok(profile)
}

/// What a restore from your mailbox servers brought back.
#[derive(Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct MailboxRestore {
    /// When the backup was made (ms), if it says.
    pub made_at: Option<i64>,
    /// Another of your mailbox servers had an older backup; the newest was used.
    pub older_elsewhere: bool,
}

/// Restores with only the recovery words, from the newest backup on your
/// mailbox servers.
#[tauri::command]
#[specta::specta]
pub async fn restore_from_mailbox(app: AppHandle, words: String) -> R<MailboxRestore> {
    let parsed = selfchat_core::identity::RecoveryWords::parse(&words).map_err(|e| CommandError { message: e.to_string() })?;
    let fetched = selfchat_core::net::fetch_backup(&parsed, NetConfig::default(), Vec::new()).await?;
    let core = app.state::<Arc<Core>>().inner().clone();
    core.restore_from_backup_bytes(&words, &fetched.bytes)?;
    ensure_network(&app).await;
    Ok(MailboxRestore { made_at: (fetched.made_at > 0).then_some(fetched.made_at), older_elsewhere: fetched.older_elsewhere })
}

// People: friends from groups, blocking, resending ---------------------------------------

/// Adds someone you know from a group as a friend, and opens a chat with them.
#[tauri::command]
#[specta::specta]
pub async fn befriend(core: CoreState<'_>, identity: String) -> R<ChatSummary> {
    Ok(core.befriend(&identity)?)
}

/// Opens a direct chat with someone from a community you share, as a friend
/// or only to write to them.
#[tauri::command]
#[specta::specta]
pub async fn meet_member(core: CoreState<'_>, identity: String, name: String, friend: bool) -> R<ChatSummary> {
    Ok(core.meet_member(&identity, &name, friend)?)
}

#[tauri::command]
#[specta::specta]
pub async fn block(core: CoreState<'_>, identity: String) -> R<()> {
    Ok(core.block(&identity)?)
}

#[tauri::command]
#[specta::specta]
pub async fn unblock(core: CoreState<'_>, identity: String) -> R<()> {
    Ok(core.unblock(&identity)?)
}

#[tauri::command]
#[specta::specta]
pub async fn blocked_people(core: CoreState<'_>) -> R<Vec<Contact>> {
    Ok(core.blocked_people()?)
}

/// Sends a message that wasn't sent again.
#[tauri::command]
#[specta::specta]
pub async fn resend_message(core: CoreState<'_>, message_id: String) -> R<()> {
    Ok(core.resend(&message_id)?)
}

/// Approves a friend request.
#[tauri::command]
#[specta::specta]
pub async fn approve_request(core: CoreState<'_>, identity: String) -> R<ChatSummary> {
    Ok(core.approve_request(&identity)?)
}

/// Declines a friend request; they aren't told.
#[tauri::command]
#[specta::specta]
pub async fn decline_request(core: CoreState<'_>, identity: String) -> R<()> {
    Ok(core.decline_request(&identity)?)
}

/// Ignores someone (`on`), or stops ignoring them.
#[tauri::command]
#[specta::specta]
pub async fn ignore_person(core: CoreState<'_>, identity: String, on: bool) -> R<()> {
    Ok(core.ignore(&identity, on)?)
}

/// The people you've ignored.
#[tauri::command]
#[specta::specta]
pub async fn ignored_people(core: CoreState<'_>) -> R<Vec<selfchat_core::Contact>> {
    Ok(core.ignored_people()?)
}

/// Declines every friend request and group invite waiting.
#[tauri::command]
#[specta::specta]
pub async fn decline_all_requests(core: CoreState<'_>) -> R<()> {
    Ok(core.decline_all_requests()?)
}

/// Joins a group someone who isn't your friend added you to.
#[tauri::command]
#[specta::specta]
pub async fn accept_invite(core: CoreState<'_>, chat_id: String) -> R<ChatSummary> {
    Ok(core.accept_invite(&chat_id)?)
}

/// Declines a group invite: you leave it quietly. `block` blocks who sent it.
#[tauri::command]
#[specta::specta]
pub async fn decline_invite(core: CoreState<'_>, chat_id: String, block: bool) -> R<()> {
    Ok(core.decline_invite(&chat_id, block)?)
}

// Friend codes ------------------------------------------------------------------------

/// Your friend code (8 letters and numbers); `fresh` asks for a new one.
#[tauri::command]
#[specta::specta]
pub async fn friend_code(app: AppHandle, fresh: bool) -> R<selfchat_core::FriendCode> {
    ensure_network(&app).await;
    let net = app.state::<NetState>().0.lock().await.clone().ok_or_else(not_started)?;
    Ok(net.friend_code(fresh)?)
}

/// Whose friend code this is.
#[tauri::command]
#[specta::specta]
pub async fn find_friend_code(app: AppHandle, code: String) -> R<selfchat_core::FoundFriend> {
    ensure_network(&app).await;
    let net = app.state::<NetState>().0.lock().await.clone().ok_or_else(not_started)?;
    Ok(net.find_friend_code(&code).await?)
}

/// After adding someone with their friend code: marks it used.
#[tauri::command]
#[specta::specta]
pub async fn use_friend_code(app: AppHandle, code: String) -> R<()> {
    ensure_network(&app).await;
    let net = app.state::<NetState>().0.lock().await.clone().ok_or_else(not_started)?;
    Ok(net.use_friend_code(&code).await?)
}

// Starting with the computer ----------------------------------------------------------

/// Whether selfchat starts (in the tray) when you sign in to your computer.
#[tauri::command]
#[specta::specta]
pub async fn start_at_login(app: AppHandle) -> R<bool> {
    #[cfg(desktop)]
    {
        use tauri_plugin_autostart::ManagerExt;
        app.autolaunch().is_enabled().map_err(|e| CommandError { message: e.to_string() })
    }
    // iPad and phones don't start apps with the device.
    #[cfg(mobile)]
    {
        let _ = app;
        Ok(false)
    }
}

#[tauri::command]
#[specta::specta]
pub async fn set_start_at_login(app: AppHandle, on: bool) -> R<bool> {
    #[cfg(desktop)]
    {
        use tauri_plugin_autostart::ManagerExt;
        let launcher = app.autolaunch();
        let done = if on { launcher.enable() } else { launcher.disable() };
        done.map_err(|e| CommandError { message: format!("Couldn't change that: {e}") })?;
        launcher.is_enabled().map_err(|e| CommandError { message: e.to_string() })
    }
    #[cfg(mobile)]
    {
        let _ = (app, on);
        Err(CommandError { message: "This device doesn't start apps by itself.".into() })
    }
}

/// Seconds since the last keyboard or mouse input anywhere on the computer,
/// or None when the system can't say.
#[tauri::command]
#[specta::specta]
pub async fn system_idle_seconds() -> Option<u32> {
    #[cfg(desktop)]
    return user_idle::UserIdle::get_time().ok().map(|t| t.as_seconds().min(u64::from(u32::MAX)) as u32);
    // iPad and phones: the app only runs while you're using it.
    #[cfg(mobile)]
    None
}

/// Whether the computer is locked (Windows). Elsewhere, always false: Away
/// then follows the idle time alone.
#[tauri::command]
#[specta::specta]
pub async fn screen_locked() -> bool {
    #[cfg(target_os = "windows")]
    {
        use windows_sys::Win32::System::StationsAndDesktops::{CloseDesktop, OpenInputDesktop, DESKTOP_SWITCHDESKTOP};
        // The lock screen runs on its own desktop, which we can't open.
        // SAFETY: plain Win32 calls; the handle is closed before returning.
        // nosemgrep: rust.lang.security.unsafe-usage.unsafe-usage
        unsafe {
            let desk = OpenInputDesktop(0, 0, DESKTOP_SWITCHDESKTOP);
            if desk.is_null() {
                return true;
            }
            CloseDesktop(desk);
        }
        false
    }
    #[cfg(not(target_os = "windows"))]
    false
}

// Calls ----------------------------------------------------------------------

async fn call_net(app: &AppHandle) -> R<Arc<selfchat_core::net::Net>> {
    ensure_network(app).await;
    app.state::<NetState>().0.lock().await.clone().ok_or_else(not_started)
}

/// Calls a chat: the friend in a direct chat, or everyone in a group. Rings
/// all their devices. Fails when none of them rang (that leaves a missed
/// call in the chat).
#[tauri::command]
#[specta::specta]
pub async fn start_call(app: AppHandle, chat_id: String) -> R<selfchat_core::CallInfo> {
    crate::audio::ensure_microphone().await.map_err(|message| CommandError { message })?;
    Ok(call_net(&app).await?.start_call(&chat_id).await?)
}

/// Joins the group call going on in a group. Fails when it's over or full.
#[tauri::command]
#[specta::specta]
pub async fn join_call(app: AppHandle, chat_id: String) -> R<selfchat_core::CallInfo> {
    crate::audio::ensure_microphone().await.map_err(|message| CommandError { message })?;
    Ok(call_net(&app).await?.join_call(&chat_id).await?)
}

/// Answers the call ringing this device.
#[tauri::command]
#[specta::specta]
pub async fn answer_call(app: AppHandle) -> R<()> {
    crate::audio::ensure_microphone().await.map_err(|message| CommandError { message })?;
    Ok(call_net(&app).await?.answer_call().await?)
}

/// Declines the call ringing this device.
#[tauri::command]
#[specta::specta]
pub async fn decline_call(app: AppHandle) -> R<()> {
    call_net(&app).await?.decline_call();
    Ok(())
}

/// Ends the call, stops your call ringing, or declines one ringing you.
#[tauri::command]
#[specta::specta]
pub async fn hang_up(app: AppHandle) -> R<()> {
    call_net(&app).await?.hang_up();
    Ok(())
}

/// Turns your microphone on or off for the call.
#[tauri::command]
#[specta::specta]
pub async fn set_microphone(app: AppHandle, on: bool) -> R<()> {
    call_net(&app).await?.set_microphone(on);
    Ok(())
}

/// The video codec families this device can decode ("av1", "hevc", "vp9",
/// "h264", "vp8"), as the window found them, to tell the others in calls.
#[tauri::command]
#[specta::specta]
pub async fn set_video_decodes(app: AppHandle, codecs: Vec<String>) -> R<()> {
    let codecs = codecs.iter().filter_map(|c| selfchat_core::codec_named(c)).collect();
    call_net(&app).await?.set_video_decodes(codecs);
    Ok(())
}

/// Asks someone in the call for a keyframe of their camera or shared screen:
/// the window can't decode it any more without one.
#[tauri::command]
#[specta::specta]
pub async fn ask_for_keyframe(app: AppHandle, identity: String, video: selfchat_core::CallVideo) -> R<()> {
    call_net(&app).await?.ask_for_keyframe(&identity, video.into());
    Ok(())
}

/// Show or clear your game only in the voice channel you chose.
#[tauri::command]
#[specta::specta]
pub async fn set_game_activity(app: AppHandle, channel: String, game: Option<selfchat_core::GameActivity>) -> R<()> {
    call_net(&app).await?.set_game_activity(&channel, game).map_err(Into::into)
}

/// Turns your camera, or sharing your screen, on or off in the call.
#[tauri::command]
#[specta::specta]
pub async fn set_call_video(app: AppHandle, video: selfchat_core::CallVideo, on: bool) -> R<()> {
    call_net(&app).await?.set_video_track(video.into(), on);
    Ok(())
}

/// Stops you hearing the call (and turns your microphone off), or undoes it.
#[tauri::command]
#[specta::specta]
pub async fn set_deafened(app: AppHandle, on: bool) -> R<()> {
    call_net(&app).await?.set_deafened(on);
    Ok(())
}

/// Holds your push to talk key, or lets it go.
#[tauri::command]
#[specta::specta]
pub async fn set_talking(app: AppHandle, held: bool) -> R<()> {
    if let Some(n) = app.state::<NetState>().0.lock().await.as_ref() {
        n.set_talking(held);
    }
    Ok(())
}

/// Makes your push to talk key work while selfchat isn't in front, for the
/// call that's on, or stops it (None). Desktop only.
#[tauri::command]
#[specta::specta]
pub async fn set_talk_key_anywhere(app: AppHandle, key: Option<crate::talk_key::TalkKey>) -> R<()> {
    crate::talk_key::set(&app, key.as_ref()).map_err(|message| CommandError { message })
}

/// How you talk on calls on this computer: voice activity or push to talk,
/// the sensitivity, and what's done to your microphone's sound.
#[tauri::command]
#[specta::specta]
pub async fn voice_settings(app: AppHandle) -> R<selfchat_core::VoiceSettings> {
    Ok(app.state::<Arc<crate::audio::SystemAudio>>().voice_settings())
}

/// Changes how you talk. A call that's on follows at once.
#[tauri::command]
#[specta::specta]
pub async fn set_voice_settings(app: AppHandle, settings: selfchat_core::VoiceSettings) -> R<()> {
    let audio = app.state::<Arc<crate::audio::SystemAudio>>().inner().clone();
    tauri::async_runtime::spawn_blocking(move || audio.set_voice_settings(settings))
        .await
        .map_err(|_| CommandError { message: "Couldn't change that.".into() })
}

/// Your camera for video calls on this computer, and how much video to send.
#[tauri::command]
#[specta::specta]
pub async fn video_settings(app: AppHandle) -> R<selfchat_core::VideoSettings> {
    Ok(app.state::<Arc<crate::audio::SystemAudio>>().video_settings())
}

/// Changes your camera or video limits.
#[tauri::command]
#[specta::specta]
pub async fn set_video_settings(app: AppHandle, settings: selfchat_core::VideoSettings) -> R<()> {
    let audio = app.state::<Arc<crate::audio::SystemAudio>>().inner().clone();
    tauri::async_runtime::spawn_blocking(move || audio.set_video_settings(settings))
        .await
        .map_err(|_| CommandError { message: "Couldn't change that.".into() })
}

/// The people you play louder or quieter in group calls, by identity, in
/// percent. Anyone not listed plays at 100.
#[tauri::command]
#[specta::specta]
pub async fn person_volumes(app: AppHandle) -> R<std::collections::BTreeMap<String, u16>> {
    Ok(app.state::<Arc<crate::audio::SystemAudio>>().person_volumes())
}

/// Sets how loud one person plays in group calls, in percent (up to 200).
#[tauri::command]
#[specta::specta]
pub async fn set_person_volume(app: AppHandle, identity: String, percent: u16) -> R<()> {
    let audio = app.state::<Arc<crate::audio::SystemAudio>>().inner().clone();
    tauri::async_runtime::spawn_blocking(move || audio.set_person_volume(identity, percent))
        .await
        .map_err(|_| CommandError { message: "Couldn't change the volume.".into() })
}

/// Starts testing the microphone, playing you back with `hear`. Not during a
/// call.
#[tauri::command]
#[specta::specta]
pub async fn start_mic_test(app: AppHandle, hear: bool) -> R<()> {
    crate::audio::ensure_microphone().await.map_err(|message| CommandError { message })?;
    Ok(call_net(&app).await?.start_mic_test(hear)?)
}

/// Plays your voice back during a microphone test, or stops.
#[tauri::command]
#[specta::specta]
pub async fn set_mic_test_hear(app: AppHandle, hear: bool) -> R<()> {
    if let Some(n) = app.state::<NetState>().0.lock().await.as_ref() {
        n.set_mic_test_hear(hear);
    }
    Ok(())
}

/// The microphone test's level; nothing when no test is running. A test
/// nobody asks about stops by itself.
#[tauri::command]
#[specta::specta]
pub async fn mic_test_levels(app: AppHandle) -> Option<selfchat_core::MicTestLevels> {
    app.state::<NetState>().0.lock().await.as_ref().and_then(|n| n.mic_test_levels())
}

#[tauri::command]
#[specta::specta]
pub async fn stop_mic_test(app: AppHandle) {
    if let Some(n) = app.state::<NetState>().0.lock().await.as_ref() {
        n.stop_mic_test();
    }
}

/// How messages reach the others in a chat right now: directly or through
/// a relay. Nothing when no connection to them is open.
#[tauri::command]
#[specta::specta]
pub async fn chat_path(app: AppHandle, chat_id: String) -> R<Option<selfchat_core::ChatPath>> {
    match app.state::<NetState>().0.lock().await.as_ref() {
        Some(n) => Ok(n.chat_path(&chat_id)?),
        None => Ok(None),
    }
}

/// Your microphone and sound for calls: the call's, or what the next call
/// starts with.
#[tauri::command]
#[specta::specta]
pub async fn call_switches(app: AppHandle) -> selfchat_core::CallSwitches {
    match app.state::<NetState>().0.lock().await.as_ref() {
        Some(n) => n.call_switches(),
        None => selfchat_core::CallSwitches { microphone: true, deafened: false },
    }
}

/// The call on this device right now, if any.
#[tauri::command]
#[specta::specta]
pub async fn current_call(app: AppHandle) -> Option<selfchat_core::CallInfo> {
    app.state::<NetState>().0.lock().await.as_ref().and_then(|n| n.current_call())
}

/// The microphones and speakers there are, and which ones calls use.
#[tauri::command]
#[specta::specta]
pub async fn call_devices(app: AppHandle) -> R<crate::audio::CallDevices> {
    let audio = app.state::<Arc<crate::audio::SystemAudio>>().inner().clone();
    tauri::async_runtime::spawn_blocking(move || audio.devices())
        .await
        .map_err(|_| CommandError { message: "Couldn't list the microphones and speakers.".into() })
}

/// Picks the microphone or speaker calls use (`None` for the system's). A
/// call that's on switches straight away.
#[tauri::command]
#[specta::specta]
pub async fn set_call_device(app: AppHandle, kind: crate::audio::CallDeviceKind, id: Option<String>) -> R<crate::audio::CallDevices> {
    let audio = app.state::<Arc<crate::audio::SystemAudio>>().inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        audio.choose(kind, id)?;
        Ok(audio.devices())
    })
    .await
    .map_err(|_| CommandError { message: "Couldn't change that.".into() })?
    .map_err(|message: String| CommandError { message })
}

/// Sets how loud your microphone is sent, or how loud calls play, in
/// percent (100 as it comes, up to 200). A call that's on changes at once.
#[tauri::command]
#[specta::specta]
pub async fn set_call_volume(app: AppHandle, kind: crate::audio::CallDeviceKind, percent: u16) -> R<()> {
    let audio = app.state::<Arc<crate::audio::SystemAudio>>().inner().clone();
    tauri::async_runtime::spawn_blocking(move || audio.set_volume(kind, percent))
        .await
        .map_err(|_| CommandError { message: "Couldn't change the volume.".into() })
}

/// The numbers behind the call that's on, for Call details. Updated once a
/// second; nothing before the call starts.
#[tauri::command]
#[specta::specta]
pub async fn call_stats(app: AppHandle) -> Option<selfchat_core::CallStats> {
    app.state::<NetState>().0.lock().await.as_ref().and_then(|n| n.call_stats())
}

// Replacing recovery words -----------------------------------------------------

/// Makes new recovery words and moves your account to them. Returns the
/// new words, to save.
#[tauri::command]
#[specta::specta]
pub async fn replace_recovery_words(core: CoreState<'_>, keep: Vec<String>) -> R<Vec<String>> {
    Ok(core.replace_recovery_words(&keep)?)
}

// Friend recovery -------------------------------------------------------------

/// Who holds a share of your recovery words.
#[tauri::command]
#[specta::specta]
pub async fn friend_recovery(core: CoreState<'_>) -> R<selfchat_core::FriendRecovery> {
    Ok(core.friend_recovery()?)
}

/// Gives each friend a share of your recovery words; any `needed` of them
/// can help you back in.
#[tauri::command]
#[specta::specta]
pub async fn set_friend_recovery(core: CoreState<'_>, friends: Vec<String>, needed: u8) -> R<selfchat_core::FriendRecovery> {
    Ok(core.set_friend_recovery(&friends, needed)?)
}

/// Asks every friend holding a share to delete it.
#[tauri::command]
#[specta::specta]
pub async fn turn_off_friend_recovery(core: CoreState<'_>) -> R<selfchat_core::FriendRecovery> {
    Ok(core.turn_off_friend_recovery()?)
}

/// Friends whose share you hold.
#[tauri::command]
#[specta::specta]
pub async fn held_shares(core: CoreState<'_>) -> R<Vec<selfchat_core::RecoveryFriend>> {
    Ok(core.held_shares()?)
}

/// Reads a friend's help link: the code to compare, and whose share you hold.
#[tauri::command]
#[specta::specta]
pub async fn check_help_link(core: CoreState<'_>, link: String) -> R<selfchat_core::HelpCheck> {
    Ok(core.check_help_link(&link)?)
}

/// Sends the share you hold for `account` to the new device behind `link`.
#[tauri::command]
#[specta::specta]
pub async fn help_friend(app: AppHandle, link: String, account: String) -> R<()> {
    Ok(running_net(&app).await?.help_friend(&link, &account).await?)
}

/// On a new device: starts asking friends for help, or shows how it's going.
#[tauri::command]
#[specta::specta]
pub async fn start_help(app: AppHandle) -> R<selfchat_core::net::HelpStatus> {
    let core = app.state::<Arc<Core>>().inner().clone();
    if core.has_account() {
        return Err(CommandError { message: "This device already has an account.".into() });
    }
    let state = app.state::<HelpState>();
    let mut slot = state.0.lock().await;
    if let Some(s) = slot.as_ref() {
        return Ok(s.status());
    }
    let session = selfchat_core::net::HelpSession::start(NetConfig::default()).await?;
    let status = session.status();
    *slot = Some(session);
    Ok(status)
}

/// How asking friends for help is going, if it started.
#[tauri::command]
#[specta::specta]
pub async fn help_status(app: AppHandle) -> Option<selfchat_core::net::HelpStatus> {
    let state = app.state::<HelpState>();
    let slot = state.0.lock().await;
    slot.as_ref().map(|s| s.status())
}

/// The recovery words your friends' help rebuilt, once enough helped.
/// Stops listening for more.
#[tauri::command]
#[specta::specta]
pub async fn help_words(app: AppHandle) -> Option<Vec<String>> {
    let state = app.state::<HelpState>();
    let mut slot = state.0.lock().await;
    let words = slot.as_ref().and_then(|s| s.words())?;
    if let Some(s) = slot.take() {
        s.stop().await;
    }
    app.state::<Arc<Core>>().note_friends_helped(&words);
    Some(words)
}

/// Stops asking friends for help.
#[tauri::command]
#[specta::specta]
pub async fn stop_help(app: AppHandle) {
    let state = app.state::<HelpState>();
    let session = state.0.lock().await.take();
    if let Some(s) = session {
        s.stop().await;
    }
}

/// Who's talking in the call right now, for the green ring around a picture.
#[tauri::command]
#[specta::specta]
pub async fn call_levels(app: AppHandle) -> Option<selfchat_core::CallLevels> {
    app.state::<NetState>().0.lock().await.as_ref().and_then(|n| n.call_levels())
}

// Communities -----------------------------------------------------------------

use selfchat_core::communities::{CommunityInvitePreview, CommunityInviteView, CommunityMessagePage, CommunitySearchPage, CommunityView, ModeratorLogPage};

/// The communities you're in, each read from its community server. One
/// that can't be reached comes back offline, with only its name.
#[tauri::command]
#[specta::specta]
pub async fn list_communities(app: AppHandle) -> R<Vec<CommunityView>> {
    Ok(running_net(&app).await?.communities().await?)
}

/// The device moved to another network or woke up: connections are checked
/// at once instead of after they time out.
#[tauri::command]
#[specta::specta]
pub async fn network_changed(app: AppHandle) -> R<()> {
    running_net(&app).await?.network_changed().await;
    Ok(())
}

/// Ask your other devices for any communities missing on this one.
#[tauri::command]
#[specta::specta]
pub async fn request_communities(core: CoreState<'_>) -> R<()> {
    Ok(core.request_communities()?)
}

/// One community, read again from its server.
#[tauri::command]
#[specta::specta]
pub async fn get_community(app: AppHandle, community_id: String) -> R<CommunityView> {
    Ok(running_net(&app).await?.community(&community_id).await?)
}

/// What an invite link leads to, before joining.
#[tauri::command]
#[specta::specta]
pub async fn preview_community_invite(app: AppHandle, link: String) -> R<CommunityInvitePreview> {
    Ok(running_net(&app).await?.preview_community_invite(&link).await?)
}

#[tauri::command]
#[specta::specta]
pub async fn join_community(app: AppHandle, link: String) -> R<CommunityView> {
    Ok(running_net(&app).await?.join_community(&link).await?)
}

/// Creates a community with the owner link a community server showed.
#[tauri::command]
#[specta::specta]
pub async fn create_community(app: AppHandle, owner_link: String, name: String) -> R<CommunityView> {
    Ok(running_net(&app).await?.create_community(&owner_link, &name).await?)
}

#[tauri::command]
#[specta::specta]
pub async fn leave_community(app: AppHandle, community_id: String) -> R<()> {
    Ok(running_net(&app).await?.leave_community(&community_id).await?)
}

/// A page of a channel's messages, oldest first, older than `before`.
#[tauri::command]
#[specta::specta]
pub async fn community_messages(
    app: AppHandle,
    community_id: String,
    channel_id: String,
    before: Option<String>,
) -> R<CommunityMessagePage> {
    Ok(running_net(&app).await?.community_messages(&community_id, &channel_id, before).await?)
}

/// Searches a community's messages (one channel's, with `filter.chatId`),
/// newest first; a page older than `olderThan` when given.
#[tauri::command]
#[specta::specta]
pub async fn search_community(
    app: AppHandle,
    community_id: String,
    words: String,
    filter: selfchat_core::SearchFilter,
    older_than: Option<String>,
) -> R<CommunitySearchPage> {
    Ok(running_net(&app).await?.search_community(&community_id, &words, &filter, older_than).await?)
}

/// Adds an emoji of a community's own from a picture you chose.
#[tauri::command]
#[specta::specta]
pub async fn add_community_emoji(app: AppHandle, community_id: String, name: String, picture: OutgoingFile) -> R<()> {
    Ok(running_net(&app).await?.add_community_emoji(&community_id, &name, &picture).await?)
}

/// Gives one of a community's emoji another name.
#[tauri::command]
#[specta::specta]
pub async fn rename_community_emoji(app: AppHandle, community_id: String, emoji_id: String, name: String) -> R<()> {
    Ok(running_net(&app).await?.rename_community_emoji(&community_id, &emoji_id, &name).await?)
}

/// Removes one of a community's emoji.
#[tauri::command]
#[specta::specta]
pub async fn remove_community_emoji(app: AppHandle, community_id: String, emoji_id: String) -> R<()> {
    Ok(running_net(&app).await?.remove_community_emoji(&community_id, &emoji_id).await?)
}

#[tauri::command]
#[specta::specta]
#[allow(clippy::too_many_arguments)]
pub async fn send_community_message(
    app: AppHandle,
    community_id: String,
    channel_id: String,
    text: String,
    nonce: String,
    reply_to: Option<String>,
    files: Vec<OutgoingFile>,
    mentions: Vec<String>,
) -> R<Message> {
    Ok(running_net(&app)
        .await?
        .send_community_message(&community_id, &channel_id, &text, &nonce, reply_to, files, mentions)
        .await?)
}

/// Sends a channel message its server refused again.
#[tauri::command]
#[specta::specta]
pub async fn resend_community_message(app: AppHandle, channel_id: String, nonce: String) -> R<Message> {
    Ok(running_net(&app).await?.resend_community_message(&channel_id, &nonce).await?)
}

/// Deletes a channel message that hasn't reached its server.
#[tauri::command]
#[specta::specta]
pub async fn delete_waiting_message(app: AppHandle, community_id: String, channel_id: String, nonce: String) -> R<()> {
    Ok(running_net(&app).await?.delete_waiting_message(&community_id, &channel_id, &nonce)?)
}

/// Pins or unpins a message in a community (owners and moderators).
#[tauri::command]
#[specta::specta]
pub async fn pin_community_message(app: AppHandle, community_id: String, message_id: String, on: bool) -> R<()> {
    Ok(running_net(&app).await?.pin_community_message(&community_id, &message_id, on).await?)
}

/// A channel's pinned messages, newest pin first.
#[tauri::command]
#[specta::specta]
pub async fn community_pins(app: AppHandle, community_id: String, channel_id: String) -> R<Vec<PinnedMessage>> {
    Ok(running_net(&app).await?.community_pins(&community_id, &channel_id).await?)
}

#[tauri::command]
#[specta::specta]
pub async fn edit_community_message(app: AppHandle, community_id: String, message_id: String, text: String) -> R<()> {
    Ok(running_net(&app).await?.edit_community_message(&community_id, &message_id, &text).await?)
}

#[tauri::command]
#[specta::specta]
pub async fn delete_community_message(app: AppHandle, community_id: String, message_id: String) -> R<()> {
    Ok(running_net(&app).await?.delete_community_message(&community_id, &message_id).await?)
}

#[tauri::command]
#[specta::specta]
pub async fn react_community_message(app: AppHandle, community_id: String, message_id: String, emoji: String, on: bool) -> R<()> {
    Ok(running_net(&app).await?.react_community_message(&community_id, &message_id, &emoji, on).await?)
}

/// "I'm typing in this channel." Send again every few seconds.
#[tauri::command]
#[specta::specta]
pub async fn community_typing(app: AppHandle, community_id: String, channel_id: String) -> R<()> {
    Ok(running_net(&app).await?.community_typing(&community_id, &channel_id).await?)
}

/// Adds a channel (or voice channel), returning its id.
#[tauri::command]
#[specta::specta]
pub async fn create_community_channel(
    app: AppHandle,
    community_id: String,
    name: String,
    voice: bool,
    category_id: Option<String>,
    roles: Option<Vec<String>>,
) -> R<String> {
    Ok(running_net(&app).await?.create_channel_with_access(&community_id, &name, voice, category_id, roles).await?)
}

/// Joins a voice channel in a community, as this device's call.
#[tauri::command]
#[specta::specta]
pub async fn join_voice_channel(app: AppHandle, community_id: String, channel_id: String, name: String) -> R<selfchat_core::CallInfo> {
    crate::audio::ensure_microphone().await.map_err(|message| CommandError { message })?;
    Ok(running_net(&app).await?.join_voice_channel(&community_id, &channel_id, &name).await?)
}

/// Adds a category after the others, returning its id.
#[tauri::command]
#[specta::specta]
pub async fn create_community_category(app: AppHandle, community_id: String, name: String) -> R<String> {
    Ok(running_net(&app).await?.create_community_category(&community_id, &name).await?)
}

/// Puts a community's channels and categories in this order: every
/// channel and category exactly once.
#[tauri::command]
#[specta::specta]
pub async fn set_community_layout(
    app: AppHandle,
    community_id: String,
    loose: Vec<String>,
    categories: Vec<(String, Vec<String>)>,
) -> R<()> {
    Ok(running_net(&app).await?.set_community_layout(&community_id, loose, categories).await?)
}

#[tauri::command]
#[specta::specta]
pub async fn create_community_invite(
    app: AppHandle,
    community_id: String,
    max_uses: Option<u32>,
    expires_at: Option<i64>,
) -> R<CommunityInviteView> {
    Ok(running_net(&app).await?.create_community_invite(&community_id, max_uses, expires_at).await?)
}

#[tauri::command]
#[specta::specta]
pub async fn update_community_channel(
    app: AppHandle,
    community_id: String,
    channel_id: String,
    name: Option<String>,
    topic: Option<String>,
    voice_limit: Option<u32>,
) -> R<()> {
    Ok(running_net(&app).await?.update_community_channel(&community_id, &channel_id, name, topic, voice_limit).await?)
}

#[tauri::command]
#[specta::specta]
pub async fn delete_community_channel(app: AppHandle, community_id: String, channel_id: String) -> R<()> {
    Ok(running_net(&app).await?.delete_community_channel(&community_id, &channel_id).await?)
}

#[tauri::command]
#[specta::specta]
pub async fn rename_community_category(app: AppHandle, community_id: String, category_id: String, name: String) -> R<()> {
    Ok(running_net(&app).await?.rename_community_category(&community_id, &category_id, &name).await?)
}

#[tauri::command]
#[specta::specta]
pub async fn set_community_channel_limit(app: AppHandle, community_id: String, channel_id: String, value: u32, voice: bool) -> R<()> {
    Ok(running_net(&app).await?.set_channel_limit(&community_id, channel_id, value, voice).await?)
}

#[tauri::command]
#[specta::specta]
pub async fn delete_community_category(app: AppHandle, community_id: String, category_id: String, channels: Option<Vec<String>>) -> R<()> {
    if let Some(channels) = channels {
        return Ok(running_net(&app).await?.delete_category_with_channels(&community_id, category_id, channels).await?);
    }
    Ok(running_net(&app).await?.delete_community_category(&community_id, &category_id).await?)
}

#[tauri::command]
#[specta::specta]
pub async fn update_community(app: AppHandle, community_id: String, name: Option<String>, description: Option<String>) -> R<()> {
    Ok(running_net(&app).await?.update_community(&community_id, name, description).await?)
}

#[tauri::command]
#[specta::specta]
pub async fn remove_community_member(app: AppHandle, community_id: String, identity: String, ban: bool) -> R<()> {
    Ok(running_net(&app).await?.remove_community_member(&community_id, &identity, ban).await?)
}

/// Gives a community a picture or a banner you chose.
#[tauri::command]
#[specta::specta]
pub async fn set_community_picture(app: AppHandle, community_id: String, kind: PictureKind, picture: OutgoingFile) -> R<()> {
    Ok(running_net(&app).await?.set_community_picture(&community_id, kind, &picture).await?)
}

/// Takes a community's picture or banner away.
#[tauri::command]
#[specta::specta]
pub async fn remove_community_picture(app: AppHandle, community_id: String, kind: PictureKind) -> R<()> {
    Ok(running_net(&app).await?.remove_community_picture(&community_id, kind).await?)
}

/// Deletes a community for everyone in it, for good. The owner only.
#[tauri::command]
#[specta::specta]
pub async fn delete_community(app: AppHandle, community_id: String) -> R<()> {
    Ok(running_net(&app).await?.delete_community(&community_id).await?)
}

/// Who's banned from a community, the newest ban first.
#[tauri::command]
#[specta::specta]
pub async fn community_bans(app: AppHandle, community_id: String) -> R<Vec<Ban>> {
    Ok(running_net(&app).await?.community_bans(&community_id).await?)
}

/// Lifts a ban: they can join again with an invite.
#[tauri::command]
#[specta::specta]
pub async fn lift_community_ban(app: AppHandle, community_id: String, identity: String) -> R<()> {
    Ok(running_net(&app).await?.lift_community_ban(&community_id, &identity).await?)
}

/// A page of what moderators did, the newest first.
#[tauri::command]
#[specta::specta]
pub async fn community_moderator_log(app: AppHandle, community_id: String, before: Option<u64>) -> R<ModeratorLogPage> {
    Ok(running_net(&app).await?.community_moderator_log(&community_id, before).await?)
}

#[tauri::command]
#[specta::specta]
pub async fn community_server_status(app: AppHandle, community_id: String) -> R<selfchat_core::VersionStatus> {
    Ok(running_net(&app).await?.community_server_status(&community_id).await?)
}

#[tauri::command]
#[specta::specta]
pub async fn community_invites(app: AppHandle, community_id: String) -> R<Vec<CommunityInviteView>> {
    Ok(running_net(&app).await?.community_invites(&community_id).await?)
}

#[tauri::command]
#[specta::specta]
pub async fn revoke_community_invite(app: AppHandle, community_id: String, code: String) -> R<()> {
    Ok(running_net(&app).await?.revoke_community_invite(&community_id, &code).await?)
}


#[tauri::command]
#[specta::specta]
pub async fn create_community_role(
    app: AppHandle,
    community_id: String,
    name: String,
    color: Option<String>,
    permissions: Vec<Permission>,
) -> R<String> {
    Ok(running_net(&app).await?.create_community_role(&community_id, &name, color, permissions).await?)
}

#[tauri::command]
#[specta::specta]
pub async fn update_community_role(
    app: AppHandle,
    community_id: String,
    role: String,
    name: Option<String>,
    color: Option<String>,
    listed: Option<bool>,
    permissions: Option<Vec<Permission>>,
) -> R<()> {
    Ok(running_net(&app).await?.update_community_role(&community_id, &role, name, color, listed, permissions).await?)
}

#[tauri::command]
#[specta::specta]
pub async fn delete_community_role(app: AppHandle, community_id: String, role: String) -> R<()> {
    Ok(running_net(&app).await?.delete_community_role(&community_id, &role).await?)
}

#[tauri::command]
#[specta::specta]
pub async fn set_community_role_order(app: AppHandle, community_id: String, roles: Vec<String>) -> R<()> {
    Ok(running_net(&app).await?.set_community_role_order(&community_id, roles).await?)
}

#[tauri::command]
#[specta::specta]
pub async fn set_community_member_roles(app: AppHandle, community_id: String, identity: String, roles: Vec<String>) -> R<()> {
    Ok(running_net(&app).await?.set_community_member_roles(&community_id, &identity, roles).await?)
}

#[tauri::command]
#[specta::specta]
pub async fn set_community_override(
    app: AppHandle,
    community_id: String,
    place: String,
    who: OverrideTarget,
    allow: Vec<Permission>,
    deny: Vec<Permission>,
) -> R<()> {
    Ok(running_net(&app).await?.set_community_override(&community_id, &place, who, allow, deny).await?)
}

#[tauri::command]
#[specta::specta]
pub async fn follow_community_category(app: AppHandle, community_id: String, channel: String, on: bool) -> R<()> {
    Ok(running_net(&app).await?.follow_community_category(&community_id, &channel, on).await?)
}

#[tauri::command]
#[specta::specta]
pub async fn report_community(
    app: AppHandle,
    community_id: String,
    message: Option<String>,
    identity: Option<String>,
    reason: String,
) -> R<()> {
    Ok(running_net(&app).await?.report_community(&community_id, message, identity, &reason).await?)
}

#[tauri::command]
#[specta::specta]
pub async fn community_reports(app: AppHandle, community_id: String) -> R<Vec<Report>> {
    Ok(running_net(&app).await?.community_reports(&community_id).await?)
}

#[tauri::command]
#[specta::specta]
pub async fn close_community_report(app: AppHandle, community_id: String, report: String) -> R<()> {
    Ok(running_net(&app).await?.close_community_report(&community_id, &report).await?)
}

#[tauri::command]
#[specta::specta]
pub async fn mute_in_voice(app: AppHandle, community_id: String, identity: String, muted: bool) -> R<()> {
    Ok(running_net(&app).await?.mute_in_voice(&community_id, &identity, muted).await?)
}

#[tauri::command]
#[specta::specta]
pub async fn move_in_voice(app: AppHandle, community_id: String, identity: String, channel_id: String) -> R<()> {
    Ok(running_net(&app).await?.move_in_voice(&community_id, &identity, &channel_id).await?)
}

#[tauri::command]
#[specta::specta]
pub async fn disconnect_from_voice(app: AppHandle, community_id: String, identity: String) -> R<()> {
    Ok(running_net(&app).await?.disconnect_from_voice(&community_id, &identity).await?)
}

/// This phone's push token from Google or Apple: your mailboxes wake the
/// app with it when mail arrives while it's closed. `platform` is "fcm",
/// "apns" or "apnsSandbox".
#[tauri::command]
#[specta::specta]
pub async fn set_push_token(core: CoreState<'_>, platform: String, token: String) -> R<()> {
    crate::wake::set_relay_token(&core, &platform, &token)?;
    Ok(())
}

/// Stops your mailboxes waking this device (the phone's push token is gone,
/// or notifications are off).
#[tauri::command]
#[specta::specta]
pub async fn clear_push_token(core: CoreState<'_>) -> R<()> {
    crate::wake::set_target(&core, None)?;
    Ok(())
}
