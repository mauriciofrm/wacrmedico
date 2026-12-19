-- Tells patients apart from the other contacts (leads, suppliers,
-- people who only asked something). A contact becomes a patient by
-- itself when a visit is marked as attended or a plan is linked to
-- it; the team can also tick or untick it by hand.
-- Safe to run more than once.

ALTER TABLE contacts ADD COLUMN IF NOT EXISTS is_patient BOOLEAN NOT NULL DEFAULT FALSE;
CREATE INDEX IF NOT EXISTS idx_contacts_is_patient ON contacts(account_id, is_patient);

-- Who already is one.
UPDATE contacts c SET is_patient = TRUE
WHERE NOT c.is_patient
  AND EXISTS (
    SELECT 1 FROM appointments a WHERE a.contact_id = c.id AND a.status = 'done'
  );

DO $$
BEGIN
  IF to_regclass('public.patient_plans') IS NOT NULL THEN
    UPDATE contacts c SET is_patient = TRUE
    WHERE NOT c.is_patient
      AND EXISTS (SELECT 1 FROM patient_plans p WHERE p.contact_id = c.id);
  END IF;
END $$;

-- From now on.
CREATE OR REPLACE FUNCTION mark_contact_as_patient()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.contact_id IS NOT NULL
     AND (TG_TABLE_NAME <> 'appointments' OR NEW.status = 'done') THEN
    UPDATE contacts SET is_patient = TRUE
    WHERE id = NEW.contact_id AND NOT is_patient;
  END IF;
  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'mark_contact_as_patient: %', SQLERRM;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS appointments_mark_patient ON appointments;
CREATE TRIGGER appointments_mark_patient
  AFTER INSERT OR UPDATE OF status, contact_id ON appointments
  FOR EACH ROW EXECUTE FUNCTION mark_contact_as_patient();

DO $$
BEGIN
  IF to_regclass('public.patient_plans') IS NOT NULL THEN
    DROP TRIGGER IF EXISTS patient_plans_mark_patient ON patient_plans;
    CREATE TRIGGER patient_plans_mark_patient
      AFTER INSERT OR UPDATE OF contact_id ON patient_plans
      FOR EACH ROW EXECUTE FUNCTION mark_contact_as_patient();
  END IF;
END $$;

NOTIFY pgrst, 'reload schema';
