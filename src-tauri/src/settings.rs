//! Preferences, and the backup file that carries them with the rest of the library.

use std::{collections::BTreeMap, fs, path::Path};

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use sqlx::{AssertSqlSafe, types::Json};

use crate::{
    error::{AppError, Result},
    library::{Library, now_ms},
    templates::Body,
};

#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Theme {
    Light,
    Dark,
    #[default]
    System,
}

/// The banner's time of day. `Theme` is day in light mode and night in dark mode.
#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Lighting {
    #[default]
    Theme,
    LocalTime,
    Morning,
    Day,
    Evening,
    Night,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[allow(clippy::enum_variant_names, reason = "the programs' real names")]
pub enum Terminal {
    #[default]
    WindowsTerminal,
    PowerShell,
    CommandPrompt,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Layout {
    #[default]
    Grid,
    List,
}

/// Where Catch me up runs. Only the user switches it: neither ever stands in for the other.
#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Provider {
    /// Ollama on this machine.
    #[default]
    Local,
    /// Online: the chosen notes leave this machine.
    Groq,
}

/// A missing field takes its default, so an older backup or a newer setting never breaks loading.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    pub theme: Theme,
    pub lighting: Lighting,
    pub reduce_motion: bool,
    pub terminal: Terminal,
    pub layout: Layout,
    /// No model writes anything until the user turns it on.
    pub ai_recap: bool,
    /// A model already downloaded into the local runtime.
    pub ai_model: String,
    pub ai_provider: Provider,
    pub groq_model: String,
    /// Asks GitHub for a newer version at each start.
    pub check_updates: bool,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            theme: Theme::default(),
            lighting: Lighting::default(),
            reduce_motion: false,
            terminal: Terminal::default(),
            layout: Layout::default(),
            ai_recap: false,
            ai_model: "qwen3:4b".into(),
            ai_provider: Provider::default(),
            groq_model: "openai/gpt-oss-120b".into(),
            check_updates: true,
        }
    }
}

const FORMAT: &str = "UnFold backup";
/// Version 2 added templates, version 3 corrected project types, and version 4 facts from the user.
/// Older backups restore without.
const VERSION: u32 = 4;

/// In the order they can be filled: each table only refers to the ones before it.
/// Run records, change baselines and approvals stay out: they describe this machine.
const TABLES: [&str; 10] = [
    "categories",
    "templates",
    "projects",
    "project_types",
    "project_facts",
    "checkpoints",
    "resources",
    "profiles",
    "actions",
    "settings",
];

/// Each table is a list of rows, and each row maps column names to values.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Backup {
    format: String,
    version: u32,
    exported_at: i64,
    tables: BTreeMap<String, Vec<Map<String, Value>>>,
}

/// What a backup holds, shown before it replaces anything.
#[derive(Debug, Serialize, PartialEq)]
pub struct BackupSummary {
    pub templates: i64,
    pub projects: i64,
    pub checkpoints: i64,
    pub resources: i64,
    pub profiles: i64,
}

fn invalid(reason: impl ToString) -> AppError {
    AppError::Backup(reason.to_string())
}

impl Library {
    pub async fn settings(&self) -> Result<Settings> {
        let saved: Option<Json<Settings>> =
            sqlx::query_scalar("SELECT value FROM settings WHERE id = 1")
                .fetch_optional(&self.db)
                .await?;
        Ok(saved.map(|json| json.0).unwrap_or_default())
    }

    /// The local date, for the backup's file name.
    pub async fn today(&self) -> Result<String> {
        Ok(sqlx::query_scalar("SELECT date('now', 'localtime')")
            .fetch_one(&self.db)
            .await?)
    }

    pub async fn save_settings(&self, settings: Settings) -> Result<()> {
        sqlx::query("INSERT OR REPLACE INTO settings (id, value) VALUES (1, ?)")
            .bind(Json(settings))
            .execute(&self.db)
            .await?;
        Ok(())
    }

    /// Writes every table except command approvals, which must be given again after a restore.
    pub async fn export_backup(&self, file: &Path) -> Result<()> {
        let mut tables = BTreeMap::new();
        for table in TABLES {
            let fields: Vec<_> = self
                .columns(table)
                .await?
                .into_iter()
                .map(|(column, _)| match (table, column.as_str()) {
                    ("actions", "approved") => format!("'{column}', NULL"),
                    ("projects", "git_snapshots" | "files_online") => format!("'{column}', 0"),
                    _ => format!("'{column}', {column}"),
                })
                .collect();
            // Table and column names come from the schema, never from the user.
            let json: String = sqlx::query_scalar(AssertSqlSafe(format!(
                "SELECT coalesce(json_group_array(json_object({})), '[]')
                 FROM (SELECT * FROM {table} ORDER BY rowid)",
                fields.join(", ")
            )))
            .fetch_one(&self.db)
            .await?;
            let rows = serde_json::from_str(&json).expect("SQLite writes valid JSON");
            tables.insert(table.to_owned(), rows);
        }
        let backup = Backup {
            format: FORMAT.into(),
            version: VERSION,
            exported_at: now_ms(),
            tables,
        };
        let text = serde_json::to_vec_pretty(&backup).expect("values always serialize");
        fs::write(file, text)?;
        Ok(())
    }

    /// Fills the tables from a backup inside a transaction, so SQLite checks every row and
    /// reference. Without `apply`, the transaction is rolled back: that's the validation.
    /// Restored profiles need a review before they first run, and nothing is launched.
    pub async fn restore_backup(&self, file: &Path, apply: bool) -> Result<BackupSummary> {
        let text = fs::read(file).map_err(|_| invalid("UnFold can't read this file."))?;
        let backup: Backup = serde_json::from_slice(&text)
            .map_err(|_| invalid("This file isn't an UnFold backup."))?;
        if backup.format != FORMAT {
            return Err(invalid("This file isn't an UnFold backup."));
        }
        if backup.version > VERSION {
            return Err(invalid(
                "It was made by a newer version of UnFold. Update UnFold first.",
            ));
        }
        if let Some(unknown) = backup.tables.keys().find(|t| !TABLES.contains(&t.as_str())) {
            return Err(invalid(format!("It contains unknown data: {unknown}.")));
        }

        let columns = {
            let mut all = Vec::new();
            for table in TABLES {
                all.push(self.columns(table).await?);
            }
            all
        };
        if apply {
            self.copy_database("before-restore").await?;
        }
        let mut tx = self.db.begin().await?;
        for table in TABLES.iter().rev() {
            sqlx::query(AssertSqlSafe(format!("DELETE FROM {table}")))
                .execute(&mut *tx)
                .await?;
        }
        for (table, columns) in TABLES.into_iter().zip(columns) {
            let names: Vec<_> = columns.iter().map(|(name, _)| name.as_str()).collect();
            let values: Vec<_> = columns
                .iter()
                .map(|(column, default)| match (table, column.as_str()) {
                    ("actions", "approved") => "NULL".into(),
                    ("profiles", "restored") => "1".into(),
                    // Watching files or Git, or sending files online, needs the user's consent again.
                    ("projects", "track_changes" | "git_snapshots" | "files_online") => "0".into(),
                    _ => format!("ifnull(value ->> '$.{column}', {default})"),
                })
                .collect();
            let rows = backup.tables.get(table).map(Vec::as_slice).unwrap_or(&[]);
            sqlx::query(AssertSqlSafe(format!(
                "INSERT INTO {table} ({}) SELECT {} FROM json_each(?)",
                names.join(", "),
                values.join(", ")
            )))
            .bind(serde_json::to_string(rows).expect("values always serialize"))
            .execute(&mut *tx)
            .await
            .map_err(|error| match error {
                sqlx::Error::Database(error) => {
                    invalid(format!("Its {table} don't fit: {}.", error.message()))
                }
                error => error.into(),
            })?;
        }

        let settings: Option<String> = sqlx::query_scalar("SELECT value FROM settings")
            .fetch_optional(&mut *tx)
            .await?;
        if let Some(settings) = settings {
            let mut settings: Settings = serde_json::from_str(&settings)
                .map_err(|_| invalid("Its settings aren't valid."))?;
            // Sending notes online needs the user's choice again, like the other consents.
            settings.ai_provider = Provider::Local;
            sqlx::query("UPDATE settings SET value = ?")
                .bind(Json(settings))
                .execute(&mut *tx)
                .await?;
        }
        let bodies: Vec<(String, String)> = sqlx::query_as("SELECT name, body FROM templates")
            .fetch_all(&mut *tx)
            .await?;
        for (name, body) in bodies {
            if !serde_json::from_str::<Body>(&body).is_ok_and(|body| body.is_consistent()) {
                return Err(invalid(format!(
                    "Its template {name} refers to items it doesn't have."
                )));
            }
        }
        let count = |table: &str| format!("SELECT count(*) FROM {table}");
        let mut summary = BackupSummary {
            templates: 0,
            projects: 0,
            checkpoints: 0,
            resources: 0,
            profiles: 0,
        };
        for (table, slot) in [
            ("templates", &mut summary.templates),
            ("projects", &mut summary.projects),
            ("checkpoints", &mut summary.checkpoints),
            ("resources", &mut summary.resources),
            ("profiles", &mut summary.profiles),
        ] {
            *slot = sqlx::query_scalar(AssertSqlSafe(count(table)))
                .fetch_one(&mut *tx)
                .await?;
        }
        if apply {
            tx.commit().await?;
            self.clear_index();
        }
        Ok(summary)
    }

    /// Each column with the SQL of its default, or NULL.
    // `AssertSqlSafe` marks the SQL built in this file: every name in it comes from the schema.
    async fn columns(&self, table: &str) -> Result<Vec<(String, String)>> {
        let columns: Vec<(String, Option<String>)> =
            sqlx::query_as("SELECT name, dflt_value FROM pragma_table_info(?)")
                .bind(table)
                .fetch_all(&self.db)
                .await?;
        Ok(columns
            .into_iter()
            .map(|(name, default)| (name, default.unwrap_or_else(|| "NULL".into())))
            .collect())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        launch::{ActionForm, Item, Kind, ProfileForm, State},
        library::{
            Pin, Status,
            tests::{FakePlatform, folder, new_project, open},
        },
    };
    use tempfile::TempDir;

    #[tokio::test]
    async fn a12_an_invalid_backup_changes_nothing_and_a_valid_one_launches_nothing() {
        let dir = TempDir::new().unwrap();
        let platform = FakePlatform::default();
        let library = open(&dir, &platform).await;
        let root = folder(&dir, "Été à Paris");
        let id = library
            .create_project(new_project(&root), "Fix login")
            .await
            .unwrap();
        library
            .save_checkpoint(
                id,
                "Registration works",
                "Fix login",
                Status::Paused,
                "",
                Pin::No,
            )
            .await
            .unwrap();
        let settings = Settings {
            theme: Theme::Light,
            lighting: Lighting::LocalTime,
            ..Settings::default()
        };
        library.save_settings(settings.clone()).await.unwrap();
        fs::write(root.join("site.exe"), "").unwrap();
        let command = Item {
            name: "Site".into(),
            kind: Kind::Command,
            target: "site.exe".into(),
            app: None,
            args: Json(vec!["--port".into(), "4000".into()]),
            folder: ".".into(),
        };
        let link = Item {
            name: "Docs".into(),
            kind: Kind::Link,
            target: "https://example.com/".into(),
            ..command.clone()
        };
        let actions = [command, link]
            .into_iter()
            .map(|item| ActionForm {
                id: None,
                resource_id: None,
                item,
            })
            .collect();
        let form = ProfileForm {
            name: "Development".into(),
            is_default: true,
            actions,
        };
        library.save_profile(id, None, form).await.unwrap();
        let review = library.resume(id, None, None, false).await.unwrap();
        let action = review[0].action_id;
        library
            .approve_command(id, action, review[0].command.clone().unwrap())
            .await
            .unwrap();
        let file = dir.path().join("backup.json");
        library.export_backup(&file).await.unwrap();
        let text = fs::read_to_string(&file).unwrap();
        assert!(text.contains("Registration works") && text.contains("\"approved\": null"));

        // Everything after the export is undone by the restore.
        library.remove_project(id).await.unwrap();
        library.save_settings(Settings::default()).await.unwrap();

        let broken = |name: &str, content: String| {
            let file = dir.path().join(name);
            fs::write(&file, content).unwrap();
            file
        };
        let invalid = [
            broken("empty.json", String::new()),
            broken(
                "other.json",
                r#"{"format":"Other","version":1,"exportedAt":0,"tables":{}}"#.into(),
            ),
            broken(
                "newer.json",
                text.replace("\"version\": 4", "\"version\": 5"),
            ),
            broken("status.json", text.replace("\"paused\"", "\"sleeping\"")),
            broken(
                "orphan.json",
                text.replace(&format!("\"project_id\": {id}"), "\"project_id\": 99"),
            ),
            broken("settings.json", text.replace("light", "purple")),
            broken("extra.json", text.replace("\"actions\"", "\"secrets\"")),
        ];
        for file in &invalid {
            for apply in [false, true] {
                let result = library.restore_backup(file, apply).await;
                assert!(
                    matches!(result, Err(AppError::Backup(_))),
                    "{file:?}: {result:?}"
                );
            }
        }
        assert!(library.projects().await.unwrap().is_empty());
        assert_eq!(library.settings().await.unwrap(), Settings::default());

        let summary = BackupSummary {
            templates: 0,
            projects: 1,
            checkpoints: 2,
            resources: 0,
            profiles: 1,
        };
        assert_eq!(library.restore_backup(&file, false).await.unwrap(), summary);
        assert!(library.projects().await.unwrap().is_empty());
        assert_eq!(library.restore_backup(&file, true).await.unwrap(), summary);

        let project = library.projects().await.unwrap().remove(0);
        assert_eq!((project.id, project.status), (id, Status::Paused));
        assert_eq!(project.next_step.as_deref(), Some("Fix login"));
        assert_eq!(library.settings().await.unwrap(), settings);
        let copies = fs::read_dir(dir.path()).unwrap().flatten();
        assert!(
            copies
                .into_iter()
                .any(|f| f.file_name().to_string_lossy().contains("before-restore"))
        );

        // Restored actions wait for a review, and the command for a new approval.
        let review = library.resume(id, None, None, false).await.unwrap();
        let states: Vec<_> = review.iter().map(|item| item.state).collect();
        assert_eq!(states, [State::Blocked, State::Ready]);
        assert!(review[0].command.is_some() && review[1].message.is_some());
        library.resume(id, None, None, true).await.unwrap();
        assert_eq!(platform.calls().len(), 1, "only the link ran");
        let again = library.resume(id, None, None, false).await.unwrap();
        assert!(again[1].message.is_none(), "one review is enough");
    }
}
