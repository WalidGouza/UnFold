-- Off means that nothing reads this project's files to describe it, and nothing goes to a model.
-- What was remembered stays, unused. Launching, notes and the Git panel don't depend on it.
ALTER TABLE projects ADD COLUMN analysis INTEGER NOT NULL DEFAULT 1 CHECK (analysis IN (0, 1));
