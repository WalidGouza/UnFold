//! Newer versions of UnFold, from its releases on GitHub. Nothing about the user is sent.
//!
//! The window can only call these two commands, not the updater itself, so it can't choose
//! another address or skip the signature.

use std::time::Duration;

use tauri::AppHandle;
use tauri_plugin_updater::{Update, UpdaterExt};

use crate::error::{AppError, Result};

async fn newer(app: &AppHandle) -> Result<Option<Update>> {
    let updater = app
        .updater_builder()
        .timeout(Duration::from_secs(15))
        .build()?;
    Ok(updater.check().await?)
}

/// The number of a newer version, if there is one.
#[tauri::command]
pub async fn check_update(app: AppHandle) -> Result<Option<String>> {
    Ok(newer(&app).await?.map(|update| update.version))
}

/// Downloads the newest version, checks its signature and starts its installer. That closes
/// UnFold and opens it again, so this only returns when something went wrong.
#[tauri::command]
pub async fn install_update(app: AppHandle) -> Result<()> {
    let Some(mut update) = newer(&app).await? else {
        return Err(AppError::Invalid("You already have the latest version."));
    };
    // The check's limit would also cut off a slow download.
    update.timeout = Some(Duration::from_secs(15 * 60));
    Ok(update.download_and_install(|_, _| {}, || {}).await?)
}
