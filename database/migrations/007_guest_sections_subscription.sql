-- Already applied to rajasthan-exam-db. Do not run again.
ALTER TABLE users ADD COLUMN is_guest INTEGER NOT NULL DEFAULT 0;
ALTER TABLE quiz_questions ADD COLUMN section TEXT;
CREATE TABLE IF NOT EXISTS subscriptions (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT NOT NULL REFERENCES users(id), razorpay_subscription_id TEXT NOT NULL UNIQUE, plan_id TEXT, status TEXT NOT NULL DEFAULT 'created', current_end TEXT, cancel_requested INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT);
CREATE INDEX IF NOT EXISTS idx_subs_user ON subscriptions(user_id, status);
