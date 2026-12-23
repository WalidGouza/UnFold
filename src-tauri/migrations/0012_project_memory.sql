-- What the user says about a project. Independent of any file, so forgetting an analysis or
-- moving the project keeps it. Part of backups.
CREATE TABLE project_facts (
    id         INTEGER PRIMARY KEY,
    project_id INTEGER NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
    kind       TEXT NOT NULL CHECK (kind IN ('purpose', 'component', 'constraint')),
    about      TEXT NOT NULL DEFAULT '', -- a component's folder; empty is the project folder
    text       TEXT NOT NULL CHECK (trim(text) <> ''),
    updated_at INTEGER NOT NULL -- Unix milliseconds
) STRICT;
-- One purpose, and one statement per component. Constraints are a list.
CREATE UNIQUE INDEX project_facts_once ON project_facts (project_id, kind, about) WHERE kind <> 'constraint';
CREATE INDEX project_facts_project ON project_facts (project_id);

-- The files the user approved and asked UnFold to remember. A row is that consent.
-- Not part of backups: a restore needs the user's consent again.
CREATE TABLE analyses (
    project_id  INTEGER PRIMARY KEY REFERENCES projects (id) ON DELETE CASCADE,
    level       TEXT NOT NULL CHECK (level IN ('quick', 'standard', 'deep')),
    observed_at INTEGER NOT NULL, -- Unix milliseconds
    extractor   INTEGER NOT NULL -- the version of the code that read the files
) STRICT;

-- Where the approved excerpts are, and never their text.
CREATE TABLE analysis_sources (
    id          INTEGER PRIMARY KEY,
    project_id  INTEGER NOT NULL REFERENCES analyses (project_id) ON DELETE CASCADE,
    path        TEXT NOT NULL, -- relative to the project folder
    fingerprint TEXT NOT NULL, -- of the whole file, as Git computes it
    size        INTEGER NOT NULL,
    modified    INTEGER NOT NULL, -- Unix milliseconds
    places      TEXT NOT NULL CHECK (json_valid(places)),
    UNIQUE (project_id, path)
) STRICT;

-- What an approved excerpt says about the project.
CREATE TABLE claims (
    id        INTEGER PRIMARY KEY,
    source_id INTEGER NOT NULL REFERENCES analysis_sources (id) ON DELETE CASCADE,
    kind      TEXT NOT NULL CHECK (kind IN ('purpose', 'component')),
    about     TEXT NOT NULL,
    text      TEXT NOT NULL,
    place     TEXT NOT NULL
) STRICT;
CREATE INDEX claims_source ON claims (source_id);

-- Another folder needs the user's consent again, whatever changed it.
CREATE TRIGGER analyses_end_on_relink AFTER UPDATE OF root_path ON projects
WHEN old.root_path <> new.root_path
BEGIN
    DELETE FROM analyses WHERE project_id = new.id;
END;
