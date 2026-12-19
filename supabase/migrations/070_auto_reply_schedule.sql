-- Optional days and hours in which the AI auto-reply answers.
-- {"enabled": false} or NULL = it answers at any time (as before).
-- Safe to run more than once.

ALTER TABLE ai_configs
  ADD COLUMN IF NOT EXISTS auto_reply_schedule JSONB;

NOTIFY pgrst, 'reload schema';
