-- The names of the readable files when the user last reviewed the folder, as JSON. A refresh lists
-- the ones that aren't here as new. NULL when they were never recorded.
ALTER TABLE analyses ADD COLUMN known TEXT CHECK (known IS NULL OR json_valid(known));

-- When this file was last read. Others can be older than the analysis' latest refresh.
ALTER TABLE analysis_sources ADD COLUMN read_at INTEGER NOT NULL DEFAULT 0; -- Unix milliseconds
-- 1 when the user kept every excerpt, so a changed file can be read again without a new review.
ALTER TABLE analysis_sources ADD COLUMN whole INTEGER NOT NULL DEFAULT 0 CHECK (whole IN (0, 1));

UPDATE analysis_sources SET read_at = (
    SELECT observed_at FROM analyses WHERE analyses.project_id = analysis_sources.project_id
);
