-- Pendencias: things someone has to do about a patient by a given day
-- (call back, send a document, check a payment). The team writes them
-- down, says what happened, or pushes them to another day.
-- Safe to run more than once.

CREATE TABLE IF NOT EXISTS patient_pendings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  contact_id UUID REFERENCES contacts(id) ON DELETE SET NULL,
  -- Kept as text too, for people who are not in the CRM.
  patient_name TEXT,
  description TEXT NOT NULL,
  notes TEXT,
  due_on DATE NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done', 'cancelled')),
  -- What happened, written when it is closed.
  outcome TEXT,
  closed_at TIMESTAMPTZ,
  -- Set on rows brought from another system, so an import can be repeated.
  source_key TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_patient_pendings_account
  ON patient_pendings(account_id, status, due_on);
CREATE INDEX IF NOT EXISTS idx_patient_pendings_contact
  ON patient_pendings(contact_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_patient_pendings_source
  ON patient_pendings(account_id, source_key) WHERE source_key IS NOT NULL;

ALTER TABLE patient_pendings ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS patient_pendings_select ON patient_pendings;
DROP POLICY IF EXISTS patient_pendings_insert ON patient_pendings;
DROP POLICY IF EXISTS patient_pendings_update ON patient_pendings;
DROP POLICY IF EXISTS patient_pendings_delete ON patient_pendings;
CREATE POLICY patient_pendings_select ON patient_pendings
  FOR SELECT USING (is_account_member(account_id));
CREATE POLICY patient_pendings_insert ON patient_pendings
  FOR INSERT WITH CHECK (is_account_member(account_id, 'agent'));
CREATE POLICY patient_pendings_update ON patient_pendings
  FOR UPDATE USING (is_account_member(account_id, 'agent'));
CREATE POLICY patient_pendings_delete ON patient_pendings
  FOR DELETE USING (is_account_member(account_id, 'agent'));
