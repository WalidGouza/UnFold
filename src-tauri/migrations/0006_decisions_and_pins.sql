-- A checkpoint can now hold only a decision, which SQLite can't add to an existing CHECK:
-- the table is rebuilt with the same rows and IDs.
CREATE TABLE checkpoints_new (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id      INTEGER NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
    progress        TEXT NOT NULL,
    next_step       TEXT NOT NULL,
    created_at      INTEGER NOT NULL,
    -- What was chosen and why. Saved text never changes; only the pin does.
    decision        TEXT NOT NULL DEFAULT '',
    decision_pinned INTEGER NOT NULL DEFAULT 0 CHECK (decision_pinned IN (0, 1)),
    CHECK (trim(progress) <> '' OR trim(next_step) <> '' OR trim(decision) <> ''),
    CHECK (decision_pinned = 0 OR trim(decision) <> '')
) STRICT;

INSERT INTO checkpoints_new (id, project_id, progress, next_step, created_at)
SELECT id, project_id, progress, next_step, created_at FROM checkpoints;

DROP TABLE checkpoints;
ALTER TABLE checkpoints_new RENAME TO checkpoints;
CREATE INDEX checkpoints_by_project ON checkpoints (project_id, id);

-- Up to three projects pinned above the library, in this order. Independent of favorites.
ALTER TABLE projects ADD COLUMN pin INTEGER CHECK (pin BETWEEN 1 AND 3);
CREATE UNIQUE INDEX projects_by_pin ON projects (pin);
