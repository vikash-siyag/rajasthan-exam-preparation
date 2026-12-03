-- 008 OMR Answer Matching & Result Prediction. ADDITIVE ONLY: creates new omr_* tables, touches nothing existing.
-- Run ONCE:  npx wrangler d1 execute rajasthan-exam-db --remote --file=database/migrations/008_omr_system.sql
-- Rollback:  database/rollback/008_omr_system_down.sql  (drops only the omr_* tables created here)

CREATE TABLE IF NOT EXISTS omr_exams (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  exam_date TEXT,
  description TEXT,
  instructions TEXT,
  total_questions INTEGER NOT NULL CHECK(total_questions BETWEEN 1 AND 500),
  max_marks REAL NOT NULL CHECK(max_marks > 0),
  duration_minutes INTEGER NOT NULL DEFAULT 180 CHECK(duration_minutes > 0),
  correct_marks REAL NOT NULL DEFAULT 1,
  negative_num REAL NOT NULL DEFAULT 0 CHECK(negative_num >= 0),
  negative_den REAL NOT NULL DEFAULT 1 CHECK(negative_den > 0),
  unattempted_marks REAL NOT NULL DEFAULT 0,
  has_option_e INTEGER NOT NULL DEFAULT 0,
  e_marks REAL NOT NULL DEFAULT 0,
  special_rules TEXT,
  qualify_percent REAL NOT NULL DEFAULT 40 CHECK(qualify_percent BETWEEN 0 AND 100),
  qualify_basis TEXT NOT NULL DEFAULT 'final' CHECK(qualify_basis IN ('raw','normalized','final')),
  status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','open','closed','archived')),
  result_visibility TEXT NOT NULL DEFAULT 'summary' CHECK(result_visibility IN ('hidden','summary','full')),
  leaderboard_visible INTEGER NOT NULL DEFAULT 1,
  rank_policy TEXT NOT NULL DEFAULT 'shared' CHECK(rank_policy IN ('shared','earliest')),
  normalization_status TEXT NOT NULL DEFAULT 'none' CHECK(normalization_status IN ('none','applied')),
  verification_mode TEXT NOT NULL DEFAULT 'manual' CHECK(verification_mode IN ('manual','auto')),
  export_show_name INTEGER NOT NULL DEFAULT 1,
  export_show_rank INTEGER NOT NULL DEFAULT 1,
  export_show_subjects INTEGER NOT NULL DEFAULT 1,
  export_footer TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS omr_shifts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  exam_id INTEGER NOT NULL REFERENCES omr_exams(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  shift_date TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0,
  paper_pdf_key TEXT,
  preview_key TEXT,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(exam_id, name)
);

CREATE TABLE IF NOT EXISTS omr_series (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  exam_id INTEGER NOT NULL REFERENCES omr_exams(id) ON DELETE CASCADE,
  shift_id INTEGER NOT NULL REFERENCES omr_shifts(id) ON DELETE CASCADE,
  code TEXT NOT NULL,
  symbol TEXT,
  paper_pdf_key TEXT,
  preview_key TEXT,
  key_version INTEGER NOT NULL DEFAULT 1,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(shift_id, code)
);

CREATE TABLE IF NOT EXISTS omr_subjects (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  exam_id INTEGER NOT NULL REFERENCES omr_exams(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  UNIQUE(exam_id, name)
);

CREATE TABLE IF NOT EXISTS omr_topics (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  subject_id INTEGER NOT NULL REFERENCES omr_subjects(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  UNIQUE(subject_id, name)
);

-- One row per question PER SERIES: sequence, numbering and answer key are never shared between series.
CREATE TABLE IF NOT EXISTS omr_questions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  series_id INTEGER NOT NULL REFERENCES omr_series(id) ON DELETE CASCADE,
  qno INTEGER NOT NULL CHECK(qno > 0),
  seq INTEGER NOT NULL CHECK(seq > 0),
  question_text TEXT,
  opt_a TEXT, opt_b TEXT, opt_c TEXT, opt_d TEXT, opt_e TEXT,
  correct TEXT,
  subject_id INTEGER REFERENCES omr_subjects(id),
  topic_id INTEGER REFERENCES omr_topics(id),
  status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','bonus','cancelled')),
  marks REAL,
  neg_marks REAL,
  UNIQUE(series_id, qno),
  UNIQUE(series_id, seq)
);

CREATE TABLE IF NOT EXISTS omr_key_versions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  series_id INTEGER NOT NULL REFERENCES omr_series(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  source TEXT,
  snapshot TEXT NOT NULL,
  created_by TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(series_id, version)
);

-- Identity records. Raw application number / DOB / roll are NEVER stored: only keyed HMAC hashes + last 4 digits.
CREATE TABLE IF NOT EXISTS omr_verifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  exam_id INTEGER NOT NULL REFERENCES omr_exams(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id),
  app_hash TEXT NOT NULL,
  app_last4 TEXT NOT NULL,
  dob_hash TEXT NOT NULL,
  roll_hash TEXT,
  name TEXT NOT NULL,
  proof_key TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected')),
  review_note TEXT,
  reviewed_by TEXT,
  reviewed_at TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_omr_ver_app  ON omr_verifications(exam_id, app_hash) WHERE status IN ('pending','approved');
CREATE UNIQUE INDEX IF NOT EXISTS uq_omr_ver_roll ON omr_verifications(exam_id, roll_hash) WHERE roll_hash IS NOT NULL AND status IN ('pending','approved');
CREATE UNIQUE INDEX IF NOT EXISTS uq_omr_ver_user ON omr_verifications(exam_id, user_id) WHERE status IN ('pending','approved');
CREATE INDEX IF NOT EXISTS idx_omr_ver_status ON omr_verifications(exam_id, status, id);

-- Server-side work-in-progress (editable until final submit). paper confirmation is recorded here.
CREATE TABLE IF NOT EXISTS omr_drafts (
  exam_id INTEGER NOT NULL REFERENCES omr_exams(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id),
  series_id INTEGER REFERENCES omr_series(id),
  paper_confirmed_at TEXT,
  answers_json TEXT NOT NULL DEFAULT '{}',
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (exam_id, user_id)
) WITHOUT ROWID;

-- The final, locked submission. DB-level uniqueness = one student, one submission.
CREATE TABLE IF NOT EXISTS omr_submissions (
  id TEXT PRIMARY KEY,
  exam_id INTEGER NOT NULL REFERENCES omr_exams(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  verification_id INTEGER NOT NULL REFERENCES omr_verifications(id),
  shift_id INTEGER NOT NULL REFERENCES omr_shifts(id),
  series_id INTEGER NOT NULL REFERENCES omr_series(id),
  app_hash TEXT NOT NULL,
  roll_hash TEXT,
  idempotency_key TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'final' CHECK(status IN ('final')),
  is_valid INTEGER NOT NULL DEFAULT 1,
  invalid_reason TEXT,
  submitted_at TEXT NOT NULL,
  key_version_used INTEGER NOT NULL DEFAULT 1,
  total_questions INTEGER NOT NULL,
  correct_count INTEGER NOT NULL DEFAULT 0,
  wrong_count INTEGER NOT NULL DEFAULT 0,
  unattempted_count INTEGER NOT NULL DEFAULT 0,
  e_count INTEGER NOT NULL DEFAULT 0,
  positive_marks REAL NOT NULL DEFAULT 0,
  negative_marks REAL NOT NULL DEFAULT 0,
  raw_score REAL NOT NULL DEFAULT 0,
  norm_adjustment REAL,
  normalized_score REAL,
  final_score REAL NOT NULL DEFAULT 0,
  max_marks REAL NOT NULL DEFAULT 0,
  percentage REAL NOT NULL DEFAULT 0,
  qualified INTEGER NOT NULL DEFAULT 0,
  scored_at TEXT,
  UNIQUE(exam_id, user_id),
  UNIQUE(exam_id, app_hash),
  UNIQUE(exam_id, roll_hash),
  UNIQUE(idempotency_key)
);
CREATE INDEX IF NOT EXISTS idx_omr_sub_rank   ON omr_submissions(exam_id, is_valid, final_score DESC, submitted_at);
CREATE INDEX IF NOT EXISTS idx_omr_sub_shift  ON omr_submissions(exam_id, shift_id, is_valid, final_score DESC, submitted_at);
CREATE INDEX IF NOT EXISTS idx_omr_sub_series ON omr_submissions(series_id, is_valid);

CREATE TABLE IF NOT EXISTS omr_answers (
  submission_id TEXT NOT NULL REFERENCES omr_submissions(id) ON DELETE CASCADE,
  qno INTEGER NOT NULL,
  selected TEXT,
  result TEXT NOT NULL CHECK(result IN ('correct','wrong','blank','e','bonus','cancelled')),
  marks REAL NOT NULL DEFAULT 0,
  PRIMARY KEY (submission_id, qno)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS omr_subject_stats (
  submission_id TEXT NOT NULL REFERENCES omr_submissions(id) ON DELETE CASCADE,
  subject_id INTEGER NOT NULL,
  total INTEGER NOT NULL DEFAULT 0,
  attempted INTEGER NOT NULL DEFAULT 0,
  correct INTEGER NOT NULL DEFAULT 0,
  wrong INTEGER NOT NULL DEFAULT 0,
  blank INTEGER NOT NULL DEFAULT 0,
  e_count INTEGER NOT NULL DEFAULT 0,
  marks REAL NOT NULL DEFAULT 0,
  max_marks REAL NOT NULL DEFAULT 0,
  PRIMARY KEY (submission_id, subject_id)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS omr_normalization (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  exam_id INTEGER NOT NULL REFERENCES omr_exams(id) ON DELETE CASCADE,
  shift_id INTEGER NOT NULL REFERENCES omr_shifts(id) ON DELETE CASCADE,
  multiplier REAL NOT NULL DEFAULT 1,
  adjustment REAL NOT NULL DEFAULT 0,
  source TEXT NOT NULL,
  reason TEXT,
  applied_by TEXT NOT NULL,
  applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  affected_count INTEGER NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS idx_omr_norm ON omr_normalization(exam_id, shift_id, is_active);

CREATE TABLE IF NOT EXISTS omr_audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  actor_id TEXT,
  action TEXT NOT NULL,
  entity TEXT,
  entity_id TEXT,
  details TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_omr_audit ON omr_audit_logs(action, id);
