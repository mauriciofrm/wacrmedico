// Pure helpers and shared types for the follow-up plans screen.

export type PlanKind = 'acompanhamento' | 'emagrecimento'
export type PlanStatus = 'new' | 'active' | 'ended'
export type PsychPayStatus = 'pending' | 'partial' | 'paid'
export type SessionKind = 'medica' | 'psicologo'

export interface Plan {
  id: string
  contact_id: string | null
  patient_name: string
  kind: PlanKind
  starts_on: string | null
  ends_on: string | null
  status: PlanStatus
  notes: string | null
  plan_type_id: string | null
  doctor_visits: number
  psych_sessions: number
  contract_value: number | null
  installments_planned: number | null
  payment_method: string | null
  psychologist_id: string | null
  psych_pay_status: PsychPayStatus
  psych_pay_on: string | null
  psych_pay_amount: number | null
}

export interface Charge {
  id: string
  plan_id: string | null
  patient_name: string
  description: string | null
  amount: number
  due_on: string
  paid_at: string | null
}

export interface PlanSession {
  id: string
  plan_id: string
  kind: SessionKind
  number: number
  done_on: string
  appointment_id: string | null
}

export interface PlanType {
  id: string
  name: string
  doctor_visits: number
  psych_sessions: number
}

export interface Psychologist {
  id: string
  name: string
  phone: string | null
}

/** "1.450,00" → 1450; empty, zero or junk → null. */
export function parseAmount(raw: string): number | null {
  const n = Number(raw.replace(/\./g, '').replace(',', '.'))
  return raw.trim() && Number.isFinite(n) && n > 0 ? n : null
}

/** A count typed by hand, kept within 0..60. */
export function parseCount(raw: string): number {
  const n = Math.floor(Number(raw))
  return Number.isFinite(n) ? Math.min(60, Math.max(0, n)) : 0
}

export type FinanceState = 'late' | 'today' | 'settled' | 'ok'

export const FINANCE_LABEL: Record<FinanceState, string> = {
  late: 'Em atraso',
  today: 'Vence hoje',
  settled: 'Quitado',
  ok: 'Em dia',
}

export interface PlanFinance {
  received: number
  /** Null when the plan has no contracted value. */
  balance: number | null
  paidCount: number
  planned: number | null
  /** Earliest unpaid due date, if any. */
  nextDue: string | null
  state: FinanceState
}

/**
 * Where a plan stands on money. An unpaid instalment past its date
 * wins over everything; then one due today; then "settled" when the
 * contracted value (or, without one, every instalment) is paid.
 */
export function planFinance(
  plan: Pick<Plan, 'contract_value' | 'installments_planned'>,
  charges: Pick<Charge, 'amount' | 'due_on' | 'paid_at'>[],
  today: string,
): PlanFinance {
  const paid = charges.filter((c) => c.paid_at)
  const open = charges.filter((c) => !c.paid_at)
  const received = paid.reduce((sum, c) => sum + c.amount, 0)
  const balance =
    plan.contract_value != null ? Math.max(0, round2(plan.contract_value - received)) : null
  const nextDue = open.length > 0 ? open.map((c) => c.due_on).sort()[0] : null

  let state: FinanceState = 'ok'
  if (nextDue && nextDue < today) state = 'late'
  else if (nextDue === today) state = 'today'
  else if (plan.contract_value != null ? balance === 0 : paid.length > 0 && open.length === 0) {
    state = 'settled'
  }

  return {
    received: round2(received),
    balance,
    paidCount: paid.length,
    planned: plan.installments_planned,
    nextDue,
    state,
  }
}

function round2(n: number): number {
  return Math.round(n * 100) / 100
}

/** Numbers 1..total, each with the session recorded for it (if any). */
export function sessionSlots(
  sessions: PlanSession[],
  planId: string,
  kind: SessionKind,
  total: number,
): { number: number; session: PlanSession | null }[] {
  const mine = sessions.filter((s) => s.plan_id === planId && s.kind === kind)
  const count = Math.max(total, ...mine.map((s) => s.number), 0)
  return Array.from({ length: count }, (_, i) => ({
    number: i + 1,
    session: mine.find((s) => s.number === i + 1) ?? null,
  }))
}
