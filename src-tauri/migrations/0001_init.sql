CREATE TABLE categories (
    id    INTEGER PRIMARY KEY AUTOINCREMENT,
    name  TEXT NOT NULL UNIQUE COLLATE NOCASE,
    color TEXT NOT NULL
) STRICT;

INSERT INTO categories (name, color) VALUES
    ('Personal', '#A07BFA'),
    ('University', '#41D285'),
    ('Work', '#649AFB');

-- AUTOINCREMENT: an ID is never reused, so a stale reference can't point at another project.
CREATE TABLE projects (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    name             TEXT NOT NULL CHECK (trim(name) <> ''),
    root_path        TEXT NOT NULL,
    category_id      INTEGER REFERENCES categories (id) ON DELETE SET NULL,
    status           TEXT NOT NULL CHECK (status IN ('active', 'paused', 'blocked', 'completed')),
    created_at       INTEGER NOT NULL, -- Unix milliseconds
    last_activity_at INTEGER NOT NULL
) STRICT;

CREATE TABLE checkpoints (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id INTEGER NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
    progress   TEXT NOT NULL,
    next_step  TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    CHECK (trim(progress) <> '' OR trim(next_step) <> '')
) STRICT;

CREATE INDEX checkpoints_by_project ON checkpoints (project_id, id);
