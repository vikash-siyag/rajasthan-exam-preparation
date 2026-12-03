-- Rolls back 008_omr_system.sql. DESTROYS all OMR data (take `wrangler d1 export` first). Existing tables are untouched.
DROP TABLE IF EXISTS omr_audit_logs;
DROP TABLE IF EXISTS omr_normalization;
DROP TABLE IF EXISTS omr_subject_stats;
DROP TABLE IF EXISTS omr_answers;
DROP TABLE IF EXISTS omr_submissions;
DROP TABLE IF EXISTS omr_drafts;
DROP TABLE IF EXISTS omr_verifications;
DROP TABLE IF EXISTS omr_key_versions;
DROP TABLE IF EXISTS omr_questions;
DROP TABLE IF EXISTS omr_topics;
DROP TABLE IF EXISTS omr_subjects;
DROP TABLE IF EXISTS omr_series;
DROP TABLE IF EXISTS omr_shifts;
DROP TABLE IF EXISTS omr_exams;
