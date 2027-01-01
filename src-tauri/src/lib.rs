mod answer;
mod changes;
mod error;
mod extract;
mod identify;
mod inventory;
mod launch;
mod library;
mod memory;
mod overview;
mod passages;
mod platform;
mod recap;
mod refresh;
mod repository;
mod retrieve;
mod search;
mod settings;
mod templates;
mod update;

use std::{
    env, fs,
    path::{Path, PathBuf},
    time::{Duration, Instant},
};

use answer::Answer;
use error::Result;
use extract::{Document, Level};
use identify::Manifest;
use inventory::Inventory;
use launch::{Command, Item, LastRun, LaunchItem, ProfileForm, Resource, Setup};
use library::{Category, CategoryEdit, Checkpoint, Library, Pin, Project, ProjectForm, Status};
use memory::{Approved, FactKind, Freshness, Memory};
use overview::Overview;
use recap::{GitHistory, Statement};
use refresh::Refreshed;
use retrieve::{Gathered, Scope};
use settings::{BackupSummary, Settings};
use std::collections::{BTreeSet, HashMap};
use tauri::{AppHandle, Manager, State, WebviewWindow, Wry, ipc::Channel};
use tauri_plugin_dialog::{DialogExt, FileDialogBuilder, MessageDialogKind};
use templates::{Choice, DraftItem, Template, TemplatePreview};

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
async fn search(
    library: State<'_, Library>,
    text: String,
    archived: bool,
) -> Result<Vec<search::Hit>> {
    library.search(&text, archived).await
}

#[tauri::command]
async fn list_projects(library: State<'_, Library>) -> Result<Vec<Project>> {
    library.projects().await
}

/// Reads only, and keeps nothing: the recap lives in the window until it closes.
#[tauri::command]
async fn catch_me_up(
    library: State<'_, Library>,
    project_id: i64,
    selection: recap::Selection,
    mode: Option<recap::Mode>,
    provider: settings::Provider,
) -> Result<Vec<Statement>> {
    library
        .briefing(project_id, selection, mode.unwrap_or_default(), provider)
        .await
}

#[tauri::command]
async fn repository_marker(library: State<'_, Library>, project_id: i64) -> Result<bool> {
    let root = library.active_root(project_id).await?;
    tauri::async_runtime::spawn_blocking(move || repository::marker(Path::new(&root)))
        .await
        .map_err(|_| error::AppError::Git("Could not check the project folder.".into()))
}

#[tauri::command]
async fn repository_report(
    library: State<'_, Library>,
    project_id: i64,
) -> Result<repository::Report> {
    let root = library.active_root(project_id).await?;
    tauri::async_runtime::spawn_blocking(move || repository::inspect(Path::new(&root)))
        .await
        .map_err(|_| error::AppError::Git("Git inspection interrupted.".into()))?
        .map_err(error::AppError::Git)
}

#[tauri::command]
fn has_groq_key(library: State<'_, Library>) -> Result<bool> {
    library.has_groq_key()
}

#[tauri::command]
fn save_groq_key(library: State<'_, Library>, key: String) -> Result<()> {
    library.save_groq_key(&key)
}

/// Names, sizes and dates in the project folder, once the user agreed. Kept only by the window.
#[tauri::command]
async fn list_folder(
    library: State<'_, Library>,
    project_id: i64,
    root: String,
    scope: String,
    progress: Channel<usize>,
) -> Result<Inventory> {
    let mut last = Instant::now();
    library
        .inventory(project_id, &root, scope, move |count| {
            if last.elapsed() > Duration::from_millis(100) {
                last = Instant::now();
                // A closed window has nobody left to tell.
                let _ = progress.send(count);
            }
        })
        .await
}

/// Reads the dependency names of the package files the user ticked.
#[tauri::command]
async fn read_manifests(
    library: State<'_, Library>,
    project_id: i64,
    root: String,
    paths: Vec<String>,
) -> Result<Vec<Manifest>> {
    library.read_manifests(project_id, &root, paths).await
}

/// Reads excerpts of the files the user ticked, for review. Kept only by the window.
#[tauri::command]
async fn preview_sources(
    library: State<'_, Library>,
    project_id: i64,
    root: String,
    paths: Vec<String>,
    level: Level,
) -> Result<Vec<Document>> {
    library
        .preview_sources(project_id, &root, paths, level)
        .await
}

#[tauri::command]
async fn project_memory(library: State<'_, Library>, project_id: i64) -> Result<Memory> {
    library.project_memory(project_id).await
}

/// Reads the approved excerpts again, and says what they tell about the project. No model.
#[tauri::command]
async fn project_overview(
    library: State<'_, Library>,
    project_id: i64,
    root: String,
) -> Result<Option<Overview>> {
    library.project_overview(project_id, &root).await
}

/// Collects what can answer a question, on this computer and without a model.
#[tauri::command]
async fn find_evidence(
    library: State<'_, Library>,
    project_id: i64,
    root: String,
    text: String,
    scope: Scope,
) -> Result<Gathered> {
    library.find_evidence(project_id, &root, &text, scope).await
}

/// `stamp` is of the evidence on screen: anything else is refused, not sent.
#[tauri::command]
#[allow(clippy::too_many_arguments)] // The window sends each of them.
async fn answer_question(
    library: State<'_, Library>,
    project_id: i64,
    root: String,
    text: String,
    scope: Scope,
    stamp: String,
    provider: settings::Provider,
    draft: Channel<Vec<String>>,
) -> Result<Answer> {
    // A closed window has nobody left to tell.
    let on_draft = move |sentences| drop(draft.send(sentences));
    library
        .answer(project_id, &root, &text, scope, &stamp, provider, on_draft)
        .await
}

#[tauri::command]
async fn check_sources(
    library: State<'_, Library>,
    project_id: i64,
) -> Result<Vec<(String, Freshness)>> {
    library.check_sources(project_id).await
}

/// Keeps facts and references from the excerpts the user reviewed, and never the excerpts.
#[tauri::command]
async fn remember_analysis(
    library: State<'_, Library>,
    project_id: i64,
    root: String,
    level: Level,
    files: Vec<Approved>,
) -> Result<()> {
    library
        .remember_analysis(project_id, &root, level, files)
        .await
}

/// Reads the remembered files that changed, or all of them with `verify`. New files are only named.
#[tauri::command]
async fn refresh_analysis(
    library: State<'_, Library>,
    project_id: i64,
    root: String,
    verify: bool,
) -> Result<Refreshed> {
    library.refresh_analysis(project_id, &root, verify).await
}

#[tauri::command]
async fn forget_analysis(library: State<'_, Library>, project_id: i64) -> Result<()> {
    library.forget_analysis(project_id).await
}

#[tauri::command]
async fn add_fact(
    library: State<'_, Library>,
    project_id: i64,
    kind: FactKind,
    about: String,
    text: String,
) -> Result<()> {
    library.add_fact(project_id, kind, &about, &text).await
}

#[tauri::command]
async fn edit_fact(
    library: State<'_, Library>,
    project_id: i64,
    fact_id: i64,
    text: String,
) -> Result<()> {
    library.edit_fact(project_id, fact_id, &text).await
}

#[tauri::command]
async fn remove_fact(library: State<'_, Library>, project_id: i64, fact_id: i64) -> Result<()> {
    library.remove_fact(project_id, fact_id).await
}

#[tauri::command]
async fn set_project_types(
    library: State<'_, Library>,
    project_id: i64,
    types: BTreeSet<identify::Type>,
) -> Result<()> {
    library.set_project_types(project_id, types).await
}

#[tauri::command]
fn stop_listing(library: State<'_, Library>) {
    library.stop_inventory();
}

/// Reads the branch and latest commit subjects with `git`, only when the user asks.
#[tauri::command]
async fn git_history(library: State<'_, Library>, project_id: i64) -> Result<GitHistory> {
    library.git_history(project_id).await
}

/// Reads only, when the user asks for a checkpoint suggestion.
#[tauri::command]
async fn checkpoint_evidence(
    library: State<'_, Library>,
    project_id: i64,
) -> Result<changes::Evidence> {
    library.checkpoint_evidence(project_id).await
}

#[tauri::command]
fn stop_recap(library: State<'_, Library>) {
    library.stop_recap();
}

#[tauri::command]
async fn list_templates(library: State<'_, Library>) -> Result<Vec<Template>> {
    library.templates().await
}

#[tauri::command]
async fn template_draft(library: State<'_, Library>, project_id: i64) -> Result<Vec<DraftItem>> {
    library.template_draft(project_id).await
}

#[tauri::command]
async fn save_template(
    library: State<'_, Library>,
    project_id: i64,
    name: String,
    choices: HashMap<String, Choice>,
) -> Result<()> {
    library.save_template(project_id, &name, choices).await
}

#[tauri::command]
async fn delete_template(library: State<'_, Library>, template_id: i64) -> Result<()> {
    library.delete_template(template_id).await
}

#[tauri::command]
async fn preview_template(
    library: State<'_, Library>,
    template_id: i64,
    folder: String,
) -> Result<TemplatePreview> {
    library.preview_template(template_id, &folder).await
}

#[tauri::command]
async fn create_from_template(
    library: State<'_, Library>,
    template_id: i64,
    project: ProjectForm,
    next_step: String,
    fixes: HashMap<String, Option<String>>,
) -> Result<i64> {
    library
        .create_from_template(template_id, project, &next_step, fixes)
        .await
}

#[tauri::command]
async fn create_project(
    library: State<'_, Library>,
    project: ProjectForm,
    next_step: String,
) -> Result<i64> {
    library.create_project(project, &next_step).await
}

#[tauri::command]
async fn update_project(
    library: State<'_, Library>,
    project_id: i64,
    project: ProjectForm,
) -> Result<()> {
    library.update_project(project_id, project).await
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
    decision: String,
    pin: Pin,
) -> Result<Option<String>> {
    library
        .save_checkpoint(project_id, &progress, &next_step, status, &decision, pin)
        .await
}

#[tauri::command]
async fn set_tracking(library: State<'_, Library>, project_id: i64, on: bool) -> Result<()> {
    library.set_tracking(project_id, on).await
}

#[tauri::command]
async fn set_analysis(library: State<'_, Library>, project_id: i64, on: bool) -> Result<()> {
    library.set_analysis(project_id, on).await
}

#[tauri::command]
async fn revoke_source(library: State<'_, Library>, project_id: i64, path: String) -> Result<()> {
    library.revoke_source(project_id, &path).await
}

#[tauri::command]
async fn set_files_online(library: State<'_, Library>, project_id: i64, on: bool) -> Result<()> {
    library.set_files_online(project_id, on).await
}

#[tauri::command]
async fn set_git_snapshots(library: State<'_, Library>, project_id: i64, on: bool) -> Result<()> {
    library.set_git_snapshots(project_id, on).await
}

/// Reads only, when the user opens or refreshes the comparison.
#[tauri::command]
async fn since_checkpoint(
    library: State<'_, Library>,
    project_id: i64,
    checkpoint_id: i64,
) -> Result<repository::Since> {
    library.since_checkpoint(project_id, checkpoint_id).await
}

#[tauri::command]
async fn set_resource_tracked(
    library: State<'_, Library>,
    project_id: i64,
    resource_id: i64,
    tracked: bool,
) -> Result<()> {
    library
        .set_resource_tracked(project_id, resource_id, tracked)
        .await
}

#[tauri::command]
async fn check_changes(
    library: State<'_, Library>,
    project_id: i64,
) -> Result<Vec<changes::FileChange>> {
    library.check_changes(project_id).await
}

#[tauri::command]
async fn set_pins(library: State<'_, Library>, project_ids: Vec<i64>) -> Result<()> {
    library.set_pins(&project_ids).await
}

#[tauri::command]
async fn set_decision_pinned(
    library: State<'_, Library>,
    checkpoint_id: i64,
    pinned: bool,
) -> Result<()> {
    library.set_decision_pinned(checkpoint_id, pinned).await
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
async fn resume_project(
    library: State<'_, Library>,
    project_id: i64,
    profile_id: Option<i64>,
    action_ids: Option<Vec<i64>>,
    run_available: bool,
) -> Result<Vec<LaunchItem>> {
    library
        .resume(project_id, profile_id, action_ids, run_available)
        .await
}

#[tauri::command]
async fn check_setup(
    library: State<'_, Library>,
    project_id: i64,
    profile_id: i64,
    action_ids: Vec<i64>,
) -> Result<Vec<LaunchItem>> {
    library
        .check_setup(project_id, profile_id, action_ids)
        .await
}

#[tauri::command]
async fn last_run(library: State<'_, Library>, project_id: i64) -> Result<Option<LastRun>> {
    library.last_run(project_id).await
}

#[tauri::command]
async fn run_actions(
    library: State<'_, Library>,
    project_id: i64,
    action_ids: Vec<i64>,
) -> Result<Vec<LaunchItem>> {
    library.run_actions(project_id, action_ids).await
}

#[tauri::command]
async fn approve_command(
    library: State<'_, Library>,
    project_id: i64,
    action_id: i64,
    seen: Command,
) -> Result<()> {
    library.approve_command(project_id, action_id, seen).await
}

#[tauri::command]
async fn get_setup(library: State<'_, Library>, project_id: i64) -> Result<Setup> {
    library.setup(project_id).await
}

#[tauri::command]
async fn save_resource(
    library: State<'_, Library>,
    project_id: i64,
    resource_id: Option<i64>,
    item: Item,
) -> Result<()> {
    library.save_resource(project_id, resource_id, item).await
}

#[tauri::command]
async fn remove_resource(
    library: State<'_, Library>,
    project_id: i64,
    resource_id: i64,
    replacement: Option<i64>,
    remove_actions: bool,
) -> Result<()> {
    library
        .remove_resource(project_id, resource_id, replacement, remove_actions)
        .await
}

#[tauri::command]
async fn open_resource(
    library: State<'_, Library>,
    project_id: i64,
    resource_id: i64,
) -> Result<()> {
    library.open_resource(project_id, resource_id).await
}

#[tauri::command]
async fn save_profile(
    library: State<'_, Library>,
    project_id: i64,
    profile_id: Option<i64>,
    profile: ProfileForm,
) -> Result<()> {
    library.save_profile(project_id, profile_id, profile).await
}

#[tauri::command]
async fn delete_profile(
    library: State<'_, Library>,
    project_id: i64,
    profile_id: i64,
) -> Result<()> {
    library.delete_profile(project_id, profile_id).await
}

#[tauri::command]
async fn preview_relink(
    library: State<'_, Library>,
    project_id: i64,
    folder: String,
) -> Result<Vec<Resource>> {
    library.preview_relink(project_id, &folder).await
}

/// Shows the native folder chooser. `None` means the user cancelled.
#[tauri::command]
async fn get_settings(library: State<'_, Library>) -> Result<Settings> {
    library.settings().await
}

#[tauri::command]
async fn save_settings(library: State<'_, Library>, settings: Settings) -> Result<()> {
    library.save_settings(settings).await
}

#[tauri::command]
async fn preview_backup(library: State<'_, Library>, file: String) -> Result<BackupSummary> {
    library.restore_backup(Path::new(&file), false).await
}

#[tauri::command]
async fn restore_backup(library: State<'_, Library>, file: String) -> Result<BackupSummary> {
    library.restore_backup(Path::new(&file), true).await
}

/// Asks where to save, then writes the backup there. Gives back the file, or nothing if cancelled.
#[tauri::command]
async fn export_backup(
    library: State<'_, Library>,
    window: WebviewWindow,
) -> Result<Option<String>> {
    let name = format!("UnFold backup {}.json", library.today().await?);
    let Some(file) = chooser(&window, None)
        .add_filter("UnFold backup", &["json"])
        .set_file_name(name)
        .blocking_save_file()
    else {
        return Ok(None);
    };
    let file = file.to_string();
    library.export_backup(Path::new(&file)).await?;
    Ok(Some(file))
}

/// Windows refuses these characters in file names.
fn file_name(name: &str) -> String {
    name.chars()
        .map(|c| if r#"<>:"/\|?*"#.contains(c) { '-' } else { c })
        .collect()
}

/// Asks where to save the text the user reviewed, and writes exactly that. Reads and changes
/// nothing of the project, so it doesn't count as activity.
#[tauri::command]
async fn export_handoff(
    window: WebviewWindow,
    name: String,
    text: String,
) -> Result<Option<String>> {
    let Some(file) = chooser(&window, None)
        .add_filter("Markdown", &["md"])
        .set_file_name(format!("{} handoff.md", file_name(&name)))
        .blocking_save_file()
    else {
        return Ok(None);
    };
    let file = file.to_string();
    std::fs::write(&file, text)?;
    Ok(Some(file))
}

/// Asks where to save the profile. Gives back the file, or nothing if the user cancelled.
#[tauri::command]
async fn export_profile(
    library: State<'_, Library>,
    window: WebviewWindow,
    project_id: i64,
    profile_id: i64,
    name: String,
) -> Result<Option<String>> {
    let name = file_name(&name);
    let Some(file) = chooser(&window, None)
        .add_filter("UnFold launch profile", &["json"])
        .set_file_name(format!("{name} launch profile.json"))
        .blocking_save_file()
    else {
        return Ok(None);
    };
    let file = file.to_string();
    library
        .export_profile(project_id, profile_id, Path::new(&file))
        .await?;
    Ok(Some(file))
}

/// Asks for a shared profile and adds it. Gives back its name, or nothing if the user cancelled.
#[tauri::command]
async fn import_profile(
    library: State<'_, Library>,
    window: WebviewWindow,
    project_id: i64,
) -> Result<Option<String>> {
    let Some(file) = chooser(&window, None)
        .add_filter("UnFold launch profile", &["json"])
        .blocking_pick_file()
    else {
        return Ok(None);
    };
    let file = file.to_string();
    Ok(Some(
        library.import_profile(project_id, Path::new(&file)).await?,
    ))
}

#[tauri::command]
async fn pick_backup(window: WebviewWindow) -> Option<String> {
    let file = chooser(&window, None)
        .add_filter("UnFold backup", &["json"])
        .blocking_pick_file()?;
    Some(file.to_string())
}

#[tauri::command]
async fn pick_folder(window: WebviewWindow, start: Option<String>) -> Option<String> {
    let folder = chooser(&window, start).blocking_pick_folder()?;
    Some(folder.to_string())
}

#[tauri::command]
async fn pick_file(window: WebviewWindow, start: Option<String>) -> Option<String> {
    let file = chooser(&window, start).blocking_pick_file()?;
    Some(file.to_string())
}

/// Starts in the Start menu. Windows gives back the program behind a chosen shortcut.
#[tauri::command]
async fn pick_program(window: WebviewWindow) -> Option<String> {
    let start_menu = env::var("ProgramData")
        .ok()
        .map(|data| data + r"\Microsoft\Windows\Start Menu\Programs");
    let program = chooser(&window, start_menu)
        .add_filter("Programs", &["exe", "lnk"])
        .blocking_pick_file()?;
    Some(program.to_string())
}

fn chooser(window: &WebviewWindow, start: Option<String>) -> FileDialogBuilder<Wry> {
    let dialog = window.dialog().file().set_parent(window);
    match start {
        Some(folder) => dialog.set_directory(folder),
        None => dialog,
    }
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
        .plugin(tauri_plugin_updater::Builder::new().build())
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
            catch_me_up,
            git_history,
            checkpoint_evidence,
            list_folder,
            stop_listing,
            read_manifests,
            preview_sources,
            set_project_types,
            project_memory,
            check_sources,
            project_overview,
            find_evidence,
            answer_question,
            remember_analysis,
            refresh_analysis,
            forget_analysis,
            add_fact,
            edit_fact,
            remove_fact,
            has_groq_key,
            save_groq_key,
            repository_marker,
            repository_report,
            stop_recap,
            list_templates,
            template_draft,
            save_template,
            delete_template,
            preview_template,
            create_from_template,
            update_project,
            set_favorite,
            set_pins,
            set_tracking,
            set_git_snapshots,
            set_files_online,
            set_analysis,
            revoke_source,
            since_checkpoint,
            set_resource_tracked,
            check_changes,
            set_decision_pinned,
            set_archived,
            remove_project,
            list_checkpoints,
            save_checkpoint,
            open_folder,
            open_terminal,
            resume_project,
            check_setup,
            last_run,
            run_actions,
            approve_command,
            get_setup,
            save_resource,
            remove_resource,
            open_resource,
            save_profile,
            delete_profile,
            preview_relink,
            pick_folder,
            pick_file,
            pick_program,
            get_settings,
            save_settings,
            export_backup,
            pick_backup,
            preview_backup,
            search,
            export_profile,
            export_handoff,
            import_profile,
            restore_backup,
            update::check_update,
            update::install_update
        ])
        .run(tauri::generate_context!())
        .expect("UnFold failed to start");
}
