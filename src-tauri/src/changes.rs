//! Changes since the last checkpoint: the size and date of files the user chose, compared on request.
//! Only those exact files are read, and only their metadata. Nothing runs in the background.
//! Also the Git state saved with a checkpoint, once the user turned that on.

use std::{
    collections::HashSet,
    path::{Path, PathBuf},
    time::Duration,
};

use serde::{Deserialize, Serialize};
use sqlx::{SqliteConnection, types::Json};

use crate::{
    error::{AppError, Result},
    launch::locate,
    library::{Library, now_ms},
    recap::Commit,
    repository::{self, Baseline, Change, Relation, SeenChange, Since, Snapshot},
};

/// How long saving a checkpoint waits for Git.
const GIT_WAIT: Duration = Duration::from_secs(5);
/// A comparison reads more, and the user is waiting for it.
const COMPARE_WAIT: Duration = Duration::from_secs(30);

/// The Git state shown with a checkpoint. A `problem` says why there is none.
#[derive(Debug, PartialEq, Serialize, Deserialize)]
pub struct GitState {
    pub problem: Option<String>,
    pub branch: Option<String>,
    pub head: Option<String>,
    pub total: Option<i64>,
    /// The project's folder changed since, so there is nothing to compare.
    pub moved: bool,
}

#[derive(sqlx::FromRow)]
struct SavedSnapshot {
    root_path: String,
    problem: Option<String>,
    common_dir: Option<String>,
    branch: Option<String>,
    head: Option<String>,
    total: Option<i64>,
    changes: Option<Json<Vec<Change>>>,
}

impl SavedSnapshot {
    /// What to compare with, or why nothing can be.
    fn baseline(self, root: &str) -> std::result::Result<Baseline, String> {
        if let Some(problem) = self.problem {
            return Err(format!(
                "Git couldn't be read at this checkpoint. {problem}"
            ));
        }
        if self.root_path != root {
            return Err(
                "The project's folder has changed. Save a new checkpoint to compare from.".into(),
            );
        }
        Ok(Baseline {
            common_dir: self.common_dir.unwrap_or_default(),
            branch: self.branch,
            head: self.head,
            total: self.total.unwrap_or_default(),
            changes: self.changes.map(|json| json.0).unwrap_or_default(),
        })
    }
}

/// The moment today's repository is compared with.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Start {
    /// The last Resume, or else the latest checkpoint.
    pub session: bool,
    pub at: i64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SeenCommit {
    #[serde(flatten)]
    pub commit: Commit,
    /// Made after `since`. It doesn't say by whom.
    pub is_new: bool,
}

/// What the repository can add to a checkpoint draft.
#[derive(Debug, Serialize)]
pub struct Evidence {
    pub branch: Option<String>,
    pub commits: Vec<SeenCommit>,
    pub changes: Vec<SeenChange>,
    pub total: usize,
    /// `None` when nothing tells old from new. `why` then says so.
    pub since: Option<Start>,
    pub why: Option<String>,
}

/// What reading one file's metadata found.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Stamp {
    Found {
        modified: i64,
        size: i64,
    },
    Missing,
    /// The folder or drive can't be reached, or Windows refused.
    Unavailable,
}

/// The same size and date can't prove the content is the same, so the wording stays on metadata.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Comparison {
    MetadataChanged,
    NoMetadataChange,
    Missing,
    Unavailable,
    NoBaseline,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileChange {
    pub resource_id: i64,
    pub name: String,
    pub change: Comparison,
}

impl Library {
    /// Turning tracking off forgets every baseline of the project.
    pub async fn set_tracking(&self, project_id: i64, on: bool) -> Result<()> {
        self.active_root(project_id).await?;
        let mut tx = self.db.begin().await?;
        sqlx::query("UPDATE projects SET track_changes = ? WHERE id = ?")
            .bind(on)
            .bind(project_id)
            .execute(&mut *tx)
            .await?;
        if !on {
            sqlx::query(
                "DELETE FROM baselines WHERE checkpoint_id IN (SELECT id FROM checkpoints WHERE project_id = ?)",
            )
            .bind(project_id)
            .execute(&mut *tx)
            .await?;
        }
        tx.commit().await?;
        Ok(())
    }

    /// Turning it off forgets every Git state saved for the project. The checkpoints stay.
    pub async fn set_git_snapshots(&self, project_id: i64, on: bool) -> Result<()> {
        self.active_root(project_id).await?;
        let mut tx = self.db.begin().await?;
        sqlx::query("UPDATE projects SET git_snapshots = ? WHERE id = ?")
            .bind(on)
            .bind(project_id)
            .execute(&mut *tx)
            .await?;
        if !on {
            sqlx::query(
                "DELETE FROM git_snapshots WHERE checkpoint_id IN (SELECT id FROM checkpoints WHERE project_id = ?)",
            )
            .bind(project_id)
            .execute(&mut *tx)
            .await?;
            sqlx::query("DELETE FROM sessions WHERE project_id = ?")
                .bind(project_id)
                .execute(&mut *tx)
                .await?;
        }
        tx.commit().await?;
        Ok(())
    }

    /// Counts a resume as activity, and keeps the Git state it started from if the user agreed.
    pub(crate) async fn start_session(&self, project_id: i64, root: &Path) -> Result<()> {
        self.touch(project_id).await?;
        let root = root.to_string_lossy();
        let Some(read) = self.snapshot(project_id, &root).await? else {
            return Ok(());
        };
        // An older start would claim more is new than this session made.
        sqlx::query("DELETE FROM sessions WHERE project_id = ?")
            .bind(project_id)
            .execute(&self.db)
            .await?;
        // The project is already open, so a failure here only leaves out the comparison.
        let Ok(now) = read else { return Ok(()) };
        sqlx::query(
            "INSERT INTO sessions (project_id, root_path, started_at, common_dir, branch, head, total, changes)
             SELECT id, root_path, ?, ?, ?, ?, ?, ? FROM projects
             WHERE id = ? AND git_snapshots AND root_path = ?",
        )
        .bind(now_ms())
        .bind(&now.common_dir)
        .bind(&now.report.branch)
        .bind(&now.head)
        .bind(now.report.total as i64)
        .bind(Json(&now.report.changes))
        .bind(project_id)
        .bind(&*root)
        .execute(&self.db)
        .await?;
        Ok(())
    }

    /// The last Resume or the latest checkpoint, whichever came later, or why neither can serve.
    async fn latest_start(
        &self,
        project_id: i64,
        root: &str,
    ) -> Result<std::result::Result<(Start, Baseline), String>> {
        let on: bool = sqlx::query_scalar("SELECT git_snapshots FROM projects WHERE id = ?")
            .bind(project_id)
            .fetch_one(&self.db)
            .await?;
        if !on {
            return Ok(Err(
                "UnFold doesn't remember this project's Git state, so it can't tell what is new."
                    .into(),
            ));
        }
        let checkpoint: Option<(i64, i64)> = sqlx::query_as(
            "SELECT id, created_at FROM checkpoints WHERE project_id = ? ORDER BY id DESC LIMIT 1",
        )
        .bind(project_id)
        .fetch_optional(&self.db)
        .await?;
        let started: Option<i64> =
            sqlx::query_scalar("SELECT started_at FROM sessions WHERE project_id = ?")
                .bind(project_id)
                .fetch_optional(&self.db)
                .await?;
        let (start, saved): (_, Option<SavedSnapshot>) = match (started, checkpoint) {
            (Some(at), last) if last.is_none_or(|(_, saved_at)| at > saved_at) => (
                Start { session: true, at },
                sqlx::query_as(
                    "SELECT root_path, NULL AS problem, common_dir, branch, head, total, changes
                     FROM sessions WHERE project_id = ?",
                )
                .bind(project_id)
                .fetch_optional(&self.db)
                .await?,
            ),
            (_, Some((id, at))) => (
                Start { session: false, at },
                sqlx::query_as(
                    "SELECT root_path, problem, common_dir, branch, head, total, changes
                     FROM git_snapshots WHERE checkpoint_id = ?",
                )
                .bind(id)
                .fetch_optional(&self.db)
                .await?,
            ),
            _ => {
                return Ok(Err(
                    "There is no earlier Git state to compare with yet.".into()
                ));
            }
        };
        Ok(match saved {
            Some(saved) => saved.baseline(root).map(|baseline| (start, baseline)),
            None => Err("No Git state was saved with your last checkpoint.".into()),
        })
    }

    /// Recent commits and uncommitted paths for a checkpoint draft, with what is new marked.
    /// Reads only, when the user asks for a suggestion.
    pub async fn checkpoint_evidence(&self, project_id: i64) -> Result<Evidence> {
        let root = self.analysis_root(project_id).await?;
        let history = self.git_history(project_id).await?;
        let mut newer = HashSet::new();
        let (mut since, mut why) = (None, None);
        let (changes, total) = match self.latest_start(project_id, &root).await? {
            Ok((start, baseline)) => {
                let (found, ids) = bounded(COMPARE_WAIT, move || {
                    repository::newer(Path::new(&root), &baseline)
                })
                .await
                .map_err(AppError::Git)?;
                match found.relation {
                    Relation::Same | Relation::Ahead => since = Some(start),
                    Relation::Unavailable { reason } => why = Some(reason.into()),
                    Relation::Behind | Relation::Diverged => {
                        why = Some("The branch moved to other commits since, so UnFold can't tell what is new.".into());
                    }
                }
                newer = ids;
                (found.changes, found.total)
            }
            Err(reason) => {
                why = Some(reason);
                let report = bounded(COMPARE_WAIT, move || repository::inspect(Path::new(&root)))
                    .await
                    .map_err(AppError::Git)?;
                let seen = |change| SeenChange {
                    already: false,
                    change,
                };
                (report.changes.into_iter().map(seen).collect(), report.total)
            }
        };
        let commits = history
            .commits
            .into_iter()
            .map(|commit| SeenCommit {
                is_new: newer.iter().any(|id| id.starts_with(&commit.id)),
                commit,
            })
            .collect();
        Ok(Evidence {
            branch: history.branch,
            commits,
            changes,
            total,
            since,
            why,
        })
    }

    /// The uncommitted paths the user ticked, read again. Refused when one is gone.
    pub(crate) async fn picked_changes(
        &self,
        project_id: i64,
        paths: &[String],
    ) -> Result<Vec<Change>> {
        let root = PathBuf::from(self.analysis_root(project_id).await?);
        let report = bounded(COMPARE_WAIT, move || repository::inspect(&root))
            .await
            .map_err(AppError::Git)?;
        let mut found = report.changes;
        found.retain(|change| paths.contains(&change.path));
        if found.len() != paths.len() {
            return Err(AppError::Invalid(
                "The changed files are different now. Read Git again.",
            ));
        }
        Ok(found)
    }

    /// Reads Git before a checkpoint is saved, or nothing without consent. A failure is kept as
    /// its reason, so the note still saves.
    pub(crate) async fn snapshot(
        &self,
        project_id: i64,
        root: &str,
    ) -> Result<Option<std::result::Result<Snapshot, String>>> {
        let on: bool = sqlx::query_scalar("SELECT git_snapshots FROM projects WHERE id = ?")
            .bind(project_id)
            .fetch_one(&self.db)
            .await?;
        if !on {
            return Ok(None);
        }
        let (platform, root) = (self.platform.clone(), PathBuf::from(root));
        Ok(Some(
            bounded(GIT_WAIT, move || platform.snapshot(&root)).await,
        ))
    }

    /// Compares the repository now with the one saved with this checkpoint. Changes nothing,
    /// and never falls back to another checkpoint.
    pub async fn since_checkpoint(&self, project_id: i64, checkpoint_id: i64) -> Result<Since> {
        let root = self.active_root(project_id).await?;
        let saved: Option<SavedSnapshot> = sqlx::query_as(
            "SELECT g.root_path, g.problem, g.common_dir, g.branch, g.head, g.total, g.changes
             FROM git_snapshots g JOIN checkpoints k ON k.id = g.checkpoint_id
             WHERE k.id = ? AND k.project_id = ?",
        )
        .bind(checkpoint_id)
        .bind(project_id)
        .fetch_optional(&self.db)
        .await?;
        let saved = saved
            .ok_or_else(|| AppError::Git("No Git state was saved with this checkpoint.".into()))?;
        let baseline = saved.baseline(&root).map_err(AppError::Git)?;
        bounded(COMPARE_WAIT, move || {
            repository::since(Path::new(&root), &baseline)
        })
        .await
        .map_err(AppError::Git)
    }

    /// Only files can be tracked. Untracking one forgets its baselines.
    pub async fn set_resource_tracked(
        &self,
        project_id: i64,
        resource_id: i64,
        tracked: bool,
    ) -> Result<()> {
        self.active_root(project_id).await?;
        let mut tx = self.db.begin().await?;
        let result = sqlx::query(
            "UPDATE resources SET tracked = ? WHERE id = ? AND project_id = ? AND kind = 'file'",
        )
        .bind(tracked)
        .bind(resource_id)
        .bind(project_id)
        .execute(&mut *tx)
        .await?;
        if result.rows_affected() == 0 {
            return Err(AppError::Invalid("Only a saved file can be tracked."));
        }
        if !tracked {
            sqlx::query("DELETE FROM baselines WHERE resource_id = ?")
                .bind(resource_id)
                .execute(&mut *tx)
                .await?;
        }
        tx.commit().await?;
        Ok(())
    }

    /// Compares each tracked file with the latest checkpoint. Reading never moves the baseline.
    pub async fn check_changes(&self, project_id: i64) -> Result<Vec<FileChange>> {
        let root = self.active_root(project_id).await?;
        let mut changes = Vec::new();
        for (resource_id, name, path) in self.tracked_files(project_id, &root).await? {
            let baseline: Option<(String, Option<i64>, Option<i64>)> = sqlx::query_as(
                "SELECT path, modified, size FROM baselines
                 WHERE resource_id = ?
                   AND checkpoint_id = (SELECT max(id) FROM checkpoints WHERE project_id = ?)",
            )
            .bind(resource_id)
            .bind(project_id)
            .fetch_optional(&self.db)
            .await?;
            let change = match (self.platform.stamp(Path::new(&path)), baseline) {
                (Stamp::Missing, _) => Comparison::Missing,
                (Stamp::Unavailable, _) => Comparison::Unavailable,
                (
                    Stamp::Found { modified, size },
                    Some((saved, Some(was_modified), Some(was_size))),
                ) if saved == path => {
                    if (modified, size) == (was_modified, was_size) {
                        Comparison::NoMetadataChange
                    } else {
                        Comparison::MetadataChanged
                    }
                }
                _ => Comparison::NoBaseline,
            };
            changes.push(FileChange {
                resource_id,
                name,
                change,
            });
        }
        Ok(changes)
    }

    /// Reads the tracked files before a checkpoint is saved. A file that can't be read is kept
    /// without metadata, so the save still succeeds. Without consent, nothing is read.
    pub(crate) async fn stamps(
        &self,
        project_id: i64,
        root: &str,
    ) -> Result<Vec<(i64, String, Stamp)>> {
        let files = self.tracked_files(project_id, root).await?;
        Ok(files
            .into_iter()
            .map(|(id, _, path)| {
                let stamp = self.platform.stamp(Path::new(&path));
                (id, path, stamp)
            })
            .collect())
    }

    /// The project's tracked files with the exact path to read, or none without consent.
    async fn tracked_files(
        &self,
        project_id: i64,
        root: &str,
    ) -> Result<Vec<(i64, String, String)>> {
        let files: Vec<(i64, String, String)> = sqlx::query_as(
            "SELECT r.id, r.name, r.target FROM resources r JOIN projects p ON p.id = r.project_id
             WHERE r.project_id = ? AND p.track_changes AND r.tracked AND r.kind = 'file'
             ORDER BY r.id",
        )
        .bind(project_id)
        .fetch_all(&self.db)
        .await?;
        Ok(files
            .into_iter()
            .map(|(id, name, target)| {
                let path = locate(Path::new(root), &target)
                    .to_string_lossy()
                    .into_owned();
                (id, name, path)
            })
            .collect())
    }
}

/// Runs blocking work on another thread and stops waiting after `limit`.
// The thread can't be interrupted: late work finishes on its own, and its result is dropped.
async fn bounded<T: Send + 'static>(
    limit: Duration,
    work: impl FnOnce() -> std::result::Result<T, String> + Send + 'static,
) -> std::result::Result<T, String> {
    match tokio::time::timeout(limit, tokio::task::spawn_blocking(work)).await {
        Ok(Ok(result)) => result,
        Ok(Err(_)) => Err("Reading Git was interrupted.".into()),
        Err(_) => Err("Git took too long to read.".into()),
    }
}

/// Checks consent and the folder again: either may have changed while Git was being read,
/// and then nothing is kept.
pub(crate) async fn save_snapshot(
    db: &mut SqliteConnection,
    checkpoint_id: i64,
    root: &str,
    snapshot: &std::result::Result<Snapshot, String>,
) -> Result<()> {
    let found = snapshot.as_ref().ok();
    let report = found.map(|s| &s.report);
    let count = |n: usize| n as i64;
    sqlx::query(
        "INSERT INTO git_snapshots (checkpoint_id, root_path, observed_at, problem, git_dir, common_dir,
                                    branch, head, staged, unstaged, untracked, conflicts, unreadable,
                                    total, changes)
         SELECT k.id, p.root_path, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
         FROM checkpoints k JOIN projects p ON p.id = k.project_id
         WHERE k.id = ? AND p.git_snapshots AND p.root_path = ?",
    )
    .bind(now_ms())
    .bind(snapshot.as_ref().err())
    .bind(found.map(|s| &s.git_dir))
    .bind(found.map(|s| &s.common_dir))
    .bind(report.and_then(|r| r.branch.as_ref()))
    .bind(found.and_then(|s| s.head.as_ref()))
    .bind(report.map(|r| count(r.staged)))
    .bind(report.map(|r| count(r.unstaged)))
    .bind(report.map(|r| count(r.untracked)))
    .bind(report.map(|r| count(r.conflicts)))
    .bind(report.map(|r| count(r.unreadable)))
    .bind(report.map(|r| count(r.total)))
    .bind(report.map(|r| Json(&r.changes)))
    .bind(checkpoint_id)
    .bind(root)
    .execute(db)
    .await?;
    Ok(())
}

pub(crate) async fn save_baselines(
    db: &mut SqliteConnection,
    checkpoint_id: i64,
    stamps: Vec<(i64, String, Stamp)>,
) -> Result<()> {
    for (resource_id, path, stamp) in stamps {
        let (modified, size) = match stamp {
            Stamp::Found { modified, size } => (Some(modified), Some(size)),
            _ => (None, None),
        };
        sqlx::query(
            "INSERT INTO baselines (checkpoint_id, resource_id, path, modified, size) VALUES (?, ?, ?, ?, ?)",
        )
        .bind(checkpoint_id)
        .bind(resource_id)
        .bind(path)
        .bind(modified)
        .bind(size)
        .execute(&mut *db)
        .await?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::fs;

    use tempfile::TempDir;

    use super::*;
    use crate::{
        launch::{Item, Kind},
        library::{
            Pin, Status,
            tests::{FakePlatform, folder, new_project, open},
        },
        repository::tests::git,
    };

    fn file(name: &str, target: &Path) -> Item {
        Item {
            name: name.into(),
            kind: Kind::File,
            target: target.to_str().unwrap().into(),
            app: None,
            args: Json(vec![]),
            folder: String::new(),
        }
    }

    fn changes(found: Vec<FileChange>) -> Vec<(String, Comparison)> {
        found.into_iter().map(|c| (c.name, c.change)).collect()
    }

    #[tokio::test]
    async fn m3_only_tracked_files_are_compared_and_only_with_consent() {
        let dir = TempDir::new().unwrap();
        let platform = FakePlatform::default();
        let library = open(&dir, &platform).await;
        let root = folder(&dir, "thesis");
        fs::create_dir(root.join("data")).unwrap();
        for name in ["workbook.xlsx", "data/raw.csv", "notes.txt", "neighbor.txt"] {
            fs::write(root.join(name), "v1").unwrap();
        }
        let id = library
            .create_project(new_project(&root), "")
            .await
            .unwrap();
        for (name, path) in [
            ("Workbook", "workbook.xlsx"),
            ("Raw data", "data/raw.csv"),
            ("Notes", "notes.txt"),
        ] {
            library
                .save_resource(id, None, file(name, &root.join(path)))
                .await
                .unwrap();
        }
        let ids: Vec<i64> = library
            .setup(id)
            .await
            .unwrap()
            .resources
            .iter()
            .map(|r| r.id)
            .collect();
        let save =
            |note: &'static str| library.save_checkpoint(id, note, "", Status::Active, "", Pin::No);

        // Without consent: tracked files or not, nothing is read and nothing is compared.
        library
            .set_resource_tracked(id, ids[0], true)
            .await
            .unwrap();
        save("First").await.unwrap();
        assert!(library.check_changes(id).await.unwrap().is_empty());
        assert!(platform.calls().iter().all(|(call, _)| *call != "stamp"));

        library.set_tracking(id, true).await.unwrap();
        library
            .set_resource_tracked(id, ids[1], true)
            .await
            .unwrap();
        assert_eq!(
            changes(library.check_changes(id).await.unwrap()),
            [
                ("Workbook".into(), Comparison::NoBaseline),
                ("Raw data".into(), Comparison::NoBaseline)
            ]
        );
        save("Baseline").await.unwrap();
        let unchanged = changes(library.check_changes(id).await.unwrap());
        assert!(
            unchanged
                .iter()
                .all(|(_, change)| *change == Comparison::NoMetadataChange)
        );

        // One linked file changes, the other goes away, and an unlinked neighbor is edited.
        fs::write(root.join("workbook.xlsx"), "version two").unwrap();
        fs::remove_file(root.join("data/raw.csv")).unwrap();
        fs::write(root.join("neighbor.txt"), "edited").unwrap();
        let before = platform.calls().len();
        let expected = [
            ("Workbook".into(), Comparison::MetadataChanged),
            ("Raw data".into(), Comparison::Missing),
        ];
        assert_eq!(changes(library.check_changes(id).await.unwrap()), expected);
        // Only the two tracked files were read, and a second check still compares with the same baseline.
        let read: Vec<_> = platform.calls()[before..]
            .iter()
            .map(|(_, path)| path.clone())
            .collect();
        assert_eq!(
            read,
            [
                root.join("workbook.xlsx"),
                root.join("data").join("raw.csv")
            ]
        );
        assert_eq!(changes(library.check_changes(id).await.unwrap()), expected);

        // A folder that can't be reached is not a missing file, and the note still saves.
        fs::remove_dir(root.join("data")).unwrap();
        assert_eq!(
            changes(library.check_changes(id).await.unwrap())[1].1,
            Comparison::Unavailable
        );
        save("Offline").await.unwrap();
        fs::create_dir(root.join("data")).unwrap();
        fs::write(root.join("data/raw.csv"), "back").unwrap();
        assert_eq!(
            changes(library.check_changes(id).await.unwrap())[1].1,
            Comparison::NoBaseline
        );

        // Relinking the project points at other files: no comparison carries over.
        save("Before relink").await.unwrap();
        let copy = folder(&dir, "thesis copy");
        fs::create_dir(copy.join("data")).unwrap();
        fs::write(copy.join("workbook.xlsx"), "version two").unwrap();
        fs::write(copy.join("data/raw.csv"), "back").unwrap();
        let mut moved = new_project(&copy);
        moved.allow_duplicate = true;
        library.update_project(id, moved).await.unwrap();
        let relinked = changes(library.check_changes(id).await.unwrap());
        assert!(
            relinked
                .iter()
                .all(|(_, change)| *change == Comparison::NoBaseline)
        );

        // Turning tracking off forgets the baselines, so turning it on again starts over.
        save("After relink").await.unwrap();
        library.set_tracking(id, false).await.unwrap();
        library.set_tracking(id, true).await.unwrap();
        let restarted = changes(library.check_changes(id).await.unwrap());
        assert!(
            restarted
                .iter()
                .all(|(_, change)| *change == Comparison::NoBaseline)
        );

        // Only files can be tracked.
        library
            .save_resource(
                id,
                None,
                Item {
                    kind: Kind::Folder,
                    ..file("Data", &copy.join("data"))
                },
            )
            .await
            .unwrap();
        let folder_id = library
            .setup(id)
            .await
            .unwrap()
            .resources
            .last()
            .unwrap()
            .id;
        assert!(matches!(
            library.set_resource_tracked(id, folder_id, true).await,
            Err(AppError::Invalid(_))
        ));
    }

    async fn save(library: &Library, id: i64, note: &str) -> Result<Option<String>> {
        library
            .save_checkpoint(id, note, "", Status::Active, "", Pin::No)
            .await
    }

    /// The Git state of each checkpoint, newest first.
    async fn states(library: &Library, id: i64) -> Vec<Option<GitState>> {
        let checkpoints = library.checkpoints(id).await.unwrap();
        checkpoints
            .into_iter()
            .map(|c| c.git.map(|g| g.0))
            .collect()
    }

    async fn rows(library: &Library) -> i64 {
        sqlx::query_scalar("SELECT count(*) FROM git_snapshots")
            .fetch_one(&library.db)
            .await
            .unwrap()
    }

    #[tokio::test]
    async fn g01_git_is_read_only_with_consent_and_each_checkpoint_keeps_its_own_state() {
        let dir = TempDir::new().unwrap();
        let platform = FakePlatform::default();
        let library = open(&dir, &platform).await;
        let root = folder(&dir, "Dépôt");
        git(&root, &["init", "-b", "main"]);
        let id = library
            .create_project(new_project(&root), "")
            .await
            .unwrap();
        assert_eq!(save(&library, id, "Off").await.unwrap(), None);
        assert!(platform.calls().is_empty());
        assert!(states(&library, id).await[0].is_none());

        library.set_git_snapshots(id, true).await.unwrap();
        fs::write(root.join("Résumé.txt"), "secret body").unwrap();
        assert_eq!(save(&library, id, "Empty repository").await.unwrap(), None);
        git(&root, &["add", "."]);
        git(&root, &["commit", "-m", "Private subject"]);
        assert_eq!(save(&library, id, "Committed").await.unwrap(), None);
        git(&root, &["switch", "--detach"]);
        save(&library, id, "Detached").await.unwrap();

        let states = states(&library, id).await;
        let [detached, committed, unborn, off] = states.as_slice() else {
            panic!("{states:?}")
        };
        let (detached, committed) = (detached.as_ref().unwrap(), committed.as_ref().unwrap());
        let unborn = unborn.as_ref().unwrap();
        assert_eq!(
            (unborn.branch.as_deref(), &unborn.head),
            (Some("main"), &None)
        );
        assert_eq!((unborn.total, committed.total), (Some(1), Some(0)));
        assert_eq!(committed.head.as_ref().unwrap().len(), 40);
        assert_eq!((&detached.branch, &detached.head), (&None, &committed.head));
        assert!(off.is_none());
        assert_eq!(platform.calls().len(), 3);

        // Paths and flags are kept; commit messages and file contents are not.
        let kept: String = sqlx::query_scalar(
            "SELECT group_concat(concat_ws('|', root_path, git_dir, common_dir, branch, head, changes))
             FROM git_snapshots",
        )
        .fetch_one(&library.db)
        .await
        .unwrap();
        assert!(kept.contains("Résumé.txt") && kept.contains("\"untracked\":true"));
        assert!(!kept.contains("Private subject") && !kept.contains("secret body"));

        // Turning it off forgets the states and keeps the checkpoints.
        library.set_git_snapshots(id, false).await.unwrap();
        assert_eq!(rows(&library).await, 0);
        assert_eq!(library.checkpoints(id).await.unwrap().len(), 4);
    }

    #[tokio::test]
    async fn g02_an_unreadable_repository_never_loses_the_note() {
        let dir = TempDir::new().unwrap();
        let library = open(&dir, &FakePlatform::default()).await;
        let root = folder(&dir, "project");
        let id = library
            .create_project(new_project(&root), "")
            .await
            .unwrap();
        library.set_git_snapshots(id, true).await.unwrap();
        let none = save(&library, id, "No repository").await.unwrap().unwrap();
        assert!(none.contains("No Git repository"), "{none}");
        fs::remove_dir(&root).unwrap();
        let away = save(&library, id, "Drive away").await.unwrap().unwrap();
        assert!(away.contains("can't be reached"), "{away}");
        let states = states(&library, id).await;
        assert_eq!(states[0].as_ref().unwrap().problem, Some(away));
        assert_eq!(states[1].as_ref().unwrap().problem, Some(none));

        // A slow read is given up on.
        let (release, held) = std::sync::mpsc::channel::<()>();
        let slow = bounded(Duration::from_millis(20), move || {
            let _ = held.recv();
            Ok(())
        });
        assert!(slow.await.unwrap_err().contains("too long"));
        drop(release);
    }

    #[tokio::test]
    async fn g03_a_failed_save_leaves_nothing_and_a_retry_saves_once() {
        let dir = TempDir::new().unwrap();
        let library = open(&dir, &FakePlatform::default()).await;
        let root = folder(&dir, "project");
        git(&root, &["init", "-b", "main"]);
        let id = library
            .create_project(new_project(&root), "Old step")
            .await
            .unwrap();
        library.set_git_snapshots(id, true).await.unwrap();
        let before = library.projects().await.unwrap()[0].last_activity_at;
        // The last write of the save fails.
        sqlx::query(
            "CREATE TRIGGER full BEFORE INSERT ON git_snapshots BEGIN SELECT raise(ABORT, 'disk full'); END",
        )
        .execute(&library.db)
        .await
        .unwrap();
        tokio::time::sleep(Duration::from_millis(5)).await;
        let failed = save(&library, id, "Note").await;
        assert!(matches!(failed, Err(AppError::Storage(_))));
        assert_eq!(library.checkpoints(id).await.unwrap().len(), 1);
        assert_eq!(
            library.projects().await.unwrap()[0].last_activity_at,
            before
        );

        sqlx::query("DROP TRIGGER full")
            .execute(&library.db)
            .await
            .unwrap();
        save(&library, id, "Note").await.unwrap();
        let checkpoints = library.checkpoints(id).await.unwrap();
        assert_eq!((checkpoints.len(), rows(&library).await), (2, 1));
        assert_eq!(checkpoints[0].next_step, "");
    }

    #[tokio::test]
    async fn a_late_git_state_is_dropped_and_a_restore_carries_none_over() {
        let dir = TempDir::new().unwrap();
        let library = open(&dir, &FakePlatform::default()).await;
        let root = folder(&dir, "project");
        git(&root, &["init", "-b", "main"]);
        let id = library
            .create_project(new_project(&root), "")
            .await
            .unwrap();
        save(&library, id, "Note").await.unwrap();
        let checkpoint = library.checkpoints(id).await.unwrap()[0].id;
        let read = crate::repository::snapshot(&root);
        let path = library.active_root(id).await.unwrap();

        // Consent was withdrawn, or the project relinked, while Git was being read.
        for (on, root) in [(false, path.as_str()), (true, "D:\\Elsewhere")] {
            library.set_git_snapshots(id, on).await.unwrap();
            let mut db = library.db.acquire().await.unwrap();
            save_snapshot(&mut db, checkpoint, root, &read)
                .await
                .unwrap();
            drop(db);
            assert_eq!(rows(&library).await, 0);
        }

        save(&library, id, "With Git").await.unwrap();
        assert_eq!(rows(&library).await, 1);
        let file = dir.path().join("backup.json");
        library.export_backup(&file).await.unwrap();
        let text = fs::read_to_string(&file).unwrap();
        assert!(text.contains("\"git_snapshots\": 0") && !text.contains("common_dir"));
        // Consent written into a backup by hand doesn't count either.
        fs::write(
            &file,
            text.replace("\"git_snapshots\": 0", "\"git_snapshots\": 1"),
        )
        .unwrap();
        library.restore_backup(&file, true).await.unwrap();
        assert_eq!(rows(&library).await, 0);
        assert!(!library.projects().await.unwrap()[0].git_snapshots);
        assert_eq!(library.checkpoints(id).await.unwrap().len(), 2);
    }

    #[tokio::test]
    async fn m654_compares_with_the_chosen_checkpoint_only_and_changes_nothing() {
        let dir = TempDir::new().unwrap();
        let library = open(&dir, &FakePlatform::default()).await;
        let root = folder(&dir, "project");
        git(&root, &["init", "-b", "main"]);
        git(&root, &["commit", "--allow-empty", "-m", "One"]);
        let id = library
            .create_project(new_project(&root), "")
            .await
            .unwrap();
        save(&library, id, "Without Git").await.unwrap();
        library.set_git_snapshots(id, true).await.unwrap();
        save(&library, id, "First").await.unwrap();
        git(&root, &["commit", "--allow-empty", "-m", "Two"]);
        save(&library, id, "Second").await.unwrap();
        git(&root, &["commit", "--allow-empty", "-m", "Three"]);
        let ids: Vec<i64> = library
            .checkpoints(id)
            .await
            .unwrap()
            .iter()
            .map(|c| c.id)
            .collect();
        let activity = library.projects().await.unwrap()[0].last_activity_at;
        // Twice each: looking never moves the baseline.
        for (checkpoint, ahead) in [(ids[0], 1), (ids[1], 2), (ids[0], 1), (ids[1], 2)] {
            let since = library.since_checkpoint(id, checkpoint).await.unwrap();
            assert_eq!(since.ahead, ahead);
        }
        assert_eq!(
            library.projects().await.unwrap()[0].last_activity_at,
            activity
        );
        assert_eq!(rows(&library).await, 2);
        let none = library.since_checkpoint(id, ids[2]).await.unwrap_err();
        assert!(none.to_string().contains("No Git state"), "{none}");

        // Another project can't use this checkpoint, and another folder can't be compared with it.
        let copy = folder(&dir, "copy");
        let other = library
            .create_project(new_project(&copy), "")
            .await
            .unwrap();
        assert!(library.since_checkpoint(other, ids[0]).await.is_err());
        let mut moved = new_project(&copy);
        moved.allow_duplicate = true;
        library.update_project(id, moved).await.unwrap();
        let relinked = library.since_checkpoint(id, ids[0]).await.unwrap_err();
        assert!(
            relinked.to_string().contains("folder has changed"),
            "{relinked}"
        );
        let states = states(&library, id).await;
        assert!(states[0].as_ref().unwrap().moved);
    }

    #[tokio::test]
    async fn an_existing_database_upgrades_with_git_snapshots_off() {
        let dir = TempDir::new().unwrap();
        let options = sqlx::sqlite::SqliteConnectOptions::new()
            .filename(dir.path().join("test.db"))
            .create_if_missing(true);
        let old = sqlx::SqlitePool::connect_with(options).await.unwrap();
        sqlx::migrate!().run_to(9, &old).await.unwrap();
        sqlx::raw_sql(
            "INSERT INTO projects (id, name, root_path, status, created_at, last_activity_at, track_changes)
             VALUES (8, 'Essay', 'D:\\Essay', 'paused', 1, 2, 1);
             INSERT INTO checkpoints (project_id, progress, next_step, created_at) VALUES (8, 'Outline', 'Draft', 2);",
        )
        .execute(&old)
        .await
        .unwrap();
        old.close().await;

        let library = open(&dir, &FakePlatform::default()).await;
        let project = library.projects().await.unwrap().remove(0);
        assert!(project.track_changes && !project.git_snapshots);
        assert_eq!(project.next_step.as_deref(), Some("Draft"));
        assert!(states(&library, 8).await[0].is_none());
    }

    #[tokio::test]
    async fn m7_a_resume_starts_a_session_that_tells_new_work_apart() {
        let dir = TempDir::new().unwrap();
        let library = open(&dir, &FakePlatform::default()).await;
        let root = folder(&dir, "project");
        git(&root, &["init", "-b", "main"]);
        git(&root, &["commit", "--allow-empty", "-m", "One"]);
        fs::write(root.join("old.txt"), "x").unwrap();
        let id = library
            .create_project(new_project(&root), "")
            .await
            .unwrap();
        let resume = || library.resume(id, None, None, false);
        let new = |evidence: &Evidence| -> Vec<String> {
            let commits = evidence.commits.iter().filter(|c| c.is_new);
            let changes = evidence.changes.iter().filter(|c| !c.already);
            commits
                .map(|c| c.commit.subject.clone())
                .chain(changes.map(|c| c.change.path.clone()))
                .collect()
        };

        // Without the user's yes, a resume records nothing and nothing is claimed to be new.
        resume().await.unwrap();
        let evidence = library.checkpoint_evidence(id).await.unwrap();
        assert!(evidence.since.is_none() && evidence.why.is_some());
        assert!(evidence.commits.iter().all(|c| !c.is_new));

        library.set_git_snapshots(id, true).await.unwrap();
        save(&library, id, "Note").await.unwrap();
        git(&root, &["commit", "--allow-empty", "-m", "Two"]);
        let evidence = library.checkpoint_evidence(id).await.unwrap();
        assert!(!evidence.since.as_ref().unwrap().session);
        assert_eq!(new(&evidence), ["Two"]);

        // The session starts later than the checkpoint, and leaves it alone.
        tokio::time::sleep(Duration::from_millis(5)).await;
        resume().await.unwrap();
        git(&root, &["commit", "--allow-empty", "-m", "Three"]);
        fs::write(root.join("new.txt"), "x").unwrap();
        let evidence = library.checkpoint_evidence(id).await.unwrap();
        assert!(evidence.since.as_ref().unwrap().session);
        assert_eq!(new(&evidence), ["Three", "new.txt"]);
        assert_eq!(evidence.commits.len(), 3);
        let last = library.checkpoints(id).await.unwrap()[0].id;
        assert_eq!(library.since_checkpoint(id, last).await.unwrap().ahead, 2);

        // Rewritten history: the reason is given, and nothing is called new.
        git(&root, &["reset", "--hard", "HEAD~2"]);
        let evidence = library.checkpoint_evidence(id).await.unwrap();
        assert!(evidence.since.is_none() && evidence.why.is_some());

        // Taking consent back forgets the session.
        library.set_git_snapshots(id, false).await.unwrap();
        let left: i64 = sqlx::query_scalar("SELECT count(*) FROM sessions")
            .fetch_one(&library.db)
            .await
            .unwrap();
        assert_eq!(left, 0);
        library.set_analysis(id, false).await.unwrap();
        assert!(library.checkpoint_evidence(id).await.is_err());
    }
}
