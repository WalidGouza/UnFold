mod error;
mod library;
mod platform;

use std::{fs, path::PathBuf};

use error::Result;
use library::{Category, CategoryEdit, Checkpoint, Library, NewProject, Project, Status};
use tauri::{AppHandle, Manager, State, WebviewWindow};
use tauri_plugin_dialog::{DialogExt, MessageDialogKind};

// Commands are the whole bridge: the UI sends IDs and text, never a path to execute.

#[tauri::command]
async fn list_categories(library: State<'_, Library>) -> Result<Vec<Category>> {
    library.categories().await
}

#[tauri::command]
async fn save_categories(library: State<'_, Library>, categories: Vec<CategoryEdit>) -> Result<()> {
    library.save_categories(categories).await
}

#[tauri::command]
async fn list_projects(library: State<'_, Library>) -> Result<Vec<Project>> {
    library.projects().await
}

#[tauri::command]
async fn create_project(library: State<'_, Library>, project: NewProject) -> Result<i64> {
    library.create_project(project).await
}

#[tauri::command]
async fn update_project(
    library: State<'_, Library>,
    project_id: i64,
    name: String,
    category_id: Option<i64>,
    status: Status,
    cover: i64,
) -> Result<()> {
    library
        .update_project(project_id, &name, category_id, status, cover)
        .await
}

#[tauri::command]
async fn set_favorite(library: State<'_, Library>, project_id: i64, favorite: bool) -> Result<()> {
    library.set_favorite(project_id, favorite).await
}

#[tauri::command]
async fn set_archived(library: State<'_, Library>, project_id: i64, archived: bool) -> Result<()> {
    library.set_archived(project_id, archived).await
}

#[tauri::command]
async fn remove_project(library: State<'_, Library>, project_id: i64) -> Result<()> {
    library.remove_project(project_id).await
}

#[tauri::command]
async fn list_checkpoints(library: State<'_, Library>, project_id: i64) -> Result<Vec<Checkpoint>> {
    library.checkpoints(project_id).await
}

#[tauri::command]
async fn save_checkpoint(
    library: State<'_, Library>,
    project_id: i64,
    progress: String,
    next_step: String,
    status: Status,
) -> Result<()> {
    library
        .save_checkpoint(project_id, &progress, &next_step, status)
        .await
}

#[tauri::command]
async fn open_folder(library: State<'_, Library>, project_id: i64) -> Result<()> {
    library.open_folder(project_id).await
}

#[tauri::command]
async fn open_terminal(library: State<'_, Library>, project_id: i64) -> Result<()> {
    library.open_terminal(project_id).await
}

#[tauri::command]
async fn resume_project(library: State<'_, Library>, project_id: i64) -> Result<()> {
    library.resume(project_id).await
}

/// Shows the native folder chooser. `None` means the user cancelled.
#[tauri::command]
async fn pick_folder(window: WebviewWindow) -> Option<String> {
    let folder = window
        .dialog()
        .file()
        .set_parent(&window)
        .blocking_pick_folder()?;
    Some(folder.to_string())
}

fn open_library(app: &AppHandle) -> std::result::Result<(), Box<dyn std::error::Error>> {
    let data_dir: PathBuf = app.path().app_local_data_dir()?;
    fs::create_dir_all(&data_dir)?;
    let library = tauri::async_runtime::block_on(Library::open(
        &data_dir.join("unfold.db"),
        Box::new(platform::Windows),
    ))?;
    app.manage(library);
    Ok(())
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let handle = app.handle().clone();
            match open_library(&handle) {
                // The window starts hidden so it never appears before its data is ready.
                Ok(()) => app
                    .get_webview_window("main")
                    .expect("main window")
                    .show()?,
                Err(error) => app
                    .dialog()
                    .message(format!(
                        "UnFold couldn't open its local data. Nothing was deleted.\n\n{error}"
                    ))
                    .title("UnFold")
                    .kind(MessageDialogKind::Error)
                    .show(move |_| handle.exit(1)),
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            list_categories,
            save_categories,
            list_projects,
            create_project,
            update_project,
            set_favorite,
            set_archived,
            remove_project,
            list_checkpoints,
            save_checkpoint,
            open_folder,
            open_terminal,
            resume_project,
            pick_folder
        ])
        .run(tauri::generate_context!())
        .expect("UnFold failed to start");
}
