use std::path::PathBuf;

use selfchat_core::{
    AppState, ChatSummary, CheckItem, Contact, Core, Message, NewAccount, Profile, Settings,
};
use serde::Serialize;
use tauri::State;

/// What the UI gets when a command fails: a plain-words message it can show.
#[derive(Debug, Serialize, specta::Type)]
pub struct CommandError {
    pub message: String,
}

impl From<selfchat_core::Error> for CommandError {
    fn from(e: selfchat_core::Error) -> Self {
        Self {
            message: e.to_string(),
        }
    }
}

type R<T> = Result<T, CommandError>;

#[tauri::command]
#[specta::specta]
pub async fn get_state(core: State<'_, Core>) -> R<AppState> {
    Ok(core.state()?)
}

#[tauri::command]
#[specta::specta]
pub async fn create_account(core: State<'_, Core>, name: String, color: String) -> R<NewAccount> {
    Ok(core.create_account(&name, &color)?)
}

#[tauri::command]
#[specta::specta]
pub async fn restore_account(
    core: State<'_, Core>,
    words: String,
    name: String,
    color: String,
    backup_path: Option<String>,
) -> R<Profile> {
    let path = backup_path.map(PathBuf::from);
    Ok(core.restore_account(&words, &name, &color, path.as_deref())?)
}

#[tauri::command]
#[specta::specta]
pub async fn recovery_words(core: State<'_, Core>) -> R<Vec<String>> {
    Ok(core.recovery_words()?)
}

#[tauri::command]
#[specta::specta]
pub async fn save_recovery_words(core: State<'_, Core>, path: String) -> R<()> {
    Ok(core.save_recovery_words(&PathBuf::from(path))?)
}

#[tauri::command]
#[specta::specta]
pub async fn confirm_recovery_saved(core: State<'_, Core>) -> R<Profile> {
    Ok(core.confirm_recovery_saved()?)
}

#[tauri::command]
#[specta::specta]
pub async fn update_profile(core: State<'_, Core>, name: String, color: String) -> R<Profile> {
    Ok(core.update_profile(&name, &color)?)
}

#[tauri::command]
#[specta::specta]
pub async fn update_settings(core: State<'_, Core>, settings: Settings) -> R<Settings> {
    Ok(core.update_settings(settings)?)
}

#[tauri::command]
#[specta::specta]
pub async fn friend_link(core: State<'_, Core>) -> R<String> {
    Ok(core.friend_link()?)
}

#[tauri::command]
#[specta::specta]
pub async fn add_friend(core: State<'_, Core>, link: String) -> R<ChatSummary> {
    Ok(core.add_friend(&link)?)
}

#[tauri::command]
#[specta::specta]
pub async fn list_contacts(core: State<'_, Core>) -> R<Vec<Contact>> {
    Ok(core.contacts()?)
}

#[tauri::command]
#[specta::specta]
pub async fn list_chats(core: State<'_, Core>) -> R<Vec<ChatSummary>> {
    Ok(core.chats()?)
}

#[tauri::command]
#[specta::specta]
pub async fn list_messages(
    core: State<'_, Core>,
    chat_id: String,
    before: Option<i64>,
    limit: u32,
) -> R<Vec<Message>> {
    Ok(core.messages(&chat_id, before, limit)?)
}

#[tauri::command]
#[specta::specta]
pub async fn send_message(core: State<'_, Core>, chat_id: String, body: String) -> R<Message> {
    Ok(core.send_message(&chat_id, &body)?)
}

#[tauri::command]
#[specta::specta]
pub async fn mark_read(core: State<'_, Core>, chat_id: String) -> R<()> {
    Ok(core.mark_read(&chat_id)?)
}

#[tauri::command]
#[specta::specta]
pub async fn connection_check(core: State<'_, Core>) -> R<Vec<CheckItem>> {
    Ok(core.connection_check()?)
}

#[tauri::command]
#[specta::specta]
pub async fn export_backup(core: State<'_, Core>, path: String) -> R<()> {
    Ok(core.export_backup(&PathBuf::from(path))?)
}
