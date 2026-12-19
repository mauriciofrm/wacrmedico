-- Rotina checklists: a deadline hour per item and an optional live
-- number shown under it (appointments still unconfirmed, chats
-- waiting for a reply, visits not closed yet). Safe to run again.

ALTER TABLE clinic_checklist_items ADD COLUMN IF NOT EXISTS due_time TIME;
ALTER TABLE clinic_checklist_items ADD COLUMN IF NOT EXISTS live TEXT;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'clinic_checklist_items_live_check'
  ) THEN
    ALTER TABLE clinic_checklist_items
      ADD CONSTRAINT clinic_checklist_items_live_check
      CHECK (live IS NULL OR live IN ('unconfirmed_tomorrow', 'unanswered_chats', 'visits_not_closed'));
  END IF;
END $$;

NOTIFY pgrst, 'reload schema';
