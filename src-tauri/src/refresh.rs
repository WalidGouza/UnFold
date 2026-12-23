//! Brings what UnFold remembers from files up to date. Everything is read first and kept aside.
//! It is then published in one step, and only if the project, the analysis and the files are
//! still the ones it started from. Otherwise what was remembered stays as it was.

use std::{
    collections::HashSet,
    path::Path,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
};

use serde::Serialize;
use sqlx::types::Json;

use crate::{
    error::{AppError, Result},
    extract::{EXTRACTOR, Level, document},
    inventory::{Look, file_names, look, read_one},
    library::{Library, now_ms},
    memory::{Claim, MOVED, insert_claims, same_folder},
};

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Outcome {
    Updated,
    Unchanged,
    /// It changed, and the user had left out some of its excerpts. Which ones to leave out now
    /// is theirs to say, so what it said before stays.
    Review,
    /// Its folder was listed and it wasn't there. What it said is removed.
    Deleted,
    /// A rule skips it now. What it said is removed.
    Excluded,
    /// It couldn't be reached or read. What it said before stays.
    Failed,
}

#[derive(Debug, Serialize)]
pub struct Refreshed {
    pub files: Vec<(String, Outcome)>,
    /// Readable files that weren't there at the last review. None of them was opened.
    pub added: Vec<String>,
    /// The folder has more than one list can hold, so `added` may miss some.
    pub partial: bool,
}

/// The file names at the last review, if they were recorded.
type Known = Option<Json<HashSet<String>>>;

/// A remembered file, as the last analysis or refresh left it.
#[derive(sqlx::FromRow)]
struct Remembered {
    id: i64,
    path: String,
    fingerprint: String,
    size: i64,
    modified: i64,
    places: Json<Vec<String>>,
    whole: bool,
}

struct Update {
    id: i64,
    fingerprint: String,
    size: i64,
    modified: i64,
    places: Vec<String>,
    claims: Vec<Claim>,
}

/// What a refresh found, before anything is saved.
struct Staged {
    /// The analysis it started from.
    observed_at: i64,
    stop: Arc<AtomicBool>,
    updates: Vec<Update>,
    retired: Vec<i64>,
    names: Vec<String>,
    result: Refreshed,
}

/// Reads one file again if it needs to. `trust` believes an unchanged size and date.
fn compare(root: &Path, file: &Remembered, level: Level, trust: bool) -> (Outcome, Option<Update>) {
    let entry = match look(root, &file.path) {
        Look::Here(entry) => entry,
        Look::Deleted => return (Outcome::Deleted, None),
        Look::Excluded => return (Outcome::Excluded, None),
        Look::Unreachable => return (Outcome::Failed, None),
    };
    let size = entry.size.unwrap_or(0);
    if trust && (size, entry.modified) == (file.size, file.modified) {
        return (Outcome::Unchanged, None);
    }
    let bytes = read_one(root, &file.path, level.bytes());
    let now = document(root, file.path.clone(), bytes, level, &mut { usize::MAX });
    if now.problem.is_some() {
        return (Outcome::Failed, None);
    }
    let all: Vec<String> = now.excerpts.into_iter().map(|part| part.place).collect();
    let same = now.fingerprint == file.fingerprint;
    let places = if same && file.places.iter().all(|place| all.contains(place)) {
        file.places.0.clone()
    } else if file.whole {
        all
    } else {
        return (Outcome::Review, None);
    };
    let mut claims = now.claims;
    claims.retain(|claim| places.contains(&claim.place));
    let update = Update {
        id: file.id,
        fingerprint: now.fingerprint,
        size,
        modified: entry.modified,
        places,
        claims,
    };
    let outcome = if same {
        Outcome::Unchanged
    } else {
        Outcome::Updated
    };
    (outcome, Some(update))
}

impl Library {
    /// Reads the remembered files that changed, and no other. `verify` reads all of them, for a
    /// change that kept the size and the date.
    pub async fn refresh_analysis(
        &self,
        project_id: i64,
        shown: &str,
        verify: bool,
    ) -> Result<Refreshed> {
        let staged = self.stage_refresh(project_id, shown, verify).await?;
        self.publish_refresh(project_id, shown, staged).await
    }

    async fn stage_refresh(&self, project_id: i64, shown: &str, verify: bool) -> Result<Staged> {
        let found: Option<(Level, i64, i64, Known)> = sqlx::query_as(
            "SELECT level, observed_at, extractor, known FROM analyses WHERE project_id = ?",
        )
        .bind(project_id)
        .fetch_optional(&self.db)
        .await?;
        let (level, observed_at, extractor, known) =
            found.ok_or(AppError::Invalid("There is nothing to refresh."))?;
        let files: Vec<Remembered> = sqlx::query_as(
            "SELECT id, path, fingerprint, size, modified, places, whole
             FROM analysis_sources WHERE project_id = ? ORDER BY id",
        )
        .bind(project_id)
        .fetch_all(&self.db)
        .await?;

        self.reading(project_id, shown, move |root, stop| {
            // Fails here when the whole folder can't be reached, before anything is judged missing.
            let (names, partial) = file_names(root, stop)?;
            let mut staged = Staged {
                observed_at,
                stop: stop.clone(),
                updates: Vec::new(),
                retired: Vec::new(),
                result: Refreshed {
                    files: Vec::new(),
                    added: match &known {
                        Some(known) => names
                            .iter()
                            .filter(|name| !known.contains(*name))
                            .cloned()
                            .collect(),
                        None => Vec::new(),
                    },
                    partial,
                },
                names,
            };
            // A newer UnFold may find more in the same file.
            let trust = !verify && extractor == EXTRACTOR;
            for file in files {
                if stop.load(Ordering::Relaxed) {
                    return Err(AppError::Cancelled);
                }
                let (mut outcome, update) = compare(root, &file, level, trust);
                match (outcome, update) {
                    (Outcome::Deleted | Outcome::Excluded, _) => staged.retired.push(file.id),
                    (_, Some(update)) => {
                        // Still the version that was read? If not, the next refresh gets it.
                        match look(root, &file.path) {
                            Look::Here(now)
                                if (now.size, now.modified)
                                    == (Some(update.size), update.modified) =>
                            {
                                staged.updates.push(update);
                            }
                            _ => outcome = Outcome::Failed,
                        }
                    }
                    _ => {}
                }
                staged.result.files.push((file.path, outcome));
            }
            Ok(staged)
        })
        .await
    }

    async fn publish_refresh(
        &self,
        project_id: i64,
        shown: &str,
        staged: Staged,
    ) -> Result<Refreshed> {
        let mut tx = self.db.begin().await?;
        if staged.stop.load(Ordering::Relaxed) {
            return Err(AppError::Cancelled);
        }
        if !same_folder(&mut tx, project_id, shown).await? {
            return Err(AppError::Invalid(MOVED));
        }
        let now = now_ms();
        // Files that couldn't be read again may still need the newer rules.
        let done = !staged
            .result
            .files
            .iter()
            .any(|(_, outcome)| matches!(outcome, Outcome::Failed | Outcome::Review));
        let current = sqlx::query(
            "UPDATE analyses SET observed_at = max(?, observed_at + 1), known = ifnull(known, ?),
                                 extractor = iif(?, ?, extractor)
             WHERE project_id = ? AND observed_at = ?",
        )
        .bind(now)
        .bind(Json(&staged.names))
        .bind(done)
        .bind(EXTRACTOR)
        .bind(project_id)
        .bind(staged.observed_at)
        .execute(&mut *tx)
        .await?;
        if current.rows_affected() == 0 {
            return Err(AppError::Invalid(
                "What UnFold remembers changed during the refresh. Refresh again.",
            ));
        }
        for id in staged.retired {
            sqlx::query("DELETE FROM analysis_sources WHERE id = ?")
                .bind(id)
                .execute(&mut *tx)
                .await?;
        }
        for update in staged.updates {
            sqlx::query(
                "UPDATE analysis_sources
                 SET fingerprint = ?, size = ?, modified = ?, read_at = ?, places = ? WHERE id = ?",
            )
            .bind(update.fingerprint)
            .bind(update.size)
            .bind(update.modified)
            .bind(now)
            .bind(Json(update.places))
            .bind(update.id)
            .execute(&mut *tx)
            .await?;
            sqlx::query("DELETE FROM claims WHERE source_id = ?")
                .bind(update.id)
                .execute(&mut *tx)
                .await?;
            insert_claims(&mut tx, update.id, update.claims).await?;
        }
        tx.commit().await?;
        Ok(staged.result)
    }
}

#[cfg(test)]
mod tests {
    use std::{
        fs,
        path::PathBuf,
        time::{Duration, SystemTime},
    };

    use tempfile::TempDir;

    use super::*;
    use crate::{
        library::tests::{FakePlatform, folder, new_project, open},
        memory::{Approved, FactKind, Freshness},
    };

    struct Fixture {
        _dir: TempDir,
        library: Library,
        id: i64,
        root: PathBuf,
        shown: String,
    }

    /// Remembers all of `files`, each a path and its text.
    async fn remembered(files: &[(String, String)], others: usize) -> Fixture {
        let dir = TempDir::new().unwrap();
        let library = open(&dir, &FakePlatform::default()).await;
        let root = folder(&dir, "Été");
        for n in 0..others {
            write(&root, &format!("src/{}/{n}.rs", n % 40), "fn main() {}");
        }
        for (path, text) in files {
            write(&root, path, text);
        }
        let id = library
            .create_project(new_project(&root), "")
            .await
            .unwrap();
        let shown = library.projects().await.unwrap()[0].root_path.clone();
        let all = Fixture {
            _dir: dir,
            library,
            id,
            root,
            shown,
        };
        all.remember(files.iter().map(|(path, _)| path.clone()).collect(), 0)
            .await;
        all
    }

    impl Fixture {
        /// Reviews and remembers these files, leaving out the last `skip` excerpts of each.
        async fn remember(&self, paths: Vec<String>, skip: usize) {
            let level = Level::Standard;
            let seen = self
                .library
                .preview_sources(self.id, &self.shown, paths, level);
            let files = seen.await.unwrap().into_iter().map(|file| Approved {
                path: file.path,
                fingerprint: file.fingerprint,
                places: file
                    .excerpts
                    .into_iter()
                    .rev()
                    .skip(skip)
                    .map(|part| part.place)
                    .collect(),
            });
            let files = files.collect();
            let saved = self
                .library
                .remember_analysis(self.id, &self.shown, level, files);
            saved.await.unwrap();
        }

        async fn refresh(&self, verify: bool) -> Result<Refreshed> {
            self.library
                .refresh_analysis(self.id, &self.shown, verify)
                .await
        }

        /// Every remembered claim, to compare before and after.
        async fn claims(&self) -> Vec<String> {
            let memory = self.library.project_memory(self.id).await.unwrap();
            let claims = memory.analysis.unwrap().claims;
            claims.into_iter().map(|claim| claim.text).collect()
        }
    }

    fn write(root: &Path, path: &str, text: &str) {
        let file = root.join(path);
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        fs::write(file, text).unwrap();
    }

    fn readmes(count: usize) -> Vec<(String, String)> {
        (0..count)
            .map(|n| (format!("part{n}/README.md"), format!("Part {n} text.")))
            .collect()
    }

    fn with(result: &Refreshed, wanted: Outcome) -> Vec<&str> {
        let files = result
            .files
            .iter()
            .filter(|(_, outcome)| *outcome == wanted);
        files.map(|(path, _)| path.as_str()).collect()
    }

    #[tokio::test]
    async fn f07_five_edits_among_2000_files_read_five_files_again() {
        let all = remembered(&readmes(50), 1950).await;
        let read_at = "SELECT path FROM analysis_sources WHERE read_at > ? ORDER BY id";
        let start = now_ms();
        std::thread::sleep(Duration::from_millis(5));
        for n in 10..15 {
            write(&all.root, &format!("part{n}/README.md"), "Rewritten since.");
        }
        write(&all.root, "new.md", "sentinel");
        write(&all.root, "new.png", "");
        let result = all.refresh(false).await.unwrap();
        let edited: Vec<_> = (10..15).map(|n| format!("part{n}/README.md")).collect();
        assert_eq!(with(&result, Outcome::Updated), edited);
        assert_eq!(with(&result, Outcome::Unchanged).len(), 45);
        assert_eq!(
            (result.added, result.partial),
            (vec!["new.md".into()], false)
        );
        let read: Vec<String> = sqlx::query_scalar(read_at)
            .bind(start)
            .fetch_all(&all.library.db)
            .await
            .unwrap();
        assert_eq!(read, edited);
        let claims = all.claims().await;
        assert_eq!(
            claims
                .iter()
                .filter(|text| *text == "Rewritten since.")
                .count(),
            5
        );
        assert!(claims.contains(&"Part 9 text.".into()) && !claims.contains(&"sentinel".into()));

        // A new file waits until the next review, however often the user refreshes.
        assert_eq!(all.refresh(false).await.unwrap().added, ["new.md"]);
        all.remember(vec!["new.md".into()], 0).await;
        assert!(all.refresh(false).await.unwrap().added.is_empty());
    }

    #[tokio::test]
    async fn f07_an_edit_that_keeps_size_and_date_needs_verify() {
        let all = remembered(&readmes(2), 0).await;
        let file = all.root.join("part0/README.md");
        let modified = fs::metadata(&file).unwrap().modified().unwrap();
        let date = |to: SystemTime| {
            fs::File::options()
                .write(true)
                .open(&file)
                .unwrap()
                .set_modified(to)
                .unwrap();
        };
        fs::write(&file, "Part 9 text.").unwrap();
        date(modified);
        let result = all.refresh(false).await.unwrap();
        assert_eq!(with(&result, Outcome::Unchanged).len(), 2);
        let result = all.refresh(true).await.unwrap();
        assert_eq!(with(&result, Outcome::Updated), ["part0/README.md"]);
        assert_eq!(all.claims().await, ["Part 9 text.", "Part 1 text."]);

        // The other way round: a new date alone isn't a change.
        date(modified + Duration::from_secs(60));
        let states = all.library.check_sources(all.id).await.unwrap();
        assert_eq!(states[0].1, Freshness::Changed);
        let result = all.refresh(false).await.unwrap();
        assert_eq!(with(&result, Outcome::Unchanged).len(), 2);
        let states = all.library.check_sources(all.id).await.unwrap();
        assert_eq!(states[0].1, Freshness::Current);
    }

    #[tokio::test]
    async fn f07_deleted_and_excluded_files_are_retired_but_unreachable_ones_stay() {
        let all = remembered(&readmes(5), 0).await;
        let fact = all
            .library
            .add_fact(all.id, FactKind::Component, "part0", "Mine");
        fact.await.unwrap();
        // Moved, not renamed as far as UnFold can tell.
        fs::rename(
            all.root.join("part0/README.md"),
            all.root.join("part0/README2.md"),
        )
        .unwrap();
        write(&all.root, ".gitignore", "part1/");
        write(&all.root, "part2/README.md", "a\0b");
        // Its folder can't be judged without its rules.
        write(&all.root, "part3/.unfoldignore", &"x".repeat(1_000_001));

        let states = all.library.check_sources(all.id).await.unwrap();
        let states: Vec<_> = states.into_iter().map(|(_, state)| state).collect();
        use Freshness::*;
        assert_eq!(states, [Deleted, Excluded, Changed, Unreachable, Current]);
        let result = all.refresh(false).await.unwrap();
        assert_eq!(with(&result, Outcome::Deleted), ["part0/README.md"]);
        assert_eq!(with(&result, Outcome::Excluded), ["part1/README.md"]);
        assert_eq!(
            with(&result, Outcome::Failed),
            ["part2/README.md", "part3/README.md"]
        );
        assert_eq!(result.added, ["part0/README2.md"]);
        assert_eq!(
            all.claims().await,
            ["Part 2 text.", "Part 3 text.", "Part 4 text."]
        );
        let facts = all.library.project_memory(all.id).await.unwrap().facts;
        assert_eq!(facts[0].text, "Mine");

        // The whole folder away, as with an unplugged drive.
        let away = all.root.with_file_name("away");
        fs::rename(&all.root, &away).unwrap();
        assert!(matches!(
            all.refresh(false).await,
            Err(AppError::FolderMissing(_))
        ));
        assert_eq!(all.claims().await.len(), 3);
        fs::rename(&away, &all.root).unwrap();
        fs::remove_file(all.root.join("part3/.unfoldignore")).unwrap();
        let result = all.refresh(false).await.unwrap();
        assert_eq!(with(&result, Outcome::Unchanged).len(), 2);
    }

    #[tokio::test]
    async fn f07_a_file_with_excerpts_left_out_waits_for_a_review() {
        let text = "# A\nPrivate plan.\n# B\nPublic.\n";
        let all = remembered(&[("README.md".into(), text.into())], 0).await;
        all.remember(vec!["README.md".into()], 1).await;
        assert_eq!(all.claims().await, ["Private plan."]);
        write(
            &all.root,
            "README.md",
            "# A\nPrivate plan, longer.\n# B\nPublic.\n",
        );
        let result = all.refresh(false).await.unwrap();
        assert_eq!(with(&result, Outcome::Review), ["README.md"]);
        assert_eq!(all.claims().await, ["Private plan."]);
        let states = all.library.check_sources(all.id).await.unwrap();
        assert_eq!(states[0].1, Freshness::Changed);

        // Read again by newer rules, the same text keeps the same choice.
        write(&all.root, "README.md", text);
        let old = "UPDATE analyses SET extractor = 0";
        sqlx::query(old).execute(&all.library.db).await.unwrap();
        let result = all.refresh(false).await.unwrap();
        assert_eq!(with(&result, Outcome::Unchanged), ["README.md"]);
        assert_eq!(all.claims().await, ["Private plan."]);
        let memory = all.library.project_memory(all.id).await.unwrap();
        assert!(!memory.analysis.unwrap().outdated);
    }

    #[tokio::test]
    async fn f07_a_stopped_or_superseded_refresh_publishes_nothing() {
        let all = remembered(&readmes(2), 0).await;
        let before = all.claims().await;
        write(&all.root, "part0/README.md", "Rewritten since.");
        let stage = || all.library.stage_refresh(all.id, &all.shown, false);
        let publish = |staged| all.library.publish_refresh(all.id, &all.shown, staged);

        let staged = stage().await.unwrap();
        all.library.stop_inventory();
        assert!(matches!(publish(staged).await, Err(AppError::Cancelled)));
        assert_eq!(all.claims().await, before);

        // A second refresh stops the first one.
        let first = stage().await.unwrap();
        let second = stage().await.unwrap();
        assert!(matches!(publish(first).await, Err(AppError::Cancelled)));
        assert_eq!(all.claims().await, before);
        // Forgotten meanwhile, and not brought back.
        all.library.forget_analysis(all.id).await.unwrap();
        assert!(matches!(publish(second).await, Err(AppError::Invalid(_))));
        assert!(
            all.library
                .project_memory(all.id)
                .await
                .unwrap()
                .analysis
                .is_none()
        );
        assert!(matches!(
            all.refresh(false).await,
            Err(AppError::Invalid(_))
        ));

        // Relinked mid-job, even if the folder comes back.
        all.remember(vec!["part0/README.md".into()], 0).await;
        let (one, two) = (stage().await.unwrap(), all.root.with_file_name("Other"));
        fs::create_dir(&two).unwrap();
        let relink = |root: &Path| all.library.update_project(all.id, new_project(root));
        relink(&two).await.unwrap();
        assert!(matches!(publish(one).await, Err(AppError::Invalid(MOVED))));
        relink(&all.root).await.unwrap();
        assert!(
            all.library
                .project_memory(all.id)
                .await
                .unwrap()
                .analysis
                .is_none()
        );
    }
}
