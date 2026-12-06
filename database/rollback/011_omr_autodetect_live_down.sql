-- Rolls back 011 (run BEFORE the 010/009/008 rollbacks).
DROP INDEX IF EXISTS idx_omr_ver_cat;
ALTER TABLE omr_series DROP COLUMN key_string;
ALTER TABLE omr_series DROP COLUMN set_label;
ALTER TABLE omr_exams DROP COLUMN max_set_changes;
ALTER TABLE omr_submissions DROP COLUMN set_source;
ALTER TABLE omr_submissions DROP COLUMN set_changes;
ALTER TABLE omr_attempts DROP COLUMN answered;
ALTER TABLE omr_attempts DROP COLUMN changed;
