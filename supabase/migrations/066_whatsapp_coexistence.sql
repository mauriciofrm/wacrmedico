-- ============================================================
-- 066 — WhatsApp: number connected through Embedded Signup while
-- still in use on the WhatsApp Business app ("coexistence").
--
-- whatsapp_config
--   coexistence        — TRUE when the number was onboarded that
--                        way. Such a number is never /register-ed
--                        (it already is, by the phone app) and the
--                        webhook also receives what staff type on
--                        the phone.
--   onboarded_via      — 'manual' (ids + token pasted) or
--                        'embedded_signup'. Decides which Meta app
--                        id app-scoped calls use.
--   business_id        — the clinic's Meta business portfolio, as
--                        reported by Embedded Signup. Informational.
--   coexistence_import — the clinic agreed to bring the phone's
--                        contacts and recent chats into the CRM.
--
-- messages.source — 'phone_app' for a message typed on the phone and
-- echoed to us, 'history' for one imported from the phone's history;
-- NULL for everything else.
--
-- Idempotent: safe to run more than once.
-- ============================================================

ALTER TABLE whatsapp_config
  ADD COLUMN IF NOT EXISTS coexistence BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS onboarded_via TEXT NOT NULL DEFAULT 'manual',
  ADD COLUMN IF NOT EXISTS business_id TEXT,
  ADD COLUMN IF NOT EXISTS coexistence_import BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE messages
  ADD COLUMN IF NOT EXISTS source TEXT;

CREATE INDEX IF NOT EXISTS idx_messages_phone_app
  ON messages(conversation_id, created_at DESC)
  WHERE source = 'phone_app';
