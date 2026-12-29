"use client";

import { useState } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";
import { toast } from "sonner";
import { createClient } from "@/lib/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  FINANCE_LABEL,
  parseAmount,
  parseCount,
  planFinance,
  sessionSlots,
  type Charge,
  type Plan,
  type PlanSession,
  type PlanStatus,
  type PlanType,
  type PsychPayStatus,
  type Psychologist,
  type SessionKind,
} from "@/lib/clinic/plans";
import { brDate, brl, selectClass } from "../shared";
import { useConfirm } from "../confirm";

interface PlanCardProps {
  plan: Plan;
  charges: Charge[];
  sessions: PlanSession[];
  types: PlanType[];
  psychologists: Psychologist[];
  today: string;
  canEdit: boolean;
  /** False while the database lacks planos-acompanhamento.sql. */
  extras: boolean;
  reload: () => Promise<void>;
}

const sectionTitle = "text-sm font-semibold text-foreground";

function amountText(value: number | null): string {
  return value == null ? "" : value.toFixed(2).replace(".", ",");
}

export function PlanCard({
  plan,
  charges,
  sessions,
  types,
  psychologists,
  today,
  canEdit,
  extras,
  reload,
}: PlanCardProps) {
  const supabase = createClient();
  const { accountId } = useAuth();
  const finance = planFinance(plan, charges, today);
  const [confirm, confirmDialog] = useConfirm();
  const type = types.find((t) => t.id === plan.plan_type_id);
  const psychologist = psychologists.find((p) => p.id === plan.psychologist_id);

  // Closed, a plan takes one line of the list; "Ver mais" opens the rest.
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState({
    typeId: "",
    visits: "0",
    psych: "0",
    start: "",
    end: "",
    value: "",
    planned: "",
    method: "",
    psychologistId: "",
  });

  const [chargeOpen, setChargeOpen] = useState(false);
  const [cDesc, setCDesc] = useState("");
  const [cAmount, setCAmount] = useState("");
  const [cDue, setCDue] = useState(today);
  const [cPaid, setCPaid] = useState(false);

  const [payStatus, setPayStatus] = useState<PsychPayStatus>(plan.psych_pay_status);
  const [payOn, setPayOn] = useState(plan.psych_pay_on ?? "");
  const [payAmount, setPayAmount] = useState(amountText(plan.psych_pay_amount));

  async function patch(values: Record<string, unknown>, okMessage?: string) {
    const { error } = await supabase.from("patient_plans").update(values).eq("id", plan.id);
    if (error) {
      toast.error(`Não foi possível salvar: ${error.message}`);
      return false;
    }
    if (okMessage) toast.success(okMessage);
    await reload();
    return true;
  }

  function openEdit() {
    setForm({
      typeId: plan.plan_type_id ?? "",
      visits: String(plan.doctor_visits),
      psych: String(plan.psych_sessions),
      start: plan.starts_on ?? "",
      end: plan.ends_on ?? "",
      value: amountText(plan.contract_value),
      planned: plan.installments_planned != null ? String(plan.installments_planned) : "",
      method: plan.payment_method ?? "",
      psychologistId: plan.psychologist_id ?? "",
    });
    setEditing(true);
  }

  async function saveEdit(e: React.FormEvent) {
    e.preventDefault();
    const ok = await patch(
      {
        starts_on: form.start || null,
        ends_on: form.end || null,
        ...(extras
          ? {
              plan_type_id: form.typeId || null,
              doctor_visits: parseCount(form.visits),
              psych_sessions: parseCount(form.psych),
              contract_value: parseAmount(form.value),
              installments_planned: form.planned.trim() ? parseCount(form.planned) : null,
              payment_method: form.method.trim() || null,
              psychologist_id: form.psychologistId || null,
            }
          : {}),
      },
      "Dados do plano salvos.",
    );
    if (ok) setEditing(false);
  }

  async function toggleSession(kind: SessionKind, number: number, session: PlanSession | null) {
    if (!accountId) return;
    const { error } = session
      ? await supabase.from("plan_sessions").delete().eq("id", session.id)
      : await supabase
          .from("plan_sessions")
          .insert({ account_id: accountId, plan_id: plan.id, kind, number, done_on: today });
    if (error) toast.error(`Não foi possível salvar: ${error.message}`);
    // The first session held starts a plan that was still "new".
    if (!error && !session && plan.status === "new") {
      await supabase.from("patient_plans").update({ status: "active" }).eq("id", plan.id);
    }
    await reload();
  }

  async function addCharge(e: React.FormEvent) {
    e.preventDefault();
    const amount = parseAmount(cAmount);
    if (!accountId) return;
    if (amount === null || !cDue) {
      toast.error("Informe o valor e a data.");
      return;
    }
    const { error } = await supabase.from("clinic_charges").insert({
      account_id: accountId,
      plan_id: plan.id,
      patient_name: plan.patient_name,
      description: cDesc.trim() || null,
      amount,
      due_on: cDue,
      paid_at: cPaid ? new Date().toISOString() : null,
    });
    if (error) {
      toast.error(`Não foi possível salvar: ${error.message}`);
      return;
    }
    setChargeOpen(false);
    setCDesc("");
    setCAmount("");
    setCPaid(false);
    await reload();
  }

  async function setPaid(charge: Charge, paid: boolean) {
    const { error } = await supabase
      .from("clinic_charges")
      .update({ paid_at: paid ? new Date().toISOString() : null })
      .eq("id", charge.id);
    if (error) toast.error(`Não foi possível salvar: ${error.message}`);
    await reload();
  }

  async function removeCharge(charge: Charge) {
    const ok = await confirm({
      title: "Excluir esta parcela?",
      description: `${brl(charge.amount)}, ${brDate(charge.due_on)}${charge.paid_at ? ". Ela consta como paga: o total recebido vai diminuir." : ""}`,
    });
    if (!ok) return;
    const { error } = await supabase.from("clinic_charges").delete().eq("id", charge.id);
    if (error) toast.error(`Não foi possível excluir: ${error.message}`);
    await reload();
  }

  async function removePlan() {
    const ok = await confirm({
      title: `Excluir o plano de ${plan.patient_name}?`,
      description: "As parcelas e as consultas registradas nele também são apagadas.",
    });
    if (!ok) return;
    const { error } = await supabase.from("patient_plans").delete().eq("id", plan.id);
    if (error) toast.error(`Não foi possível excluir: ${error.message}`);
    await reload();
  }

  const nextStatus: { status: PlanStatus; label: string } =
    plan.status === "new"
      ? { status: "active", label: "Iniciar plano" }
      : plan.status === "active"
        ? { status: "ended", label: "Finalizar plano" }
        : { status: "active", label: "Reativar plano" };

  const financeTone =
    finance.state === "late"
      ? "text-red-600"
      : finance.state === "today"
        ? "text-amber-600"
        : "text-muted-foreground";

  function sessionList(kind: SessionKind, total: number, title: string, unit: string) {
    const slots = sessionSlots(sessions, plan.id, kind, total);
    if (slots.length === 0) return null;
    const held = slots.filter((s) => s.session).length;
    return (
      <div className="grid gap-2">
        <p className={sectionTitle}>
          {title}: {held} de {total}
        </p>
        <ul className="grid gap-1">
          {slots.map(({ number, session }) => (
            <li key={number}>
              <label className="flex items-center gap-2 text-sm text-foreground">
                <input
                  type="checkbox"
                  checked={Boolean(session)}
                  disabled={!canEdit}
                  onChange={() => toggleSession(kind, number, session)}
                  className="h-4 w-4 accent-primary"
                />
                {unit} {number}
                {session && (
                  <span className="text-xs text-muted-foreground">
                    realizada em {brDate(session.done_on)}
                    {session.appointment_id ? ", pela Agenda" : ""}
                  </span>
                )}
              </label>
            </li>
          ))}
        </ul>
      </div>
    );
  }

  function progress(kind: SessionKind, total: number, label: string): string | null {
    const slots = sessionSlots(sessions, plan.id, kind, total);
    if (slots.length === 0) return null;
    return `${label} ${slots.filter((s) => s.session).length} de ${slots.length}`;
  }
  const summary = extras
    ? [
        progress("medica", plan.doctor_visits, "Consultas"),
        progress("psicologo", plan.psych_sessions, "Sessões"),
      ].filter(Boolean)
    : [];
  const typeName =
    type?.name ?? (plan.kind === "emagrecimento" ? "Plano de emagrecimento" : "Plano de acompanhamento");

  return (
    <section className="grid content-start gap-4 rounded-xl border border-border bg-card px-4 py-3 shadow-sm">
      {confirmDialog}
      <header className="grid gap-1">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <div className="min-w-0 flex-1 basis-56">
            <h3 className="truncate text-base font-semibold text-foreground" title={plan.patient_name}>
              {plan.patient_name}
            </h3>
            <p className="truncate text-sm text-muted-foreground" title={typeName}>
              {typeName}
              {plan.status === "new" ? " · ainda não começou" : plan.status === "ended" ? " · finalizado" : ""}
            </p>
          </div>
          {summary.length > 0 && (
            <span className="text-sm text-muted-foreground">{summary.join(" · ")}</span>
          )}
          <span className={`text-sm font-medium ${financeTone}`}>{FINANCE_LABEL[finance.state]}</span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            aria-expanded={open}
            onClick={() => setOpen(!open)}
          >
            {open ? "Ver menos" : "Ver mais"}
            {open ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
          </Button>
        </div>
        {open && (
        <p className="text-xs text-muted-foreground">
          {plan.starts_on ? `Início ${brDate(plan.starts_on)}` : "Sem data de início"} ·{" "}
          {plan.ends_on ? `término previsto ${brDate(plan.ends_on)}` : "término a definir"}
          {extras && plan.psych_sessions > 0
            ? ` · psicólogo: ${psychologist?.name ?? "ainda não definido"}`
            : ""}
          {!plan.contact_id ? " · sem vínculo com o cadastro" : ""}
        </p>
        )}
      </header>

      {open && (
        <>
      {editing ? (
        <form onSubmit={saveEdit} className="grid gap-3 rounded-lg border border-border p-3">
          {extras && (
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="grid gap-2 sm:col-span-2">
                <Label htmlFor={`e-type-${plan.id}`}>Tipo de plano</Label>
                <select
                  id={`e-type-${plan.id}`}
                  value={form.typeId}
                  onChange={(e) => {
                    const t = types.find((x) => x.id === e.target.value);
                    setForm({
                      ...form,
                      typeId: e.target.value,
                      // Choosing a type brings what it includes.
                      ...(t ? { visits: String(t.doctor_visits), psych: String(t.psych_sessions) } : {}),
                    });
                  }}
                  className={`${selectClass} h-9`}
                >
                  <option value="">Sem tipo</option>
                  {types.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="grid gap-2">
                <Label htmlFor={`e-visits-${plan.id}`}>Consultas médicas</Label>
                <Input
                  id={`e-visits-${plan.id}`}
                  type="number"
                  min={0}
                  max={60}
                  value={form.visits}
                  onChange={(e) => setForm({ ...form, visits: e.target.value })}
                />
              </div>
              <div className="grid gap-2">
                <Label htmlFor={`e-psych-${plan.id}`}>Sessões com psicólogo</Label>
                <Input
                  id={`e-psych-${plan.id}`}
                  type="number"
                  min={0}
                  max={60}
                  value={form.psych}
                  onChange={(e) => setForm({ ...form, psych: e.target.value })}
                />
              </div>
            </div>
          )}
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="grid gap-2">
              <Label htmlFor={`e-start-${plan.id}`}>Início</Label>
              <Input
                id={`e-start-${plan.id}`}
                type="date"
                value={form.start}
                onChange={(e) => setForm({ ...form, start: e.target.value })}
              />
            </div>
            <div className="grid gap-2">
              <Label htmlFor={`e-end-${plan.id}`}>Término previsto</Label>
              <Input
                id={`e-end-${plan.id}`}
                type="date"
                value={form.end}
                onChange={(e) => setForm({ ...form, end: e.target.value })}
              />
            </div>
          </div>
          {extras && (
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="grid gap-2">
                <Label htmlFor={`e-value-${plan.id}`}>Valor contratado (R$)</Label>
                <Input
                  id={`e-value-${plan.id}`}
                  inputMode="decimal"
                  value={form.value}
                  onChange={(e) => setForm({ ...form, value: e.target.value })}
                  placeholder="2.377,00"
                />
              </div>
              <div className="grid gap-2">
                <Label htmlFor={`e-planned-${plan.id}`}>Parcelas previstas</Label>
                <Input
                  id={`e-planned-${plan.id}`}
                  type="number"
                  min={0}
                  max={60}
                  value={form.planned}
                  onChange={(e) => setForm({ ...form, planned: e.target.value })}
                />
              </div>
              <div className="grid gap-2">
                <Label htmlFor={`e-method-${plan.id}`}>Forma de pagamento</Label>
                <Input
                  id={`e-method-${plan.id}`}
                  value={form.method}
                  onChange={(e) => setForm({ ...form, method: e.target.value })}
                  placeholder="Cartão, Pix, boleto"
                />
              </div>
              <div className="grid gap-2">
                <Label htmlFor={`e-psy-${plan.id}`}>Psicólogo</Label>
                <select
                  id={`e-psy-${plan.id}`}
                  value={form.psychologistId}
                  onChange={(e) => setForm({ ...form, psychologistId: e.target.value })}
                  className={`${selectClass} h-9`}
                >
                  <option value="">Ainda não definido</option>
                  {psychologists.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          )}
          <div className="flex gap-2">
            <Button type="submit" size="sm">
              Salvar
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => setEditing(false)}>
              Cancelar
            </Button>
          </div>
        </form>
      ) : (
        canEdit && (
          <div>
            <Button variant="outline" size="sm" onClick={openEdit}>
              Editar dados do plano
            </Button>
          </div>
        )
      )}

      <div className="grid gap-2">
        <Label htmlFor={`notes-${plan.id}`} className={sectionTitle}>
          Como é o plano
        </Label>
        <Textarea
          id={`notes-${plan.id}`}
          rows={2}
          defaultValue={plan.notes ?? ""}
          key={`notes-${plan.id}-${plan.notes ?? ""}`}
          disabled={!canEdit}
          placeholder="Descreva o que foi combinado com este paciente"
          onBlur={(e) => {
            const v = e.target.value.trim() || null;
            if (v !== (plan.notes ?? null)) void patch({ notes: v });
          }}
        />
      </div>

      <div className="grid gap-2">
        <p className={sectionTitle}>Controle financeiro</p>
        <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm sm:grid-cols-3">
          {extras && (
            <div>
              <dt className="text-xs text-muted-foreground">Valor contratado</dt>
              <dd className="text-foreground">
                {plan.contract_value != null ? brl(plan.contract_value) : "Não informado"}
              </dd>
            </div>
          )}
          <div>
            <dt className="text-xs text-muted-foreground">Total recebido</dt>
            <dd className="text-foreground">{brl(finance.received)}</dd>
          </div>
          {extras && (
            <div>
              <dt className="text-xs text-muted-foreground">Saldo a receber</dt>
              <dd className="text-foreground">
                {finance.balance != null ? brl(finance.balance) : "Não informado"}
              </dd>
            </div>
          )}
          <div>
            <dt className="text-xs text-muted-foreground">Parcelas pagas</dt>
            <dd className="text-foreground">
              {finance.paidCount}
              {finance.planned != null ? ` de ${finance.planned}` : ""}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">Próxima parcela</dt>
            <dd className={finance.state === "late" ? "font-medium text-red-600" : "text-foreground"}>
              {finance.nextDue
                ? `${finance.state === "late" ? "venceu em" : "vence em"} ${brDate(finance.nextDue)}`
                : "Nenhuma em aberto"}
            </dd>
          </div>
          {extras && plan.payment_method && (
            <div>
              <dt className="text-xs text-muted-foreground">Forma de pagamento</dt>
              <dd className="text-foreground">{plan.payment_method}</dd>
            </div>
          )}
        </dl>

        {charges.length > 0 && (
          <ul className="grid gap-1 border-t border-border pt-2">
            {charges.map((c) => (
              <li
                key={c.id}
                className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground"
              >
                <span>
                  {brDate(c.due_on)} · {brl(c.amount)}
                  {c.description ? ` · ${c.description}` : ""} ·{" "}
                  {c.paid_at ? "paga" : c.due_on < today ? "em atraso" : "em aberto"}
                </span>
                {canEdit && (
                  <span className="flex items-center gap-3">
                    <button
                      type="button"
                      className="text-primary underline-offset-2 hover:underline"
                      onClick={() => setPaid(c, !c.paid_at)}
                    >
                      {c.paid_at ? "Desfazer pagamento" : "Marcar como paga"}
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

        {canEdit &&
          (chargeOpen ? (
            <form onSubmit={addCharge} className="grid gap-3 rounded-lg border border-border p-3">
              <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_8rem_10rem]">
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
                    placeholder="594,25"
                  />
                </div>
                <div className="grid gap-2">
                  <Label htmlFor={`c-due-${plan.id}`}>{cPaid ? "Data" : "Vencimento"}</Label>
                  <Input
                    id={`c-due-${plan.id}`}
                    type="date"
                    value={cDue}
                    onChange={(e) => setCDue(e.target.value)}
                  />
                </div>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <label className="flex items-center gap-2 text-sm text-muted-foreground">
                  <input
                    type="checkbox"
                    checked={cPaid}
                    onChange={(e) => setCPaid(e.target.checked)}
                    className="h-4 w-4 accent-primary"
                  />
                  Já foi paga
                </label>
                <span className="flex gap-2">
                  <Button type="submit" size="sm">
                    Salvar parcela
                  </Button>
                  <Button type="button" size="sm" variant="ghost" onClick={() => setChargeOpen(false)}>
                    Cancelar
                  </Button>
                </span>
              </div>
            </form>
          ) : (
            <div>
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  setChargeOpen(true);
                  setCDue(today);
                }}
              >
                Adicionar parcela
              </Button>
            </div>
          ))}
      </div>

      {extras && sessionList("medica", plan.doctor_visits, "Consultas médicas", "Consulta")}
      {extras && sessionList("psicologo", plan.psych_sessions, "Sessões com psicólogo", "Sessão")}

      {extras && plan.psych_sessions > 0 && (
        <div className="grid gap-2">
          <p className={sectionTitle}>Repasse ao psicólogo</p>
          <p className="text-xs text-muted-foreground">
            {psychologist?.name ?? "Psicólogo ainda não definido"} ·{" "}
            {sessionSlots(sessions, plan.id, "psicologo", plan.psych_sessions).filter((s) => s.session).length}{" "}
            sessões realizadas
          </p>
          <div className="grid items-end gap-3 sm:grid-cols-[minmax(0,1fr)_10rem_8rem_auto]">
            <div className="grid gap-2">
              <Label htmlFor={`pay-status-${plan.id}`}>Situação</Label>
              <select
                id={`pay-status-${plan.id}`}
                value={payStatus}
                disabled={!canEdit}
                onChange={(e) => setPayStatus(e.target.value as PsychPayStatus)}
                className={`${selectClass} h-9`}
              >
                <option value="pending">Pendente</option>
                <option value="partial">Pago em parte</option>
                <option value="paid">Pago integralmente</option>
              </select>
            </div>
            <div className="grid gap-2">
              <Label htmlFor={`pay-on-${plan.id}`}>Dia do pagamento</Label>
              <Input
                id={`pay-on-${plan.id}`}
                type="date"
                value={payOn}
                disabled={!canEdit}
                onChange={(e) => setPayOn(e.target.value)}
              />
            </div>
            <div className="grid gap-2">
              <Label htmlFor={`pay-amount-${plan.id}`}>Valor (R$)</Label>
              <Input
                id={`pay-amount-${plan.id}`}
                inputMode="decimal"
                value={payAmount}
                disabled={!canEdit}
                onChange={(e) => setPayAmount(e.target.value)}
              />
            </div>
            {canEdit && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-9"
                onClick={() =>
                  patch(
                    {
                      psych_pay_status: payStatus,
                      psych_pay_on: payOn || null,
                      psych_pay_amount: parseAmount(payAmount),
                    },
                    "Repasse salvo.",
                  )
                }
              >
                Salvar repasse
              </Button>
            )}
          </div>
        </div>
      )}

      {canEdit && (
        <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
          <Button variant="outline" size="sm" onClick={() => patch({ status: nextStatus.status })}>
            {nextStatus.label}
          </Button>
          <Button variant="ghost" size="sm" className="text-muted-foreground" onClick={removePlan}>
            Excluir plano
          </Button>
        </footer>
      )}
        </>
      )}
    </section>
  );
}
