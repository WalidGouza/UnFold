//! Collects what can answer a question about one project, without a model. Questions about time,
//! status, decisions and the next step go to what the user saved. The words of the question are
//! also looked for in notes, facts and approved files.
//!
//! Every piece says where it comes from and why it was chosen. What couldn't be used is said too.

use std::{
    collections::HashSet,
    fmt::Write,
    hash::{DefaultHasher, Hash, Hasher},
};

use serde::{Deserialize, Serialize};

use crate::{
    error::{AppError, Result},
    library::{Checkpoint, Library, now_ms},
    memory::MOVED,
    overview::Skipped,
    passages::{Found, rank},
};

/// Of all pieces together, in characters, so they fit what a small local model can read.
const LIMIT: usize = 8_000;
/// Of one piece. Longer ones are cut.
const MOST_TEXT: usize = 2_000;
const MOST_PIECES: usize = 20;
const MOST_DECISIONS: usize = 3;
const MOST_COMMITS: usize = 5;
const MOST_PATHS: usize = 20;

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Kind {
    NextStep,
    Note,
    Decision,
    /// The user's own statement about the project. It comes before what files say.
    Fact,
    Status,
    /// What the working folder looks like now.
    Changes,
    Commit,
    /// What a file says about something the user said otherwise.
    Claim,
    Passage,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Evidence {
    pub key: String,
    pub kind: Kind,
    /// What is shown. Words found are between U+0001 and U+0002. Empty is a field left blank.
    pub text: String,
    /// The whole text, for whoever answers with it.
    #[serde(skip)]
    pub body: String,
    /// Of a passage or claim.
    pub path: String,
    /// A heading, a component or the short ID of a commit.
    pub title: String,
    pub place: String,
    /// When it was saved, in milliseconds.
    pub at: Option<i64>,
    /// True then, and maybe not now.
    pub past: bool,
    /// Why it was chosen.
    pub why: &'static str,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Gathered {
    /// The most relevant first.
    pub evidence: Vec<Evidence>,
    /// What was asked for and isn't there.
    pub gaps: Vec<String>,
    /// Matches left out by the limit.
    pub omitted: usize,
    pub used: usize,
    pub limit: usize,
    pub files: i64,
    pub passages: i64,
    pub skipped: Vec<Skipped>,
    pub checked_at: i64,
    /// Of what is shown, to ask for an answer from exactly that.
    pub stamp: String,
}

/// Where the user wants to look. It can only narrow what they approved.
#[derive(Debug, Clone, Deserialize)]
pub struct Scope {
    /// Notes, facts, status and Git.
    pub records: bool,
    /// Every approved file, or only these.
    pub files: Option<Vec<String>>,
}

/// What kind of answer a question wants. More than one can be true.
#[derive(Debug, Default, PartialEq)]
struct Question {
    stopped: bool,
    next: bool,
    status: bool,
    changed: bool,
    why: bool,
    about: bool,
    /// The first and last day it is about, counted back from today.
    days: Option<(u32, u32)>,
    /// The words left to look for.
    words: String,
}

/// Words that say what kind of answer is wanted, or nothing at all. In English and French.
const COMMON: &str = " a an the is are was were be been do does did i we you it its this that these \
those my our your me us of to in on at for from by with and or not no what where when which who how \
why can could should would will have has had there here about any some if so then than as \
stop stopped left off last time next step decide decided decision decisions chose choose chosen reason \
know known say says said tell explain else more \
yesterday today week month days ago since change changed changes \
le la les un une des du de d l et ou où est sont était ce cette ces il elle je j ai nous vous on que qu \
qui quoi quel quelle comment pourquoi dans sur pour par avec sans pas ne n s c mon ma mes notre \
hier aujourd hui semaine mois depuis choisi décidé décision ";

fn understand(text: &str) -> Question {
    let plain: String = text
        .chars()
        .map(|c| if c.is_alphanumeric() { c } else { ' ' })
        .collect();
    let tokens: Vec<String> = plain.split_whitespace().map(str::to_lowercase).collect();
    let asked = format!(" {} ", tokens.join(" "));
    let says = |phrases: &[&str]| phrases.iter().any(|p| asked.contains(&format!(" {p} ")));

    let ago = tokens
        .windows(3)
        .find(|three| ["day", "days"].contains(&three[1].as_str()) && three[2] == "ago")
        .and_then(|three| three[0].parse().ok())
        .filter(|days| *days <= 3_650);
    // shortcut: no weekday or month names, add them if questions name them
    let days = if let Some(days) = ago {
        Some((days, days))
    } else if says(&["yesterday", "hier"]) {
        Some((1, 1))
    } else if says(&["today", "aujourd hui"]) {
        Some((0, 0))
    } else if says(&[
        "this week",
        "last week",
        "past week",
        "cette semaine",
        "semaine dernière",
    ]) {
        Some((7, 0))
    } else if says(&[
        "this month",
        "last month",
        "past month",
        "ce mois",
        "mois dernier",
    ]) {
        Some((31, 0))
    } else {
        None
    };

    let mut question = Question {
        stopped: says(&[
            "where was i",
            "did i stop",
            "i stopped",
            "did i leave",
            "left off",
            "leave off",
            "last time",
            "last checkpoint",
            "en étais",
            "suis arrêté",
            "suis arrêtée",
        ]),
        next: says(&[
            "next step",
            "do next",
            "what next",
            "s next",
            "is next",
            "comes next",
            "should i do",
            "prochaine étape",
            "ensuite",
            "à faire",
        ]),
        status: says(&["status", "blocked", "statut", "bloqué"]),
        changed: says(&[
            "changed",
            "changes",
            "new since",
            "since then",
            "commit",
            "commits",
            "uncommitted",
            "branch",
            "changé",
            "modifié",
        ]),
        why: says(&[
            "why",
            "decision",
            "decisions",
            "decide",
            "decided",
            "chose",
            "choose",
            "chosen",
            "reason",
            "pourquoi",
            "décision",
            "décidé",
            "choisi",
        ]),
        about: says(&[
            "what is this project",
            "what is it for",
            "purpose",
            "project about",
            "à quoi sert",
            "but du projet",
        ]),
        days,
        words: String::new(),
    };
    let common = |word: &&str| {
        let mut parts = word
            .split(|c: char| !c.is_alphanumeric())
            .filter(|part| !part.is_empty());
        parts.all(|part| COMMON.contains(&format!(" {} ", part.to_lowercase())))
    };
    let words: Vec<_> = text
        .split_whitespace()
        .filter(|word| !common(word))
        .collect();
    question.words = words.join(" ");
    let routed = Question {
        words: question.words.clone(),
        ..Question::default()
    } != question;
    if question.words.is_empty() && !routed {
        question.words = text.into();
    }
    question
}

/// What the question is about, without the words that only make it a question.
pub(crate) fn subject(text: &str) -> String {
    understand(text).words
}

fn cut(text: &str) -> String {
    match text.char_indices().nth(MOST_TEXT) {
        Some((end, _)) => format!("{}…", &text[..end]),
        None => text.into(),
    }
}

fn piece(kind: Kind, key: String, body: &str, why: &'static str) -> Evidence {
    Evidence {
        key,
        kind,
        text: cut(body.trim()),
        body: cut(body.trim()),
        path: String::new(),
        title: String::new(),
        place: String::new(),
        at: None,
        past: false,
        why,
    }
}

/// One field of a checkpoint. Only the latest one, or a pinned decision, still stands.
fn saved(kind: Kind, from: &Checkpoint, latest: i64, why: &'static str) -> Evidence {
    let (name, body) = match kind {
        Kind::NextStep => ("next", &from.next_step),
        Kind::Decision => ("decision", &from.decision),
        _ => ("note", &from.progress),
    };
    Evidence {
        at: Some(from.created_at),
        past: from.id != latest && !(kind == Kind::Decision && from.decision_pinned),
        ..piece(kind, format!("{name}-{}", from.id), body, why)
    }
}

/// The lines of a text without the numbers an outline puts before them.
fn lines(text: &str) -> HashSet<&str> {
    text.lines()
        .map(|line| match line.split_once(": ") {
            Some((number, rest)) if number.parse::<usize>().is_ok() => rest.trim(),
            _ => line.trim(),
        })
        .filter(|line| !line.is_empty())
        .collect()
}

fn flat(text: &str) -> String {
    Vec::from_iter(text.split_whitespace()).join(" ")
}

#[derive(Default)]
struct Chosen {
    evidence: Vec<Evidence>,
    seen: HashSet<String>,
    used: usize,
    omitted: usize,
}

impl Chosen {
    /// Leaves out what is already there. The better match came first.
    fn push(&mut self, new: Evidence) {
        let same_text = |old: &Evidence| {
            let text = [Kind::NextStep, Kind::Note, Kind::Decision, Kind::Passage];
            text.contains(&new.kind)
                && !new.body.is_empty()
                && (old.kind, &old.path) == (new.kind, &new.path)
                && lines(&new.body).is_subset(&lines(&old.body))
        };
        if !self.seen.insert(new.key.clone()) || self.evidence.iter().any(same_text) {
            return;
        }
        let size = new.body.chars().count();
        if self.evidence.len() == MOST_PIECES || self.used + size > LIMIT {
            self.omitted += 1;
            return;
        }
        self.used += size;
        self.evidence.push(new);
    }
}

/// The best of each list first, then the second ones, and so on. Their scores can't be compared.
fn interleave(lists: [Vec<Evidence>; 2]) -> Vec<Evidence> {
    let mut lists = lists.map(Vec::into_iter);
    let mut all = Vec::new();
    loop {
        let before = all.len();
        all.extend(lists.iter_mut().filter_map(Iterator::next));
        if all.len() == before {
            return all;
        }
    }
}

impl Library {
    /// Reads the records and approved files of one project, and changes nothing.
    pub async fn find_evidence(
        &self,
        project_id: i64,
        shown: &str,
        text: &str,
        scope: Scope,
    ) -> Result<Gathered> {
        if !text.contains(char::is_alphanumeric) {
            return Err(AppError::Invalid("Write a word to look for."));
        }
        let wants_files = scope.files.as_ref().is_none_or(|files| !files.is_empty());
        if !scope.records && !wants_files {
            return Err(AppError::Invalid("Choose at least one place to look."));
        }
        if self.analysis_root(project_id).await? != shown {
            return Err(AppError::Invalid(MOVED));
        }
        let question = understand(text);
        let mut gaps = Vec::new();
        let git = match scope.records {
            true => self.git_pieces(project_id, &question, &mut gaps).await?,
            false => Vec::new(),
        };
        let found = if wants_files && self.has_approved(project_id, shown).await? {
            let only = scope.files.as_deref();
            Some(
                self.search_passages(project_id, shown, &question.words, only)
                    .await?,
            )
        } else {
            None
        };
        // After the files, so an approval that ended meanwhile is seen here.
        let memory = self.project_memory(project_id).await?;
        let revision = memory
            .analysis
            .as_ref()
            .map(|analysis| analysis.observed_at);
        if found
            .as_ref()
            .is_some_and(|found| Some(found.revision) != revision)
        {
            self.clear_index();
            return Err(AppError::Invalid(
                "What UnFold remembers changed. Search again.",
            ));
        }
        let Found {
            hits,
            files,
            passages,
            mut skipped,
            ..
        } = found.unwrap_or_default();
        let in_scope = |path: &String| match &scope.files {
            Some(files) => files.contains(path),
            None => true,
        };
        skipped.retain(|file| in_scope(&file.path));

        let facts: Vec<_> = memory
            .facts
            .iter()
            .map(|fact| Evidence {
                title: fact.about.clone(),
                at: Some(fact.updated_at),
                ..piece(
                    Kind::Fact,
                    format!("fact-{}", fact.id),
                    &fact.text,
                    "You said this. It matches your words",
                )
            })
            .collect();
        let claims = memory.analysis.iter().flat_map(|analysis| &analysis.claims);
        let claims: Vec<_> = claims
            .filter(|claim| in_scope(&claim.path))
            .filter(|claim| !skipped.iter().any(|file| file.path == claim.path))
            .collect();
        let claimed = |claim: &crate::memory::Sourced, why| Evidence {
            path: claim.path.clone(),
            title: claim.about.clone(),
            place: claim.place.clone(),
            ..piece(Kind::Claim, format!("claim-{}", claim.id), &claim.text, why)
        };
        // What the user said, beside what a file says about the same thing.
        let mut disagree = Vec::new();
        if scope.records {
            for (fact, piece) in memory.facts.iter().zip(&facts) {
                for claim in &claims {
                    if (fact.kind, &fact.about) == (claim.kind, &claim.about)
                        && !flat(&fact.text).eq_ignore_ascii_case(&flat(&claim.text))
                    {
                        let other = claimed(claim, "This file says something else than you did");
                        disagree.push((piece.clone(), other));
                    }
                }
            }
        }

        let (mut routed, mut records) = (Vec::new(), Vec::new());
        if scope.records {
            let checkpoints = self.checkpoints(project_id).await?;
            records = self
                .matching(project_id, &checkpoints, &facts, &question)
                .await?;
            routed = self
                .routed_records(project_id, &question, &checkpoints, &records, &mut gaps)
                .await?;
            routed.extend(git);
        }
        if question.about {
            let purpose = crate::memory::FactKind::Purpose;
            let said = memory.facts.iter().zip(&facts);
            let said = said.filter(|(fact, _)| scope.records && fact.kind == purpose);
            routed.extend(said.map(|(_, piece)| Evidence {
                why: "You said what it is for",
                ..piece.clone()
            }));
            let files = claims.iter().filter(|claim| claim.kind == purpose);
            routed.extend(files.map(|claim| claimed(claim, "This file says what it is for")));
        }

        let hits = hits.into_iter().map(|hit| Evidence {
            text: hit.text,
            path: hit.path,
            title: hit.title,
            place: hit.place,
            ..piece(
                Kind::Passage,
                format!("passage-{}", hit.id),
                &hit.body,
                "Matches your words",
            )
        });
        let mut chosen = Chosen::default();
        for piece in routed
            .into_iter()
            .chain(interleave([records, hits.collect()]))
        {
            // Both sides of a disagreement come together, the user's first.
            let (key, path, body) = (piece.key.clone(), piece.path.clone(), flat(&piece.body));
            for (fact, claim) in &disagree {
                if path == claim.path && body.contains(&flat(&claim.body)) {
                    chosen.push(fact.clone());
                    chosen.push(claim.clone());
                }
            }
            chosen.push(piece);
            for (_, claim) in disagree.iter().filter(|(fact, _)| fact.key == key) {
                chosen.push(claim.clone());
            }
        }
        // Asked last: turned off or moved meanwhile, nothing gets out.
        if self.analysis_root(project_id).await? != shown {
            return Err(AppError::Invalid(MOVED));
        }
        let mut stamp = DefaultHasher::new();
        for piece in &chosen.evidence {
            (&piece.key, &piece.body, &piece.path, &piece.title).hash(&mut stamp);
        }
        Ok(Gathered {
            stamp: stamp.finish().to_string(),
            evidence: chosen.evidence,
            gaps,
            omitted: chosen.omitted,
            used: chosen.used,
            limit: LIMIT,
            files,
            passages,
            skipped,
            checked_at: now_ms(),
        })
    }

    /// Notes and facts that hold words of the question.
    async fn matching(
        &self,
        project_id: i64,
        checkpoints: &[Checkpoint],
        facts: &[Evidence],
        question: &Question,
    ) -> Result<Vec<Evidence>> {
        let latest = checkpoints.first().map_or(0, |checkpoint| checkpoint.id);
        // The newest first, so it is the one kept when two say the same.
        let mut all = facts.to_vec();
        for checkpoint in checkpoints {
            for kind in [Kind::NextStep, Kind::Decision, Kind::Note] {
                all.push(saved(kind, checkpoint, latest, "Matches your words"));
            }
        }
        let texts: Vec<&str> = all.iter().map(|piece| piece.body.as_str()).collect();
        let ranked = rank(project_id, &texts, &question.words).await?;
        let ranked = ranked.into_iter().map(|(index, text)| Evidence {
            text,
            ..all[index].clone()
        });
        Ok(ranked.collect())
    }

    /// What the kind of question asks for, whatever its words are.
    async fn routed_records(
        &self,
        project_id: i64,
        question: &Question,
        checkpoints: &[Checkpoint],
        matching: &[Evidence],
        gaps: &mut Vec<String>,
    ) -> Result<Vec<Evidence>> {
        let mut all = Vec::new();
        let first = checkpoints.first();
        let latest = first.map_or(0, |checkpoint| checkpoint.id);
        if let Some((from, to)) = question.days {
            let ids: Vec<i64> = sqlx::query_scalar(
                "SELECT id FROM checkpoints WHERE project_id = ?
                 AND date(created_at / 1000, 'unixepoch', 'localtime')
                     BETWEEN date('now', 'localtime', ?) AND date('now', 'localtime', ?)",
            )
            .bind(project_id)
            .bind(format!("-{from} days"))
            .bind(format!("-{to} days"))
            .fetch_all(&self.db)
            .await?;
            for checkpoint in checkpoints.iter().filter(|c| ids.contains(&c.id)) {
                for kind in [Kind::Note, Kind::NextStep, Kind::Decision] {
                    let piece = saved(kind, checkpoint, latest, "Saved in that time");
                    if !piece.body.is_empty() {
                        all.push(piece);
                    }
                }
            }
            if ids.is_empty() {
                gaps.push("No checkpoint was saved in that time.".into());
            }
        }
        if question.stopped || question.next {
            match first {
                // Also when it was left blank: an older one isn't the user's intent any more.
                Some(last) => {
                    all.push(saved(
                        Kind::NextStep,
                        last,
                        latest,
                        "Your latest saved next step",
                    ));
                    if question.stopped {
                        all.push(saved(Kind::Note, last, latest, "Your latest note"));
                    }
                }
                None => gaps.push("No checkpoint was saved in this project yet.".into()),
            }
        }
        if question.status {
            let status: crate::library::Status =
                sqlx::query_scalar("SELECT status FROM projects WHERE id = ?")
                    .bind(project_id)
                    .fetch_one(&self.db)
                    .await?;
            let key = "status".into();
            all.push(piece(
                Kind::Status,
                key,
                &format!("{status:?}"),
                "The status you set",
            ));
            if let Some(last) = first.filter(|last| !last.progress.trim().is_empty()) {
                all.push(saved(Kind::Note, last, latest, "Your latest note"));
            }
        }
        if question.why {
            let matching = matching.iter().filter(|piece| piece.kind == Kind::Decision);
            all.extend(matching.take(MOST_DECISIONS).cloned());
            // The words of a question can all differ from those of the decision that answers it.
            let mut decided: Vec<_> = checkpoints
                .iter()
                .filter(|checkpoint| !checkpoint.decision.trim().is_empty())
                .collect();
            decided.sort_by_key(|checkpoint| !checkpoint.decision_pinned);
            if decided.is_empty() {
                gaps.push("No decision was saved in this project.".into());
            }
            let why = "A saved decision. It may not be about your question";
            let decided = decided.into_iter().take(MOST_DECISIONS);
            all.extend(decided.map(|checkpoint| saved(Kind::Decision, checkpoint, latest, why)));
        }
        Ok(all)
    }

    /// Commits and uncommitted files, only when the question is about time or changes.
    async fn git_pieces(
        &self,
        project_id: i64,
        question: &Question,
        gaps: &mut Vec<String>,
    ) -> Result<Vec<Evidence>> {
        let mut all = Vec::new();
        if !question.changed && question.days.is_none() {
            return Ok(all);
        }
        let seen = match self.checkpoint_evidence(project_id).await {
            Ok(seen) => seen,
            Err(AppError::Git(reason)) => {
                gaps.push(reason);
                return Ok(all);
            }
            Err(error) => return Err(error),
        };
        let commit = |commit: &crate::recap::Commit, why| Evidence {
            title: commit.id.clone(),
            place: commit.date.clone(),
            past: true,
            ..piece(
                Kind::Commit,
                format!("commit-{}", commit.id),
                &commit.subject,
                why,
            )
        };
        if let Some((from, to)) = question.days {
            let (from, to): (String, String) =
                sqlx::query_as("SELECT date('now', 'localtime', ?), date('now', 'localtime', ?)")
                    .bind(format!("-{from} days"))
                    .bind(format!("-{to} days"))
                    .fetch_one(&self.db)
                    .await?;
            let dated = seen.commits.iter().map(|seen| &seen.commit);
            let dated = dated.filter(|found| from <= found.date && found.date <= to);
            all.extend(dated.map(|found| commit(found, "Committed in that time, by anyone")));
        }
        if question.changed {
            let known = seen.since.is_some();
            let new = seen.commits.iter().filter(|seen| !known || seen.is_new);
            let why = match &seen.since {
                Some(start) if start.session => "New since you last resumed, by anyone",
                Some(_) => "New since your latest checkpoint, by anyone",
                None => "One of the latest commits, by anyone",
            };
            all.extend(new.take(MOST_COMMITS).map(|seen| commit(&seen.commit, why)));
            gaps.extend(seen.why);

            let branch = seen.branch.as_deref().unwrap_or("no branch");
            let files = if seen.total == 1 { "file" } else { "files" };
            let mut now = format!("On {branch}, with {} uncommitted {files}", seen.total);
            for (index, seen) in seen.changes.iter().take(MOST_PATHS).enumerate() {
                let mark = if index == 0 { ": " } else { ", " };
                let already = if seen.already { ", as before" } else { "" };
                let (path, state) = (&seen.change.path, seen.change.state());
                write!(now, "{mark}{path} ({state}{already})").expect("text always fits");
            }
            all.push(piece(
                Kind::Changes,
                "changes".into(),
                &now,
                "Read from Git now",
            ));
        }
        Ok(all)
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use std::{fs, path::Path};

    use tempfile::TempDir;

    use super::*;
    use crate::{
        library::{
            Pin, Status,
            tests::{FakePlatform, folder, new_project, open},
        },
        memory::FactKind,
        overview::tests::approve,
        repository::tests::git,
    };

    pub(crate) const ALL: Scope = Scope {
        records: true,
        files: None,
    };

    pub(crate) async fn project(
        dir: &TempDir,
        library: &Library,
        name: &str,
    ) -> (i64, std::path::PathBuf, String) {
        let root = folder(dir, name);
        let id = library
            .create_project(new_project(&root), "")
            .await
            .unwrap();
        let projects = library.projects().await.unwrap();
        let shown = projects.into_iter().find(|p| p.id == id).unwrap().root_path;
        (id, root, shown)
    }

    pub(crate) async fn save(
        library: &Library,
        id: i64,
        note: &str,
        next: &str,
        decision: &str,
        days_ago: i64,
    ) {
        let saved = library.save_checkpoint(id, note, next, Status::Active, decision, Pin::No);
        saved.await.unwrap();
        // Noon, so it is the same day whatever the clock says now.
        sqlx::query(
            "UPDATE checkpoints SET created_at = 1000 * unixepoch('now', 'localtime', 'start of day', ?, '+12 hours', 'utc')
             WHERE id = (SELECT max(id) FROM checkpoints)",
        )
        .bind(format!("-{days_ago} days"))
        .execute(&library.db)
        .await
        .unwrap();
    }

    pub(crate) fn write(root: &Path, path: &str, text: &str) {
        let file = root.join(path);
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        fs::write(file, text).unwrap();
    }

    fn kinds(found: &Gathered) -> Vec<Kind> {
        found.evidence.iter().map(|piece| piece.kind).collect()
    }

    #[test]
    fn questions_are_routed_by_what_they_ask() {
        let on = |text| understand(text);
        assert!(on("Where did I stop?").stopped && on("Where was I").words.is_empty());
        assert!(on("What should I do next?").next && !on("Which Next.js version?").next);
        assert_eq!(on("What did I do yesterday?").days, Some((1, 1)));
        assert_eq!(on("notes from 3 days ago").days, Some((3, 3)));
        assert_eq!(on("99999999999 days ago").days, None);
        assert!(on("What changed since then?").changed);
        let why = on("Why did we choose SQLite?");
        assert!(why.why && why.words == "SQLite?");
        assert!(on("Pourquoi a-t-on choisi SQLite ?").why);
        assert_eq!(
            on("Where is save_checkpoint implemented?").words,
            "save_checkpoint implemented?"
        );
        // Nothing but common words, and no question UnFold knows.
        assert_eq!(on("the").words, "the");
    }

    #[tokio::test]
    async fn r03_same_file_names_in_two_projects_never_mix() {
        let dir = TempDir::new().unwrap();
        let library = open(&dir, &FakePlatform::default()).await;
        let (one, first, shown) = project(&dir, &library, "One").await;
        let (two, second, theirs) = project(&dir, &library, "Two").await;
        write(&first, "docs/port.md", "The server port is 4000.");
        write(&second, "docs/port.md", "The server port is 9000.");
        write(
            &first,
            "private.md",
            "The port password is hidden elsewhere.",
        );
        approve(&library, one, &shown, &["docs/port.md"]).await;
        approve(&library, two, &theirs, &["docs/port.md"]).await;
        save(&library, one, "The port moved to 4000", "", "", 0).await;
        save(&library, two, "The port moved to 9000", "", "", 0).await;

        for (id, shown, mine, other) in [
            (one, &shown, "4000", "9000"),
            (two, &theirs, "9000", "4000"),
        ] {
            let found = library
                .find_evidence(id, shown, "Which port?", ALL)
                .await
                .unwrap();
            assert_eq!(kinds(&found), [Kind::Note, Kind::Passage]);
            assert!(found.evidence.iter().all(|piece| piece.body.contains(mine)));
            assert!(
                found
                    .evidence
                    .iter()
                    .all(|piece| !piece.body.contains(other))
            );
        }
        // A selection narrows, and can't add a file nobody approved.
        let only = |records, files: &[&str]| Scope {
            records,
            files: Some(files.iter().map(|path| (*path).into()).collect()),
        };
        let search = |scope| library.find_evidence(one, &shown, "port", scope);
        assert_eq!(kinds(&search(only(true, &[])).await.unwrap()), [Kind::Note]);
        assert_eq!(
            kinds(&search(only(false, &["docs/port.md"])).await.unwrap()),
            [Kind::Passage]
        );
        assert!(
            search(only(false, &["private.md"]))
                .await
                .unwrap()
                .evidence
                .is_empty()
        );
        assert!(matches!(
            search(only(false, &[])).await,
            Err(AppError::Invalid(_))
        ));
        assert!(
            library
                .find_evidence(one, &theirs, "port", ALL)
                .await
                .is_err()
        );
        library.set_analysis(one, false).await.unwrap();
        assert!(search(ALL).await.is_err());
    }

    #[tokio::test]
    async fn r03_names_yesterday_and_a_paraphrase() {
        let dir = TempDir::new().unwrap();
        let library = open(&dir, &FakePlatform::default()).await;
        let (id, root, shown) = project(&dir, &library, "Shop").await;
        write(
            &root,
            "src/backup.ts",
            "export function validateBackup(file: string) {}\n",
        );
        write(&root, "README.md", "# Shop\nSells tea.\n");
        approve(&library, id, &shown, &["src/backup.ts", "README.md"]).await;
        save(&library, id, "Older work", "Old step", "", 5).await;
        save(
            &library,
            id,
            "Wrote the sign-in page",
            "Test it",
            "Sign in with passkeys only",
            1,
        )
        .await;
        save(&library, id, "Cleaned up", "", "", 0).await;
        let ask = |text: &'static str| library.find_evidence(id, &shown, text, ALL);

        // A name, whole or in the words it is made of.
        for text in ["validateBackup", "Where is backup validation implemented?"] {
            assert_eq!(ask(text).await.unwrap().evidence[0].path, "src/backup.ts");
        }

        let found = ask("What did I do yesterday?").await.unwrap();
        let texts: Vec<_> = found
            .evidence
            .iter()
            .map(|piece| piece.body.as_str())
            .collect();
        assert_eq!(
            texts,
            [
                "Wrote the sign-in page",
                "Test it",
                "Sign in with passkeys only"
            ]
        );
        assert!(found.evidence.iter().all(|piece| piece.past));
        assert_eq!(found.gaps, ["This project folder has no Git repository."]);
        let none = ask("What did I do 3 days ago?").await.unwrap();
        assert!(none.evidence.is_empty());
        assert_eq!(none.gaps[1], "No checkpoint was saved in that time.");

        // No word in common: words alone find nothing, and the question still finds the decision.
        let text = "Why did we drop passwords?";
        let words = library
            .search_passages(id, &shown, text, None)
            .await
            .unwrap();
        assert!(words.hits.is_empty());
        let found = ask(text).await.unwrap();
        assert_eq!(found.evidence[0].body, "Sign in with passkeys only");
        assert!(found.evidence[0].why.contains("may not be about"));

        // The latest next step is blank, and no older one takes its place.
        let found = ask("Where did I stop?").await.unwrap();
        assert_eq!(kinds(&found), [Kind::NextStep, Kind::Note]);
        assert_eq!(
            (found.evidence[0].body.as_str(), found.evidence[0].past),
            ("", false)
        );
        assert_eq!(found.evidence[1].body, "Cleaned up");
    }

    #[tokio::test]
    async fn r03_the_users_words_lead_and_disagreements_stay() {
        let dir = TempDir::new().unwrap();
        let library = open(&dir, &FakePlatform::default()).await;
        let (id, root, shown) = project(&dir, &library, "Shop").await;
        write(&root, "README.md", "# Shop\nSells tea online.\n");
        write(&root, "notes.md", "Tea again.");
        approve(&library, id, &shown, &["README.md", "notes.md"]).await;
        let fact = library.add_fact(id, FactKind::Purpose, "", "Sells coffee to cafés");
        fact.await.unwrap();
        let ask = |text: &'static str| library.find_evidence(id, &shown, text, ALL);
        let pair = [Kind::Fact, Kind::Claim];
        for text in ["What is this project?", "coffee", "tea online"] {
            assert_eq!(kinds(&ask(text).await.unwrap())[..2], pair, "{text}");
        }
        // A file that changed isn't searched, and what it said before doesn't count.
        write(&root, "README.md", "# Shop\nSells maps, since this week.\n");
        let found = ask("What is this project?").await.unwrap();
        assert_eq!(kinds(&found), [Kind::Fact]);
        assert_eq!(found.skipped[0].path, "README.md");
    }

    #[tokio::test]
    async fn what_does_not_fit_or_repeats_is_left_out() {
        let dir = TempDir::new().unwrap();
        let library = open(&dir, &FakePlatform::default()).await;
        let (id, _, shown) = project(&dir, &library, "Shop").await;
        for _ in 0..3 {
            save(&library, id, "", "Fix the tea page", "", 0).await;
        }
        let ask = || library.find_evidence(id, &shown, "tea", ALL);
        let found = ask().await.unwrap();
        assert_eq!((found.evidence.len(), found.omitted), (1, 0));
        assert!(!found.evidence[0].past);
        for n in 0..6 {
            save(
                &library,
                id,
                &format!("tea {n} {}", "x".repeat(3_000)),
                "",
                "",
                0,
            )
            .await;
        }
        let found = ask().await.unwrap();
        assert!(found.used <= LIMIT && found.omitted == 3);
    }

    #[tokio::test]
    async fn changes_come_git_pieces_now_and_commits_are_dated() {
        let dir = TempDir::new().unwrap();
        let library = open(&dir, &FakePlatform::default()).await;
        let (id, root, shown) = project(&dir, &library, "Shop").await;
        git(&root, &["init", "-q", "-b", "main"]);
        write(&root, "a.md", "one");
        git(&root, &["add", "."]);
        git(&root, &["commit", "-qm", "Add the tea page"]);
        library.set_git_snapshots(id, true).await.unwrap();
        save(&library, id, "Page done", "", "", 0).await;
        write(&root, "a.md", "one two");
        git(&root, &["commit", "-qam", "Add the coffee page"]);
        write(&root, "b.md", "new");

        let ask = |text: &'static str| library.find_evidence(id, &shown, text, ALL);
        let found = ask("What changed since then?").await.unwrap();
        assert_eq!(kinds(&found), [Kind::Commit, Kind::Changes]);
        assert_eq!(found.evidence[0].body, "Add the coffee page");
        assert_eq!(
            found.evidence[1].body,
            "On main, with 1 uncommitted file: b.md (untracked)"
        );
        assert!(found.evidence[0].past && !found.evidence[1].past);
        let today = ask("What happened today?").await.unwrap();
        assert_eq!(kinds(&today), [Kind::Note, Kind::Commit, Kind::Commit]);
        // Any other question leaves Git alone.
        assert_eq!(kinds(&ask("page").await.unwrap()), [Kind::Note]);
    }
}
