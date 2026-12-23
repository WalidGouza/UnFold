-- What the user says a project is. It wins over any suggestion, and no row means no correction.
-- Suggestions are never stored: they come from the current folder list each time.
CREATE TABLE project_types (
    project_id INTEGER NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
    type       TEXT NOT NULL CHECK (type IN ('software', 'data', 'writing', 'research', 'coursework', 'design', 'other')),
    PRIMARY KEY (project_id, type)
) STRICT;
