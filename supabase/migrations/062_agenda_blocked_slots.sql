-- ============================================================
-- 062 — Agenda: block a single time slot
--
-- A day override closes a whole day; this closes one start time
-- (a personal errand, a meeting) while the rest of the day stays
-- bookable. Read by the Agenda screen and by the AI booking bridge.
-- Idempotent: safe to run more than once.
-- ============================================================

CREATE TABLE IF NOT EXISTS agenda_blocked_slots (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  starts_at TIMESTAMPTZ NOT NULL,
  reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (account_id, starts_at)
);

ALTER TABLE agenda_blocked_slots ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS agenda_blocked_slots_select ON agenda_blocked_slots;
DROP POLICY IF EXISTS agenda_blocked_slots_insert ON agenda_blocked_slots;
DROP POLICY IF EXISTS agenda_blocked_slots_delete ON agenda_blocked_slots;
CREATE POLICY agenda_blocked_slots_select ON agenda_blocked_slots FOR SELECT
  USING (is_account_member(account_id));
CREATE POLICY agenda_blocked_slots_insert ON agenda_blocked_slots FOR INSERT
  WITH CHECK (is_account_member(account_id, 'agent'));
CREATE POLICY agenda_blocked_slots_delete ON agenda_blocked_slots FOR DELETE
  USING (is_account_member(account_id, 'agent'));
