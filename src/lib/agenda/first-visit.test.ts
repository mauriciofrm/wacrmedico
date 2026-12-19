import { describe, expect, it } from 'vitest'
import { isFirstVisit } from './first-visit'

const appt = (over: Partial<Parameters<typeof isFirstVisit>[0]> = {}) => ({
  id: 'a',
  contact_id: 'c1',
  starts_at: '2026-12-20T12:00:00Z',
  status: 'scheduled',
  ...over,
})

describe('isFirstVisit', () => {
  it('is a first visit when nothing was attended before', () => {
    expect(isFirstVisit(appt(), [])).toBe(true)
    expect(isFirstVisit(appt(), [{ contact_id: 'c2', starts_at: '2026-11-01T12:00:00Z' }])).toBe(true)
    expect(isFirstVisit(appt(), [{ contact_id: 'c1', starts_at: '2026-12-27T12:00:00Z' }])).toBe(true)
  })

  it('is not when the patient was attended before', () => {
    expect(isFirstVisit(appt(), [{ contact_id: 'c1', starts_at: '2026-11-01T12:00:00Z' }])).toBe(false)
  })

  it('does not guess without a contact or for a cancelled visit', () => {
    expect(isFirstVisit(appt({ contact_id: null }), [])).toBe(false)
    expect(isFirstVisit(appt({ status: 'cancelled' }), [])).toBe(false)
  })

  it('obeys the manual answer', () => {
    expect(isFirstVisit(appt({ first_visit: false }), [])).toBe(false)
    expect(
      isFirstVisit(appt({ first_visit: true, contact_id: null }), []),
    ).toBe(true)
  })
})
