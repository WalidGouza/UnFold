-- A reusable project setup: resources and ordered profile actions, with a cover and a suggested category.
-- `body` is JSON: {"resources": [Item], "profiles": [{"name", "isDefault", "actions": [{"resource": index | null, "item": Item | null}]}]}.
-- Paths inside the project are relative; an empty target is a slot filled for each new project.
-- Never history, decisions, approvals, activity, pins, status or run records.
CREATE TABLE templates (
    id          INTEGER PRIMARY KEY,
    name        TEXT NOT NULL UNIQUE COLLATE NOCASE CHECK (trim(name) <> ''),
    category_id INTEGER REFERENCES categories (id) ON DELETE SET NULL,
    cover       INTEGER NOT NULL,
    created_at  INTEGER NOT NULL,
    body        TEXT NOT NULL CHECK (json_valid(body))
) STRICT;
