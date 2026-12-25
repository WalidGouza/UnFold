//! What UnFold remembers about a project. What the user said and what the files say are kept
//! apart: neither ever replaces the other, and only the second one can be forgotten in one go.

use std::path::Path;

use serde::{Deserialize, Serialize};
use sqlx::{SqliteConnection, types::Json};

use crate::{
    error::{AppError, Result},
    extract::{EXTRACTOR, Excerpt, Level, MAX_FILES, document},
    identify::{declared, is_manifest, known},
    inventory::{Look, file_names, look},
    library::{Library, now_ms},
};

const MAX_TEXT: usize = 500;
pub(crate) const MOVED: &str = "The project folder changed. Close this and open it again.";
const CHANGED: &str = "A file changed since you reviewed it. Preview the files again.";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, sqlx::Type)]
#[serde(rename_all = "lowercase")]
#[sqlx(rename_all = "lowercase")]
pub enum FactKind {
    Purpose,
    Component,
    /// Only the user can say this. UnFold never guesses one.
    Constraint,
}

/// What one excerpt says, taken from it word for word or from its list of dependencies.
#[derive(Debug, PartialEq, Serialize)]
pub struct Claim {
    pub kind: FactKind,
    /// The folder of a component. Empty is the project folder.
    pub about: String,
    pub text: String,
    /// The excerpt it comes from.
    pub place: String,
}

#[derive(Debug, PartialEq, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct Fact {
    pub id: i64,
    pub kind: FactKind,
    pub about: String,
    pub text: String,
    pub updated_at: i64,
}

/// A claim with the file it comes from.
#[derive(Debug, PartialEq, Serialize, sqlx::FromRow)]
pub struct Sourced {
    pub id: i64,
    pub kind: FactKind,
    pub about: String,
    pub text: String,
    pub path: String,
    pub place: String,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct Reference {
    pub path: String,
    pub places: Json<Vec<String>>,
    pub read_at: i64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Analysis {
    pub level: Level,
    /// The last review or refresh.
    pub observed_at: i64,
    /// Read by an earlier version of UnFold, which may have understood less.
    pub outdated: bool,
    pub sources: Vec<Reference>,
    pub claims: Vec<Sourced>,
}

#[derive(Debug, Serialize)]
pub struct Memory {
    pub facts: Vec<Fact>,
    pub analysis: Option<Analysis>,
}

/// A reviewed file: the version the user saw, and the excerpts they kept.
#[derive(Debug, Clone, Deserialize)]
pub struct Approved {
    pub path: String,
    pub fingerprint: String,
    pub places: Vec<String>,
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Freshness {
    Current,
    Changed,
    Deleted,
    Excluded,
    /// Can't tell, as with an unplugged drive.
    Unreachable,
}

/// The first paragraph of prose, without titles, badges, lists, tables or code.
pub(crate) fn first_paragraph(text: &str) -> Option<String> {
    let mut code_block = false;
    let mut words: Vec<&str> = Vec::new();
    for line in text.lines().map(str::trim) {
        code_block ^= line.starts_with("```");
        let prose = !code_block
            && !line.is_empty()
            && ![
                "#", "[!", "!", "<", "|", ">", "- ", "* ", "```", "===", "---",
            ]
            .iter()
            .any(|mark| line.starts_with(mark));
        if prose {
            words.extend(line.split_whitespace());
        } else if !words.is_empty() {
            break;
        }
    }
    (!words.is_empty()).then(|| words.join(" ").chars().take(MAX_TEXT).collect())
}

/// What the excerpts of one file say about the project or its folder. Fixed rules, no model.
pub fn claims(path: &str, excerpts: &[Excerpt]) -> Vec<Claim> {
    let (folder, name) = path.rsplit_once('/').unwrap_or(("", path));
    let name = name.to_lowercase();
    let claim = |kind, about: &str, text: String, place: &str| Claim {
        kind,
        about: about.into(),
        text,
        place: place.into(),
    };
    // At the top, a description is about the whole project.
    let described = |text, place: &str| match folder {
        "" => claim(FactKind::Purpose, "", text, place),
        _ => claim(FactKind::Component, folder, text, place),
    };
    if name.starts_with("readme") {
        return excerpts
            .iter()
            .find_map(|part| Some(described(first_paragraph(&part.text)?, &part.place)))
            .into_iter()
            .collect();
    }
    let Some(part) = excerpts.first().filter(|_| is_manifest(path)) else {
        return Vec::new();
    };
    let line = |label: &str| part.text.lines().find_map(|line| line.strip_prefix(label));
    let mut tools = vec![match name.as_str() {
        "package.json" => "Node.js",
        "cargo.toml" => "Rust",
        _ => "Python",
    }];
    let names = declared(path, &part.text).filter(|_| name.ends_with(".txt"));
    match &names {
        Some(names) => tools.extend(names.iter().filter_map(|name| known(name))),
        None => tools.extend(line("uses: ").into_iter().flat_map(|uses| uses.split(", "))),
    }
    let tools = tools.join(", ");
    match (line("description: "), folder) {
        (None, _) => vec![claim(FactKind::Component, folder, tools, &part.place)],
        (Some(text), "") => vec![
            described(text.into(), &part.place),
            claim(FactKind::Component, folder, tools, &part.place),
        ],
        (Some(text), _) => vec![described(format!("{text} ({tools})"), &part.place)],
    }
}

impl Library {
    /// Reads only the database, so it works offline and without the folder.
    pub async fn project_memory(&self, project_id: i64) -> Result<Memory> {
        let facts = sqlx::query_as(
            "SELECT id, kind, about, text, updated_at FROM project_facts
             WHERE project_id = ? ORDER BY kind = 'constraint', kind = 'component', about, id",
        )
        .bind(project_id)
        .fetch_all(&self.db)
        .await?;
        let found: Option<(Level, i64, i64)> = sqlx::query_as(
            "SELECT level, observed_at, extractor FROM analyses
             WHERE project_id = ? AND project_id IN (SELECT id FROM projects WHERE analysis)",
        )
        .bind(project_id)
        .fetch_optional(&self.db)
        .await?;
        let Some((level, observed_at, extractor)) = found else {
            let analysis = None;
            return Ok(Memory { facts, analysis });
        };
        let sources = sqlx::query_as(
            "SELECT path, places, read_at FROM analysis_sources WHERE project_id = ? ORDER BY id",
        )
        .bind(project_id)
        .fetch_all(&self.db)
        .await?;
        let claims = sqlx::query_as(
            "SELECT c.id, c.kind, c.about, c.text, s.path, c.place
             FROM claims c JOIN analysis_sources s ON s.id = c.source_id
             WHERE s.project_id = ? ORDER BY c.kind = 'component', c.about, c.id",
        )
        .bind(project_id)
        .fetch_all(&self.db)
        .await?;
        let analysis = Some(Analysis {
            level,
            observed_at,
            outdated: extractor < EXTRACTOR,
            sources,
            claims,
        });
        Ok(Memory { facts, analysis })
    }

    /// Compares the size and date of the remembered files. Their contents aren't opened.
    pub async fn check_sources(&self, project_id: i64) -> Result<Vec<(String, Freshness)>> {
        let root: String = sqlx::query_scalar("SELECT root_path FROM projects WHERE id = ?")
            .bind(project_id)
            .fetch_one(&self.db)
            .await?;
        let sources: Vec<(String, i64, i64)> = sqlx::query_as(
            "SELECT path, size, modified FROM analysis_sources
             WHERE project_id = ? AND project_id IN (SELECT id FROM projects WHERE analysis)
             ORDER BY id",
        )
        .bind(project_id)
        .fetch_all(&self.db)
        .await?;
        tokio::task::spawn_blocking(move || {
            let check = |(path, size, modified): (String, i64, i64)| {
                let state = match look(Path::new(&root), &path) {
                    Look::Deleted => Freshness::Deleted,
                    Look::Excluded => Freshness::Excluded,
                    Look::Unreachable => Freshness::Unreachable,
                    Look::Here(now) if (now.size, now.modified) == (Some(size), modified) => {
                        Freshness::Current
                    }
                    Look::Here(_) => Freshness::Changed,
                };
                (path, state)
            };
            sources.into_iter().map(check).collect()
        })
        .await
        .map_err(|_| AppError::Invalid("The check stopped unexpectedly. Try again."))
    }

    /// Calling this is the user's consent to remember exactly these reviewed excerpts: the facts
    /// in them, and where they are. The files are read again, so nothing the window says about
    /// their contents is trusted. Replaces the analysis before.
    pub async fn remember_analysis(
        &self,
        project_id: i64,
        shown: &str,
        level: Level,
        files: Vec<Approved>,
    ) -> Result<()> {
        if files.is_empty() || files.len() > MAX_FILES {
            return Err(AppError::Invalid("Keep excerpts from 1 to 50 files."));
        }
        let paths = files.iter().map(|file| file.path.clone()).collect();
        let read = move |root: &Path, path: String, bytes| {
            let entry = match look(root, &path) {
                Look::Here(entry) => Some(entry),
                _ => None,
            };
            // The review had a limit for all files together, so each one fits here.
            (
                document(root, path, bytes, level, &mut { usize::MAX }),
                entry,
            )
        };
        let found = self
            .read_included(project_id, shown, paths, level.bytes(), read)
            .await?;
        let (names, _) = self
            .reading(project_id, shown, |root, stop| file_names(root, stop))
            .await?;

        let mut tx = self.db.begin().await?;
        if !same_folder(&mut tx, project_id, shown).await? {
            return Err(AppError::Invalid(MOVED));
        }
        let now = now_ms();
        sqlx::query("DELETE FROM analyses WHERE project_id = ?")
            .bind(project_id)
            .execute(&mut *tx)
            .await?;
        sqlx::query(
            "INSERT INTO analyses (project_id, level, observed_at, extractor, known)
             VALUES (?, ?, ?, ?, ?)",
        )
        .bind(project_id)
        .bind(level)
        .bind(now)
        .bind(EXTRACTOR)
        .bind(Json(names))
        .execute(&mut *tx)
        .await?;
        for (file, (seen, entry)) in files.into_iter().zip(found) {
            let entry = entry.ok_or(AppError::Invalid(CHANGED))?;
            let known = |place: &String| seen.excerpts.iter().any(|part| part.place == *place);
            if seen.fingerprint != file.fingerprint
                || file.places.is_empty()
                || !file.places.iter().all(known)
            {
                return Err(AppError::Invalid(CHANGED));
            }
            let source = sqlx::query(
                "INSERT INTO analysis_sources
                     (project_id, path, fingerprint, size, modified, places, read_at, whole)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            )
            .bind(project_id)
            .bind(&file.path)
            .bind(&file.fingerprint)
            .bind(entry.size.unwrap_or(0))
            .bind(entry.modified)
            .bind(Json(&file.places))
            .bind(now)
            .bind(
                seen.excerpts
                    .iter()
                    .all(|part| file.places.contains(&part.place)),
            )
            .execute(&mut *tx)
            .await?
            .last_insert_rowid();
            let mut claims = seen.claims;
            claims.retain(|claim| file.places.contains(&claim.place));
            insert_claims(&mut tx, source, claims).await?;
        }
        tx.commit().await?;
        self.clear_index();
        Ok(())
    }

    /// Removes everything taken from files. What the user said, notes and launch settings stay.
    /// Also takes back the agreement to send files online.
    pub async fn forget_analysis(&self, project_id: i64) -> Result<()> {
        let mut tx = self.db.begin().await?;
        for query in [
            "DELETE FROM analyses WHERE project_id = ?",
            "UPDATE projects SET files_online = 0 WHERE id = ?",
        ] {
            sqlx::query(query)
                .bind(project_id)
                .execute(&mut *tx)
                .await?;
        }
        tx.commit().await?;
        self.clear_index();
        Ok(())
    }

    /// The project folder, unless the user turned the analysis of this project off.
    pub(crate) async fn analysis_root(&self, project_id: i64) -> Result<String> {
        let root = self.active_root(project_id).await?;
        let on: bool = sqlx::query_scalar("SELECT analysis FROM projects WHERE id = ?")
            .bind(project_id)
            .fetch_one(&self.db)
            .await?;
        if !on {
            return Err(AppError::Invalid(
                "Analysis is off for this project. Turn it on in Intelligence first.",
            ));
        }
        Ok(root)
    }

    /// Turning it off also ends what is running. It is saved first, so nothing can start between.
    pub async fn set_analysis(&self, project_id: i64, on: bool) -> Result<()> {
        self.active_root(project_id).await?;
        sqlx::query("UPDATE projects SET analysis = ? WHERE id = ?")
            .bind(on)
            .bind(project_id)
            .execute(&self.db)
            .await?;
        if !on {
            self.stop_inventory();
            self.stop_recap();
            self.clear_index();
        }
        Ok(())
    }

    /// Takes back the approval of one file, with what it said. The others stay approved.
    pub async fn revoke_source(&self, project_id: i64, path: &str) -> Result<()> {
        let mut tx = self.db.begin().await?;
        let gone = sqlx::query("DELETE FROM analysis_sources WHERE project_id = ? AND path = ?")
            .bind(project_id)
            .bind(path)
            .execute(&mut *tx)
            .await?;
        if gone.rows_affected() == 0 {
            return Err(AppError::Invalid("This file was already removed."));
        }
        for query in [
            // A new revision: what was read with the old one can't be used any more.
            "UPDATE analyses SET observed_at = observed_at + 1 WHERE project_id = ?",
            "DELETE FROM analyses WHERE project_id = ?
             AND project_id NOT IN (SELECT project_id FROM analysis_sources)",
        ] {
            sqlx::query(query)
                .bind(project_id)
                .execute(&mut *tx)
                .await?;
        }
        tx.commit().await?;
        self.stop_inventory();
        self.stop_recap();
        self.clear_index();
        Ok(())
    }

    pub async fn add_fact(
        &self,
        project_id: i64,
        kind: FactKind,
        about: &str,
        text: &str,
    ) -> Result<()> {
        self.active_root(project_id).await?;
        let about = about.trim().replace('\\', "/");
        let about = match kind {
            FactKind::Component => about.trim_matches('/'),
            _ => "",
        };
        if about.chars().count() > MAX_TEXT {
            return Err(AppError::Invalid("This folder name is too long."));
        }
        sqlx::query(
            "INSERT INTO project_facts (project_id, kind, about, text, updated_at)
             VALUES (?, ?, ?, ?, ?)",
        )
        .bind(project_id)
        .bind(kind)
        .bind(about)
        .bind(fact_text(text)?)
        .bind(now_ms())
        .execute(&self.db)
        .await
        .map_err(|error| match error.as_database_error() {
            Some(db) if db.is_unique_violation() => {
                AppError::Invalid("You already said something about this. Edit that instead.")
            }
            _ => error.into(),
        })?;
        Ok(())
    }

    pub async fn edit_fact(&self, project_id: i64, fact_id: i64, text: &str) -> Result<()> {
        self.active_root(project_id).await?;
        let changed = sqlx::query(
            "UPDATE project_facts SET text = ?, updated_at = ? WHERE id = ? AND project_id = ?",
        )
        .bind(fact_text(text)?)
        .bind(now_ms())
        .bind(fact_id)
        .bind(project_id)
        .execute(&self.db)
        .await?;
        if changed.rows_affected() == 0 {
            return Err(AppError::Invalid("This fact was removed."));
        }
        Ok(())
    }

    pub async fn remove_fact(&self, project_id: i64, fact_id: i64) -> Result<()> {
        sqlx::query("DELETE FROM project_facts WHERE id = ? AND project_id = ?")
            .bind(fact_id)
            .bind(project_id)
            .execute(&self.db)
            .await?;
        Ok(())
    }
}

/// Whether the project is still at `shown`. Asked inside the transaction that saves, because it
/// may have moved while its files were read.
pub(crate) async fn same_folder(
    db: &mut SqliteConnection,
    project_id: i64,
    shown: &str,
) -> Result<bool> {
    Ok(sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM projects WHERE id = ? AND root_path = ? AND NOT archived AND analysis)",
    )
    .bind(project_id)
    .bind(shown)
    .fetch_one(db)
    .await?)
}

pub(crate) async fn insert_claims(
    db: &mut SqliteConnection,
    source_id: i64,
    claims: Vec<Claim>,
) -> Result<()> {
    for claim in claims {
        sqlx::query(
            "INSERT INTO claims (source_id, kind, about, text, place) VALUES (?, ?, ?, ?, ?)",
        )
        .bind(source_id)
        .bind(claim.kind)
        .bind(claim.about)
        .bind(claim.text)
        .bind(claim.place)
        .execute(&mut *db)
        .await?;
    }
    Ok(())
}

fn fact_text(text: &str) -> Result<&str> {
    let text = text.trim();
    if text.is_empty() || text.chars().count() > MAX_TEXT {
        return Err(AppError::Invalid("Write between 1 and 500 characters."));
    }
    Ok(text)
}

#[cfg(test)]
mod tests {
    use std::{fs, path::PathBuf};

    use tempfile::TempDir;

    use super::*;
    use crate::{
        extract::Document,
        library::tests::{FakePlatform, folder, new_project, open},
    };

    const PACKAGE: &str =
        r#"{"name":"shop","description":"A shop for tea.","dependencies":{"react":"19"}}"#;

    /// A project with a readme and a package file.
    async fn shop(dir: &TempDir) -> (Library, i64, PathBuf, String) {
        let library = open(dir, &FakePlatform::default()).await;
        let root = folder(dir, "Été");
        let readme = "# Shop\n\n[![ok](x)](y)\nSells tea\nonline.\n\nMore.\n\n## Setup\nsentinel\n";
        fs::write(root.join("README.md"), readme).unwrap();
        fs::write(root.join("package.json"), PACKAGE).unwrap();
        let id = library.create_project(new_project(&root), "Test expiry");
        let id = id.await.unwrap();
        let shown = library.projects().await.unwrap()[0].root_path.clone();
        (library, id, root, shown)
    }

    async fn preview(library: &Library, id: i64, shown: &str) -> Vec<Document> {
        let paths = vec!["README.md".into(), "package.json".into()];
        let found = library.preview_sources(id, shown, paths, Level::Standard);
        found.await.unwrap()
    }

    fn approve(documents: &[Document]) -> Vec<Approved> {
        let approve = |file: &Document| Approved {
            path: file.path.clone(),
            fingerprint: file.fingerprint.clone(),
            places: file
                .excerpts
                .iter()
                .map(|part| part.place.clone())
                .collect(),
        };
        documents.iter().map(approve).collect()
    }

    fn said(memory: &Memory) -> Vec<(&str, &str, &str)> {
        let claims = &memory.analysis.as_ref().unwrap().claims;
        let short = |claim: &'_ Sourced| (claim.path.clone(), claim.place.clone());
        assert!(
            claims
                .iter()
                .all(|claim| short(claim) != Default::default())
        );
        claims
            .iter()
            .map(|claim| {
                (
                    claim.path.as_str(),
                    claim.about.as_str(),
                    claim.text.as_str(),
                )
            })
            .collect()
    }

    async fn rows(library: &Library) -> i64 {
        let count =
            "SELECT (SELECT count(*) FROM analyses) + (SELECT count(*) FROM analysis_sources)
                     + (SELECT count(*) FROM claims)";
        sqlx::query_scalar(count)
            .fetch_one(&library.db)
            .await
            .unwrap()
    }

    #[test]
    fn claims_come_from_descriptions_and_dependencies_only() {
        let part = |text: &str| Excerpt {
            place: "here".into(),
            text: text.into(),
            cut: false,
        };
        let found = |path: &str, text: &str| -> Vec<_> {
            let found = claims(path, &[part(text)]);
            found
                .into_iter()
                .map(|c| (c.kind, c.about, c.text))
                .collect()
        };
        use FactKind::*;
        assert_eq!(found("notes.md", "This app must be free."), []);
        assert_eq!(found("README.md", "# Title\n- list\n```\ncode\n```"), []);
        assert_eq!(
            found("api/README.md", "# Api\nServes   data."),
            [(Component, "api".into(), "Serves data.".into())]
        );
        assert_eq!(
            found(
                "api/Cargo.toml",
                "name: x\ndescription: Serves\nuses: Axum, SQLx"
            ),
            [(Component, "api".into(), "Serves (Rust, Axum, SQLx)".into())]
        );
        assert_eq!(
            found("requirements.txt", "django==5\nleft"),
            [(Component, String::new(), "Python, Django".into())]
        );
    }

    #[tokio::test]
    async fn f06_a_correction_survives_a_refresh_and_forgetting_keeps_the_rest() {
        let dir = TempDir::new().unwrap();
        let (library, id, root, shown) = shop(&dir).await;
        let seen = preview(&library, id, &shown).await;
        assert_eq!(rows(&library).await, 0, "a preview stores nothing");
        let remember = |files| library.remember_analysis(id, &shown, Level::Standard, files);
        remember(approve(&seen)).await.unwrap();
        library
            .add_fact(id, FactKind::Purpose, "ignored", " Sells coffee. ")
            .await
            .unwrap();
        let again = library.add_fact(id, FactKind::Purpose, "", "Other").await;
        assert!(matches!(again, Err(AppError::Invalid(_))));
        for text in ["Offline first", "No accounts"] {
            let added = library.add_fact(id, FactKind::Constraint, "", text);
            added.await.unwrap();
        }

        // Reopened, without the folder.
        drop(library);
        let away = dir.path().join("away");
        fs::rename(&root, &away).unwrap();
        let library = open(&dir, &FakePlatform::default()).await;
        let memory = library.project_memory(id).await.unwrap();
        let expected = [
            ("README.md", "", "Sells tea online."),
            ("package.json", "", "A shop for tea."),
            ("package.json", "", "Node.js, React"),
        ];
        assert_eq!(said(&memory), expected);
        let analysis = memory.analysis.unwrap();
        assert_eq!(analysis.claims[0].place, "lines 1–7");
        assert!(!analysis.outdated && analysis.observed_at > 0);
        assert_eq!(memory.facts[0].text, "Sells coffee.");
        assert_eq!(memory.facts.len(), 3);
        let states = library.check_sources(id).await.unwrap();
        assert!(
            states
                .iter()
                .all(|(_, state)| *state == Freshness::Unreachable)
        );

        // The documentation changes: what was approved no longer matches, and nothing is lost.
        fs::rename(&away, &root).unwrap();
        fs::write(root.join("README.md"), "# Shop\nSells books and maps.\n").unwrap();
        let states = library.check_sources(id).await.unwrap();
        assert_eq!(
            (&states[0].1, &states[1].1),
            (&Freshness::Changed, &Freshness::Current)
        );
        let remember = |files| library.remember_analysis(id, &shown, Level::Standard, files);
        let old = remember(approve(&seen)).await;
        assert!(matches!(old, Err(AppError::Invalid(CHANGED))));
        assert_eq!(said(&library.project_memory(id).await.unwrap()), expected);

        // Refreshed, with the package file left out.
        let seen = preview(&library, id, &shown).await;
        remember(approve(&seen[..1])).await.unwrap();
        let memory = library.project_memory(id).await.unwrap();
        assert_eq!(said(&memory), [("README.md", "", "Sells books and maps.")]);
        assert_eq!(memory.facts[0].text, "Sells coffee.");

        library.forget_analysis(id).await.unwrap();
        drop(library);
        let library = open(&dir, &FakePlatform::default()).await;
        assert_eq!(rows(&library).await, 0);
        let memory = library.project_memory(id).await.unwrap();
        assert!(memory.analysis.is_none() && memory.facts.len() == 3);
        let note = library.projects().await.unwrap().remove(0).next_step;
        assert_eq!(note.as_deref(), Some("Test expiry"));
        assert!(root.join("README.md").exists());

        let fact = memory.facts[0].id;
        library.edit_fact(id, fact, "Sells maps").await.unwrap();
        assert!(library.edit_fact(id + 1, fact, "x").await.is_err());
        library.remove_fact(id + 1, fact).await.unwrap();
        assert_eq!(
            library.project_memory(id).await.unwrap().facts[0].text,
            "Sells maps"
        );
        library.remove_fact(id, fact).await.unwrap();
        assert_eq!(library.project_memory(id).await.unwrap().facts.len(), 2);
    }

    #[tokio::test]
    async fn f06_only_approved_places_are_kept_and_never_their_text() {
        let dir = TempDir::new().unwrap();
        let (library, id, _, shown) = shop(&dir).await;
        let mut files = approve(&preview(&library, id, &shown).await);
        // The description is left out, so nothing is said from it.
        files[0].places.remove(0);
        let remember = |files| library.remember_analysis(id, &shown, Level::Standard, files);
        remember(files.clone()).await.unwrap();
        let memory = library.project_memory(id).await.unwrap();
        assert!(said(&memory).iter().all(|(path, ..)| *path != "README.md"));
        let sources = &memory.analysis.unwrap().sources;
        assert_eq!(sources[0].places.0, ["lines 9–10"]);
        library.db.close().await;
        for file in fs::read_dir(dir.path()).unwrap().flatten() {
            if file.path().is_file() {
                let bytes = fs::read(file.path()).unwrap();
                assert!(
                    !bytes.windows(8).any(|part| part == b"sentinel"),
                    "{file:?}"
                );
            }
        }

        let library = open(&dir, &FakePlatform::default()).await;
        let remember = |files| library.remember_analysis(id, &shown, Level::Standard, files);
        let mut wrong = files.clone();
        wrong[0].places.push("lines 90–99".into());
        assert!(remember(wrong).await.is_err());
        files[0].path = "../outside.md".into();
        assert!(remember(files).await.is_err());
        assert!(remember(Vec::new()).await.is_err());
    }

    #[tokio::test]
    async fn f06_a_relink_a_restore_and_a_removal_end_the_analysis() {
        let dir = TempDir::new().unwrap();
        let (library, id, root, shown) = shop(&dir).await;
        let files = approve(&preview(&library, id, &shown).await);
        let remember = || library.remember_analysis(id, &shown, Level::Standard, files.clone());
        library
            .add_fact(id, FactKind::Component, r"\src\api\", "Server")
            .await
            .unwrap();

        // Saving the same folder changes nothing.
        remember().await.unwrap();
        library
            .update_project(id, new_project(&root))
            .await
            .unwrap();
        assert!(rows(&library).await > 0);
        let other = folder(&dir, "Other");
        library
            .update_project(id, new_project(&other))
            .await
            .unwrap();
        assert_eq!(rows(&library).await, 0);
        assert!(
            remember().await.is_err(),
            "the window still shows the old folder"
        );
        library
            .update_project(id, new_project(&root))
            .await
            .unwrap();
        assert_eq!(rows(&library).await, 0, "going back needs consent again");

        remember().await.unwrap();
        let backup = dir.path().join("backup.json");
        library.export_backup(&backup).await.unwrap();
        let text = fs::read_to_string(&backup).unwrap();
        assert!(text.contains("Server") && !text.contains("Sells tea"));
        library.restore_backup(&backup, true).await.unwrap();
        assert_eq!(rows(&library).await, 0);
        let facts = library.project_memory(id).await.unwrap().facts;
        assert_eq!(
            (facts[0].about.as_str(), facts[0].text.as_str()),
            ("src/api", "Server")
        );

        remember().await.unwrap();
        library.set_archived(id, true).await.unwrap();
        library.remove_project(id).await.unwrap();
        assert_eq!(rows(&library).await, 0);
        assert!(library.project_memory(id).await.unwrap().facts.is_empty());
    }

    #[tokio::test]
    async fn s02_analysis_off_reads_nothing_and_leaves_manual_work() {
        let dir = TempDir::new().unwrap();
        let (library, id, _root, shown) = shop(&dir).await;
        let files = approve(&preview(&library, id, &shown).await);
        let remember = || library.remember_analysis(id, &shown, Level::Standard, files.clone());
        remember().await.unwrap();
        library
            .add_fact(id, FactKind::Constraint, "", "Offline")
            .await
            .unwrap();
        library.set_analysis(id, false).await.unwrap();

        let paths = || vec!["README.md".to_owned()];
        let off = [
            library.project_overview(id, &shown).await.err(),
            library
                .preview_sources(id, &shown, paths(), Level::Quick)
                .await
                .err(),
            library
                .read_manifests(id, &shown, vec!["package.json".into()])
                .await
                .err(),
            library
                .inventory(id, &shown, String::new(), |_| {})
                .await
                .err(),
            library.refresh_analysis(id, &shown, false).await.err(),
            remember().await.err(),
        ];
        for error in off {
            let error = error.expect("refused").to_string();
            assert!(error.contains("Analysis is off"), "{error}");
        }
        assert!(library.check_sources(id).await.unwrap().is_empty());
        let memory = library.project_memory(id).await.unwrap();
        assert!(memory.analysis.is_none());
        assert_eq!(memory.facts[0].text, "Offline");
        library
            .add_fact(id, FactKind::Constraint, "", "Free")
            .await
            .unwrap();
        assert_eq!(library.checkpoints(id).await.unwrap().len(), 1);

        // Off survives a backup.
        let backup = dir.path().join("backup.json");
        library.export_backup(&backup).await.unwrap();
        library.set_analysis(id, true).await.unwrap();
        assert!(library.project_memory(id).await.unwrap().analysis.is_some());
        library.restore_backup(&backup, true).await.unwrap();
        assert!(!library.projects().await.unwrap()[0].analysis);
    }
}
