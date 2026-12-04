-- Rolls back 009 (run BEFORE the 008 rollback).
DROP TABLE IF EXISTS omr_exam_settings;
ALTER TABLE omr_verifications DROP COLUMN method;
