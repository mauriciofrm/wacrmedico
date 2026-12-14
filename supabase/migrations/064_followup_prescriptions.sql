-- ============================================================
-- 064 — Post-visit follow-up and prescriptions
--
--   * appointments: follow-up tracking (how was the visit?)
--   * agenda_settings: follow-up switch, delay, template, review link
--   * patient_prescriptions: files the doctor sends on WhatsApp
--
-- Idempotent: safe to run more than once.
-- ============================================================

-- 1. Follow-up tracking --------------------------------------
ALTER TABLE appointments ADD COLUMN IF NOT EXISTS followup_sent_at TIMESTAMPTZ;
-- 'sent' = question went out, waiting for the patient; 'manual' =
-- could not be sent automatically; 'failed' = the send errored;
-- 'positive' / 'negative' = what the patient answered.
ALTER TABLE appointments ADD COLUMN IF NOT EXISTS followup_status TEXT;

CREATE INDEX IF NOT EXISTS idx_appointments_contact_starts
  ON appointments(account_id, contact_id, starts_at DESC);

-- 2. Follow-up settings --------------------------------------
ALTER TABLE agenda_settings ADD COLUMN IF NOT EXISTS followup_enabled BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE agenda_settings ADD COLUMN IF NOT EXISTS followup_hours_after INTEGER NOT NULL DEFAULT 2;
ALTER TABLE agenda_settings ADD COLUMN IF NOT EXISTS followup_template_name TEXT;
ALTER TABLE agenda_settings ADD COLUMN IF NOT EXISTS review_link TEXT;

-- 3. Prescriptions -------------------------------------------
CREATE TABLE IF NOT EXISTS patient_prescriptions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  contact_id UUID NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  file_name TEXT NOT NULL,
  file_url TEXT NOT NULL,
  file_path TEXT,
  sent_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_patient_prescriptions_contact
  ON patient_prescriptions(account_id, contact_id, created_at DESC);

ALTER TABLE patient_prescriptions ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS patient_prescriptions_select ON patient_prescriptions;
DROP POLICY IF EXISTS patient_prescriptions_insert ON patient_prescriptions;
DROP POLICY IF EXISTS patient_prescriptions_update ON patient_prescriptions;
DROP POLICY IF EXISTS patient_prescriptions_delete ON patient_prescriptions;
CREATE POLICY patient_prescriptions_select ON patient_prescriptions
  FOR SELECT USING (is_account_member(account_id));
CREATE POLICY patient_prescriptions_insert ON patient_prescriptions
  FOR INSERT WITH CHECK (is_account_member(account_id, 'agent'));
CREATE POLICY patient_prescriptions_update ON patient_prescriptions
  FOR UPDATE USING (is_account_member(account_id, 'agent'));
CREATE POLICY patient_prescriptions_delete ON patient_prescriptions
  FOR DELETE USING (is_account_member(account_id, 'agent'));
