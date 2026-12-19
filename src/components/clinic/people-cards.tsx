"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { createClient } from "@/lib/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { Button } from "@/components/ui/button";
import { addDays, utcToZoned, zonedToUtc } from "@/lib/agenda/slots";
import {
  birthdayWhen,
  upcomingBirthdays,
  whatsappLink,
  type BirthdayRow,
  type UpcomingBirthday,
} from "@/lib/clinic/birthdays";
import { Panel } from "./panel";
import { CLINIC_TZ, brDate, clinicToday } from "./shared";

const BIRTHDAY_DAYS = 7;

/** Opens the patient's WhatsApp conversation in the inbox, if there is one. */
function useOpenConversation() {
  const supabase = createClient();
  const router = useRouter();
  return async (contactId: string) => {
    const { data } = await supabase
      .from("conversations")
      .select("id")
      .eq("contact_id", contactId)
      .order("last_message_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (data?.id) router.push(`/inbox?c=${data.id}`);
    else toast.info("Este paciente ainda não tem conversa no WhatsApp.");
  };
}

/** Patients with a birthday in the next days. Hidden until the SQL file is run. */
export function BirthdaysCard() {
  const supabase = createClient();
  const { accountId } = useAuth();
  const openConversation = useOpenConversation();
  const [today] = useState(clinicToday);
  const [list, setList] = useState<UpcomingBirthday[] | null>(null);

  useEffect(() => {
    if (!accountId) return;
    let cancelled = false;
    (async () => {
      const { data, error } = await supabase
        .from("contacts")
        .select("id, name, birth_date")
        .eq("account_id", accountId)
        .not("birth_date", "is", null)
        .limit(5000);
      if (cancelled || error) return;
      setList(upcomingBirthdays((data ?? []) as BirthdayRow[], today, BIRTHDAY_DAYS));
    })();
    return () => {
      cancelled = true;
    };
  }, [accountId, supabase, today]);

  if (list === null) return null;

  return (
    <Panel title={`Aniversários nos próximos ${BIRTHDAY_DAYS} dias (${list.length})`} tone="yellow">
      {list.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          Nenhum aniversário nos próximos dias. A data de nascimento é informada no cadastro do
          paciente, em Contatos.
        </p>
      ) : (
        <ul className="divide-y divide-border">
          {list.map((b) => (
            <li key={b.id} className="flex flex-wrap items-center justify-between gap-3 py-2">
              <span className="min-w-0">
                <span className="block truncate text-sm text-foreground">{b.name}</span>
                <span
                  className={
                    b.inDays === 0
                      ? "block text-xs font-semibold text-foreground"
                      : "block text-xs text-muted-foreground"
                  }
                >
                  {birthdayWhen(b.inDays)} · {brDate(b.date)}
                  {b.age != null ? ` · faz ${b.age} anos` : ""}
                </span>
              </span>
              <Button variant="outline" size="sm" onClick={() => openConversation(b.id)}>
                Abrir conversa
              </Button>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

interface TomorrowRow {
  appointmentId: string;
  time: string;
  patient: string;
  psychologist: string;
  phone: string | null;
}

/**
 * Tomorrow's patients who have a psychologist, so the doctor can talk
 * to each one beforehand. Hidden until the SQL file is run.
 */
export function TomorrowPsychologistsCard() {
  const supabase = createClient();
  const { accountId } = useAuth();
  const [today] = useState(clinicToday);
  const [rows, setRows] = useState<TomorrowRow[] | null>(null);

  useEffect(() => {
    if (!accountId) return;
    let cancelled = false;
    (async () => {
      const tomorrow = addDays(today, 1);
      const { data: appts, error: apptError } = await supabase
        .from("appointments")
        .select("id, contact_id, starts_at")
        .eq("account_id", accountId)
        .in("status", ["scheduled", "confirmed"])
        .not("contact_id", "is", null)
        .gte("starts_at", zonedToUtc(tomorrow, "00:00", CLINIC_TZ).toISOString())
        .lt("starts_at", zonedToUtc(addDays(tomorrow, 1), "00:00", CLINIC_TZ).toISOString())
        .order("starts_at");
      if (cancelled || apptError) return;
      const contactIds = Array.from(new Set((appts ?? []).map((a) => a.contact_id as string)));
      if (contactIds.length === 0) {
        // Still probe the column, so the card stays hidden without the SQL.
        const probe = await supabase.from("contacts").select("psychologist_id").limit(1);
        if (!cancelled && !probe.error) setRows([]);
        return;
      }
      const { data: contacts, error: contactError } = await supabase
        .from("contacts")
        .select("id, name, psychologist_id")
        .in("id", contactIds)
        .not("psychologist_id", "is", null);
      if (cancelled || contactError) return;
      const psyIds = Array.from(new Set((contacts ?? []).map((c) => c.psychologist_id as string)));
      const { data: psys, error: psyError } = psyIds.length
        ? await supabase.from("psychologists").select("id, name, phone").in("id", psyIds)
        : { data: [], error: null };
      if (cancelled || psyError) return;

      const out: TomorrowRow[] = [];
      for (const a of appts ?? []) {
        const contact = (contacts ?? []).find((c) => c.id === a.contact_id);
        const psy = (psys ?? []).find((p) => p.id === contact?.psychologist_id);
        if (!contact || !psy) continue;
        out.push({
          appointmentId: a.id as string,
          time: utcToZoned(new Date(a.starts_at as string), CLINIC_TZ).time,
          patient: (contact.name as string | null) || "Sem nome",
          psychologist: psy.name as string,
          phone: (psy.phone as string | null) ?? null,
        });
      }
      setRows(out);
    })();
    return () => {
      cancelled = true;
    };
  }, [accountId, supabase, today]);

  if (rows === null) return null;

  return (
    <Panel title={`Psicólogos dos pacientes de amanhã (${rows.length})`} tone="blue">
      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          Nenhum paciente de amanhã tem psicólogo informado no cadastro.
        </p>
      ) : (
        <ul className="divide-y divide-border">
          {rows.map((r) => {
            const link = whatsappLink(r.phone);
            return (
              <li key={r.appointmentId} className="flex flex-wrap items-center justify-between gap-3 py-2">
                <span className="min-w-0">
                  <span className="block truncate text-sm text-foreground">
                    {r.time} · {r.patient}
                  </span>
                  <span className="block text-xs text-muted-foreground">
                    Psicólogo(a): {r.psychologist}
                    {r.phone ? ` · ${r.phone}` : " · sem telefone"}
                  </span>
                </span>
                {link && (
                  <a
                    href={link}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-sm font-medium text-primary underline-offset-2 hover:underline"
                  >
                    Abrir WhatsApp
                  </a>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </Panel>
  );
}
