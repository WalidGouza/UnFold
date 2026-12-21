//! Read-only, on-demand Git inspection. No model, subprocess, remote or database access.
use git2::{Repository, RepositoryOpenFlags, Status, StatusOptions};
use serde::Serialize;
use std::path::Path;

#[derive(Serialize, Debug)]
pub struct Change {
    path: String,
    staged: bool,
    unstaged: bool,
    untracked: bool,
    conflict: bool,
    unreadable: bool,
}

#[derive(Serialize, Debug)]
pub struct Revision {
    id: String,
    subject: String,
    timestamp: i64,
}

#[derive(Serialize, Debug)]
pub struct Report {
    branch: Option<String>,
    commits: Vec<Revision>,
    changes: Vec<Change>,
    total: usize,
    staged: usize,
    unstaged: usize,
    untracked: usize,
    conflicts: usize,
    unreadable: usize,
}

// A linked worktree uses a regular file. Never discover a parent repository.
pub fn marker(root: &Path) -> bool {
    root.join(".git")
        .symlink_metadata()
        .is_ok_and(|m| m.is_dir() || m.is_file())
}

pub fn inspect(root: &Path) -> Result<Report, String> {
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
    read(&repo).map_err(|_| {
        "Git could not read the local history or index. Check the repository and retry.".into()
    })
}

fn read(repo: &Repository) -> Result<Report, git2::Error> {
    let (branch, head) = match repo.head() {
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
    };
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
        if report.changes.len() < 200 {
            report.changes.push(change);
        }
    }
    Ok(report)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{fs, process::Command};
    use tempfile::tempdir;

    fn git(dir: &Path, args: &[&str]) {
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
    }
}
