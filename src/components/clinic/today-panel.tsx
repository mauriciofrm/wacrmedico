"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { toast } from "sonner";
import { createClient } from "@/lib/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { useCan } from "@/hooks/use-can";
import { Button } from "@/components/ui/button";
import { addDays, utcToZoned, zonedToUtc } from "@/lib/agenda/slots";
import { STATUS_LABEL, type Appointment } from "@/components/agenda/types";
import { isFirstVisit, loadDoneVisits, type DoneVisit } from "@/lib/agenda/first-visit";
import { cn } from "@/lib/utils";
import { Panel, panelLinkClass } from "./panel";
import { CLINIC_TZ, brDate, brl, clinicToday } from "./shared";

interface DueCharge {
  id: string;
  patient_name: string;
  amount: number;
  due_on: string;
}

interface Routine {
  tasksOpen: number;
  medica: [number, number];
  secretaria: [number, number];
}

const linkClass = "text-sm text-primary underline-offset-2 hover:underline";

interface TodayPanelProps {
  /** The routine summary is redundant on the Rotina page itself. */
  showRoutine?: boolean;
}

/**
 * The clinic's day at a glance, on top of the dashboard: today's
 * appointments, what is waiting on someone, and the routine progress.
 * Renders nothing when the clinic tables are not there yet, so the
 * dashboard keeps working on a database that skipped those migrations.
 */
export function TodayPanel({ showRoutine = true }: TodayPanelProps) {
  const supabase = createClient();
  const { accountId } = useAuth();
  const canEdit = useCan("send-messages");
  const [today] = useState(clinicToday);

  const [ready, setReady] = useState(false);
  const [appointments, setAppointments] = useState<Appointment[]>([]);
  const [reminders, setReminders] = useState<Appointment[]>([]);
  const [doneVisits, setDoneVisits] = useState<DoneVisit[]>([]);
  const [charges, setCharges] = useState<DueCharge[]>([]);
  const [routine, setRoutine] = useState<Routine | null>(null);

  const load = useCallback(async () => {
    if (!accountId) return;
    const dayStart = zonedToUtc(today, "00:00", CLINIC_TZ).toISOString();
    const dayEnd = zonedToUtc(addDays(today, 1), "00:00", CLINIC_TZ).toISOString();
    const [a, r, c, t, items, done] = await Promise.all([
      supabase
        .from("appointments")
        .select("*")
        .eq("account_id", accountId)
        .neq("status", "cancelled")
        .gte("starts_at", dayStart)
        .lt("starts_at", dayEnd)
        .order("starts_at"),
      // Reminders the system could not deliver on its own.
      supabase
        .from("appointments")
        .select("*")
        .eq("account_id", accountId)
        .eq("status", "scheduled")
        .in("reminder_status", ["manual", "failed"])
        .gte("starts_at", new Date().toISOString())
        .order("starts_at")
        .limit(20),
      supabase
        .from("clinic_charges")
        .select("id, patient_name, amount, due_on")
        .eq("account_id", accountId)
        .is("paid_at", null)
        .lte("due_on", today)
        .order("due_on")
        .limit(20),
      supabase
        .from("clinic_tasks")
        .select("id", { count: "exact", head: true })
        .eq("account_id", accountId)
        .neq("status", "done"),
      supabase
        .from("clinic_checklist_items")
        .select("id, list")
        .eq("account_id", accountId)
        .or(`repeat_daily.eq.true,day.eq.${today}`),
      supabase
        .from("clinic_checklist_done")
        .select("item_id")
        .eq("account_id", accountId)
        .eq("day", today),
    ]);
    // The agenda is the minimum; without it there is nothing to show.
    if (a.error) return;
    setAppointments((a.data ?? []) as Appointment[]);
    void loadDoneVisits(
      supabase,
      accountId,
      ((a.data ?? []) as Appointment[]).map((x) => x.contact_id),
    ).then(setDoneVisits);
    setReminders(r.error ? [] : ((r.data ?? []) as Appointment[]));
    setCharges(
      c.error
        ? []
        : ((c.data ?? []) as DueCharge[]).map((x) => ({ ...x, amount: Number(x.amount) })),
    );
    if (!t.error && !items.error && !done.error) {
      const doneIds = new Set((done.data ?? []).map((d) => d.item_id as string));
      const progress = (list: string): [number, number] => {
        const mine = (items.data ?? []).filter((i) => i.list === list);
        return [mine.filter((i) => doneIds.has(i.id as string)).length, mine.length];
      };
      setRoutine({
        tasksOpen: t.count ?? 0,
        medica: progress("medica"),
        secretaria: progress("secretaria"),
      });
    } else {
      setRoutine(null);
    }
    setReady(true);
  }, [accountId, supabase, today]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  async function markDone(a: Appointment) {
    const { error } = await supabase.from("appointments").update({ status: "done" }).eq("id", a.id);
    if (error) toast.error(`Não foi possível salvar: ${error.message}`);
    await load();
  }

  async function reminderHandled(a: Appointment) {
    const { error } = await supabase
      .from("appointments")
      .update({ reminder_status: "sent" })
      .eq("id", a.id);
    if (error) toast.error(`Não foi possível salvar: ${error.message}`);
    await load();
  }

  if (!ready) return null;

  const pendingCount = reminders.length + charges.length;

  return (
    <div className="grid gap-4 xl:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
      <Panel
        title="Agenda de hoje"
        tone="green"
        action={
          <Link href="/agenda" className={panelLinkClass}>
            Abrir agenda
          </Link>
        }
      >
        <p className="text-sm text-muted-foreground">
          {appointments.length === 0
            ? "Nenhuma consulta marcada para hoje."
            : `${appointments.length} ${appointments.length === 1 ? "consulta" : "consultas"}, ${appointments.filter((a) => a.status === "done").length} já realizadas`}
        </p>
        {appointments.length > 0 && (
          <ul className="mt-3 grid gap-2">
            {appointments.map((a) => {
              const time = utcToZoned(a.starts_at, CLINIC_TZ).time;
              const open = a.status === "scheduled" || a.status === "confirmed";
              const done = a.status === "done";
              return (
                <li
                  key={a.id}
                  className={cn(
                    "flex flex-wrap items-center gap-3 rounded-lg border px-3 py-2.5",
                    done
                      ? "border-emerald-500/40 bg-emerald-500/10"
                      : a.status === "no_show"
                        ? "border-red-500/40 bg-red-500/10"
                        : "border-border",
                  )}
                >
                  <span className="w-12 shrink-0 text-sm font-semibold tabular-nums text-foreground">
                    {time}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium text-foreground">
                      {a.patient_name}
                    </span>
                    <span className="block truncate text-xs text-muted-foreground">
                      {[
                        isFirstVisit(a, doneVisits) ? "Primeira consulta" : null,
                        a.visit_type,
                        a.location && a.location !== a.visit_type ? a.location : null,
                        a.on_plan ? "Plano de acompanhamento" : "Individual",
                        a.price != null ? brl(Number(a.price)) : null,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </span>
                  </span>
                  {canEdit && open ? (
                    <Button size="sm" onClick={() => markDone(a)}>
                      Marcar como realizada
                    </Button>
                  ) : (
                    <span
                      className={cn(
                        "shrink-0 text-xs font-semibold",
                        done
                          ? "text-emerald-700 dark:text-emerald-400"
                          : a.status === "no_show"
                            ? "text-red-600"
                            : "text-muted-foreground",
                      )}
                    >
                      {STATUS_LABEL[a.status]}
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </Panel>

      <div className="grid content-start gap-4">
        <Panel title={`Pendências (${pendingCount})`} tone="red">
          <p className="text-sm text-muted-foreground">
            {pendingCount === 0
              ? "Nada pendente agora."
              : `${reminders.length} ${reminders.length === 1 ? "lembrete" : "lembretes"} para enviar, ${charges.length} ${charges.length === 1 ? "cobrança vencida" : "cobranças vencidas"}`}
          </p>
          {pendingCount > 0 && (
            <ul className="mt-3 divide-y divide-border">
              {reminders.map((a) => {
                const z = utcToZoned(a.starts_at, CLINIC_TZ);
                return (
                  <li key={a.id} className="flex items-center justify-between gap-3 py-2">
                    <span className="min-w-0 text-sm text-foreground">
                      Lembrar {a.patient_name} da consulta de {brDate(z.day).slice(0, 5)} às{" "}
                      {z.time}
                    </span>
                    {canEdit && (
                      <Button variant="ghost" size="sm" onClick={() => reminderHandled(a)}>
                        Já avisei
                      </Button>
                    )}
                  </li>
                );
              })}
              {charges.map((c) => (
                <li key={c.id} className="flex items-center justify-between gap-3 py-2">
                  <span className="min-w-0 text-sm text-foreground">
                    {c.patient_name}: {brl(c.amount)}, venceu em {brDate(c.due_on)}
                  </span>
                  <Link href="/planos" className={linkClass}>
                    Ver
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Panel>

        {showRoutine && routine && (
          <Panel
            title="Rotina"
            tone="navy"
            action={
              <Link href="/rotina" className={panelLinkClass}>
                Abrir rotina
              </Link>
            }
          >
            <dl className="grid gap-1 text-sm">
              <div className="flex justify-between gap-3">
                <dt className="text-muted-foreground">Tarefas em aberto</dt>
                <dd className="font-medium tabular-nums text-foreground">{routine.tasksOpen}</dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt className="text-muted-foreground">Checklist da médica</dt>
                <dd className="font-medium tabular-nums text-foreground">
                  {routine.medica[0]} de {routine.medica[1]}
                </dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt className="text-muted-foreground">Checklist da secretária</dt>
                <dd className="font-medium tabular-nums text-foreground">
                  {routine.secretaria[0]} de {routine.secretaria[1]}
                </dd>
              </div>
            </dl>
          </Panel>
        )}
      </div>
    </div>
  );
}
