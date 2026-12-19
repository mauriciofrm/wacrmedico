-- Follow-up plans, second version: plan types with the number of
-- doctor visits and psychologist sessions, a psychologist registry,
-- per-plan financial control, session counters, the psychologist's
-- payout, and a trigger that counts a visit on the plan when an
-- "on plan" appointment is marked done. Safe to run more than once.

-- 1. Plan types and psychologists ------------------------------
CREATE TABLE IF NOT EXISTS plan_types (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  doctor_visits INTEGER NOT NULL DEFAULT 0 CHECK (doctor_visits BETWEEN 0 AND 60),
  psych_sessions INTEGER NOT NULL DEFAULT 0 CHECK (psych_sessions BETWEEN 0 AND 60),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_plan_types_account ON plan_types(account_id);

CREATE TABLE IF NOT EXISTS psychologists (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  phone TEXT,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_psychologists_account ON psychologists(account_id);

-- 2. More on each plan -----------------------------------------
ALTER TABLE patient_plans ADD COLUMN IF NOT EXISTS plan_type_id UUID REFERENCES plan_types(id) ON DELETE SET NULL;
ALTER TABLE patient_plans ADD COLUMN IF NOT EXISTS doctor_visits INTEGER NOT NULL DEFAULT 0;
ALTER TABLE patient_plans ADD COLUMN IF NOT EXISTS psych_sessions INTEGER NOT NULL DEFAULT 0;
ALTER TABLE patient_plans ADD COLUMN IF NOT EXISTS contract_value NUMERIC(12, 2);
ALTER TABLE patient_plans ADD COLUMN IF NOT EXISTS installments_planned INTEGER;
ALTER TABLE patient_plans ADD COLUMN IF NOT EXISTS payment_method TEXT;
ALTER TABLE patient_plans ADD COLUMN IF NOT EXISTS psychologist_id UUID REFERENCES psychologists(id) ON DELETE SET NULL;
ALTER TABLE patient_plans ADD COLUMN IF NOT EXISTS psych_pay_status TEXT NOT NULL DEFAULT 'pending';
ALTER TABLE patient_plans ADD COLUMN IF NOT EXISTS psych_pay_on DATE;
ALTER TABLE patient_plans ADD COLUMN IF NOT EXISTS psych_pay_amount NUMERIC(12, 2);

-- A plan can now be 'new' (sold, not started) besides active/ended.
ALTER TABLE patient_plans DROP CONSTRAINT IF EXISTS patient_plans_status_check;
ALTER TABLE patient_plans
  ADD CONSTRAINT patient_plans_status_check CHECK (status IN ('new', 'active', 'ended'));

ALTER TABLE patient_plans DROP CONSTRAINT IF EXISTS patient_plans_psych_pay_status_check;
ALTER TABLE patient_plans
  ADD CONSTRAINT patient_plans_psych_pay_status_check
  CHECK (psych_pay_status IN ('pending', 'partial', 'paid'));

CREATE INDEX IF NOT EXISTS idx_patient_plans_contact ON patient_plans(account_id, contact_id);

-- 3. Visits and sessions held ----------------------------------
CREATE TABLE IF NOT EXISTS plan_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  plan_id UUID NOT NULL REFERENCES patient_plans(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('medica', 'psicologo')),
  number INTEGER NOT NULL CHECK (number >= 1),
  done_on DATE NOT NULL DEFAULT CURRENT_DATE,
  -- Set when the Agenda counted this visit by itself.
  appointment_id UUID REFERENCES appointments(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (plan_id, kind, number)
);
CREATE INDEX IF NOT EXISTS idx_plan_sessions_account ON plan_sessions(account_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_plan_sessions_appointment
  ON plan_sessions(appointment_id) WHERE appointment_id IS NOT NULL;

-- 4. Row-level security: members read, agents and up write ------
DO $$
DECLARE
  t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['plan_types', 'psychologists', 'plan_sessions']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', t || '_select', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', t || '_insert', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', t || '_update', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', t || '_delete', t);
    EXECUTE format(
      'CREATE POLICY %I ON %I FOR SELECT USING (is_account_member(account_id))',
      t || '_select', t);
    EXECUTE format(
      'CREATE POLICY %I ON %I FOR INSERT WITH CHECK (is_account_member(account_id, ''agent''))',
      t || '_insert', t);
    EXECUTE format(
      'CREATE POLICY %I ON %I FOR UPDATE USING (is_account_member(account_id, ''agent''))',
      t || '_update', t);
    EXECUTE format(
      'CREATE POLICY %I ON %I FOR DELETE USING (is_account_member(account_id, ''agent''))',
      t || '_delete', t);
  END LOOP;
END $$;

-- 5. The Agenda counts the visit --------------------------------
-- An appointment flagged "plano de acompanhamento" that is marked
-- done becomes the next doctor visit of that patient's open plan.
-- Un-marking it (or turning it into an individual visit) removes the
-- visit it had added.
CREATE OR REPLACE FUNCTION count_plan_visit()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_plan UUID;
  v_visits INTEGER;
  v_number INTEGER;
BEGIN
  IF NEW.status = 'done' AND NEW.on_plan AND NEW.contact_id IS NOT NULL THEN
    IF EXISTS (SELECT 1 FROM plan_sessions s WHERE s.appointment_id = NEW.id) THEN
      RETURN NEW;
    END IF;

    SELECT p.id, p.doctor_visits INTO v_plan, v_visits
    FROM patient_plans p
    WHERE p.account_id = NEW.account_id
      AND p.contact_id = NEW.contact_id
      AND p.status IN ('new', 'active')
      AND p.doctor_visits > 0
    ORDER BY p.created_at DESC
    LIMIT 1;
    IF v_plan IS NULL THEN
      RETURN NEW;
    END IF;

    SELECT g INTO v_number
    FROM generate_series(1, v_visits) AS g
    WHERE NOT EXISTS (
      SELECT 1 FROM plan_sessions s
      WHERE s.plan_id = v_plan AND s.kind = 'medica' AND s.number = g
    )
    ORDER BY g
    LIMIT 1;
    IF v_number IS NULL THEN
      RETURN NEW; -- every visit of the plan is already used
    END IF;

    INSERT INTO plan_sessions (account_id, plan_id, kind, number, done_on, appointment_id)
    VALUES (
      NEW.account_id, v_plan, 'medica', v_number,
      (NEW.starts_at AT TIME ZONE 'America/Sao_Paulo')::date, NEW.id
    );
    UPDATE patient_plans SET status = 'active' WHERE id = v_plan AND status = 'new';

  ELSIF TG_OP = 'UPDATE' THEN
    -- No longer a done visit on a plan: take back what it had added.
    DELETE FROM plan_sessions WHERE appointment_id = NEW.id;
  END IF;

  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  -- Counting a visit must never stop an appointment from saving.
  RAISE WARNING 'count_plan_visit: %', SQLERRM;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS appointments_count_plan_visit ON appointments;
CREATE TRIGGER appointments_count_plan_visit
  AFTER INSERT OR UPDATE OF status, on_plan, contact_id ON appointments
  FOR EACH ROW EXECUTE FUNCTION count_plan_visit();

NOTIFY pgrst, 'reload schema';
