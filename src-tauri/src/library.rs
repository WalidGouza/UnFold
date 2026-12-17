//! Projects and checkpoints: validation, storage and the Resume fallback.

use std::{
    collections::HashSet,
    fs,
    path::{self, Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};

use serde::{Deserialize, Serialize};
use sqlx::{
    FromRow, SqliteConnection, SqlitePool,
    sqlite::{SqliteConnectOptions, SqlitePoolOptions, SqliteQueryResult},
};

use crate::{
    error::{AppError, Result},
    platform::Platform,
};

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, sqlx::Type)]
#[serde(rename_all = "lowercase")]
#[sqlx(rename_all = "lowercase")]
pub enum Status {
    Active,
    Paused,
    Blocked,
    Completed,
}

#[derive(Debug, Serialize, FromRow)]
pub struct Category {
    id: i64,
    name: String,
    color: String,
}

/// One row of the category editor. A new category has no ID yet.
#[derive(Debug, Deserialize)]
pub struct CategoryEdit {
    pub id: Option<i64>,
    pub name: String,
}

const CATEGORY_COLORS: [&str; 6] = [
    "#BB86FF", "#57ED90", "#54ADFF", "#F4BF47", "#F58FB0", "#4FD1D9",
];

/// A project with its newest checkpoint. Both text fields are `None` before the first checkpoint.
#[derive(Debug, Serialize, FromRow)]
#[serde(rename_all = "camelCase")]
pub struct Project {
    pub id: i64,
    pub name: String,
    pub root_path: String,
    pub category_id: Option<i64>,
    pub category_name: Option<String>,
    pub category_color: Option<String>,
    pub status: Status,
    pub cover: i64,
    pub favorite: bool,
    pub archived: bool,
    pub last_activity_at: i64,
    pub progress: Option<String>,
    pub next_step: Option<String>,
}

#[derive(Debug, Serialize, FromRow)]
#[serde(rename_all = "camelCase")]
pub struct Checkpoint {
    pub id: i64,
    pub progress: String,
    pub next_step: String,
    pub created_at: i64,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NewProject {
    pub name: String,
    pub root_path: String,
    pub category_id: Option<i64>,
    pub status: Status,
    pub cover: i64,
    pub next_step: String,
    /// Set once the user has seen the duplicate warning and chosen to continue.
    pub allow_duplicate: bool,
}

pub struct Library {
    db: SqlitePool,
    platform: Box<dyn Platform>,
}

impl Library {
    pub async fn open(db_file: &Path, platform: Box<dyn Platform>) -> Result<Self> {
        let options = SqliteConnectOptions::new()
            .filename(db_file)
            .create_if_missing(true);
        // One connection is enough for one user, and writes can't collide.
        let db = SqlitePoolOptions::new()
            .max_connections(1)
            .connect_with(options)
            .await?;
        sqlx::migrate!().run(&db).await.map_err(sqlx::Error::from)?;
        Ok(Self { db, platform })
    }

    pub async fn categories(&self) -> Result<Vec<Category>> {
        Ok(
            sqlx::query_as("SELECT id, name, color FROM categories ORDER BY name")
                .fetch_all(&self.db)
                .await?,
        )
    }

    /// Replaces the whole list at once, so a failure can't leave half of the edits behind.
    /// Projects in a removed category become uncategorized.
    pub async fn save_categories(&self, edits: Vec<CategoryEdit>) -> Result<()> {
        let mut seen = HashSet::new();
        for edit in &edits {
            let name = edit.name.trim();
            if name.is_empty() {
                return Err(AppError::Invalid("Enter a name for each category."));
            }
            if !seen.insert(name.to_lowercase()) {
                return Err(AppError::Invalid("Two categories have the same name."));
            }
        }

        let mut tx = self.db.begin().await?;
        let existing: Vec<Category> = sqlx::query_as("SELECT id, name, color FROM categories")
            .fetch_all(&mut *tx)
            .await?;
        let mut used = Vec::new();
        for category in existing {
            if edits.iter().any(|edit| edit.id == Some(category.id)) {
                used.push(category.color);
                // A placeholder frees the old name, so two categories can swap names.
                sqlx::query("UPDATE categories SET name = char(1) || id WHERE id = ?")
            } else {
                sqlx::query("DELETE FROM categories WHERE id = ?")
            }
            .bind(category.id)
            .execute(&mut *tx)
            .await?;
        }
        for edit in &edits {
            let name = edit.name.trim();
            if let Some(id) = edit.id {
                sqlx::query("UPDATE categories SET name = ? WHERE id = ?")
                    .bind(name)
                    .bind(id)
                    .execute(&mut *tx)
                    .await?;
            } else {
                let color = CATEGORY_COLORS
                    .into_iter()
                    .find(|color| !used.iter().any(|used| used == color))
                    .unwrap_or(CATEGORY_COLORS[used.len() % CATEGORY_COLORS.len()]);
                used.push(color.to_owned());
                sqlx::query("INSERT INTO categories (name, color) VALUES (?, ?)")
                    .bind(name)
                    .bind(color)
                    .execute(&mut *tx)
                    .await?;
            }
        }
        tx.commit().await?;
        Ok(())
    }

    pub async fn projects(&self) -> Result<Vec<Project>> {
        Ok(sqlx::query_as(
            "SELECT p.id, p.name, p.root_path, p.status, p.cover, p.favorite, p.archived,
                    p.last_activity_at, p.category_id, c.name AS category_name, c.color AS category_color,
                    k.progress, k.next_step
             FROM projects p
             LEFT JOIN categories c ON c.id = p.category_id
             LEFT JOIN checkpoints k
                    ON k.id = (SELECT max(id) FROM checkpoints WHERE project_id = p.id)
             ORDER BY p.last_activity_at DESC, p.id DESC",
        )
        .fetch_all(&self.db)
        .await?)
    }

    pub async fn create_project(&self, new: NewProject) -> Result<i64> {
        let name = project_name(&new.name)?;
        let next_step = one_line(&new.next_step)?;
        let root = normalize_root(&new.root_path)?;
        if !new.allow_duplicate {
            self.reject_duplicate(&root).await?;
        }
        let root = root.to_str().ok_or(AppError::Invalid(
            "This folder path contains characters UnFold can't store.",
        ))?;

        let now = now_ms();
        // If any `?` below returns early, `tx` is dropped and SQLite rolls everything back.
        let mut tx = self.db.begin().await?;
        let id = sqlx::query(
            "INSERT INTO projects (name, root_path, category_id, status, cover, created_at, last_activity_at)
             VALUES (?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(name)
        .bind(root)
        .bind(new.category_id)
        .bind(new.status)
        .bind(new.cover)
        .bind(now)
        .bind(now)
        .execute(&mut *tx)
        .await?
        .last_insert_rowid();
        if !next_step.is_empty() {
            insert_checkpoint(&mut tx, id, "", next_step, now).await?;
        }
        tx.commit().await?;
        Ok(id)
    }

    // None of the changes below count as activity, so they leave last_activity_at alone.

    pub async fn update_project(
        &self,
        project_id: i64,
        name: &str,
        category_id: Option<i64>,
        status: Status,
        cover: i64,
    ) -> Result<()> {
        let result = sqlx::query(
            "UPDATE projects SET name = ?, category_id = ?, status = ?, cover = ? WHERE id = ?",
        )
        .bind(project_name(name)?)
        .bind(category_id)
        .bind(status)
        .bind(cover)
        .bind(project_id)
        .execute(&self.db)
        .await?;
        found(result)
    }

    pub async fn set_favorite(&self, project_id: i64, favorite: bool) -> Result<()> {
        let result = sqlx::query("UPDATE projects SET favorite = ? WHERE id = ?")
            .bind(favorite)
            .bind(project_id)
            .execute(&self.db)
            .await?;
        found(result)
    }

    pub async fn set_archived(&self, project_id: i64, archived: bool) -> Result<()> {
        let result = sqlx::query("UPDATE projects SET archived = ? WHERE id = ?")
            .bind(archived)
            .bind(project_id)
            .execute(&self.db)
            .await?;
        found(result)
    }

    /// Deletes UnFold's records only (checkpoints follow by cascade). Never touches the folder.
    pub async fn remove_project(&self, project_id: i64) -> Result<()> {
        let result = sqlx::query("DELETE FROM projects WHERE id = ?")
            .bind(project_id)
            .execute(&self.db)
            .await?;
        found(result)
    }

    pub async fn checkpoints(&self, project_id: i64) -> Result<Vec<Checkpoint>> {
        Ok(sqlx::query_as(
            "SELECT id, progress, next_step, created_at FROM checkpoints
             WHERE project_id = ? ORDER BY id DESC",
        )
        .bind(project_id)
        .fetch_all(&self.db)
        .await?)
    }

    pub async fn save_checkpoint(
        &self,
        project_id: i64,
        progress: &str,
        next_step: &str,
        status: Status,
    ) -> Result<()> {
        let progress = progress.trim();
        let next_step = one_line(next_step)?;
        if progress.is_empty() && next_step.is_empty() {
            return Err(AppError::Invalid(
                "Write where you left off or a next step.",
            ));
        }
        let now = now_ms();
        let mut tx = self.db.begin().await?;
        let result =
            sqlx::query("UPDATE projects SET status = ?, last_activity_at = ? WHERE id = ?")
                .bind(status)
                .bind(now)
                .bind(project_id)
                .execute(&mut *tx)
                .await?;
        found(result)?;
        insert_checkpoint(&mut tx, project_id, progress, next_step, now).await?;
        tx.commit().await?;
        Ok(())
    }

    pub async fn open_folder(&self, project_id: i64) -> Result<()> {
        let root = self.accessible_root(project_id).await?;
        Ok(self.platform.open_folder(&root)?)
    }

    pub async fn open_terminal(&self, project_id: i64) -> Result<()> {
        let root = self.accessible_root(project_id).await?;
        Ok(self.platform.open_terminal(&root)?)
    }

    /// Without launch profiles, Resume opens the project folder and counts as activity.
    pub async fn resume(&self, project_id: i64) -> Result<()> {
        let archived: Option<bool> =
            sqlx::query_scalar("SELECT archived FROM projects WHERE id = ?")
                .bind(project_id)
                .fetch_optional(&self.db)
                .await?;
        if archived == Some(true) {
            return Err(AppError::Archived);
        }
        self.open_folder(project_id).await?;
        sqlx::query("UPDATE projects SET last_activity_at = ? WHERE id = ?")
            .bind(now_ms())
            .bind(project_id)
            .execute(&self.db)
            .await?;
        Ok(())
    }

    async fn accessible_root(&self, project_id: i64) -> Result<PathBuf> {
        let root: String = sqlx::query_scalar("SELECT root_path FROM projects WHERE id = ?")
            .bind(project_id)
            .fetch_optional(&self.db)
            .await?
            .ok_or(AppError::NotFound)?;
        check_folder(Path::new(&root))?;
        Ok(root.into())
    }

    /// Compares canonical paths, so case, links and `..` don't hide a duplicate.
    async fn reject_duplicate(&self, root: &Path) -> Result<()> {
        let wanted = fs::canonicalize(root)
            .map_err(|_| AppError::FolderMissing(root.display().to_string()))?;
        let existing: Vec<(i64, String, String)> =
            sqlx::query_as("SELECT id, name, root_path FROM projects")
                .fetch_all(&self.db)
                .await?;
        for (id, name, path) in existing {
            if fs::canonicalize(path).is_ok_and(|path| path == wanted) {
                return Err(AppError::Duplicate { id, name });
            }
        }
        Ok(())
    }
}

async fn insert_checkpoint(
    db: &mut SqliteConnection,
    project_id: i64,
    progress: &str,
    next_step: &str,
    now: i64,
) -> Result<()> {
    sqlx::query(
        "INSERT INTO checkpoints (project_id, progress, next_step, created_at) VALUES (?, ?, ?, ?)",
    )
    .bind(project_id)
    .bind(progress)
    .bind(next_step)
    .bind(now)
    .execute(db)
    .await?;
    Ok(())
}

/// An UPDATE or DELETE that matched no row means the project is gone.
fn found(result: SqliteQueryResult) -> Result<()> {
    if result.rows_affected() == 0 {
        return Err(AppError::NotFound);
    }
    Ok(())
}

fn project_name(name: &str) -> Result<&str> {
    let name = name.trim();
    if name.is_empty() {
        return Err(AppError::Invalid("Enter a project name."));
    }
    Ok(name)
}

fn one_line(text: &str) -> Result<&str> {
    let text = text.trim();
    if text.contains(['\n', '\r']) {
        return Err(AppError::Invalid("Keep the next step to one line."));
    }
    Ok(text)
}

/// Accepts an existing absolute folder and tidies separators, `..` and trailing slashes.
fn normalize_root(input: &str) -> Result<PathBuf> {
    let input = Path::new(input.trim());
    if !input.is_absolute() {
        return Err(AppError::Invalid(
            "Choose a folder, or enter its full path.",
        ));
    }
    let root: PathBuf = path::absolute(input)?.components().collect();
    check_folder(&root)?;
    Ok(root)
}

fn check_folder(folder: &Path) -> Result<()> {
    // Listing the folder proves more than "it exists": we also have permission to read it.
    fs::read_dir(folder)
        .map(drop)
        .map_err(|_| AppError::FolderMissing(folder.display().to_string()))
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .expect("the system clock is set before 1970")
        .as_millis() as i64
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        io,
        sync::{Arc, Mutex},
    };
    use tempfile::TempDir;

    /// Records each request instead of opening anything.
    #[derive(Clone, Default)]
    struct FakePlatform(Arc<Mutex<Vec<(&'static str, PathBuf)>>>);

    impl FakePlatform {
        fn calls(&self) -> Vec<(&'static str, PathBuf)> {
            self.0.lock().unwrap().clone()
        }
    }

    impl Platform for FakePlatform {
        fn open_folder(&self, folder: &Path) -> io::Result<()> {
            self.0.lock().unwrap().push(("folder", folder.into()));
            Ok(())
        }
        fn open_terminal(&self, folder: &Path) -> io::Result<()> {
            self.0.lock().unwrap().push(("terminal", folder.into()));
            Ok(())
        }
    }

    async fn open(dir: &TempDir, platform: &FakePlatform) -> Library {
        Library::open(&dir.path().join("test.db"), Box::new(platform.clone()))
            .await
            .unwrap()
    }

    fn folder(dir: &TempDir, name: &str) -> PathBuf {
        let folder = dir.path().join(name);
        fs::create_dir(&folder).unwrap();
        folder
    }

    fn new_project(root: &Path) -> NewProject {
        NewProject {
            name: "Storefront".into(),
            root_path: root.to_str().unwrap().into(),
            category_id: None,
            status: Status::Active,
            cover: 4,
            next_step: String::new(),
            allow_duplicate: false,
        }
    }

    #[tokio::test]
    async fn a01_project_and_note_survive_reopening() {
        let dir = TempDir::new().unwrap();
        let platform = FakePlatform::default();
        let root = folder(&dir, "Été à Paris");

        let library = open(&dir, &platform).await;
        let id = library.create_project(new_project(&root)).await.unwrap();
        library
            .save_checkpoint(
                id,
                "Ça marche.\nReste à tester.",
                "Ajouter un test",
                Status::Paused,
            )
            .await
            .unwrap();
        library.db.close().await;

        let library = open(&dir, &platform).await;
        let project = library.projects().await.unwrap().remove(0);
        assert_eq!(project.name, "Storefront");
        assert_eq!(Path::new(&project.root_path), root);
        assert_eq!(project.progress.unwrap(), "Ça marche.\nReste à tester.");
        assert_eq!(project.next_step.unwrap(), "Ajouter un test");
        assert_eq!(project.status, Status::Paused);
        assert_eq!(project.cover, 4);

        library.open_folder(id).await.unwrap();
        library.open_terminal(id).await.unwrap();
        assert_eq!(
            platform.calls(),
            [("folder", root.clone()), ("terminal", root)]
        );
    }

    #[tokio::test]
    async fn a03_viewing_runs_nothing_and_resume_opens_the_folder_once() {
        let dir = TempDir::new().unwrap();
        let platform = FakePlatform::default();
        let library = open(&dir, &platform).await;
        let root = folder(&dir, "project");
        let id = library.create_project(new_project(&root)).await.unwrap();
        sqlx::query("UPDATE projects SET last_activity_at = 1")
            .execute(&library.db)
            .await
            .unwrap();

        assert_eq!(library.projects().await.unwrap()[0].last_activity_at, 1);
        library.checkpoints(id).await.unwrap();
        assert!(platform.calls().is_empty());

        library.resume(id).await.unwrap();
        assert_eq!(platform.calls(), [("folder", root)]);
        assert!(library.projects().await.unwrap()[0].last_activity_at > 1);
    }

    #[tokio::test]
    async fn a04_cleared_next_step_stays_empty_and_reuse_adds_a_third_checkpoint() {
        let dir = TempDir::new().unwrap();
        let library = open(&dir, &FakePlatform::default()).await;
        let root = folder(&dir, "project");
        let id = library.create_project(new_project(&root)).await.unwrap();

        library
            .save_checkpoint(id, "First", "Do it", Status::Active)
            .await
            .unwrap();
        library
            .save_checkpoint(id, "Second", "", Status::Active)
            .await
            .unwrap();
        assert_eq!(
            library.projects().await.unwrap()[0].next_step.as_deref(),
            Some("")
        );

        let first = library.checkpoints(id).await.unwrap().pop().unwrap();
        library
            .save_checkpoint(id, &first.progress, &first.next_step, Status::Active)
            .await
            .unwrap();
        let history = library.checkpoints(id).await.unwrap();
        let notes: Vec<_> = history.iter().map(|c| c.progress.as_str()).collect();
        assert_eq!(notes, ["First", "Second", "First"]);
    }

    #[tokio::test]
    async fn invalid_checkpoints_change_nothing() {
        let dir = TempDir::new().unwrap();
        let library = open(&dir, &FakePlatform::default()).await;
        let root = folder(&dir, "project");
        let id = library.create_project(new_project(&root)).await.unwrap();

        let blank = library
            .save_checkpoint(id, " \n ", " ", Status::Completed)
            .await;
        assert!(matches!(blank, Err(AppError::Invalid(_))));
        let unknown = library
            .save_checkpoint(id + 1, "Note", "", Status::Completed)
            .await;
        assert!(matches!(unknown, Err(AppError::NotFound)));

        // Make the second statement of the transaction fail: the status update must roll back.
        sqlx::query("DROP TABLE checkpoints")
            .execute(&library.db)
            .await
            .unwrap();
        let failed = library
            .save_checkpoint(id, "Note", "", Status::Completed)
            .await;
        assert!(matches!(failed, Err(AppError::Storage(_))));
        let status: Status = sqlx::query_scalar("SELECT status FROM projects")
            .fetch_one(&library.db)
            .await
            .unwrap();
        assert_eq!(status, Status::Active);
    }

    #[tokio::test]
    async fn missing_folder_blocks_launch_but_keeps_notes() {
        let dir = TempDir::new().unwrap();
        let platform = FakePlatform::default();
        let library = open(&dir, &platform).await;
        let root = folder(&dir, "project");
        let mut project = new_project(&root);
        project.next_step = "Fix login".into();
        let id = library.create_project(project).await.unwrap();
        fs::remove_dir(&root).unwrap();

        assert!(matches!(
            library.resume(id).await,
            Err(AppError::FolderMissing(_))
        ));
        assert!(matches!(
            library.open_terminal(id).await,
            Err(AppError::FolderMissing(_))
        ));
        assert!(platform.calls().is_empty());
        assert_eq!(
            library.checkpoints(id).await.unwrap()[0].next_step,
            "Fix login"
        );
    }

    #[tokio::test]
    async fn creation_validates_input_and_warns_about_duplicates() {
        let dir = TempDir::new().unwrap();
        let library = open(&dir, &FakePlatform::default()).await;
        let root = folder(&dir, "Project");

        for (name, path) in [
            (" ", root.to_str().unwrap()),
            ("Name", ""),
            ("Name", "Project"),
        ] {
            let mut project = new_project(&root);
            project.name = name.into();
            project.root_path = path.into();
            assert!(matches!(
                library.create_project(project).await,
                Err(AppError::Invalid(_))
            ));
        }
        let missing = library
            .create_project(new_project(&dir.path().join("nope")))
            .await;
        assert!(matches!(missing, Err(AppError::FolderMissing(_))));

        let first = library.create_project(new_project(&root)).await.unwrap();
        // Same folder, spelled differently.
        let mut again = new_project(&root);
        again.root_path = format!("{}/", again.root_path.to_uppercase());
        match library.create_project(again).await {
            Err(AppError::Duplicate { id, .. }) => assert_eq!(id, first),
            other => panic!("expected a duplicate warning, got {other:?}"),
        }
        let mut allowed = new_project(&root);
        allowed.allow_duplicate = true;
        library.create_project(allowed).await.unwrap();
        assert_eq!(library.projects().await.unwrap().len(), 2);
    }

    #[tokio::test]
    async fn a11_archive_restore_and_remove_leave_files_alone() {
        let dir = TempDir::new().unwrap();
        let platform = FakePlatform::default();
        let library = open(&dir, &platform).await;
        let root = folder(&dir, "project");
        let sentinel = root.join("sentinel.bin");
        fs::write(&sentinel, b"\x00do not touch\r\n\xff").unwrap();
        let id = library.create_project(new_project(&root)).await.unwrap();
        library
            .save_checkpoint(id, "Note", "Next", Status::Blocked)
            .await
            .unwrap();
        let activity = library.projects().await.unwrap()[0].last_activity_at;

        library.set_favorite(id, true).await.unwrap();
        library.set_archived(id, true).await.unwrap();
        assert!(matches!(library.resume(id).await, Err(AppError::Archived)));
        assert!(platform.calls().is_empty());

        library.set_archived(id, false).await.unwrap();
        let project = library.projects().await.unwrap().remove(0);
        assert!(project.favorite && !project.archived);
        assert_eq!(project.status, Status::Blocked);
        assert_eq!(project.last_activity_at, activity);
        assert_eq!(library.checkpoints(id).await.unwrap().len(), 1);

        library.remove_project(id).await.unwrap();
        assert!(library.projects().await.unwrap().is_empty());
        assert!(library.checkpoints(id).await.unwrap().is_empty());
        assert!(matches!(
            library.remove_project(id).await,
            Err(AppError::NotFound)
        ));
        assert_eq!(fs::read(&sentinel).unwrap(), b"\x00do not touch\r\n\xff");
    }

    #[tokio::test]
    async fn categories_are_edited_together_and_projects_survive_removal() {
        let dir = TempDir::new().unwrap();
        let library = open(&dir, &FakePlatform::default()).await;
        let root = folder(&dir, "project");
        let id = library.create_project(new_project(&root)).await.unwrap();
        let seeded = library.categories().await.unwrap();
        let [personal, university, work] = [seeded[0].id, seeded[1].id, seeded[2].id];
        library
            .update_project(id, " Shop ", Some(personal), Status::Paused, 2)
            .await
            .unwrap();
        let project = library.projects().await.unwrap().remove(0);
        assert_eq!(project.name, "Shop");
        assert_eq!(project.cover, 2);
        assert_eq!(project.category_name.as_deref(), Some("Personal"));

        let edit = |id, name: &str| CategoryEdit {
            id,
            name: name.into(),
        };
        for invalid in [" ", "WORK"] {
            let edits = vec![edit(Some(work), "Work"), edit(None, invalid)];
            let result = library.save_categories(edits).await;
            assert!(matches!(result, Err(AppError::Invalid(_))));
        }
        assert_eq!(library.categories().await.unwrap().len(), 3);

        // Swap two names, remove Personal and add a new one.
        library
            .save_categories(vec![
                edit(Some(university), "Work"),
                edit(Some(work), "University"),
                edit(None, "Été"),
            ])
            .await
            .unwrap();
        let mut categories = library.categories().await.unwrap();
        categories.sort_by_key(|category| category.id);
        let names: Vec<_> = categories.iter().map(|c| c.name.as_str()).collect();
        assert_eq!(names, ["Work", "University", "Été"]);
        assert_eq!(categories[0].id, university);
        assert_eq!(library.projects().await.unwrap()[0].category_id, None);
    }
}
