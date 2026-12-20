-- What the last launch of each project did: when, which profile, and each action's outcome.
-- Never command arguments, environment values or program output.
-- Not part of backups: it describes this machine, and a restore starts without it.
CREATE TABLE last_runs (
    project_id INTEGER PRIMARY KEY REFERENCES projects (id) ON DELETE CASCADE,
    ran_at     INTEGER NOT NULL, -- Unix milliseconds
    profile    TEXT NOT NULL,
    items      TEXT NOT NULL     -- JSON: [{actionId, name, kind, state, message}]
) STRICT;
