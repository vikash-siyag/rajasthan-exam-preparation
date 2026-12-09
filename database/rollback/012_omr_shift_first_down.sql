-- Rolls back 012 (run BEFORE the 011/010/009/008 rollbacks).
ALTER TABLE omr_shifts DROP COLUMN start_time;
ALTER TABLE omr_verifications DROP COLUMN shift_id;
ALTER TABLE omr_verifications DROP COLUMN shift_confirmed;
ALTER TABLE omr_verifications DROP COLUMN admit_date;
ALTER TABLE omr_verifications DROP COLUMN admit_time;
ALTER TABLE omr_verifications DROP COLUMN roll_set_hint;
ALTER TABLE omr_exam_settings DROP COLUMN roll_sets;
ALTER TABLE omr_exam_settings DROP COLUMN roll_base;
