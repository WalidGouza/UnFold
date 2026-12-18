-- A relative target belongs to the project and follows its folder. An absolute one stays put.
CREATE TABLE resources (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id INTEGER NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
    name       TEXT NOT NULL CHECK (trim(name) <> ''),
    kind       TEXT NOT NULL CHECK (kind IN ('file', 'folder', 'app', 'link')),
    target     TEXT NOT NULL,
    app        TEXT -- Opens a file or folder instead of the system default
) STRICT;

CREATE INDEX resources_by_project ON resources (project_id);

CREATE TABLE profiles (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id INTEGER NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
    name       TEXT NOT NULL CHECK (trim(name) <> ''),
    is_default INTEGER NOT NULL DEFAULT 0 CHECK (is_default IN (0, 1))
) STRICT;

CREATE UNIQUE INDEX profile_names ON profiles (project_id, name COLLATE NOCASE);
CREATE UNIQUE INDEX one_default_profile ON profiles (project_id) WHERE is_default = 1;

-- An action either points at a resource or describes its own target.
CREATE TABLE actions (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    profile_id  INTEGER NOT NULL REFERENCES profiles (id) ON DELETE CASCADE,
    position    INTEGER NOT NULL,
    -- No cascade: a resource in use can't disappear before its actions are dealt with.
    resource_id INTEGER REFERENCES resources (id),
    name        TEXT,
    kind        TEXT CHECK (kind IN ('file', 'folder', 'app', 'link', 'terminal', 'command')),
    target      TEXT,
    app         TEXT,
    args        TEXT, -- JSON list, so an argument never needs quoting
    folder      TEXT, -- Where a command runs
    approved    TEXT, -- The exact command the user approved, as JSON
    CHECK ((resource_id IS NULL) <> (kind IS NULL))
) STRICT;

CREATE INDEX actions_by_profile ON actions (profile_id, position);
CREATE INDEX actions_by_resource ON actions (resource_id);
