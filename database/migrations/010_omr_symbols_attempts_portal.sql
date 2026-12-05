-- 010: same series code with different symbols, symbol images, N submissions per student, no-login sessions, portal (captcha relay) verification.
-- ADDITIVE. Run ONCE after 009:  npx wrangler d1 execute rajasthan-exam-db --remote --file=database/migrations/010_omr_symbols_attempts_portal.sql
ALTER TABLE omr_series ADD COLUMN display_code TEXT;
ALTER TABLE omr_series ADD COLUMN symbol_img TEXT;
ALTER TABLE omr_exams ADD COLUMN max_submissions INTEGER NOT NULL DEFAULT 3;
ALTER TABLE omr_submissions ADD COLUMN attempts_used INTEGER NOT NULL DEFAULT 1;
ALTER TABLE omr_submissions ADD COLUMN updated_at TEXT;
ALTER TABLE omr_verifications ADD COLUMN father_name TEXT;
ALTER TABLE omr_verifications ADD COLUMN gender TEXT;
ALTER TABLE omr_verifications ADD COLUMN category TEXT;
ALTER TABLE omr_verifications ADD COLUMN exam_title TEXT;
ALTER TABLE omr_verifications ADD COLUMN roll_last4 TEXT;
CREATE TABLE IF NOT EXISTS omr_attempts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  submission_id TEXT NOT NULL REFERENCES omr_submissions(id) ON DELETE CASCADE,
  attempt_no INTEGER NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  submitted_at TEXT NOT NULL,
  raw_score REAL,
  UNIQUE(submission_id, attempt_no)
);
CREATE TABLE IF NOT EXISTS omr_portal_sessions (
  id TEXT PRIMARY KEY,
  exam_id INTEGER NOT NULL,
  cookies TEXT,
  hidden TEXT,
  created_at TEXT NOT NULL
);
ALTER TABLE omr_exam_settings ADD COLUMN verify_portal INTEGER NOT NULL DEFAULT 0;
ALTER TABLE omr_exam_settings ADD COLUMN portal_form_url TEXT;
ALTER TABLE omr_exam_settings ADD COLUMN portal_captcha_url TEXT;
ALTER TABLE omr_exam_settings ADD COLUMN portal_submit_url TEXT;
ALTER TABLE omr_exam_settings ADD COLUMN portal_method TEXT NOT NULL DEFAULT 'POST';
ALTER TABLE omr_exam_settings ADD COLUMN portal_app_field TEXT;
ALTER TABLE omr_exam_settings ADD COLUMN portal_dob_field TEXT;
ALTER TABLE omr_exam_settings ADD COLUMN portal_captcha_field TEXT;
ALTER TABLE omr_exam_settings ADD COLUMN portal_dob_format TEXT NOT NULL DEFAULT 'DD/MM/YYYY';
ALTER TABLE omr_exam_settings ADD COLUMN portal_extra_fields TEXT;
ALTER TABLE omr_exam_settings ADD COLUMN portal_success_text TEXT;
ALTER TABLE omr_exam_settings ADD COLUMN portal_fail_text TEXT;
ALTER TABLE omr_exam_settings ADD COLUMN portal_parse TEXT;
