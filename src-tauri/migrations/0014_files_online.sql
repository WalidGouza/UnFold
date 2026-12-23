-- The user agreed that ticked file excerpts and project facts can go to Groq, for this project.
ALTER TABLE projects ADD COLUMN files_online INTEGER NOT NULL DEFAULT 0 CHECK (files_online IN (0, 1));

-- Another folder holds other files, so it needs its own yes.
CREATE TRIGGER files_online_ends_on_relink AFTER UPDATE OF root_path ON projects
WHEN old.root_path <> new.root_path
BEGIN
    UPDATE projects SET files_online = 0 WHERE id = new.id;
END;
