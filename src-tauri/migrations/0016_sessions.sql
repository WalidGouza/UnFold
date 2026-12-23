-- The repository when the user last resumed a project, to tell what is new when wrapping up.
-- Only with git_snapshots on, and apart from checkpoints. Not part of backups.
CREATE TABLE sessions (
    project_id INTEGER PRIMARY KEY REFERENCES projects (id) ON DELETE CASCADE,
    root_path  TEXT NOT NULL, -- the exact folder read
    started_at INTEGER NOT NULL, -- Unix milliseconds
    common_dir TEXT NOT NULL,
    branch     TEXT, -- NULL when HEAD is detached
    head       TEXT, -- full object ID; NULL before the first commit
    total      INTEGER NOT NULL,
    changes    TEXT NOT NULL CHECK (json_valid(changes)) -- as in git_snapshots
) STRICT;
