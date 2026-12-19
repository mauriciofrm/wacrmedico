-- Message texts written by the clinic.
--   review_messages   : up to three invitations to review on Google,
--                       sent to a patient who liked the visit.
--   reminder_messages : up to three appointment reminders, alternated.
--   followup_messages : up to three ways of asking how the visit went.
-- Each is sent as it was written, line breaks included.
-- Safe to run more than once.

ALTER TABLE agenda_settings
  ADD COLUMN IF NOT EXISTS review_messages JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE agenda_settings
  ADD COLUMN IF NOT EXISTS reminder_messages JSONB NOT NULL DEFAULT '[]'::jsonb;

ALTER TABLE agenda_settings
  ADD COLUMN IF NOT EXISTS followup_messages JSONB NOT NULL DEFAULT '[]'::jsonb;

NOTIFY pgrst, 'reload schema';
