"use client";

import { useEffect, useState } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import { toast } from "sonner";
import { createClient } from "@/lib/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { selectClass } from "./shared";

export interface PatientExtrasValue {
  birthDate: string;
  psychologistId: string;
}

/** Saves the clinic fields of a contact. Returns the error message, if any. */
export async function savePatientExtras(
  supabase: SupabaseClient,
  contactId: string,
  value: PatientExtrasValue,
): Promise<string | null> {
  const { error } = await supabase
    .from("contacts")
    .update({
      birth_date: value.birthDate || null,
      psychologist_id: value.psychologistId || null,
    })
    .eq("id", contactId);
  return error ? error.message : null;
}

interface PatientExtrasProps {
  /** With a contact, each change is saved at once. Without one (a
   *  contact still being created) the value is only reported. */
  contactId?: string | null;
  onChange?: (value: PatientExtrasValue) => void;
}

/**
 * Birth date and psychologist of a patient. Renders nothing while the
 * database lacks aniversarios-psicologos.sql, so the contact screens
 * keep working as before.
 */
export function PatientExtras({ contactId, onChange }: PatientExtrasProps) {
  const supabase = createClient();
  const { accountId } = useAuth();
  const [available, setAvailable] = useState(false);
  const [value, setValue] = useState<PatientExtrasValue>({ birthDate: "", psychologistId: "" });
  const [psychologists, setPsychologists] = useState<{ id: string; name: string }[]>([]);

  useEffect(() => {
    if (!accountId) return;
    let cancelled = false;
    (async () => {
      const [list, probe] = await Promise.all([
        supabase.from("psychologists").select("id, name").eq("account_id", accountId).order("name"),
        contactId
          ? supabase.from("contacts").select("birth_date, psychologist_id").eq("id", contactId).maybeSingle()
          : supabase.from("contacts").select("birth_date, psychologist_id").limit(1),
      ]);
      if (cancelled) return;
      if (list.error || probe.error) {
        // Missing columns or table: the SQL file was not run yet.
        setAvailable(false);
        return;
      }
      setPsychologists((list.data ?? []) as { id: string; name: string }[]);
      const row = (contactId ? probe.data : null) as
        | { birth_date: string | null; psychologist_id: string | null }
        | null;
      setValue({ birthDate: row?.birth_date ?? "", psychologistId: row?.psychologist_id ?? "" });
      setAvailable(true);
    })();
    return () => {
      cancelled = true;
    };
  }, [accountId, contactId, supabase]);

  async function change(next: PatientExtrasValue) {
    setValue(next);
    onChange?.(next);
    if (!contactId) return;
    const error = await savePatientExtras(supabase, contactId, next);
    if (error) toast.error(`Não foi possível salvar: ${error}`);
  }

  if (!available) return null;

  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <div className="grid gap-1.5">
        <Label htmlFor="px-birth" className="text-xs text-muted-foreground">
          Data de nascimento
        </Label>
        <Input
          id="px-birth"
          type="date"
          value={value.birthDate}
          max="2100-12-31"
          onChange={(e) => setValue({ ...value, birthDate: e.target.value })}
          onBlur={(e) => void change({ ...value, birthDate: e.target.value })}
          className="h-8 border-border bg-muted text-sm text-foreground"
        />
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor="px-psy" className="text-xs text-muted-foreground">
          Psicólogo(a)
        </Label>
        <select
          id="px-psy"
          value={value.psychologistId}
          onChange={(e) => void change({ ...value, psychologistId: e.target.value })}
          className={`${selectClass} min-w-0`}
        >
          <option value="">Não tem ou não informado</option>
          {psychologists.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      </div>
      {contactId && (
        <p className="text-xs text-muted-foreground sm:col-span-2">
          Estes dois campos são salvos assim que você altera. Novos psicólogos são cadastrados na aba
          Planos.
        </p>
      )}
    </div>
  );
}

interface PatientFlagProps {
  /** With a contact, the change is saved at once. Without one the
   *  value is only reported (contact still being created). */
  contactId?: string | null;
  /** Value for a contact still being created. */
  initial?: boolean;
  onChange?: (isPatient: boolean) => void;
  /** Called after a saved change, so lists can refresh. */
  onSaved?: () => void;
}

/**
 * "É paciente" tick. Renders nothing while the database lacks
 * pacientes-separar.sql.
 */
export function PatientFlag({ contactId, initial = false, onChange, onSaved }: PatientFlagProps) {
  const supabase = createClient();
  const [available, setAvailable] = useState(false);
  const [isPatient, setIsPatient] = useState(initial);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const { data, error } = contactId
        ? await supabase.from("contacts").select("is_patient").eq("id", contactId).maybeSingle()
        : await supabase.from("contacts").select("is_patient").limit(1);
      if (cancelled || error) return;
      if (contactId) setIsPatient(Boolean((data as { is_patient?: boolean } | null)?.is_patient));
      setAvailable(true);
    })();
    return () => {
      cancelled = true;
    };
  }, [contactId, supabase]);

  async function change(next: boolean) {
    setIsPatient(next);
    onChange?.(next);
    if (!contactId) return;
    const { error } = await supabase.from("contacts").update({ is_patient: next }).eq("id", contactId);
    if (error) {
      toast.error(`Não foi possível salvar: ${error.message}`);
      setIsPatient(!next);
      return;
    }
    onSaved?.();
  }

  if (!available) return null;

  return (
    <label className="flex items-start gap-2 text-sm text-foreground">
      <input
        type="checkbox"
        checked={isPatient}
        onChange={(e) => void change(e.target.checked)}
        className="mt-0.5 h-4 w-4 accent-primary"
      />
      <span>
        É paciente da clínica
        <span className="block text-xs text-muted-foreground">
          Desmarcado, fica só como contato (quem perguntou e ainda não consultou, fornecedor,
          parceiro).
        </span>
      </span>
    </label>
  );
}
