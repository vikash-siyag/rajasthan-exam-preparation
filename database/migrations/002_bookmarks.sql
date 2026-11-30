CREATE TABLE IF NOT EXISTS student_bookmarks (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT NOT NULL REFERENCES users(id), question_id INTEGER NOT NULL REFERENCES questions(id), created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, UNIQUE(user_id, question_id));
CREATE INDEX IF NOT EXISTS idx_bookmarks_user ON student_bookmarks(user_id);
