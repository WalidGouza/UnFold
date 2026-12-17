ALTER TABLE projects ADD COLUMN cover INTEGER NOT NULL DEFAULT 0 CHECK (cover BETWEEN 0 AND 5);

-- Covers used to follow the ID: existing projects keep the one they had.
UPDATE projects SET cover = (id - 1) % 6;

UPDATE categories SET color = '#BB86FF' WHERE color = '#A07BFA';
UPDATE categories SET color = '#57ED90' WHERE color = '#41D285';
UPDATE categories SET color = '#54ADFF' WHERE color = '#649AFB';
