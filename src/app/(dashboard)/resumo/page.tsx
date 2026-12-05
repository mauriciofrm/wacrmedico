"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { Button } from "@/components/ui/button";
import { utcToZoned, zonedToUtc } from "@/lib/agenda/slots";
import type { Appointment } from "@/components/agenda/types";
import { Panel } from "@/components/clinic/panel";
import {
  CLINIC_TZ,
  SETUP_HINT,
  brDate,
  brl,
  clinicToday,
  isMissingSchema,
} from "@/components/clinic/shared";

interface Plan {
  id: string;
  patient_name: string;
  kind: "acompanhamento" | "emagrecimento";
  status: "active" | "ended";
}

interface PriorVisit {
  contact_id: string | null;
  patient_name: string;
}

function monthTitle(firstDay: string): string {
  const s = new Date(`${firstDay}T12:00:00Z`).toLocaleDateString("pt-BR", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function shiftMonth(firstDay: string, delta: number): string {
  const d = new Date(`${firstDay}T12:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + delta, 1);
  return d.toISOString().slice(0, 10);
}

/** Same person across appointments: the linked contact, else the name. */
function patientKey(a: { contact_id: string | null; patient_name: string }): string {
  return a.contact_id ?? `name:${a.patient_name.trim().toLowerCase()}`;
}

function NameList({ names, empty }: { names: string[]; empty: string }) {
  if (names.length === 0) return <p className="text-sm text-muted-foreground">{empty}</p>;
  return (
    <ul className="grid gap-1">
      {names.map((n, i) => (
        <li key={`${n}-${i}`} className="truncate text-sm text-foreground">
          {n}
        </li>
      ))}
    </ul>
  );
}

export default function ResumoPage() {
  const supabase = createClient();
  const { accountId } = useAuth();
  const [monthStart, setMonthStart] = useState(() => `${clinicToday().slice(0, 7)}-01`);

  const [appointments, setAppointments] = useState<Appointment[]>([]);
  const [prior, setPrior] = useState<PriorVisit[]>([]);
  const [plans, setPlans] = useState<Plan[]>([]);
  const [loading, setLoading] = useState(true);
  const [missing, setMissing] = useState(false);

  const load = useCallback(async () => {
    if (!accountId) return;
    const from = zonedToUtc(monthStart, "00:00", CLINIC_TZ).toISOString();
    const to = zonedToUtc(shiftMonth(monthStart, 1), "00:00", CLINIC_TZ).toISOString();
    const [a, p, pl] = await Promise.all([
      supabase
        .from("appointments")
        .select("*")
        .eq("account_id", accountId)
        .neq("status", "cancelled")
        .gte("starts_at", from)
        .lt("starts_at", to)
        .order("starts_at"),
      // Everyone already seen before this month — tells new from returning.
      supabase
        .from("appointments")
        .select("contact_id, patient_name")
        .eq("account_id", accountId)
        .eq("status", "done")
        .lt("starts_at", from)
        .limit(5000),
      supabase
        .from("patient_plans")
        .select("id, patient_name, kind, status")
        .eq("account_id", accountId)
        .order("patient_name"),
    ]);
    setLoading(false);
    if (a.error || p.error) {
      setMissing(true);
      return;
    }
    setMissing(false);
    setAppointments((a.data ?? []) as Appointment[]);
    setPrior((p.data ?? []) as PriorVisit[]);
    // Plans live in a later migration; the summary still works without them.
    setPlans(pl.error && isMissingSchema(pl.error.code) ? [] : ((pl.data ?? []) as Plan[]));
  }, [accountId, monthStart, supabase]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  const summary = useMemo(() => {
    const done = appointments.filter((a) => a.status === "done");
    const seenBefore = new Set(prior.map(patientKey));
    const newNames = new Map<string, string>();
    const returningNames = new Map<string, string>();
    for (const a of done) {
      const key = patientKey(a);
      (seenBefore.has(key) ? returningNames : newNames).set(key, a.patient_name);
    }
    const revenue = done.reduce((sum, a) => sum + (a.price != null ? Number(a.price) : 0), 0);
    return {
      done,
      revenue,
      withoutPrice: done.filter((a) => a.price == null).length,
      upcoming: appointments.filter((a) => a.status === "scheduled" || a.status === "confirmed")
        .length,
      noShow: appointments.filter((a) => a.status === "no_show").length,
      onPlan: done.filter((a) => a.on_plan).length,
      newPatients: [...newNames.values()].sort((x, y) => x.localeCompare(y, "pt-BR")),
      returning: [...returningNames.values()].sort((x, y) => x.localeCompare(y, "pt-BR")),
    };
  }, [appointments, prior]);

  const activePlans = (kind: Plan["kind"]) =>
    plans.filter((p) => p.kind === kind && p.status === "active").map((p) => p.patient_name);
  const followUp = activePlans("acompanhamento");
  const weightLoss = activePlans("emagrecimento");

  if (missing) {
    return (
      <div className="rounded-xl border border-border bg-card p-6">
        <p className="text-sm text-muted-foreground">{SETUP_HINT}</p>
      </div>
    );
  }

  const figures = [
    { label: "Atendimentos realizados", value: String(summary.done.length), tone: "bg-emerald-600" },
    { label: "Faturamento do mês", value: brl(summary.revenue), tone: "bg-[#051729]" },
    { label: "Consultas ainda por realizar", value: String(summary.upcoming), tone: "bg-sky-500" },
    { label: "Faltas", value: String(summary.noShow), tone: "bg-red-500" },
  ];

  return (
    <div className="grid gap-4">
      <div className="flex items-center gap-1">
        <Button
          variant="ghost"
          size="icon"
          aria-label="Mês anterior"
          onClick={() => setMonthStart(shiftMonth(monthStart, -1))}
        >
          <ChevronLeft className="h-4 w-4" />
        </Button>
        <h2 className="min-w-44 text-center text-base font-semibold text-foreground">
          {monthTitle(monthStart)}
        </h2>
        <Button
          variant="ghost"
          size="icon"
          aria-label="Próximo mês"
          onClick={() => setMonthStart(shiftMonth(monthStart, 1))}
        >
          <ChevronRight className="h-4 w-4" />
        </Button>
      </div>

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {figures.map((f) => (
          <div key={f.label} className={`rounded-xl px-4 py-3 text-white shadow-sm ${f.tone}`}>
            <p className="text-xs font-medium text-white/85">{f.label}</p>
            <p className="mt-1 text-2xl font-semibold tabular-nums">{loading ? "…" : f.value}</p>
          </div>
        ))}
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        <Panel title={`Pacientes novos (${summary.newPatients.length})`} tone="green">
          <NameList
            names={summary.newPatients}
            empty="Nenhum paciente novo com consulta realizada neste mês."
          />
        </Panel>
        <Panel title={`Planos de acompanhamento (${followUp.length})`} tone="violet">
          <p className="mb-2 text-sm text-muted-foreground">
            {summary.onPlan} {summary.onPlan === 1 ? "consulta de plano realizada" : "consultas de plano realizadas"}{" "}
            no mês
          </p>
          <NameList names={followUp} empty="Nenhum paciente ativo neste plano." />
        </Panel>
        <Panel title={`Pacientes recorrentes (${summary.returning.length})`} tone="blue">
          <NameList
            names={summary.returning}
            empty="Nenhum paciente antigo com consulta realizada neste mês."
          />
        </Panel>
        <Panel title={`Plano de emagrecimento (${weightLoss.length})`} tone="yellow">
          <NameList names={weightLoss} empty="Nenhum paciente ativo neste plano." />
        </Panel>
      </div>

      <Panel title={`Atendimentos do mês (${summary.done.length})`} tone="navy">
        {summary.done.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            Nenhuma consulta marcada como realizada neste mês. Marque em Rotina ou na Agenda.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[36rem] text-left text-sm">
              <thead className="text-xs text-muted-foreground">
                <tr className="border-b border-border">
                  <th className="py-2 pr-3 font-medium">Data</th>
                  <th className="py-2 pr-3 font-medium">Paciente</th>
                  <th className="py-2 pr-3 font-medium">Modalidade</th>
                  <th className="py-2 pr-3 font-medium">Atendimento</th>
                  <th className="py-2 text-right font-medium">Valor</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {summary.done.map((a) => {
                  const z = utcToZoned(a.starts_at, CLINIC_TZ);
                  return (
                    <tr key={a.id}>
                      <td className="py-2 pr-3 tabular-nums text-foreground">
                        {brDate(z.day).slice(0, 5)} {z.time}
                      </td>
                      <td className="py-2 pr-3 text-foreground">{a.patient_name}</td>
                      <td className="py-2 pr-3 text-muted-foreground">
                        {a.visit_type || a.location || "Não informado"}
                      </td>
                      <td className="py-2 pr-3 text-muted-foreground">
                        {a.on_plan ? "Plano de acompanhamento" : "Individual"}
                      </td>
                      <td className="py-2 text-right tabular-nums text-foreground">
                        {a.price != null ? brl(Number(a.price)) : "sem valor"}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
              <tfoot>
                <tr className="border-t border-border">
                  <td colSpan={4} className="py-2 pr-3 text-sm font-semibold text-foreground">
                    Total
                  </td>
                  <td className="py-2 text-right text-sm font-semibold tabular-nums text-foreground">
                    {brl(summary.revenue)}
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>
        )}
        {summary.withoutPrice > 0 && (
          <p className="mt-3 text-xs text-muted-foreground">
            {summary.withoutPrice}{" "}
            {summary.withoutPrice === 1
              ? "atendimento está sem valor e não entrou"
              : "atendimentos estão sem valor e não entraram"}{" "}
            no faturamento. Abra a consulta na Agenda para informar o valor.
          </p>
        )}
      </Panel>
    </div>
  );
}
