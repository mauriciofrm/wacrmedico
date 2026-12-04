-- ============================================================
-- 063 — Clinic operations
--
--   * appointments: visit type, price, plan flag, reminder tracking
--   * agenda_settings: WhatsApp appointment reminders
--   * clinic_tasks: the day's to-do board
--   * clinic_checklist_items / _done: daily checklists per role
--   * patient_plans / clinic_charges: follow-up plans and what is owed
--
-- Idempotent: safe to run more than once. Repeats the 062 table so a
-- database that skipped it ends up complete.
-- ============================================================

CREATE TABLE IF NOT EXISTS agenda_blocked_slots (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  starts_at TIMESTAMPTZ NOT NULL,
  reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (account_id, starts_at)
);

-- 1. Appointments --------------------------------------------
ALTER TABLE appointments ADD COLUMN IF NOT EXISTS visit_type TEXT;
ALTER TABLE appointments ADD COLUMN IF NOT EXISTS price NUMERIC(12, 2);
ALTER TABLE appointments ADD COLUMN IF NOT EXISTS on_plan BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE appointments ADD COLUMN IF NOT EXISTS reminder_sent_at TIMESTAMPTZ;
-- 'sent' = went out on WhatsApp; 'manual' = could not be sent
-- automatically (24h window closed, no template, no conversation) and
-- waits for a person; 'failed' = the send errored.
ALTER TABLE appointments ADD COLUMN IF NOT EXISTS reminder_status TEXT;

-- 2. Reminder settings ---------------------------------------
ALTER TABLE agenda_settings ADD COLUMN IF NOT EXISTS reminder_enabled BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE agenda_settings ADD COLUMN IF NOT EXISTS reminder_hours_before INTEGER NOT NULL DEFAULT 24;
ALTER TABLE agenda_settings ADD COLUMN IF NOT EXISTS reminder_template_name TEXT;
ALTER TABLE agenda_settings ADD COLUMN IF NOT EXISTS reminder_template_language TEXT NOT NULL DEFAULT 'pt_BR';

-- 3. Tasks ---------------------------------------------------
CREATE TABLE IF NOT EXISTS clinic_tasks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'todo' CHECK (status IN ('todo', 'doing', 'done')),
  assignee TEXT,
  done_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_clinic_tasks_account ON clinic_tasks(account_id, status);

-- 4. Checklists ----------------------------------------------
CREATE TABLE IF NOT EXISTS clinic_checklist_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  list TEXT NOT NULL CHECK (list IN ('medica', 'secretaria')),
  title TEXT NOT NULL,
  -- TRUE = shows every day; FALSE = only on `day`.
  repeat_daily BOOLEAN NOT NULL DEFAULT TRUE,
  day DATE,
  position INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_clinic_checklist_items_account ON clinic_checklist_items(account_id, list);

CREATE TABLE IF NOT EXISTS clinic_checklist_done (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  item_id UUID NOT NULL REFERENCES clinic_checklist_items(id) ON DELETE CASCADE,
  day DATE NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (item_id, day)
);
CREATE INDEX IF NOT EXISTS idx_clinic_checklist_done_day ON clinic_checklist_done(account_id, day);

-- 5. Plans and charges ---------------------------------------
CREATE TABLE IF NOT EXISTS patient_plans (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  contact_id UUID REFERENCES contacts(id) ON DELETE SET NULL,
  patient_name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('acompanhamento', 'emagrecimento')),
  starts_on DATE,
  ends_on DATE,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'ended')),
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_patient_plans_account ON patient_plans(account_id, kind, status);

CREATE TABLE IF NOT EXISTS clinic_charges (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  plan_id UUID REFERENCES patient_plans(id) ON DELETE CASCADE,
  patient_name TEXT NOT NULL,
  description TEXT,
  amount NUMERIC(12, 2) NOT NULL,
  due_on DATE NOT NULL,
  paid_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_clinic_charges_due ON clinic_charges(account_id, due_on) WHERE paid_at IS NULL;

-- 6. Row-level security: members read, agents and up write ----
DO $$
DECLARE
  t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'agenda_blocked_slots',
    'clinic_tasks',
    'clinic_checklist_items',
    'clinic_checklist_done',
    'patient_plans',
    'clinic_charges'
  ]
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', t || '_select', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', t || '_insert', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', t || '_update', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', t || '_delete', t);
    EXECUTE format(
      'CREATE POLICY %I ON %I FOR SELECT USING (is_account_member(account_id))',
      t || '_select', t);
    EXECUTE format(
      'CREATE POLICY %I ON %I FOR INSERT WITH CHECK (is_account_member(account_id, ''agent''))',
      t || '_insert', t);
    EXECUTE format(
      'CREATE POLICY %I ON %I FOR UPDATE USING (is_account_member(account_id, ''agent''))',
      t || '_update', t);
    EXECUTE format(
      'CREATE POLICY %I ON %I FOR DELETE USING (is_account_member(account_id, ''agent''))',
      t || '_delete', t);
  END LOOP;
END $$;
