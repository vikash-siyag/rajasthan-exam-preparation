-- 012: shift read from the admit card (date + time) and confirmed BEFORE the answers; shift start time; roll-number set hint.
-- ADDITIVE. Run ONCE after 011:  npx wrangler d1 execute rajasthan-exam-db --remote --file=database/migrations/012_omr_shift_first.sql
ALTER TABLE omr_shifts ADD COLUMN start_time TEXT;
ALTER TABLE omr_verifications ADD COLUMN shift_id INTEGER;
ALTER TABLE omr_verifications ADD COLUMN shift_confirmed INTEGER NOT NULL DEFAULT 0;
ALTER TABLE omr_verifications ADD COLUMN admit_date TEXT;
ALTER TABLE omr_verifications ADD COLUMN admit_time TEXT;
ALTER TABLE omr_verifications ADD COLUMN roll_set_hint INTEGER;
ALTER TABLE omr_exam_settings ADD COLUMN roll_sets INTEGER;
ALTER TABLE omr_exam_settings ADD COLUMN roll_base INTEGER;
