import { describe, expect, it } from 'vitest'
import { parseAmount, parseCount, planFinance, sessionSlots, type PlanSession } from './plans'

const TODAY = '2026-12-20'
const charge = (amount: number, due_on: string, paid = false) => ({
  amount,
  due_on,
  paid_at: paid ? '2026-12-01T12:00:00Z' : null,
})

describe('planFinance', () => {
  it('sums what was received and what is left', () => {
    const f = planFinance(
      { contract_value: 2377, installments_planned: 4 },
      [charge(594.25, '2026-12-01', true), charge(594.25, '2027-01-01')],
      TODAY,
    )
    expect(f).toEqual({
      received: 594.25,
      balance: 1782.75,
      paidCount: 1,
      planned: 4,
      nextDue: '2027-01-01',
      state: 'ok',
    })
  })

  it('is late when an unpaid instalment is past its date', () => {
    const f = planFinance({ contract_value: 1000, installments_planned: 2 }, [charge(500, '2026-12-05')], TODAY)
    expect(f.state).toBe('late')
  })

  it('is due today', () => {
    const f = planFinance({ contract_value: null, installments_planned: null }, [charge(500, TODAY)], TODAY)
    expect(f.state).toBe('today')
    expect(f.balance).toBeNull()
  })

  it('is settled when the contracted value is paid', () => {
    const f = planFinance(
      { contract_value: 1000, installments_planned: 2 },
      [charge(500, '2026-11-01', true), charge(500, '2026-12-01', true)],
      TODAY,
    )
    expect(f.state).toBe('settled')
    expect(f.balance).toBe(0)
  })

  it('is settled without a contracted value once every instalment is paid', () => {
    expect(planFinance({ contract_value: null, installments_planned: null }, [charge(500, '2026-11-01', true)], TODAY).state).toBe('settled')
    expect(planFinance({ contract_value: null, installments_planned: null }, [], TODAY).state).toBe('ok')
  })
})

describe('sessionSlots', () => {
  const s = (number: number, kind: 'medica' | 'psicologo' = 'medica', plan_id = 'p1'): PlanSession => ({
    id: `${plan_id}-${kind}-${number}`,
    plan_id,
    kind,
    number,
    done_on: '2026-12-10',
    appointment_id: null,
  })

  it('lists every slot with what was held', () => {
    const slots = sessionSlots([s(2), s(1, 'psicologo'), s(1, 'medica', 'p2')], 'p1', 'medica', 3)
    expect(slots.map((x) => [x.number, Boolean(x.session)])).toEqual([
      [1, false],
      [2, true],
      [3, false],
    ])
  })

  it('still shows a session held beyond a total that was lowered', () => {
    expect(sessionSlots([s(4)], 'p1', 'medica', 3)).toHaveLength(4)
  })
})

describe('parsing', () => {
  it('reads Brazilian amounts', () => {
    expect(parseAmount('1.450,00')).toBe(1450)
    expect(parseAmount('650')).toBe(650)
    expect(parseAmount('')).toBeNull()
    expect(parseAmount('abc')).toBeNull()
  })

  it('keeps counts in range', () => {
    expect(parseCount('3')).toBe(3)
    expect(parseCount('-1')).toBe(0)
    expect(parseCount('999')).toBe(60)
    expect(parseCount('x')).toBe(0)
  })
})
