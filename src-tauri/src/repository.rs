//! Read-only Git inspection. No model, subprocess, remote or database access.
use git2::{
    Delta, DiffOptions, ErrorCode, FileMode, Oid, Patch, Repository, RepositoryOpenFlags, Status,
    StatusOptions,
};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashSet,
    path::Path,
    time::{Duration, Instant},
};

const MAX_PATHS: usize = 200;
/// Larger files are listed without line counts, like binary ones.
const MAX_COUNTED_BYTES: i64 = 5_000_000;
/// Counting opens every changed file, which is slow for thousands. The rest are listed uncounted.
const COUNT_TIME: Duration = Duration::from_secs(5);

#[derive(Clone, PartialEq, Serialize, Deserialize, Debug)]
pub struct Change {
    pub path: String,
    staged: bool,
    unstaged: bool,
    untracked: bool,
    conflict: bool,
    unreadable: bool,
}

impl Change {
    /// In a word, for a model that only sees the path.
    pub fn state(&self) -> &'static str {
        match self {
            Self { conflict: true, .. } => "conflict",
            Self {
                untracked: true, ..
            } => "untracked",
            _ => "changed",
        }
    }
}

#[derive(Serialize, Debug)]
pub struct Revision {
    id: String,
    subject: String,
    timestamp: i64,
}

#[derive(Serialize, Debug)]
pub struct Report {
    pub branch: Option<String>,
    commits: Vec<Revision>,
    pub changes: Vec<Change>,
    pub total: usize,
    pub staged: usize,
    pub unstaged: usize,
    pub untracked: usize,
    pub conflicts: usize,
    pub unreadable: usize,
}

/// The repository at one moment, to keep with a checkpoint.
#[derive(Debug)]
pub struct Snapshot {
    /// This worktree's own data, and the repository its worktrees share.
    pub git_dir: String,
    pub common_dir: String,
    /// The full ID, or `None` before the first commit.
    pub head: Option<String>,
    pub report: Report,
}

/// What a checkpoint remembers of the repository, to compare with today.
#[derive(Debug, Clone)]
pub struct Baseline {
    pub common_dir: String,
    pub branch: Option<String>,
    pub head: Option<String>,
    pub total: i64,
    pub changes: Vec<Change>,
}

/// How today's commit relates to the saved one.
#[derive(Debug, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Relation {
    Same,
    Ahead,
    Behind,
    /// Each side has commits the other lacks, as after a rebase or on another branch.
    Diverged,
    Unavailable {
        reason: &'static str,
    },
}

/// One path that differs between the two commits. Without line counts for binary and large files,
/// and once counting has taken too long.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileDelta {
    pub path: String,
    pub old_path: Option<String>,
    pub status: &'static str,
    pub lines: Option<(usize, usize)>,
    /// It already had uncommitted edits at the checkpoint, so not all of this is newer.
    pub dirty_at_checkpoint: bool,
}

#[derive(Debug, Serialize)]
pub struct SeenChange {
    #[serde(flatten)]
    pub change: Change,
    /// Same path and status then. The contents may still differ.
    pub already: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Since {
    pub relation: Relation,
    /// Commits only today's side has, and only the saved side has.
    pub ahead: usize,
    pub behind: usize,
    pub saved_branch: Option<String>,
    pub saved_head: Option<String>,
    pub branch: Option<String>,
    pub head: Option<String>,
    /// Net differences between the two commits, when today's follows the saved one.
    pub files: Vec<FileDelta>,
    pub file_total: usize,
    pub added: usize,
    pub removed: usize,
    pub uncounted: usize,
    /// The working tree now.
    pub changes: Vec<SeenChange>,
    pub total: usize,
    pub unreadable: usize,
    /// The checkpoint had more changed paths than it kept.
    pub saved_truncated: bool,
}

// A linked worktree uses a regular file. Never discover a parent repository.
pub fn marker(root: &Path) -> bool {
    root.join(".git")
        .symlink_metadata()
        .is_ok_and(|m| m.is_dir() || m.is_file())
}

pub fn inspect(root: &Path) -> Result<Report, String> {
    read(&open(root)?).map_err(unreadable)
}

pub fn snapshot(root: &Path) -> Result<Snapshot, String> {
    observe(&open(root)?, read)
}

/// Keeps an observation only if the branch and commit are the same before and after it.
fn observe(
    repo: &Repository,
    read: impl FnOnce(&Repository) -> Result<Report, git2::Error>,
) -> Result<Snapshot, String> {
    let before = head(repo).map_err(unreadable)?;
    let report = read(repo).map_err(unreadable)?;
    if head(repo).map_err(unreadable)? != before {
        return Err("The branch or commit changed while Git was being read.".into());
    }
    let text = |path: &Path| path.to_string_lossy().into_owned();
    Ok(Snapshot {
        git_dir: text(repo.path()),
        common_dir: text(repo.commondir()),
        head: before.1.map(|id| id.to_string()),
        report,
    })
}

/// Compares today's commit and working tree with a checkpoint's. Never fetches or writes.
pub fn since(root: &Path, saved: &Baseline) -> Result<Since, String> {
    let repo = open(root)?;
    let mut since = compare(&repo, saved)?;
    if since.relation == Relation::Ahead {
        net_changes(&repo, saved, &mut since, COUNT_TIME).map_err(unreadable)?;
    }
    Ok(since)
}

/// The same comparison without the files, and the full IDs of the commits made after the saved one.
pub fn newer(root: &Path, saved: &Baseline) -> Result<(Since, HashSet<String>), String> {
    let repo = open(root)?;
    let since = compare(&repo, saved)?;
    let after = || {
        let mut walk = repo.revwalk()?;
        if let Some(head) = &since.head {
            walk.push(Oid::from_str(head)?)?;
        }
        if let Some(old) = &saved.head {
            walk.hide(Oid::from_str(old)?)?;
        }
        walk.map(|id| Ok(id?.to_string()))
            .collect::<Result<HashSet<_>, git2::Error>>()
    };
    let ids = if since.relation == Relation::Ahead {
        after().map_err(unreadable)?
    } else {
        HashSet::new()
    };
    Ok((since, ids))
}

fn compare(repo: &Repository, saved: &Baseline) -> Result<Since, String> {
    let now = observe(repo, read)?;
    let mut since = Since {
        relation: Relation::Same,
        ahead: 0,
        behind: 0,
        saved_branch: saved.branch.clone(),
        saved_head: saved.head.clone(),
        branch: now.report.branch.clone(),
        head: now.head.clone(),
        files: vec![],
        file_total: 0,
        added: 0,
        removed: 0,
        uncounted: 0,
        total: now.report.total,
        unreadable: now.report.unreadable,
        saved_truncated: saved.total > saved.changes.len() as i64,
        changes: now
            .report
            .changes
            .into_iter()
            .map(|change| SeenChange {
                already: saved.changes.contains(&change),
                change,
            })
            .collect(),
    };
    since.relation = if now.common_dir != saved.common_dir {
        Relation::Unavailable {
            reason: "This folder now belongs to a different repository.",
        }
    } else {
        relate(repo, saved, &mut since).map_err(unreadable)?
    };
    Ok(since)
}

/// Finds the relation from full object IDs, and counts the commits on each side.
fn relate(repo: &Repository, saved: &Baseline, since: &mut Since) -> Result<Relation, git2::Error> {
    if saved.head == since.head {
        return Ok(Relation::Same);
    }
    let unavailable = |reason| Ok(Relation::Unavailable { reason });
    // Cut-off history can hide shared commits, so any count from it could be wrong.
    let shallow = repo.commondir().join("shallow");
    if shallow.metadata().is_ok_and(|m| m.len() > 0) {
        return unavailable("This is a shallow clone, so part of the history is missing.");
    }
    let Some(head) = &since.head else {
        return unavailable("The current branch has no commits yet.");
    };
    let head = Oid::from_str(head)?;
    let Some(old) = &saved.head else {
        // Another branch's commits may be older than the checkpoint.
        if saved.branch != since.branch {
            return unavailable("The checkpoint was saved on a branch without commits.");
        }
        let mut walk = repo.revwalk()?;
        walk.push(head)?;
        for id in walk {
            id?;
            since.ahead += 1;
        }
        return Ok(Relation::Ahead);
    };
    let old = Oid::from_str(old)?;
    if let Err(error) = repo.find_commit(old) {
        return match error.code() {
            ErrorCode::NotFound => unavailable("The saved commit is no longer in this repository."),
            _ => Err(error),
        };
    }
    match repo.merge_base(head, old) {
        Err(error) if error.code() == ErrorCode::NotFound => {
            return unavailable("The two commits share no history.");
        }
        base => base?,
    };
    (since.ahead, since.behind) = repo.graph_ahead_behind(head, old)?;
    Ok(match (since.ahead, since.behind) {
        (_, 0) => Relation::Ahead,
        (0, _) => Relation::Behind,
        _ => Relation::Diverged,
    })
}

/// Compares the two endpoint trees, so work that was undone in between doesn't count.
fn net_changes(
    repo: &Repository,
    saved: &Baseline,
    since: &mut Since,
    limit: Duration,
) -> Result<(), git2::Error> {
    let tree = |id: &Option<String>| match id {
        Some(id) => repo.find_commit(Oid::from_str(id)?)?.tree().map(Some),
        None => Ok(None),
    };
    let (old, new) = (tree(&saved.head)?, tree(&since.head)?);
    let mut options = DiffOptions::new();
    options.max_size(MAX_COUNTED_BYTES);
    let mut diff = repo.diff_tree_to_tree(old.as_ref(), new.as_ref(), Some(&mut options))?;
    diff.find_similar(None)?;
    since.file_total = diff.deltas().len();
    let started = Instant::now();
    for index in 0..since.file_total {
        let in_time = started.elapsed() < limit;
        let patch = if in_time {
            Patch::from_diff(&diff, index)?
        } else {
            None
        };
        let delta = diff.get_delta(index).expect("the index is in range");
        let (before, after) = (delta.old_file(), delta.new_file());
        let submodule = [before.mode(), after.mode()].contains(&FileMode::Commit);
        let lines = match patch {
            _ if submodule || delta.flags().is_binary() => None,
            Some(patch) => patch
                .line_stats()
                .map(|(_, added, removed)| Some((added, removed)))?,
            // Only renamed: no line changed.
            None if before.id() == after.id() => Some((0, 0)),
            None => None,
        };
        match lines {
            Some((added, removed)) => {
                since.added += added;
                since.removed += removed;
            }
            None => since.uncounted += 1,
        }
        if since.files.len() == MAX_PATHS {
            continue;
        }
        let text =
            |bytes: Option<&[u8]>| String::from_utf8_lossy(bytes.unwrap_or(b"")).into_owned();
        let (old_path, path) = (text(before.path_bytes()), text(after.path_bytes()));
        since.files.push(FileDelta {
            dirty_at_checkpoint: saved
                .changes
                .iter()
                .any(|change| change.path == path || change.path == old_path),
            status: match delta.status() {
                Delta::Added => "Added",
                Delta::Deleted => "Deleted",
                Delta::Renamed => "Renamed",
                _ => "Modified",
            },
            old_path: (delta.status() == Delta::Renamed).then_some(old_path),
            path,
            lines,
        });
    }
    Ok(())
}

fn unreadable(_: git2::Error) -> String {
    "Git could not read the local history or index. Check the repository and retry.".into()
}

/// What differs between the last commit and `bytes`, the file as it was just read. `None` when
/// nothing does, or when there is no earlier version to compare.
pub fn diff(root: &Path, path: &str, bytes: &[u8]) -> Option<String> {
    let repository = open(root).ok()?;
    let tree = repository.head().ok()?.peel_to_tree().ok()?;
    let id = tree.get_path(Path::new(path)).ok()?.id();
    let before = repository.find_blob(id).ok()?;
    let name = Some(Path::new(path));
    // Windows line endings alone aren't a change.
    let mut options = DiffOptions::new();
    options.ignore_whitespace_eol(true);
    let options = Some(&mut options);
    let patch = Patch::from_blob_and_buffer(&before, name, bytes, name, options).ok()?;
    let hunks: Vec<String> = (0..patch.num_hunks())
        .filter_map(|hunk| {
            let mut text = String::from_utf8_lossy(patch.hunk(hunk).ok()?.0.header()).into_owned();
            for line in 0..patch.num_lines_in_hunk(hunk).ok()? {
                let line = patch.line_in_hunk(hunk, line).ok()?;
                if matches!(line.origin(), '+' | '-' | ' ') {
                    text.push(line.origin());
                    text += &String::from_utf8_lossy(line.content());
                }
            }
            Some(text)
        })
        .collect();
    (!hunks.is_empty()).then(|| hunks.concat())
}

fn open(root: &Path) -> Result<Repository, String> {
    if !root.is_dir() {
        return Err("The project folder can't be reached.".into());
    }
    if !marker(root) {
        return Err("No Git repository at this project root.".into());
    }
    let repo = Repository::open_ext(
        root,
        RepositoryOpenFlags::NO_SEARCH,
        std::iter::empty::<&Path>(),
    )
    .map_err(|_| "Cannot open this repository. Check its .git data and access permissions.")?;
    let workdir = repo.workdir().and_then(|p| p.canonicalize().ok());
    if workdir.is_none() || workdir != root.canonicalize().ok() {
        return Err("Git points to a different working folder. Check the project link.".into());
    }
    Ok(repo)
}

/// The branch, or `None` when detached, and the commit, or `None` before the first one.
fn head(repo: &Repository) -> Result<(Option<String>, Option<Oid>), git2::Error> {
    Ok(match repo.head() {
        Ok(h) => (
            if h.is_branch() {
                Some(String::from_utf8_lossy(h.shorthand_bytes()).into_owned())
            } else {
                None
            },
            Some(h.peel_to_commit()?.id()),
        ),
        Err(e) if e.code() == git2::ErrorCode::UnbornBranch => {
            let h = repo.find_reference("HEAD")?;
            (
                Some(
                    h.symbolic_target()
                        .unwrap_or("Unborn branch")
                        .trim_start_matches("refs/heads/")
                        .to_owned(),
                ),
                None,
            )
        }
        Err(e) => return Err(e),
    })
}

fn read(repo: &Repository) -> Result<Report, git2::Error> {
    let (branch, head) = head(repo)?;
    let mut commits = Vec::new();
    if let Some(id) = head {
        let mut walk = repo.revwalk()?;
        walk.push(id)?;
        for oid in walk.take(10) {
            let c = repo.find_commit(oid?)?;
            let title = c.summary().unwrap_or("(subject unavailable)");
            commits.push(Revision {
                id: c.id().to_string(),
                subject: title.chars().take(240).collect(),
                timestamp: c.time().seconds(),
            });
        }
    }
    let mut options = StatusOptions::new();
    options
        .include_ignored(false)
        .include_untracked(true)
        .recurse_untracked_dirs(true)
        .include_unreadable(true)
        .exclude_submodules(true)
        .update_index(false);
    let statuses = repo.statuses(Some(&mut options))?;
    let mut report = Report {
        branch,
        commits,
        changes: vec![],
        total: statuses.len(),
        staged: 0,
        unstaged: 0,
        untracked: 0,
        conflicts: 0,
        unreadable: 0,
    };
    for entry in statuses.iter() {
        let flags = entry.status();
        let change = Change {
            path: String::from_utf8_lossy(entry.path_bytes()).into_owned(),
            staged: flags.intersects(
                Status::INDEX_NEW
                    | Status::INDEX_DELETED
                    | Status::INDEX_MODIFIED
                    | Status::INDEX_TYPECHANGE
                    | Status::INDEX_RENAMED,
            ),
            unstaged: flags.intersects(
                Status::WT_MODIFIED
                    | Status::WT_DELETED
                    | Status::WT_TYPECHANGE
                    | Status::WT_RENAMED,
            ),
            conflict: flags.contains(Status::CONFLICTED),
            untracked: flags.contains(Status::WT_NEW),
            unreadable: flags.contains(Status::WT_UNREADABLE),
        };
        report.staged += change.staged as usize;
        report.unstaged += change.unstaged as usize;
        report.untracked += change.untracked as usize;
        report.conflicts += change.conflict as usize;
        report.unreadable += change.unreadable as usize;
        if report.changes.len() < MAX_PATHS {
            report.changes.push(change);
        }
    }
    Ok(report)
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use std::{fs, process::Command};
    use tempfile::tempdir;

    pub(crate) fn git(dir: &Path, args: &[&str]) {
        let out = Command::new("git")
            .current_dir(dir)
            .args([
                "-c",
                "user.name=UnFold test",
                "-c",
                "user.email=test@example.invalid",
                "-c",
                "commit.gpgsign=false",
            ])
            .args(args)
            .output()
            .unwrap();
        assert!(
            out.status.success(),
            "{}",
            String::from_utf8_lossy(&out.stderr)
        );
    }

    #[test]
    fn root_only_and_unborn() {
        let d = tempdir().unwrap();
        let p = d.path();
        assert!(!marker(p));
        git(p, &["init", "-b", "main"]);
        let r = inspect(p).unwrap();
        assert_eq!(r.branch.as_deref(), Some("main"));
        assert!(r.commits.is_empty());
        fs::create_dir(p.join("child")).unwrap();
        assert!(inspect(&p.join("child")).is_err());
        fs::create_dir(p.join("child/.git")).unwrap();
        assert!(inspect(&p.join("child")).is_err());
    }

    #[test]
    fn overlapping_changes_ignored_files_and_read_only_index() {
        let d = tempdir().unwrap();
        let p = d.path();
        git(p, &["init", "-b", "main"]);
        fs::write(p.join(".gitignore"), "hidden\n").unwrap();
        fs::write(p.join("a file"), "before").unwrap();
        git(p, &["add", "."]);
        git(p, &["commit", "-m", "Initial work"]);
        fs::write(p.join("a file"), "staged").unwrap();
        git(p, &["add", "."]);
        fs::write(p.join("a file"), "later edits").unwrap();
        fs::write(p.join("hidden"), "ignored").unwrap();
        fs::write(p.join("Résumé.txt"), "new").unwrap();
        let before = fs::read(p.join(".git/index")).unwrap();
        let r = inspect(p).unwrap();
        assert_eq!((r.total, r.staged, r.unstaged, r.untracked), (2, 1, 1, 1));
        assert_eq!(r.commits[0].subject, "Initial work");
        assert!(
            r.changes
                .iter()
                .any(|c| c.path == "a file" && c.staged && c.unstaged)
        );
        assert_eq!(before, fs::read(p.join(".git/index")).unwrap());
    }

    #[test]
    fn g02_a_commit_or_branch_switch_during_the_read_discards_it() {
        let d = tempdir().unwrap();
        let p = d.path();
        git(p, &["init", "-b", "main"]);
        git(p, &["commit", "--allow-empty", "-m", "One"]);
        let repo = super::open(p).unwrap();
        for command in [
            &["commit", "--allow-empty", "-m", "Two"][..],
            // Same commit, another branch.
            &["switch", "-c", "other"],
        ] {
            let late = observe(&repo, |repo| {
                let report = read(repo);
                git(p, command);
                report
            });
            assert!(late.unwrap_err().contains("changed while"));
        }
        assert_eq!(snapshot(p).unwrap().report.branch.as_deref(), Some("other"));
    }

    /// Today's state as a checkpoint would keep it.
    fn saved(p: &Path) -> Baseline {
        let now = snapshot(p).unwrap();
        Baseline {
            common_dir: now.common_dir,
            branch: now.report.branch,
            head: now.head,
            total: now.report.total as i64,
            changes: now.report.changes,
        }
    }

    fn commit(p: &Path, file: &str, text: impl AsRef<[u8]>) {
        fs::write(p.join(file), text).unwrap();
        git(p, &["add", "."]);
        git(p, &["commit", "-m", file]);
    }

    fn unavailable(since: &Since) -> &str {
        match &since.relation {
            Relation::Unavailable { reason } => reason,
            other => panic!("{other:?}"),
        }
    }

    #[test]
    fn g04_counts_commits_and_net_changes_without_the_history_preview() {
        let d = tempdir().unwrap();
        let p = d.path();
        git(p, &["init", "-b", "main"]);
        let long: String = (0..40).map(|i| format!("line {i}\n")).collect();
        fs::write(p.join("old name.txt"), &long).unwrap();
        fs::write(p.join("draft.txt"), "a\n").unwrap();
        commit(p, "edited.txt", "one\ntwo\n");
        // Uncommitted at the checkpoint: one is committed later, the other stays as it is.
        fs::write(p.join("draft.txt"), "a\nb\n").unwrap();
        fs::write(p.join("loose.txt"), "x").unwrap();
        let base = saved(p);
        assert_eq!(since(p, &base).unwrap().relation, Relation::Same);

        git(p, &["add", "draft.txt"]);
        git(p, &["commit", "-m", "Draft"]);
        git(p, &["switch", "-c", "side"]);
        for i in 0..4 {
            git(p, &["commit", "--allow-empty", "-m", &format!("Side {i}")]);
        }
        git(p, &["switch", "main"]);
        for i in 0..5 {
            git(p, &["commit", "--allow-empty", "-m", &format!("Main {i}")]);
        }
        git(p, &["merge", "--no-ff", "-m", "Merge", "side"]);
        git(p, &["mv", "old name.txt", "Résumé.txt"]);
        git(p, &["commit", "-m", "Rename"]);
        fs::write(p.join("edited.txt"), "one\nthree\nfour\n").unwrap();
        git(p, &["commit", "-am", "Edit"]);
        fs::write(p.join("image.bin"), b"\x00\x01\x02").unwrap();
        git(p, &["add", "image.bin"]);
        git(p, &["commit", "-m", "Binary"]);
        fs::write(p.join("new.txt"), "now").unwrap();

        let index = fs::read(p.join(".git/index")).unwrap();
        let r = since(p, &base).unwrap();
        assert_eq!((&r.relation, r.ahead, r.behind), (&Relation::Ahead, 14, 0));
        let files: Vec<_> = r
            .files
            .iter()
            .map(|f| (f.path.as_str(), f.status, f.lines, f.dirty_at_checkpoint))
            .collect();
        assert_eq!(
            files,
            [
                ("Résumé.txt", "Renamed", Some((0, 0)), false),
                ("draft.txt", "Modified", Some((1, 0)), true),
                ("edited.txt", "Modified", Some((2, 1)), false),
                ("image.bin", "Added", None, false),
            ]
        );
        assert_eq!(r.files[0].old_path.as_deref(), Some("old name.txt"));
        assert_eq!(
            (r.file_total, r.added, r.removed, r.uncounted),
            (4, 3, 1, 1)
        );
        let tree: Vec<_> = r
            .changes
            .iter()
            .map(|c| (c.change.path.as_str(), c.already))
            .collect();
        assert_eq!(tree, [("loose.txt", true), ("new.txt", false)]);
        assert_eq!(index, fs::read(p.join(".git/index")).unwrap());

        // Out of time: every file is still listed, and an unknown count isn't shown as zero.
        let mut late = since(
            p,
            &Baseline {
                head: None,
                ..base.clone()
            },
        )
        .unwrap();
        (late.saved_head, late.files) = (base.head.clone(), vec![]);
        (late.added, late.removed, late.uncounted) = (0, 0, 0);
        net_changes(&super::open(p).unwrap(), &base, &mut late, Duration::ZERO).unwrap();
        assert_eq!(
            (late.file_total, late.files.len(), late.uncounted),
            (4, 4, 3)
        );
        assert_eq!((late.added, late.files[1].lines), (0, None));
    }

    #[test]
    fn g05_reset_rebase_and_lost_history_get_the_right_relation() {
        let d = tempdir().unwrap();
        let p = d.path();
        git(p, &["init", "-b", "main"]);
        let unborn = saved(p);
        commit(p, "one", "1");
        commit(p, "two", "2");
        let two = saved(p);
        let first = since(p, &unborn).unwrap();
        assert_eq!(
            (first.relation, first.ahead, first.file_total),
            (Relation::Ahead, 2, 2)
        );

        git(p, &["reset", "--hard", "HEAD~1"]);
        let r = since(p, &two).unwrap();
        assert_eq!((r.relation, r.ahead, r.behind), (Relation::Behind, 0, 1));
        assert!(r.files.is_empty());

        // Rewritten, as a rebase or amend does: both sides are counted, and nothing is called new work.
        commit(p, "other", "3");
        fs::write(p.join("loose"), "kept").unwrap();
        let r = since(p, &two).unwrap();
        assert_eq!(
            (&r.relation, r.ahead, r.behind),
            (&Relation::Diverged, 1, 1)
        );
        assert!(r.files.is_empty());
        assert_eq!(r.total, 1);

        git(p, &["switch", "--orphan", "blank"]);
        assert!(unavailable(&since(p, &two).unwrap()).contains("no commits yet"));
        commit(p, "alone", "4");
        let r = since(p, &two).unwrap();
        assert!(unavailable(&r).contains("share no history"));
        assert_eq!(r.branch.as_deref(), Some("blank"));
        assert!(unavailable(&since(p, &unborn).unwrap()).contains("branch without commits"));

        let mut gone = two.clone();
        gone.head = Some("1".repeat(40));
        assert!(unavailable(&since(p, &gone).unwrap()).contains("no longer in this repository"));
        gone.common_dir = "D:/other/.git/".into();
        assert!(unavailable(&since(p, &gone).unwrap()).contains("different repository"));

        // A shallow copy that no longer has the saved commit's parents.
        git(p, &["switch", "main"]);
        git(
            p,
            &[
                "clone",
                "--depth",
                "1",
                &format!("file://{}", p.display()).replace('\\', "/"),
                "shallow",
            ],
        );
        let copy = p.join("shallow");
        let base = saved(&copy);
        assert_eq!(since(&copy, &base).unwrap().relation, Relation::Same);
        commit(&copy, "later", "5");
        let r = since(&copy, &base).unwrap();
        assert!(unavailable(&r).contains("shallow clone"));
        assert_eq!(r.total, 0);
    }

    #[test]
    fn linked_detached_worktree_and_limits() {
        let d = tempdir().unwrap();
        let p = d.path();
        git(p, &["init", "-b", "main"]);
        for i in 0..11 {
            git(p, &["commit", "--allow-empty", "-m", &format!("Step {i}")]);
        }
        git(p, &["worktree", "add", "--detach", "linked", "HEAD"]);
        let w = p.join("linked");
        assert!(w.join(".git").is_file());
        for i in 0..205 {
            fs::write(w.join(i.to_string()), "new").unwrap();
        }
        let r = inspect(&w).unwrap();
        assert!(r.branch.is_none());
        assert_eq!(r.commits.len(), 10);
        assert_eq!(r.commits[0].subject, "Step 10");
        assert_eq!((r.untracked, r.changes.len()), (205, 200));
        // Two worktrees of one repository: told apart, and known to share it.
        let (main, linked) = (snapshot(p).unwrap(), snapshot(&w).unwrap());
        assert_eq!(main.common_dir, linked.common_dir);
        assert_ne!(main.git_dir, linked.git_dir);
        assert_eq!(main.head, linked.head);
    }
}
