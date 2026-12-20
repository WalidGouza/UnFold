//! Changes since the last checkpoint: the size and date of files the user chose, compared on request.
//! Only those exact files are read, and only their metadata. Nothing runs in the background.

use std::path::Path;

use serde::Serialize;
use sqlx::SqliteConnection;

use crate::{
    error::{AppError, Result},
    launch::locate,
    library::Library,
};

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

    use sqlx::types::Json;
    use tempfile::TempDir;

    use super::*;
    use crate::{
        launch::{Item, Kind},
        library::{
            Pin, Status,
            tests::{FakePlatform, folder, new_project, open},
        },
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
}
