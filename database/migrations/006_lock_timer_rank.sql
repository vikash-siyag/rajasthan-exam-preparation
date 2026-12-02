-- Already applied. Do not run again.
ALTER TABLE posts ADD COLUMN is_free INTEGER NOT NULL DEFAULT 1;
ALTER TABLE quizzes ADD COLUMN question_seconds INTEGER NOT NULL DEFAULT 0;
ALTER TABLE attempts ADD COLUMN time_taken INTEGER NOT NULL DEFAULT 0;
UPDATE attempts SET time_taken = MAX(0, CAST((julianday(submitted_at) - julianday(started_at)) * 86400 AS INTEGER)) WHERE status='submitted' AND submitted_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_attempts_rank ON attempts(quiz_id, status, qualified, score, time_taken);
