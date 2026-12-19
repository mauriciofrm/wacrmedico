-- Manual answer to "is this the patient's first visit?".
-- NULL = the CRM works it out (no attended appointment before).
-- Safe to run more than once.
ALTER TABLE appointments ADD COLUMN IF NOT EXISTS first_visit BOOLEAN;
NOTIFY pgrst, 'reload schema';
