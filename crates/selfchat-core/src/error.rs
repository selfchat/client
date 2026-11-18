use thiserror::Error;

/// Errors carry a plain-words message that the UI can show as is.
/// Technical detail stays in `Display` of the source, behind "Show details".
#[derive(Debug, Error)]
pub enum Error {
    #[error("Those recovery words don't look right. Check each word and try again.")]
    InvalidRecoveryWords,

    #[error("That link isn't a selfchat friend link.")]
    InvalidFriendLink,

    #[error("That's your own link. Send it to a friend instead.")]
    OwnFriendLink,

    #[error("Set up your account first.")]
    NoAccount,

    #[error("This device already has an account.")]
    AccountExists,

    #[error("Type a message first.")]
    EmptyMessage,

    #[error("That chat doesn't exist.")]
    UnknownChat,

    #[error("This backup file can't be opened with these recovery words.")]
    BackupLocked,

    #[error("This file isn't a selfchat backup.")]
    NotABackup,

    #[error("Couldn't reach this device's secure key storage: {0}")]
    KeyStorage(String),

    #[error("Couldn't read or write local data: {0}")]
    Database(#[from] rusqlite::Error),

    #[error("Couldn't read or write a file: {0}")]
    Io(#[from] std::io::Error),

    #[error("Something went wrong encrypting data.")]
    Crypto,

    #[error("Couldn't read stored data: {0}")]
    Serde(#[from] serde_json::Error),
}

pub type Result<T> = std::result::Result<T, Error>;
