-- Contact attempts on a deal (follow-up tries with a lead).
-- One row per try: who made it (the team or the AI agent) and how.
-- Safe to run more than once.

CREATE TABLE IF NOT EXISTS deal_contact_attempts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  deal_id UUID NOT NULL REFERENCES deals(id) ON DELETE CASCADE,
  channel TEXT NOT NULL DEFAULT 'whatsapp' CHECK (channel IN ('whatsapp', 'ligacao', 'outro')),
  made_by TEXT NOT NULL DEFAULT 'equipe' CHECK (made_by IN ('equipe', 'agente')),
  user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_deal_contact_attempts_deal
  ON deal_contact_attempts(deal_id, created_at DESC);

ALTER TABLE deal_contact_attempts ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS deal_contact_attempts_select ON deal_contact_attempts;
CREATE POLICY deal_contact_attempts_select ON deal_contact_attempts
  FOR SELECT USING (is_account_member(account_id));
DROP POLICY IF EXISTS deal_contact_attempts_insert ON deal_contact_attempts;
CREATE POLICY deal_contact_attempts_insert ON deal_contact_attempts
  FOR INSERT WITH CHECK (is_account_member(account_id, 'agent'));
DROP POLICY IF EXISTS deal_contact_attempts_delete ON deal_contact_attempts;
CREATE POLICY deal_contact_attempts_delete ON deal_contact_attempts
  FOR DELETE USING (is_account_member(account_id, 'agent'));

NOTIFY pgrst, 'reload schema';
