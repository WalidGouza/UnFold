-- Remembering the Git state at checkpoints is off until the user turns it on for a project.
ALTER TABLE projects ADD COLUMN git_snapshots INTEGER NOT NULL DEFAULT 0 CHECK (git_snapshots IN (0, 1));

-- The repository as it was when a checkpoint was saved. Never a diff, a commit message or file contents.
-- Not part of backups: a restore starts without snapshots, so nothing compares against another machine.
CREATE TABLE git_snapshots (
    checkpoint_id INTEGER PRIMARY KEY REFERENCES checkpoints (id) ON DELETE CASCADE,
    -- The exact folder read: after a relink the paths differ and there is nothing to compare.
    root_path     TEXT NOT NULL,
    observed_at   INTEGER NOT NULL, -- Unix milliseconds
    problem       TEXT, -- why Git couldn't be read; every column below is then NULL
    git_dir       TEXT, -- this worktree's own data
    common_dir    TEXT, -- the repository its worktrees share
    branch        TEXT, -- NULL when HEAD is detached
    head          TEXT, -- full object ID; NULL before the first commit
    staged        INTEGER,
    unstaged      INTEGER,
    untracked     INTEGER,
    conflicts     INTEGER,
    unreadable    INTEGER,
    total         INTEGER, -- all changed paths, when `changes` holds only the first ones
    changes       TEXT, -- JSON: relative paths and status flags, at most 200
    CHECK ((problem IS NULL) = (common_dir IS NOT NULL))
) STRICT;
