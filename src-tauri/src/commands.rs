use std::path::PathBuf;
use std::sync::Arc;

use selfchat_core::{
    AppState, ChatSummary, CheckItem, Contact, Core, FriendLinks, Message, NetworkStatus, NewAccount, PersonalNode, Profile,
    Settings, UserStatus,
};
use serde::Serialize;
use tauri::{AppHandle, Manager, State};

use crate::{ensure_network, NetState};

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
) -> R<Profile> {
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
pub async fn save_recovery_words(core: CoreState<'_>, path: String) -> R<()> {
    Ok(core.save_recovery_words(&PathBuf::from(path))?)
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
    Ok(core.update_settings(settings)?)
}

#[tauri::command]
#[specta::specta]
pub async fn friend_link(core: CoreState<'_>) -> R<FriendLinks> {
    Ok(core.friend_link()?)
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
pub async fn send_message(core: CoreState<'_>, chat_id: String, body: String) -> R<Message> {
    Ok(core.send_message(&chat_id, &body)?)
}

#[tauri::command]
#[specta::specta]
pub async fn mark_read(core: CoreState<'_>, chat_id: String) -> R<()> {
    Ok(core.mark_read(&chat_id)?)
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
pub async fn export_backup(core: CoreState<'_>, path: String) -> R<()> {
    Ok(core.export_backup(&PathBuf::from(path))?)
}

#[tauri::command]
#[specta::specta]
pub async fn list_personal_nodes(core: CoreState<'_>) -> R<Vec<PersonalNode>> {
    Ok(core.personal_nodes()?)
}

/// Pairs with a personal node from the link `selfchat-server pair` shows.
#[tauri::command]
#[specta::specta]
pub async fn pair_personal_node(app: AppHandle, link: String) -> R<Vec<PersonalNode>> {
    ensure_network(&app).await;
    let net = app.state::<NetState>().0.lock().await.clone();
    let net = net.ok_or_else(|| CommandError { message: "Networking hasn't started yet. Try again in a moment.".into() })?;
    net.pair_node(&link).await?;
    let core = app.state::<Arc<Core>>();
    Ok(core.personal_nodes()?)
}

#[tauri::command]
#[specta::specta]
pub async fn remove_personal_node(core: CoreState<'_>, id: String) -> R<Vec<PersonalNode>> {
    core.remove_node(&id)?;
    Ok(core.personal_nodes()?)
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
