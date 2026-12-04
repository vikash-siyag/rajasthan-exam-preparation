-- 009 OMR options: per-exam settings (home-page visibility, verification method) + verification method audit column.
-- ADDITIVE. Run ONCE after 008:  npx wrangler d1 execute rajasthan-exam-db --remote --file=database/migrations/009_omr_options.sql
CREATE TABLE IF NOT EXISTS omr_exam_settings (
  exam_id INTEGER PRIMARY KEY REFERENCES omr_exams(id) ON DELETE CASCADE,
  show_on_home INTEGER NOT NULL DEFAULT 0,
  home_title TEXT,
  verify_official INTEGER NOT NULL DEFAULT 0,
  official_url TEXT,
  verify_api_url TEXT,
  verify_api_method TEXT NOT NULL DEFAULT 'POST' CHECK(verify_api_method IN ('GET','POST')),
  verify_success_field TEXT,
  verify_success_value TEXT,
  verify_name_field TEXT
);
ALTER TABLE omr_verifications ADD COLUMN method TEXT;
