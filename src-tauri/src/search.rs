//! Quick Switch: finds projects by what the user saved in UnFold, never by their files.

use serde::Serialize;
use sqlx::FromRow;

use crate::{error::Result, library::Library};

/// One place the text was found. `source_id` and `at` belong to the checkpoint, resource or profile.
#[derive(Debug, Serialize, FromRow)]
#[serde(rename_all = "camelCase")]
pub struct Hit {
    pub project_id: i64,
    pub project_name: String,
    pub archived: bool,
    /// `project`, `nextStep`, `note`, `decision`, `resource` or `profile`.
    pub kind: String,
    pub source_id: Option<i64>,
    pub text: String,
    pub at: Option<i64>,
}

const LIMIT: usize = 50;

impl Library {
    /// Exact project names come first, then names that start with the text, then everything else.
    /// Within each group the most recently active project leads. Reading changes nothing.
    pub async fn search(&self, text: &str, archived: bool) -> Result<Vec<Hit>> {
        let needle = text.trim().to_lowercase();
        if needle.is_empty() {
            return Ok(Vec::new());
        }
        let rows: Vec<Hit> = sqlx::query_as(
            "SELECT p.id AS project_id, p.name AS project_name, p.archived, h.kind, h.source_id, h.text, h.at
             FROM projects p
             JOIN (
                 SELECT id AS project_id, 'project' AS kind, NULL AS source_id, name AS text, NULL AS at, 0 AS rank FROM projects
                 UNION ALL SELECT project_id, 'nextStep', id, next_step, created_at, 1 FROM checkpoints
                 UNION ALL SELECT project_id, 'note', id, progress, created_at, 2 FROM checkpoints
                 UNION ALL SELECT project_id, 'decision', id, decision, created_at, 3 FROM checkpoints
                 UNION ALL SELECT project_id, 'resource', id, name, NULL, 4 FROM resources
                 UNION ALL SELECT project_id, 'profile', id, name, NULL, 5 FROM profiles
             ) h ON h.project_id = p.id
             WHERE p.archived = ?
             ORDER BY p.last_activity_at DESC, p.id DESC, h.rank, h.at DESC, h.source_id DESC",
        )
        .bind(archived)
        .fetch_all(&self.db)
        .await?;
        // shortcut: every row is read and matched here, which ignores case beyond ASCII; move to FTS5 if libraries grow to thousands of notes.
        let mut hits: Vec<Hit> = rows
            .into_iter()
            .filter(|hit| hit.text.to_lowercase().contains(&needle))
            .collect();
        let group = |hit: &Hit| match hit.kind.as_str() {
            "project" if hit.text.to_lowercase() == needle => 0,
            "project" if hit.text.to_lowercase().starts_with(&needle) => 1,
            _ => 2,
        };
        // Stable, so the database's order holds within each group.
        hits.sort_by_key(group);
        hits.truncate(LIMIT);
        Ok(hits)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        launch::{Item, Kind},
        library::{
            Pin, Status,
            tests::{FakePlatform, folder, new_project, open},
        },
    };
    use sqlx::types::Json;
    use tempfile::TempDir;

    #[tokio::test]
    async fn m1_search_finds_saved_text_ranked_without_side_effects() {
        let dir = TempDir::new().unwrap();
        let platform = FakePlatform::default();
        let library = open(&dir, &platform).await;
        let create = async |name: &str, next_step: &str| {
            let mut form = new_project(&folder(&dir, name));
            form.name = name.into();
            library.create_project(form, next_step).await.unwrap()
        };
        let notes = create("Thesis notes", "Read").await;
        let research = create("Été research", "Plot").await;
        let thesis = create("Thesis", "Write").await;
        let old = create("Old thesis", "").await;
        let gone = create("Gone", "Outlier threshold too").await;
        library
            .save_checkpoint(
                research,
                "Set the outlier threshold to 3",
                "Plot",
                Status::Active,
                "",
                Pin::No,
            )
            .await
            .unwrap();
        library
            .save_checkpoint(
                research,
                "",
                "Compare the two charts",
                Status::Active,
                "",
                Pin::No,
            )
            .await
            .unwrap();
        for project in [notes, thesis] {
            let docs = Item {
                name: "Docs".into(),
                kind: Kind::Link,
                target: "https://example.com/".into(),
                app: None,
                args: Json(Vec::new()),
                folder: String::new(),
            };
            library.save_resource(project, None, docs).await.unwrap();
        }
        library.set_archived(old, true).await.unwrap();
        library.remove_project(gone).await.unwrap();
        let before = library.projects().await.unwrap();

        let found = |hits: Vec<Hit>| -> Vec<(i64, String)> {
            hits.into_iter()
                .map(|hit| (hit.project_id, hit.kind))
                .collect()
        };
        let hits = library.search("thesis", false).await.unwrap();
        assert_eq!(
            found(hits),
            [(thesis, "project".into()), (notes, "project".into())],
            "exact, then prefix; archived stays out"
        );
        let hits = library.search("OUTLIER THRESHOLD", false).await.unwrap();
        assert_eq!(
            hits.len(),
            1,
            "an old note, and nothing of a removed project"
        );
        assert_eq!(
            (hits[0].project_id, hits[0].kind.as_str()),
            (research, "note")
        );
        assert!(hits[0].at.is_some() && hits[0].source_id.is_some());
        let hits = library.search("été", false).await.unwrap();
        assert_eq!(found(hits), [(research, "project".into())]);
        let docs = found(library.search("docs", false).await.unwrap());
        assert_eq!(
            docs,
            [(thesis, "resource".into()), (notes, "resource".into())]
        );
        let archived = found(library.search("thesis", true).await.unwrap());
        assert_eq!(archived, [(old, "project".into())]);
        assert!(library.search("  ", false).await.unwrap().is_empty());

        let after = library.projects().await.unwrap();
        let activity = |list: &[crate::library::Project]| -> Vec<i64> {
            list.iter().map(|p| p.last_activity_at).collect()
        };
        assert_eq!(activity(&before), activity(&after));
        assert!(platform.calls().is_empty(), "searching opens nothing");
    }
}
