-- Change tracking is off until the user turns it on for a project and picks its files.
ALTER TABLE projects ADD COLUMN track_changes INTEGER NOT NULL DEFAULT 0 CHECK (track_changes IN (0, 1));
ALTER TABLE resources ADD COLUMN tracked INTEGER NOT NULL DEFAULT 0 CHECK (tracked IN (0, 1));

-- The size and date of each tracked file when a checkpoint was saved. Never its contents.
-- Not part of backups: a restore starts without baselines, so nothing compares against another machine.
CREATE TABLE baselines (
    checkpoint_id INTEGER NOT NULL REFERENCES checkpoints (id) ON DELETE CASCADE,
    resource_id   INTEGER NOT NULL REFERENCES resources (id) ON DELETE CASCADE,
    -- The exact file read: after a relink or a new target the paths differ and there is no baseline.
    path          TEXT NOT NULL,
    modified      INTEGER, -- Unix milliseconds; NULL when the file couldn't be read
    size          INTEGER,
    PRIMARY KEY (checkpoint_id, resource_id)
) STRICT;
