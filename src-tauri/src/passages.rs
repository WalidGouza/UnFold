//! Search in the excerpts the user approved, by words and without a model. The index lives in
//! memory only, so nothing it holds reaches the disk, and it is about one project at a time:
//! another project's text can't appear in the results, or even change their order.
//!
//! Every search first compares the index with the approvals and the files. It then holds only
//! passages of files that are still the approved version.

use std::{
    path::Path,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
};

use sqlx::{Connection, SqliteConnection, sqlite::SqliteConnectOptions, types::Json};

use crate::{
    error::{AppError, Result},
    extract::{DIFF, Level},
    inventory::{Entry, Look, look},
    library::Library,
    overview::{Approved, Part, Skipped, heading, read_approved},
};

/// A passage ends at the first paragraph after this many characters.
const ENOUGH: usize = 400;
const MOST_HITS: i64 = 20;
const MOST_WORDS: usize = 32;

const SCHEMA: &str = r#"
CREATE TABLE sources (path TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, places TEXT NOT NULL);
-- AUTOINCREMENT, so the ID of a removed passage never names another one.
CREATE TABLE passages (
    id    INTEGER PRIMARY KEY AUTOINCREMENT,
    path  TEXT NOT NULL REFERENCES sources (path) ON DELETE CASCADE,
    title TEXT NOT NULL,
    place TEXT NOT NULL,
    text  TEXT NOT NULL,
    names TEXT NOT NULL -- the words inside names, as in `verify Token` for `verifyToken`
);
CREATE INDEX passages_path ON passages (path);
CREATE VIRTUAL TABLE words USING fts5 (
    path, title, text, names, content = 'passages', content_rowid = 'id',
    tokenize = 'porter unicode61 remove_diacritics 2'
);
-- What the user saved, only while one question is ranked.
CREATE VIRTUAL TABLE records USING fts5 (text, tokenize = 'porter unicode61 remove_diacritics 2');
CREATE TRIGGER passages_in AFTER INSERT ON passages BEGIN
    INSERT INTO words (rowid, path, title, text, names)
    VALUES (new.id, new.path, new.title, new.text, new.names);
END;
CREATE TRIGGER passages_out AFTER DELETE ON passages BEGIN
    INSERT INTO words (words, rowid, path, title, text, names)
    VALUES ('delete', old.id, old.path, old.title, old.text, old.names);
END;
"#;

/// Dropping it frees the whole index.
pub struct Index {
    project_id: i64,
    db: SqliteConnection,
}

#[derive(Debug, PartialEq, sqlx::FromRow)]
pub struct Passage {
    pub id: i64,
    pub path: String,
    /// The heading it is under, if any.
    pub title: String,
    pub place: String,
    /// The part that matches. Each found word is between U+0001 and U+0002.
    pub text: String,
    /// The whole passage.
    pub body: String,
}

#[derive(Debug, Default)]
pub struct Found {
    /// The best match first.
    pub hits: Vec<Passage>,
    pub files: i64,
    pub passages: i64,
    /// Approved files that weren't searched.
    pub skipped: Vec<Skipped>,
    /// The approvals it was made with.
    pub revision: i64,
}

#[derive(sqlx::FromRow)]
struct Listed {
    path: String,
    fingerprint: String,
    size: i64,
    modified: i64,
    places: Json<Vec<String>>,
    level: Level,
    observed_at: i64,
}

/// What changes in the index, before anything does.
struct Staged {
    stop: Arc<AtomicBool>,
    kept: Vec<String>,
    read: Vec<(Approved, Vec<Part>)>,
    skipped: Vec<Skipped>,
}

/// Cuts a long excerpt between paragraphs, and never inside a code block. Its headings are
/// already cut. Places without numbered lines stay whole, because a part couldn't say where it is.
fn split(part: &Part) -> Vec<(String, String)> {
    let numbered = || {
        let (unit, range) = part.place.split_once(' ')?;
        let unit = unit.strip_suffix('s').unwrap_or(unit);
        let first: usize = range.split('–').next()?.parse().ok()?;
        ["line", "paragraph"]
            .contains(&unit)
            .then_some((unit, first))
    };
    let whole = || vec![(part.place.clone(), part.text.clone())];
    let Some((unit, first)) = numbered() else {
        return whole();
    };
    let mut chunks: Vec<(usize, Vec<&str>)> = vec![(first, Vec::new())];
    let (mut size, mut code, mut after_gap) = (0, false, unit == "paragraph");
    for (index, line) in part.text.lines().enumerate() {
        let blank = line.trim().is_empty();
        if size >= ENOUGH && after_gap && !code && !blank {
            chunks.push((first + index, Vec::new()));
            size = 0;
        }
        code ^= line.trim_start().starts_with("```");
        after_gap = blank || unit == "paragraph";
        size += line.chars().count();
        chunks.last_mut().expect("never empty").1.push(line);
    }
    if chunks.len() == 1 {
        return whole();
    }
    let placed = |(from, mut lines): (usize, Vec<&str>)| {
        while lines.last().is_some_and(|line| line.trim().is_empty()) {
            lines.pop();
        }
        let place = match lines.len() {
            1 => format!("{unit} {from}"),
            count => format!("{unit}s {from}–{}", from + count - 1),
        };
        (place, lines.join("\n"))
    };
    chunks.into_iter().map(placed).collect()
}

/// The words that make up names like `verifyToken` or `HTTPServer`, so a question can use them.
fn names(text: &str) -> String {
    let mut all = String::new();
    for word in text.split(|c: char| !c.is_alphanumeric()) {
        let letters: Vec<char> = word.chars().collect();
        let mut parts = String::new();
        for (index, letter) in letters.iter().enumerate() {
            let after_small = index > 0 && letters[index - 1].is_lowercase();
            let before_small =
                index > 0 && letters.get(index + 1).is_some_and(|c| c.is_lowercase());
            if letter.is_uppercase() && (after_small || before_small) {
                parts.push(' ');
            }
            parts.push(*letter);
        }
        if parts.contains(' ') {
            all += &parts;
            all.push(' ');
        }
    }
    all
}

/// Which of these texts hold words of the question, the best first, with the matching part.
pub(crate) async fn rank(
    project_id: i64,
    texts: &[&str],
    question: &str,
) -> Result<Vec<(usize, String)>> {
    let Some(query) = query(question) else {
        return Ok(Vec::new());
    };
    let mut index = Index::new(project_id).await?;
    sqlx::query("INSERT INTO records (rowid, text) SELECT key, value FROM json_each(?)")
        .bind(Json(texts))
        .execute(&mut index.db)
        .await?;
    let ranked: Vec<(i64, String)> = sqlx::query_as(
        "SELECT rowid, snippet(records, 0, char(1), char(2), '…', 48) FROM records
         WHERE records MATCH ? ORDER BY rank, rowid LIMIT ?",
    )
    .bind(query)
    .bind(MOST_HITS)
    .fetch_all(&mut index.db)
    .await?;
    Ok(ranked
        .into_iter()
        .map(|(row, text)| (row as usize, text))
        .collect())
}

/// The words to look for, as an FTS5 query. Any of them can match, and more of them rank higher.
/// Quoted, so nothing the user types is an operator.
fn query(text: &str) -> Option<String> {
    let words = text
        .split(|c: char| c.is_whitespace() || c.is_control() || c == '"')
        .filter(|word| word.contains(char::is_alphanumeric))
        .take(MOST_WORDS)
        .map(|word| match word.chars().count() {
            // Also longer words that start the same, as in `valid` and `validation`.
            4.. => format!("\"{word}\"*"),
            _ => format!("\"{word}\""),
        });
    let words: Vec<_> = words.collect();
    (!words.is_empty()).then(|| words.join(" OR "))
}

impl Index {
    async fn new(project_id: i64) -> Result<Self> {
        let options = SqliteConnectOptions::new()
            .in_memory(true)
            .pragma("temp_store", "memory");
        let mut db = SqliteConnection::connect_with(&options).await?;
        sqlx::raw_sql(SCHEMA).execute(&mut db).await?;
        Ok(Self { project_id, db })
    }

    async fn known(&mut self) -> Result<Vec<Approved>> {
        let known = sqlx::query_as("SELECT path, fingerprint, places FROM sources");
        Ok(known.fetch_all(&mut self.db).await?)
    }

    /// In one step, so a stopped or failed update leaves the index as it was.
    async fn publish(&mut self, staged: Staged) -> Result<Vec<Skipped>> {
        let mut tx = self.db.begin().await?;
        sqlx::query("DELETE FROM sources WHERE path NOT IN (SELECT value FROM json_each(?))")
            .bind(Json(staged.kept))
            .execute(&mut *tx)
            .await?;
        for ((path, fingerprint, places), parts) in staged.read {
            sqlx::query("INSERT INTO sources (path, fingerprint, places) VALUES (?, ?, ?)")
                .bind(&path)
                .bind(fingerprint)
                .bind(places)
                .execute(&mut *tx)
                .await?;
            for part in parts {
                let title = heading(&part).map_or(String::new(), |(_, title)| title);
                for (place, text) in split(&part) {
                    sqlx::query(
                        "INSERT INTO passages (path, title, place, text, names)
                         VALUES (?, ?, ?, ?, ?)",
                    )
                    .bind(&path)
                    .bind(&title)
                    .bind(place)
                    .bind(&text)
                    .bind(names(&format!("{path} {text}")))
                    .execute(&mut *tx)
                    .await?;
                }
            }
        }
        if staged.stop.load(Ordering::Relaxed) {
            return Err(AppError::Cancelled);
        }
        tx.commit().await?;
        Ok(staged.skipped)
    }

    async fn find(&mut self, query: &str, only: Option<&[String]>) -> Result<Vec<Passage>> {
        Ok(sqlx::query_as(
            "SELECT p.id, p.path, p.title, p.place,
                    snippet(words, 2, char(1), char(2), '…', 48) AS text, p.text AS body
             FROM words JOIN passages p ON p.id = words.rowid
             WHERE words MATCH ?1 AND (?2 IS NULL OR p.path IN (SELECT value FROM json_each(?2)))
             ORDER BY words.rank, p.id LIMIT ?3",
        )
        .bind(query)
        .bind(only.map(Json))
        .bind(MOST_HITS)
        .fetch_all(&mut self.db)
        .await?)
    }
}

impl Library {
    /// Looks for words in the approved excerpts of one project. Reads only files that are new to
    /// the index or whose size or date changed.
    /// Without a word to look for it finds nothing, and still says which files can't be used.
    /// `only` narrows the results to these files.
    pub(crate) async fn search_passages(
        &self,
        project_id: i64,
        shown: &str,
        text: &str,
        only: Option<&[String]>,
    ) -> Result<Found> {
        let query = query(text);
        let files = self.listed(project_id, shown).await?;
        let revision = files.first().map(|file| file.observed_at);
        let Some(asked) = revision else {
            return Err(AppError::Invalid(
                "There is nothing to search. Approve a file first.",
            ));
        };
        // Taken out while it changes, so nothing waits for a slow file. Another search builds its own.
        let ready = self.index.lock().expect("no panic while held").take();
        let mut index = match ready {
            Some(index) if index.project_id == project_id => index,
            _ => Index::new(project_id).await?,
        };
        let found = self.search_in(&mut index, shown, files, query.as_deref(), only);
        let found = found.await;
        *self.index.lock().expect("no panic while held") = Some(index);
        // An approval can end while its file is read. Asked last, so its text never gets out or stays.
        let now = self.listed(project_id, shown).await;
        let same = now.is_ok_and(|now| now.first().map(|file| file.observed_at) == revision);
        if !same {
            self.clear_index();
        }
        let mut found = found?;
        found.revision = asked;
        if !same {
            return Err(AppError::Invalid(
                "What UnFold remembers changed. Search again.",
            ));
        }
        Ok(found)
    }

    /// Forgets the text of every passage. The next search reads the approved files again.
    pub(crate) fn clear_index(&self) {
        *self.index.lock().expect("no panic while held") = None;
    }

    pub(crate) async fn has_approved(&self, project_id: i64, shown: &str) -> Result<bool> {
        Ok(!self.listed(project_id, shown).await?.is_empty())
    }

    async fn listed(&self, project_id: i64, shown: &str) -> Result<Vec<Listed>> {
        Ok(sqlx::query_as(
            "SELECT s.path, s.fingerprint, s.size, s.modified, s.places, a.level, a.observed_at
             FROM analysis_sources s
             JOIN analyses a ON a.project_id = s.project_id
             JOIN projects p ON p.id = s.project_id
             WHERE p.id = ? AND p.root_path = ? AND p.analysis AND NOT p.archived ORDER BY s.id",
        )
        .bind(project_id)
        .bind(shown)
        .fetch_all(&self.db)
        .await?)
    }

    async fn search_in(
        &self,
        index: &mut Index,
        shown: &str,
        files: Vec<Listed>,
        query: Option<&str>,
        only: Option<&[String]>,
    ) -> Result<Found> {
        let staged = self.stage_index(index, shown, files).await?;
        let skipped = index.publish(staged).await?;
        let (files, passages) = sqlx::query_as(
            "SELECT (SELECT count(*) FROM sources), (SELECT count(*) FROM passages)",
        )
        .fetch_one(&mut index.db)
        .await?;
        Ok(Found {
            hits: match query {
                Some(query) => index.find(query, only).await?,
                None => Vec::new(),
            },
            files,
            passages,
            skipped,
            revision: 0,
        })
    }

    async fn stage_index(
        &self,
        index: &mut Index,
        shown: &str,
        files: Vec<Listed>,
    ) -> Result<Staged> {
        let known = index.known().await?;
        self.reading(index.project_id, shown, move |root, stop| {
            let mut staged = Staged {
                stop: stop.clone(),
                kept: Vec::new(),
                read: Vec::new(),
                skipped: Vec::new(),
            };
            for file in files {
                let unchanged = unchanged(root, &file);
                let (path, level) = (file.path.clone(), file.level);
                let file = (file.path, file.fingerprint, file.places);
                if unchanged && known.contains(&file) {
                    staged.kept.push(path);
                    continue;
                }
                let (parts, skipped) = read_approved(root, stop, level, vec![file.clone()])?;
                if skipped.is_empty() {
                    staged.read.push((file, parts));
                }
                staged.skipped.extend(skipped);
            }
            Ok(staged)
        })
        .await
    }
}

/// Whether the file still has the size and date it had when it was read. Uncommitted changes are
/// always read again: a commit ends them without touching the file.
fn unchanged(root: &Path, file: &Listed) -> bool {
    let same = |now: &Entry| (now.size, now.modified) == (Some(file.size), file.modified);
    !file.places.iter().any(|place| place == DIFF)
        && matches!(look(root, &file.path), Look::Here(now) if same(&now))
}

#[cfg(test)]
mod tests {
    use std::{fs, path::PathBuf};

    use tempfile::TempDir;

    use super::*;
    use crate::{
        library::tests::{FakePlatform, folder, new_project, open},
        overview::tests::approve,
    };

    async fn project(dir: &TempDir, library: &Library, name: &str) -> (i64, PathBuf, String) {
        let root = folder(dir, name);
        let id = library.create_project(new_project(&root), "").await;
        let id = id.unwrap();
        let projects = library.projects().await.unwrap();
        let shown = projects.into_iter().find(|p| p.id == id).unwrap().root_path;
        (id, root, shown)
    }

    fn paths(found: &Found) -> Vec<&str> {
        found.hits.iter().map(|hit| hit.path.as_str()).collect()
    }

    #[test]
    fn long_excerpts_are_cut_between_paragraphs_with_their_lines() {
        let long = "word ".repeat(90);
        let part = |place: &str, text: String| Part {
            path: "a.md".into(),
            place: place.into(),
            text,
        };
        let code = format!("```\n{long}\n\nstill code\n```");
        let found = split(&part("lines 5–14", format!("# T\n{code}\n\n\nEnd.\nLast.")));
        let places: Vec<_> = found.iter().map(|(place, _)| place.as_str()).collect();
        assert_eq!(places, ["lines 5–10", "lines 13–14"]);
        assert_eq!(found[1].1, "End.\nLast.");
        let word = split(&part("paragraphs 1–3", format!("{long}\n{long}\nEnd.")));
        assert_eq!(word[2], ("paragraph 3".into(), "End.".into()));
        assert_eq!(split(&part("page 2", format!("{long}\n\n{long}"))).len(), 1);
    }

    #[tokio::test]
    async fn r01_an_unchanged_folder_keeps_its_passages_and_old_text_is_never_found() {
        let dir = TempDir::new().unwrap();
        let library = open(&dir, &FakePlatform::default()).await;
        let (id, root, shown) = project(&dir, &library, "Été").await;
        let search = |text: &'static str| library.search_passages(id, &shown, text, None);
        assert!(matches!(search("tea").await, Err(AppError::Invalid(_))));
        let readme = "# Shop\nSells café tea.\n# Rules\nPrices use save_checkpoint.\n";
        fs::write(root.join("README.md"), readme).unwrap();
        fs::write(root.join("notes.md"), "Tea arrives on Monday.").unwrap();
        fs::write(root.join("backup.md"), "How it is kept.").unwrap();
        approve(
            &library,
            id,
            &shown,
            &["README.md", "notes.md", "backup.md"],
        )
        .await;

        let first = search("CAFE").await.unwrap();
        assert_eq!((first.files, first.passages), (3, 4));
        let hit = &first.hits[0];
        assert_eq!(
            (hit.title.as_str(), hit.place.as_str()),
            ("Shop", "lines 1–2")
        );
        assert!(hit.text.contains("\u{1}café\u{2}"));
        // Twice more, and the same passages with the same IDs.
        for _ in 0..2 {
            let again = search("cafe").await.unwrap();
            assert_eq!((again.files, again.passages), (3, 4));
            assert_eq!(again.hits, first.hits);
        }
        // Names, parts of names, starts of words and file names. Nothing typed is an operator.
        assert_eq!(
            paths(&search("save_checkpoint").await.unwrap()),
            ["README.md"]
        );
        assert_eq!(paths(&search("arriv").await.unwrap()), ["notes.md"]);
        assert_eq!(
            paths(&search("Where is backup?").await.unwrap())[0],
            "backup.md"
        );
        assert!(
            search("tea\" NOT (monday* : ^ NEAR \0 -")
                .await
                .unwrap()
                .hits
                .len()
                == 2
        );
        assert!(search(" ?! ").await.unwrap().hits.is_empty());

        // Edited: neither the old text nor the new one, until a refresh.
        fs::write(root.join("notes.md"), "Coffee arrives on Friday now.").unwrap();
        for text in ["monday", "coffee"] {
            let found = search(text).await.unwrap();
            assert!(found.hits.is_empty());
            assert_eq!(found.skipped[0].path, "notes.md");
        }
        library.refresh_analysis(id, &shown, false).await.unwrap();
        assert_eq!(paths(&search("coffee").await.unwrap()), ["notes.md"]);
        assert!(search("monday").await.unwrap().hits.is_empty());

        // Renamed, then deleted.
        fs::rename(root.join("notes.md"), root.join("plan.md")).unwrap();
        assert!(search("coffee").await.unwrap().hits.is_empty());
        fs::remove_file(root.join("backup.md")).unwrap();
        library.refresh_analysis(id, &shown, false).await.unwrap();
        let left = search("kept coffee tea").await.unwrap();
        assert_eq!((paths(&left), left.files), (vec!["README.md"], 1));
    }

    #[tokio::test]
    async fn r01_a_stopped_update_leaves_the_index_as_it_was() {
        let dir = TempDir::new().unwrap();
        let library = open(&dir, &FakePlatform::default()).await;
        let (id, root, shown) = project(&dir, &library, "Shop").await;
        for name in ["a.md", "b.md"] {
            fs::write(root.join(name), format!("Tea in {name}")).unwrap();
        }
        approve(&library, id, &shown, &["a.md", "b.md"]).await;
        let before = library
            .search_passages(id, &shown, "tea", None)
            .await
            .unwrap();
        fs::write(root.join("a.md"), "Coffee instead, and longer").unwrap();
        library.refresh_analysis(id, &shown, false).await.unwrap();

        let mut index = library.index.lock().unwrap().take().unwrap();
        let files = library.listed(id, &shown).await.unwrap();
        let staged = library.stage_index(&mut index, &shown, files);
        let staged = staged.await.unwrap();
        library.stop_inventory();
        assert!(matches!(
            index.publish(staged).await,
            Err(AppError::Cancelled)
        ));
        assert_eq!(index.find("tea", None).await.unwrap(), before.hits);
    }

    #[tokio::test]
    async fn what_ends_an_approval_also_empties_the_index() {
        let dir = TempDir::new().unwrap();
        let library = open(&dir, &FakePlatform::default()).await;
        let (one, root, shown) = project(&dir, &library, "One").await;
        let (two, other, theirs) = project(&dir, &library, "Two").await;
        fs::write(root.join("notes.md"), "Tea here").unwrap();
        fs::write(root.join("b.md"), "Tea there").unwrap();
        fs::write(other.join("notes.md"), "Tea elsewhere").unwrap();
        approve(&library, one, &shown, &["notes.md", "b.md"]).await;
        approve(&library, two, &theirs, &["notes.md"]).await;
        let empty = || library.index.lock().unwrap().is_none();

        // The same file name in two projects.
        let found = library
            .search_passages(two, &theirs, "tea", None)
            .await
            .unwrap();
        assert_eq!(found.hits.len(), 1);
        assert!(found.hits[0].text.ends_with("elsewhere"));
        // The folder of another project isn't accepted.
        let mixed = library.search_passages(one, &theirs, "tea", None).await;
        assert!(matches!(mixed, Err(AppError::Invalid(_))));

        let search = || library.search_passages(one, &shown, "tea", None);
        assert_eq!(search().await.unwrap().hits.len(), 2);
        library.revoke_source(one, "b.md").await.unwrap();
        assert!(empty());
        assert_eq!(paths(&search().await.unwrap()), ["notes.md"]);
        library.set_analysis(one, false).await.unwrap();
        assert!(empty() && search().await.is_err());
        library.set_analysis(one, true).await.unwrap();
        search().await.unwrap();
        library.forget_analysis(one).await.unwrap();
        assert!(empty() && search().await.is_err());
    }
}
