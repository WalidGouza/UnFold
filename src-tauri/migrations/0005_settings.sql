-- One row holding every preference as JSON, so a new preference needs no migration.
CREATE TABLE settings (
    id    INTEGER PRIMARY KEY CHECK (id = 1),
    value TEXT NOT NULL CHECK (json_valid(value))
) STRICT;

-- A profile restored from a backup is shown for review before it first runs.
ALTER TABLE profiles ADD COLUMN restored INTEGER NOT NULL DEFAULT 0 CHECK (restored IN (0, 1));
