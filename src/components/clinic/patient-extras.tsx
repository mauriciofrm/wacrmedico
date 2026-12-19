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
