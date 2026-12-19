import { describe, expect, it } from 'vitest'
import { pendingByContact } from './pending'

const NOW = new Date('2026-12-20T15:00:00Z')
const TODAY = '2026-12-20'
const appt = (over: Record<string, unknown>) => ({
  contact_id: 'c1',
  status: 'scheduled',
  starts_at: '2026-12-20T12:00:00Z',
  ends_at: '2026-12-20T13:00:00Z',
  reminder_status: null,
  ...over,
})

describe('pendingByContact', () => {
  it('counts each kind and describes it', () => {
    const map = pendingByContact(
      [
        appt({}),
        appt({ status: 'confirmed', starts_at: '2026-12-19T12:00:00Z', ends_at: '2026-12-19T13:00:00Z' }),
        appt({ starts_at: '2026-12-21T12:00:00Z', ends_at: '2026-12-21T13:00:00Z', reminder_status: 'manual' }),
      ],
      [{ contact_id: 'c1', due_on: '2026-12-05', paid_at: null }],
      NOW,
      TODAY,
    )
    expect(map.get('c1')).toEqual({
      count: 4,
      lines: ['2 consultas sem desfecho', '1 lembrete para enviar', '1 parcela vencida'],
    })
  })

  it('ignores what is settled or not due', () => {
    const map = pendingByContact(
      [
        appt({ status: 'done' }),
        appt({ status: 'cancelled' }),
        appt({ starts_at: '2026-12-21T12:00:00Z', ends_at: '2026-12-21T13:00:00Z', reminder_status: 'sent' }),
        appt({ contact_id: null }),
      ],
      [
        { contact_id: 'c1', due_on: '2026-12-05', paid_at: '2026-12-06T10:00:00Z' },
        { contact_id: 'c1', due_on: TODAY, paid_at: null },
        { contact_id: null, due_on: '2026-12-01', paid_at: null },
      ],
      NOW,
      TODAY,
    )
    expect(map.size).toBe(0)
  })
})
