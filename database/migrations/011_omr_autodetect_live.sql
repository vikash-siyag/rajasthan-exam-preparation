-- 011: auto-detect the student's set (best match), set re-choose limit, per-save history, key cache, live-rank indexes.
-- ADDITIVE. Run ONCE after 010:  npx wrangler d1 execute rajasthan-exam-db --remote --file=database/migrations/011_omr_autodetect_live.sql
ALTER TABLE omr_series ADD COLUMN key_string TEXT;
ALTER TABLE omr_series ADD COLUMN set_label TEXT;
ALTER TABLE omr_exams ADD COLUMN max_set_changes INTEGER NOT NULL DEFAULT 3;
ALTER TABLE omr_submissions ADD COLUMN set_source TEXT NOT NULL DEFAULT 'manual';
ALTER TABLE omr_submissions ADD COLUMN set_changes INTEGER NOT NULL DEFAULT 0;
ALTER TABLE omr_attempts ADD COLUMN answered INTEGER;
ALTER TABLE omr_attempts ADD COLUMN changed INTEGER;
CREATE INDEX IF NOT EXISTS idx_omr_ver_cat ON omr_verifications(exam_id, category, gender);
UPDATE omr_series SET key_string=(SELECT json_group_array(k) FROM (SELECT CASE status WHEN 'bonus' THEN '*' WHEN 'cancelled' THEN '#' ELSE COALESCE(correct,'') END AS k FROM omr_questions WHERE series_id=omr_series.id ORDER BY qno));
