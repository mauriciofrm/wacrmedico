"use client";

import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { createClient } from "@/lib/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { useCan } from "@/hooks/use-can";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  SETUP_HINT,
  brDate,
  brl,
  clinicToday,
  isMissingSchema,
  selectClass,
} from "@/components/clinic/shared";
import { Panel } from "@/components/clinic/panel";
import { NewPlanForm } from "@/components/clinic/plans/new-plan-form";
import { PlanCard } from "@/components/clinic/plans/plan-card";
import { PlanTypesPanel, PsychologistsPanel } from "@/components/clinic/plans/plan-settings";
import {
  FINANCE_LABEL,
  planFinance,
  type Charge,
  type FinanceState,
  type Plan,
  type PlanSession,
  type PlanStatus,
  type PlanType,
  type Psychologist,
} from "@/lib/clinic/plans";

const EXTRAS_HINT =
  "Para usar tipos de plano, contagem de consultas, valor contratado e repasse ao psicólogo, execute o arquivo planos-acompanhamento.sql no SQL Editor do Supabase.";

const BASE_COLUMNS = "id, contact_id, patient_name, kind, starts_on, ends_on, status, notes";
const EXTRA_COLUMNS =
  "plan_type_id, doctor_visits, psych_sessions, contract_value, installments_planned, payment_method, psychologist_id, psych_pay_status, psych_pay_on, psych_pay_amount";

const TABS: { status: PlanStatus; label: string }[] = [
  { status: "new", label: "Planos novos" },
  { status: "active", label: "Em andamento" },
  { status: "ended", label: "Finalizados" },
];

const FINANCE_FILTERS: FinanceState[] = ["ok", "today", "late", "settled"];

function num(value: unknown): number | null {
  return value == null ? null : Number(value);
}

/** Rows from an older database come without the newer columns. */
function toPlan(row: Record<string, unknown>): Plan {
  return {
    id: row.id as string,
    contact_id: (row.contact_id as string | null) ?? null,
    patient_name: row.patient_name as string,
    kind: row.kind as Plan["kind"],
    starts_on: (row.starts_on as string | null) ?? null,
    ends_on: (row.ends_on as string | null) ?? null,
    status: row.status as PlanStatus,
    notes: (row.notes as string | null) ?? null,
    plan_type_id: (row.plan_type_id as string | null) ?? null,
    doctor_visits: Number(row.doctor_visits ?? 0),
    psych_sessions: Number(row.psych_sessions ?? 0),
    contract_value: num(row.contract_value),
    installments_planned: num(row.installments_planned),
    payment_method: (row.payment_method as string | null) ?? null,
    psychologist_id: (row.psychologist_id as string | null) ?? null,
    psych_pay_status: (row.psych_pay_status as Plan["psych_pay_status"]) ?? "pending",
    psych_pay_on: (row.psych_pay_on as string | null) ?? null,
    psych_pay_amount: num(row.psych_pay_amount),
  };
}

export default function PlanosPage() {
  const supabase = createClient();
  const { accountId } = useAuth();
  const canEdit = useCan("send-messages");
  const [today] = useState(clinicToday);

  const [plans, setPlans] = useState<Plan[]>([]);
  const [charges, setCharges] = useState<Charge[]>([]);
  const [sessions, setSessions] = useState<PlanSession[]>([]);
  const [types, setTypes] = useState<PlanType[]>([]);
  const [psychologists, setPsychologists] = useState<Psychologist[]>([]);
  const [missing, setMissing] = useState(false);
  // False while the database lacks planos-acompanhamento.sql.
  const [extras, setExtras] = useState(true);
  const [loaded, setLoaded] = useState(false);

  const [tab, setTab] = useState<PlanStatus>("active");
  const [financeFilter, setFinanceFilter] = useState<FinanceState | "">("");
  const [search, setSearch] = useState("");
  const [showSettings, setShowSettings] = useState(false);

  const load = useCallback(async () => {
    if (!accountId) return;
    const plansQuery = (columns: string) =>
      supabase.from("patient_plans").select(columns).eq("account_id", accountId).order("patient_name");
    const [first, c, s, t, psy] = await Promise.all([
      plansQuery(`${BASE_COLUMNS}, ${EXTRA_COLUMNS}`),
      supabase
        .from("clinic_charges")
        .select("id, plan_id, patient_name, description, amount, due_on, paid_at")
        .eq("account_id", accountId)
        .order("due_on"),
      supabase
        .from("plan_sessions")
        .select("id, plan_id, kind, number, done_on, appointment_id")
        .eq("account_id", accountId),
      supabase
        .from("plan_types")
        .select("id, name, doctor_visits, psych_sessions")
        .eq("account_id", accountId)
        .order("name"),
      supabase.from("psychologists").select("id, name, phone").eq("account_id", accountId).order("name"),
    ]);

    let p = first;
    let hasExtras = !s.error && !t.error && !psy.error;
    if (p.error && isMissingSchema(p.error.code)) {
      p = await plansQuery(BASE_COLUMNS);
      hasExtras = false;
    }
    const err = p.error ?? c.error;
    if (err) {
      setMissing(isMissingSchema(err.code));
      if (!isMissingSchema(err.code)) toast.error(`Não foi possível carregar os planos: ${err.message}`);
      return;
    }
    setMissing(false);
    setExtras(hasExtras);
    setPlans(((p.data ?? []) as unknown as Record<string, unknown>[]).map(toPlan));
    setCharges(((c.data ?? []) as Charge[]).map((x) => ({ ...x, amount: Number(x.amount) })));
    setSessions(hasExtras ? ((s.data ?? []) as PlanSession[]) : []);
    setTypes(hasExtras ? ((t.data ?? []) as PlanType[]) : []);
    setPsychologists(hasExtras ? ((psy.data ?? []) as Psychologist[]) : []);
    setLoaded(true);
  }, [accountId, supabase]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  async function setPaid(charge: Charge) {
    const { error } = await supabase
      .from("clinic_charges")
      .update({ paid_at: new Date().toISOString() })
      .eq("id", charge.id);
    if (error) toast.error(`Não foi possível salvar: ${error.message}`);
    await load();
  }

  if (missing) {
    return (
      <div className="rounded-xl border border-border bg-card p-6">
        <p className="text-sm text-muted-foreground">{SETUP_HINT}</p>
      </div>
    );
  }

  const open = charges.filter((c) => !c.paid_at);
  const overdue = open.filter((c) => c.due_on < today);
  const openTotal = open.reduce((sum, c) => sum + c.amount, 0);
  const overdueTotal = overdue.reduce((sum, c) => sum + c.amount, 0);

  const chargesOf = (planId: string) => charges.filter((c) => c.plan_id === planId);
  const inTab = plans.filter((p) => p.status === tab);
  const term = search.trim().toLowerCase();
  const visible = inTab.filter((p) => {
    if (term && !p.patient_name.toLowerCase().includes(term)) return false;
    if (financeFilter && planFinance(p, chargesOf(p.id), today).state !== financeFilter) return false;
    return true;
  });

  return (
    <div className="grid gap-6">
      {!extras && loaded && (
        <div className="rounded-xl border border-border bg-card p-4">
          <p className="text-sm text-muted-foreground">{EXTRAS_HINT}</p>
        </div>
      )}

      <Panel title="Parcelas em aberto" tone="red">
        <p className="text-sm text-muted-foreground">
          {open.length === 0
            ? "Nenhuma parcela em aberto."
            : `${brl(openTotal)} em aberto em ${open.length} ${open.length === 1 ? "parcela" : "parcelas"}${overdue.length > 0 ? `, sendo ${brl(overdueTotal)} em atraso` : ""}.`}
        </p>
        {open.length > 0 && (
          <ul className="mt-3 divide-y divide-border">
            {open.map((c) => {
              const late = c.due_on < today;
              return (
                <li key={c.id} className="flex flex-wrap items-center justify-between gap-3 py-2">
                  <span className="min-w-0">
                    <span className="block truncate text-sm text-foreground">
                      {c.patient_name}
                      {c.description ? ` · ${c.description}` : ""}
                    </span>
                    <span
                      className={
                        late
                          ? "block text-xs font-medium text-red-600"
                          : "block text-xs text-muted-foreground"
                      }
                    >
                      {brl(c.amount)} · {late ? "venceu em" : "vence em"} {brDate(c.due_on)}
                    </span>
                  </span>
                  {canEdit && (
                    <Button variant="outline" size="sm" onClick={() => setPaid(c)}>
                      Marcar como paga
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </Panel>

      {canEdit && <NewPlanForm types={types} extras={extras} today={today} reload={load} />}

      <section className="grid gap-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap gap-1" role="tablist" aria-label="Fase do plano">
            {TABS.filter((t) => extras || t.status !== "new").map((t) => {
              const count = plans.filter((p) => p.status === t.status).length;
              const active = tab === t.status;
              return (
                <button
                  key={t.status}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setTab(t.status)}
                  className={
                    active
                      ? "rounded-lg bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground"
                      : "rounded-lg px-3 py-1.5 text-sm text-muted-foreground hover:bg-muted"
                  }
                >
                  {t.label} ({count})
                </button>
              );
            })}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Buscar paciente"
              aria-label="Buscar paciente"
              className="h-8 w-48"
            />
            <select
              value={financeFilter}
              onChange={(e) => setFinanceFilter(e.target.value as FinanceState | "")}
              aria-label="Situação financeira"
              className={selectClass}
            >
              <option value="">Qualquer situação financeira</option>
              {FINANCE_FILTERS.map((f) => (
                <option key={f} value={f}>
                  {FINANCE_LABEL[f]}
                </option>
              ))}
            </select>
          </div>
        </div>

        {visible.length === 0 ? (
          <div className="rounded-xl border border-border bg-card p-6">
            <p className="text-sm text-muted-foreground">
              {!loaded
                ? "Carregando planos…"
                : inTab.length === 0
                  ? "Nenhum plano nesta fase."
                  : "Nenhum plano com esse filtro."}
            </p>
          </div>
        ) : (
          <div className="grid items-start gap-4 xl:grid-cols-2">
            {visible.map((plan) => (
              <PlanCard
                key={plan.id}
                plan={plan}
                charges={chargesOf(plan.id)}
                sessions={sessions}
                types={types}
                psychologists={psychologists}
                today={today}
                canEdit={canEdit}
                extras={extras}
                reload={load}
              />
            ))}
          </div>
        )}
      </section>

      {extras && (
        <section className="grid gap-4">
          <div>
            <Button variant="ghost" size="sm" onClick={() => setShowSettings((v) => !v)}>
              {showSettings
                ? "Ocultar tipos de plano e psicólogos"
                : `Tipos de plano (${types.length}) e psicólogos (${psychologists.length})`}
            </Button>
          </div>
          {showSettings && (
            <>
              <PlanTypesPanel types={types} canEdit={canEdit} reload={load} />
              <PsychologistsPanel psychologists={psychologists} canEdit={canEdit} reload={load} />
            </>
          )}
        </section>
      )}
    </div>
  );
}
