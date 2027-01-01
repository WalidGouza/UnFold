use serde::{Serialize, Serializer};
use serde_json::json;

#[derive(Debug, thiserror::Error)]
pub enum AppError {
    #[error("{0}")]
    Invalid(&'static str),
    #[error("UnFold can't open {0}. Reconnect the drive or check that the folder still exists.")]
    FolderMissing(String),
    #[error("Action {position}: {error}")]
    Action {
        position: usize,
        error: Box<AppError>,
    },
    #[error("{name}: {error}")]
    Item { name: String, error: Box<AppError> },
    #[error("This backup can't be restored. {0} Nothing was changed.")]
    Backup(String),
    #[error("This profile can't be imported. {0} Nothing was added.")]
    ProfileFile(String),
    #[error(
        "UnFold couldn't update its data. A copy from before the update is in {copy}. To go back, reinstall the previous version of UnFold, close it, and replace unfold.db with that copy. Details: {error}"
    )]
    Update { copy: String, error: String },
    #[error("UnFold can't find {0}. Choose another terminal in Settings.")]
    NoTerminal(&'static str),
    #[error("UnFold can't find {0}. Choose it again, or check that its drive is connected.")]
    TargetMissing(String),
    #[error("This folder already belongs to {name}.")]
    Duplicate { id: i64, name: String },
    #[error("{0} Your selected notes are shown instead.")]
    Recap(String),
    #[error("{0} What UnFold found is still shown.")]
    Answer(String),
    #[error("Stopped.")]
    Cancelled,
    #[error("{0}")]
    Git(String),
    #[error("This project no longer exists.")]
    NotFound,
    #[error("This project is archived. Restore it first.")]
    Archived,
    #[error("Windows couldn't open it. {0}")]
    Launch(#[from] std::io::Error),
    #[error(
        "UnFold couldn't get the new version. You can keep using this one and try again later. Details: {0}"
    )]
    NewVersion(#[from] tauri_plugin_updater::Error),
    #[error("UnFold couldn't read or save its local data. {0}")]
    Storage(#[from] sqlx::Error),
}

pub type Result<T> = std::result::Result<T, AppError>;

// Written by hand because io::Error and sqlx::Error can't be serialized. The UI gets
// a stable `kind` to branch on and a `message` to show.
impl Serialize for AppError {
    fn serialize<S: Serializer>(&self, serializer: S) -> std::result::Result<S::Ok, S::Error> {
        let message = self.to_string();
        match self {
            AppError::Duplicate { id, name } => {
                json!({ "kind": "duplicate", "message": message, "projectId": id, "projectName": name })
            }
            AppError::Invalid(_) | AppError::Git(_) | AppError::Action { .. } | AppError::Item { .. } | AppError::Backup(_) | AppError::ProfileFile(_) => json!({ "kind": "invalid", "message": message }),
            AppError::FolderMissing(_) => json!({ "kind": "folderMissing", "message": message }),
            AppError::TargetMissing(_) => json!({ "kind": "targetMissing", "message": message }),
            AppError::Recap(_) => json!({ "kind": "recap", "message": message }),
            AppError::Answer(_) => json!({ "kind": "answer", "message": message }),
            AppError::Cancelled => json!({ "kind": "cancelled", "message": message }),
            AppError::NotFound => json!({ "kind": "notFound", "message": message }),
            AppError::Archived => json!({ "kind": "archived", "message": message }),
            AppError::Launch(_) => json!({ "kind": "launch", "message": message }),
            AppError::NoTerminal(_) => json!({ "kind": "noTerminal", "message": message }),
            AppError::NewVersion(_) => json!({ "kind": "newVersion", "message": message }),
            AppError::Storage(_) | AppError::Update { .. } => json!({ "kind": "storage", "message": message }),
        }
        .serialize(serializer)
    }
}
