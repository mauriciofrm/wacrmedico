"use client";

import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { createClient } from "@/lib/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { useCan } from "@/hooks/use-can";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  SETUP_HINT,
  brDate,
  brl,
  clinicToday,
  isMissingSchema,
  selectClass,
} from "@/components/clinic/shared";

type PlanKind = "acompanhamento" | "emagrecimento";

interface Plan {
  id: string;
  patient_name: string;
  kind: PlanKind;
  starts_on: string | null;
  ends_on: string | null;
  status: "active" | "ended";
  notes: string | null;
}

interface Charge {
  id: string;
  plan_id: string | null;
  patient_name: string;
  description: string | null;
  amount: number;
  due_on: string;
  paid_at: string | null;
}

const KINDS: { kind: PlanKind; title: string }[] = [
  { kind: "acompanhamento", title: "Planos de acompanhamento" },
  { kind: "emagrecimento", title: "Plano de emagrecimento" },
];

function parseAmount(raw: string): number | null {
  const n = Number(raw.replace(/\./g, "").replace(",", "."));
  return raw.trim() && Number.isFinite(n) && n > 0 ? n : null;
}

export default function PlanosPage() {
  const supabase = createClient();
  const { accountId } = useAuth();
  const canEdit = useCan("send-messages");
  const [today] = useState(clinicToday);

  const [plans, setPlans] = useState<Plan[]>([]);
  const [charges, setCharges] = useState<Charge[]>([]);
  const [missing, setMissing] = useState(false);
  const [showEnded, setShowEnded] = useState(false);

  // New-plan form
  const [pName, setPName] = useState("");
  const [pKind, setPKind] = useState<PlanKind>("acompanhamento");
  const [pStart, setPStart] = useState(today);
  const [pEnd, setPEnd] = useState("");

  // New-charge form, open for one plan at a time
  const [chargeFor, setChargeFor] = useState<string | null>(null);
  const [cDesc, setCDesc] = useState("");
  const [cAmount, setCAmount] = useState("");
  const [cDue, setCDue] = useState(today);

  const load = useCallback(async () => {
    if (!accountId) return;
    const [p, c] = await Promise.all([
      supabase
        .from("patient_plans")
        .select("id, patient_name, kind, starts_on, ends_on, status, notes")
        .eq("account_id", accountId)
        .order("patient_name"),
      supabase
        .from("clinic_charges")
        .select("id, plan_id, patient_name, description, amount, due_on, paid_at")
        .eq("account_id", accountId)
        .order("due_on"),
    ]);
    const err = p.error ?? c.error;
    if (err) {
      setMissing(isMissingSchema(err.code));
      return;
    }
    setMissing(false);
    setPlans((p.data ?? []) as Plan[]);
    setCharges(((c.data ?? []) as Charge[]).map((x) => ({ ...x, amount: Number(x.amount) })));
  }, [accountId, supabase]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  async function addPlan(e: React.FormEvent) {
    e.preventDefault();
    const name = pName.trim();
    if (!name || !accountId) return;
    const { error } = await supabase.from("patient_plans").insert({
      account_id: accountId,
      patient_name: name,
      kind: pKind,
      starts_on: pStart || null,
      ends_on: pEnd || null,
    });
    if (error) {
      toast.error(isMissingSchema(error.code) ? SETUP_HINT : `Não foi possível salvar: ${error.message}`);
      return;
    }
    setPName("");
    setPEnd("");
    toast.success("Plano cadastrado.");
    await load();
  }

  async function setPlanStatus(plan: Plan, status: Plan["status"]) {
    const { error } = await supabase.from("patient_plans").update({ status }).eq("id", plan.id);
    if (error) toast.error(`Não foi possível salvar: ${error.message}`);
    await load();
  }

  async function addCharge(e: React.FormEvent, plan: Plan) {
    e.preventDefault();
    const amount = parseAmount(cAmount);
    if (!accountId) return;
    if (amount === null || !cDue) {
      toast.error("Informe o valor e o vencimento.");
      return;
    }
    const { error } = await supabase.from("clinic_charges").insert({
      account_id: accountId,
      plan_id: plan.id,
      patient_name: plan.patient_name,
      description: cDesc.trim() || null,
      amount,
      due_on: cDue,
    });
    if (error) {
      toast.error(`Não foi possível salvar: ${error.message}`);
      return;
    }
    setChargeFor(null);
    setCDesc("");
    setCAmount("");
    await load();
  }

  async function setPaid(charge: Charge, paid: boolean) {
    const { error } = await supabase
      .from("clinic_charges")
      .update({ paid_at: paid ? new Date().toISOString() : null })
      .eq("id", charge.id);
    if (error) toast.error(`Não foi possível salvar: ${error.message}`);
    await load();
  }

  async function removeCharge(charge: Charge) {
    const { error } = await supabase.from("clinic_charges").delete().eq("id", charge.id);
    if (error) toast.error(`Não foi possível excluir: ${error.message}`);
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

  return (
    <div className="grid gap-6">
      {/* What is owed */}
      <section className="rounded-xl border border-border bg-card p-4">
        <h2 className="text-base font-semibold text-foreground">Pendências financeiras</h2>
        <p className="mt-0.5 text-sm text-muted-foreground">
          {open.length === 0
            ? "Nenhuma cobrança em aberto."
            : `${brl(openTotal)} em aberto em ${open.length} ${open.length === 1 ? "cobrança" : "cobranças"}${overdue.length > 0 ? `, sendo ${brl(overdueTotal)} em atraso` : ""}.`}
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
                    <Button variant="outline" size="sm" onClick={() => setPaid(c, true)}>
                      Marcar como pago
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {/* New plan */}
      {canEdit && (
        <section className="rounded-xl border border-border bg-card p-4">
          <h2 className="text-base font-semibold text-foreground">Novo plano</h2>
          <form
            onSubmit={addPlan}
            className="mt-3 grid items-end gap-3 sm:grid-cols-2 lg:grid-cols-[minmax(0,2fr)_minmax(0,1.3fr)_10rem_10rem_auto]"
          >
            <div className="grid gap-2">
              <Label htmlFor="pl-name">Paciente</Label>
              <Input
                id="pl-name"
                value={pName}
                onChange={(e) => setPName(e.target.value)}
                placeholder="Nome completo"
              />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="pl-kind">Plano</Label>
              <select
                id="pl-kind"
                value={pKind}
                onChange={(e) => setPKind(e.target.value as PlanKind)}
                className={`${selectClass} h-9`}
              >
                <option value="acompanhamento">Acompanhamento</option>
                <option value="emagrecimento">Emagrecimento</option>
              </select>
            </div>
            <div className="grid gap-2">
              <Label htmlFor="pl-start">Início</Label>
              <Input id="pl-start" type="date" value={pStart} onChange={(e) => setPStart(e.target.value)} />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="pl-end">Fim (opcional)</Label>
              <Input id="pl-end" type="date" value={pEnd} onChange={(e) => setPEnd(e.target.value)} />
            </div>
            <Button type="submit" disabled={!pName.trim()}>
              Cadastrar
            </Button>
          </form>
        </section>
      )}

      {/* Plans by kind */}
      {KINDS.map(({ kind, title }) => {
        const all = plans.filter((p) => p.kind === kind);
        const active = all.filter((p) => p.status === "active");
        const visible = showEnded ? all : active;
        return (
          <section key={kind} className="rounded-xl border border-border bg-card p-4">
            <h2 className="text-base font-semibold text-foreground">{title}</h2>
            <p className="mt-0.5 text-sm text-muted-foreground">
              {active.length} {active.length === 1 ? "paciente ativo" : "pacientes ativos"}
              {all.length > active.length ? `, ${all.length - active.length} encerrados` : ""}
            </p>
            <ul className="mt-3 divide-y divide-border">
              {visible.length === 0 && (
                <li className="py-3 text-sm text-muted-foreground">Nenhum paciente neste plano.</li>
              )}
              {visible.map((plan) => {
                const mine = charges.filter((c) => c.plan_id === plan.id);
                const paid = mine.filter((c) => c.paid_at);
                return (
                  <li key={plan.id} className="py-3">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <span className="min-w-0">
                        <span
                          className={
                            plan.status === "ended"
                              ? "block truncate text-sm text-muted-foreground"
                              : "block truncate text-sm font-medium text-foreground"
                          }
                        >
                          {plan.patient_name}
                          {plan.status === "ended" ? " (encerrado)" : ""}
                        </span>
                        <span className="block text-xs text-muted-foreground">
                          {plan.starts_on ? `Início ${brDate(plan.starts_on)}` : "Sem data de início"}
                          {plan.ends_on ? ` · fim ${brDate(plan.ends_on)}` : ""}
                          {mine.length > 0
                            ? ` · ${paid.length} de ${mine.length} cobranças pagas`
                            : " · sem cobranças"}
                        </span>
                      </span>
                      {canEdit && (
                        <span className="flex items-center gap-1">
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => {
                              setChargeFor(chargeFor === plan.id ? null : plan.id);
                              setCDue(today);
                            }}
                          >
                            Nova cobrança
                          </Button>
                          <Button
                            variant="ghost"
                            size="sm"
                            className="text-muted-foreground"
                            onClick={() =>
                              setPlanStatus(plan, plan.status === "active" ? "ended" : "active")
                            }
                          >
                            {plan.status === "active" ? "Encerrar" : "Reativar"}
                          </Button>
                        </span>
                      )}
                    </div>

                    {chargeFor === plan.id && (
                      <form
                        onSubmit={(e) => addCharge(e, plan)}
                        className="mt-3 grid items-end gap-3 rounded-lg border border-border p-3 sm:grid-cols-[minmax(0,1fr)_8rem_10rem_auto]"
                      >
                        <div className="grid gap-2">
                          <Label htmlFor={`c-desc-${plan.id}`}>Descrição</Label>
                          <Input
                            id={`c-desc-${plan.id}`}
                            value={cDesc}
                            onChange={(e) => setCDesc(e.target.value)}
                            placeholder="Ex.: parcela 1 de 3"
                          />
                        </div>
                        <div className="grid gap-2">
                          <Label htmlFor={`c-amount-${plan.id}`}>Valor (R$)</Label>
                          <Input
                            id={`c-amount-${plan.id}`}
                            inputMode="decimal"
                            value={cAmount}
                            onChange={(e) => setCAmount(e.target.value)}
                            placeholder="1.450,00"
                          />
                        </div>
                        <div className="grid gap-2">
                          <Label htmlFor={`c-due-${plan.id}`}>Vencimento</Label>
                          <Input
                            id={`c-due-${plan.id}`}
                            type="date"
                            value={cDue}
                            onChange={(e) => setCDue(e.target.value)}
                          />
                        </div>
                        <Button type="submit">Salvar</Button>
                      </form>
                    )}

                    {mine.length > 0 && (
                      <ul className="mt-2 grid gap-1">
                        {mine.map((c) => (
                          <li
                            key={c.id}
                            className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground"
                          >
                            <span>
                              {brDate(c.due_on)} · {brl(c.amount)}
                              {c.description ? ` · ${c.description}` : ""} ·{" "}
                              {c.paid_at
                                ? "pago"
                                : c.due_on < today
                                  ? "em atraso"
                                  : "em aberto"}
                            </span>
                            {canEdit && (
                              <span className="flex items-center gap-3">
                                <button
                                  type="button"
                                  className="text-primary underline-offset-2 hover:underline"
                                  onClick={() => setPaid(c, !c.paid_at)}
                                >
                                  {c.paid_at ? "Desfazer pagamento" : "Marcar como pago"}
                                </button>
                                <button
                                  type="button"
                                  className="underline-offset-2 hover:underline"
                                  onClick={() => removeCharge(c)}
                                >
                                  Excluir
                                </button>
                              </span>
                            )}
                          </li>
                        ))}
                      </ul>
                    )}
                  </li>
                );
              })}
            </ul>
          </section>
        );
      })}

      {plans.some((p) => p.status === "ended") && (
        <div>
          <Button variant="ghost" size="sm" onClick={() => setShowEnded((v) => !v)}>
            {showEnded ? "Ocultar planos encerrados" : "Mostrar planos encerrados"}
          </Button>
        </div>
      )}
    </div>
  );
}
