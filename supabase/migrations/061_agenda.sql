-- ============================================================
-- 061 — Agenda (clinic calendar)
--
--   1. agenda_settings       — one row per account: weekly working
--                              hours, slot length, locations and
--                              whether the AI agent may book alone.
--   2. agenda_day_overrides  — per-date exceptions: a blocked day
--                              (holiday, time off) or an exceptionally
--                              opened one (e.g. a Saturday).
--   3. appointments          — the consultations themselves.
--
-- Account-scoped like quick_replies (035): any member reads, agent+
-- writes. The AI auto-reply path writes through the service role.
-- Idempotent — safe to re-run.
-- ============================================================

-- 1. Settings ------------------------------------------------
CREATE TABLE IF NOT EXISTS agenda_settings (
  account_id UUID PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  slot_minutes INTEGER NOT NULL DEFAULT 60 CHECK (slot_minutes BETWEEN 10 AND 240),
  timezone TEXT NOT NULL DEFAULT 'America/Sao_Paulo',
  -- { "0": {enabled, start, end, breakStart, breakEnd, location}, … "6": {…} }
  -- keyed by weekday, 0 = Sunday. Shape is validated app-side.
  weekly JSONB NOT NULL DEFAULT '{}'::jsonb,
  locations JSONB NOT NULL DEFAULT '[]'::jsonb,
  ai_booking_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  ai_days_ahead INTEGER NOT NULL DEFAULT 14 CHECK (ai_days_ahead BETWEEN 1 AND 60),
  ai_min_notice_hours INTEGER NOT NULL DEFAULT 12 CHECK (ai_min_notice_hours BETWEEN 0 AND 168),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE agenda_settings ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS agenda_settings_select ON agenda_settings;
DROP POLICY IF EXISTS agenda_settings_insert ON agenda_settings;
DROP POLICY IF EXISTS agenda_settings_update ON agenda_settings;
CREATE POLICY agenda_settings_select ON agenda_settings FOR SELECT
  USING (is_account_member(account_id));
CREATE POLICY agenda_settings_insert ON agenda_settings FOR INSERT
  WITH CHECK (is_account_member(account_id, 'agent'));
CREATE POLICY agenda_settings_update ON agenda_settings FOR UPDATE
  USING (is_account_member(account_id, 'agent'));

DROP TRIGGER IF EXISTS set_updated_at ON agenda_settings;
CREATE TRIGGER set_updated_at BEFORE UPDATE ON agenda_settings
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

-- 2. Day overrides -------------------------------------------
CREATE TABLE IF NOT EXISTS agenda_day_overrides (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  day DATE NOT NULL,
  -- FALSE = blocked all day; TRUE = open with the hours below even if
  -- the weekly schedule says closed.
  is_open BOOLEAN NOT NULL DEFAULT FALSE,
  start_time TEXT,
  end_time TEXT,
  reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (account_id, day)
);

ALTER TABLE agenda_day_overrides ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS agenda_day_overrides_select ON agenda_day_overrides;
DROP POLICY IF EXISTS agenda_day_overrides_insert ON agenda_day_overrides;
DROP POLICY IF EXISTS agenda_day_overrides_update ON agenda_day_overrides;
DROP POLICY IF EXISTS agenda_day_overrides_delete ON agenda_day_overrides;
CREATE POLICY agenda_day_overrides_select ON agenda_day_overrides FOR SELECT
  USING (is_account_member(account_id));
CREATE POLICY agenda_day_overrides_insert ON agenda_day_overrides FOR INSERT
  WITH CHECK (is_account_member(account_id, 'agent'));
CREATE POLICY agenda_day_overrides_update ON agenda_day_overrides FOR UPDATE
  USING (is_account_member(account_id, 'agent'));
CREATE POLICY agenda_day_overrides_delete ON agenda_day_overrides FOR DELETE
  USING (is_account_member(account_id, 'agent'));

-- 3. Appointments --------------------------------------------
CREATE TABLE IF NOT EXISTS appointments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  -- Who created it (audit only). NULL when the row outlives the user.
  user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  contact_id UUID REFERENCES contacts(id) ON DELETE SET NULL,
  conversation_id UUID REFERENCES conversations(id) ON DELETE SET NULL,
  patient_name TEXT NOT NULL,
  patient_phone TEXT,
  starts_at TIMESTAMPTZ NOT NULL,
  ends_at TIMESTAMPTZ NOT NULL,
  location TEXT,
  status TEXT NOT NULL DEFAULT 'scheduled'
    CHECK (status IN ('scheduled', 'confirmed', 'done', 'no_show', 'cancelled')),
  notes TEXT,
  source TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'ai')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (ends_at > starts_at)
);

CREATE INDEX IF NOT EXISTS idx_appointments_account_start
  ON appointments(account_id, starts_at);
CREATE INDEX IF NOT EXISTS idx_appointments_contact
  ON appointments(contact_id);

-- One live appointment per start time. This is what makes the AI
-- booking race-safe: two patients confirming the same slot at once
-- both INSERT, and exactly one wins.
CREATE UNIQUE INDEX IF NOT EXISTS uq_appointments_live_slot
  ON appointments(account_id, starts_at)
  WHERE status <> 'cancelled';

ALTER TABLE appointments ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS appointments_select ON appointments;
DROP POLICY IF EXISTS appointments_insert ON appointments;
DROP POLICY IF EXISTS appointments_update ON appointments;
DROP POLICY IF EXISTS appointments_delete ON appointments;
CREATE POLICY appointments_select ON appointments FOR SELECT
  USING (is_account_member(account_id));
CREATE POLICY appointments_insert ON appointments FOR INSERT
  WITH CHECK (is_account_member(account_id, 'agent'));
CREATE POLICY appointments_update ON appointments FOR UPDATE
  USING (is_account_member(account_id, 'agent'));
CREATE POLICY appointments_delete ON appointments FOR DELETE
  USING (is_account_member(account_id, 'agent'));

DROP TRIGGER IF EXISTS set_updated_at ON appointments;
CREATE TRIGGER set_updated_at BEFORE UPDATE ON appointments
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
