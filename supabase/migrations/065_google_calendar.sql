-- ============================================================
-- 065 — Agenda: two-way link with Google Calendar
--
--   1. agenda_google — one row per account: which Google calendar
--      to mirror, how much of the patient's name goes into the event
--      title, and the service-account key (encrypted). No policies on
--      purpose: only the server (service role) reads or writes it, so
--      the key never reaches a browser.
--   2. agenda_blocked_slots.source — 'manual' for slots the team
--      closed by hand, 'google' for slots closed because the doctor
--      has something on her Google calendar at that time.
--
-- Idempotent: safe to run more than once.
-- ============================================================

CREATE TABLE IF NOT EXISTS agenda_google (
  account_id UUID PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  enabled BOOLEAN NOT NULL DEFAULT FALSE,
  calendar_id TEXT,
  title_mode TEXT NOT NULL DEFAULT 'first_name'
    CHECK (title_mode IN ('generic', 'first_name', 'full_name')),
  client_email TEXT,
  private_key_enc TEXT,
  last_sync_at TIMESTAMPTZ,
  last_error TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE agenda_google ENABLE ROW LEVEL SECURITY;

ALTER TABLE agenda_blocked_slots
  ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'manual';
