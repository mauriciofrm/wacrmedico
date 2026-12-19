-- Birth date and psychologist on each patient (contact).
-- Run planos-acompanhamento.sql (072) first: it creates the
-- psychologists table. Safe to run more than once.

DO $$
BEGIN
  IF to_regclass('public.psychologists') IS NULL THEN
    RAISE EXCEPTION 'Execute primeiro o arquivo planos-acompanhamento.sql: a lista de psicologos ainda nao existe.';
  END IF;
END $$;

ALTER TABLE contacts ADD COLUMN IF NOT EXISTS birth_date DATE;
ALTER TABLE contacts
  ADD COLUMN IF NOT EXISTS psychologist_id UUID REFERENCES psychologists(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_contacts_birth_date
  ON contacts(account_id) WHERE birth_date IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_contacts_psychologist
  ON contacts(psychologist_id) WHERE psychologist_id IS NOT NULL;

NOTIFY pgrst, 'reload schema';
