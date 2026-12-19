-- Move a lead's card on the pipeline board when their appointment
-- changes: booked, confirmed, done, missed or cancelled.
--
-- agenda_settings.pipeline_moves maps an appointment status to the
-- stage the card should go to, e.g. {"scheduled": "<stage id>"}.
-- A status with no stage does nothing. Only an open card of the same
-- contact, in the pipeline that owns the chosen stage, is moved; no
-- card is ever created. Safe to run more than once.

ALTER TABLE agenda_settings
  ADD COLUMN IF NOT EXISTS pipeline_moves JSONB NOT NULL DEFAULT '{}'::jsonb;

CREATE OR REPLACE FUNCTION move_deal_on_appointment()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  moves JSONB;
  target_stage UUID;
  target_pipeline UUID;
  deal_id UUID;
BEGIN
  IF NEW.contact_id IS NULL THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.status IS NOT DISTINCT FROM OLD.status THEN
    RETURN NEW;
  END IF;

  SELECT s.pipeline_moves INTO moves
  FROM agenda_settings s
  WHERE s.account_id = NEW.account_id;
  IF moves IS NULL OR COALESCE(moves ->> NEW.status, '') = '' THEN
    RETURN NEW;
  END IF;
  target_stage := (moves ->> NEW.status)::uuid;

  SELECT st.pipeline_id INTO target_pipeline
  FROM pipeline_stages st
  JOIN pipelines p ON p.id = st.pipeline_id
  WHERE st.id = target_stage
    AND p.account_id = NEW.account_id;
  IF target_pipeline IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT d.id INTO deal_id
  FROM deals d
  WHERE d.account_id = NEW.account_id
    AND d.contact_id = NEW.contact_id
    AND d.pipeline_id = target_pipeline
    AND COALESCE(d.status, 'open') NOT IN ('won', 'lost')
  ORDER BY d.updated_at DESC NULLS LAST, d.created_at DESC
  LIMIT 1;
  IF deal_id IS NULL THEN
    RETURN NEW;
  END IF;

  UPDATE deals
  SET stage_id = target_stage, updated_at = NOW()
  WHERE id = deal_id
    AND stage_id IS DISTINCT FROM target_stage;

  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  -- Moving a card must never be the reason an appointment fails to save.
  RAISE WARNING 'move_deal_on_appointment: %', SQLERRM;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS appointments_move_deal ON appointments;
CREATE TRIGGER appointments_move_deal
  AFTER INSERT OR UPDATE OF status ON appointments
  FOR EACH ROW EXECUTE FUNCTION move_deal_on_appointment();

NOTIFY pgrst, 'reload schema';
