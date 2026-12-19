-- Review invitation texts for the post-visit follow-up.
-- Up to three messages written by the clinic; one is sent, as it was
-- written (line breaks included), to a patient who liked the visit.
-- Safe to run more than once.

ALTER TABLE agenda_settings
  ADD COLUMN IF NOT EXISTS review_messages JSONB NOT NULL DEFAULT '[]'::jsonb;

NOTIFY pgrst, 'reload schema';
