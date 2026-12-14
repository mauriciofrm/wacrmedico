import { describe, expect, it } from 'vitest'
import {
  brazilHolidays,
  defaultSettings,
  freeSlots,
  resolveDay,
  slotTimesForDay,
  utcToZoned,
  weekdayOf,
  zonedToUtc,
  type DayOverride,
} from './slots'
import { parseBooking } from './ai-booking'

const TZ = 'America/Sao_Paulo'
// 2026-12-07 is a Monday, 2026-12-05 a Saturday.
const MON = '2026-12-07'
const SAT = '2026-12-05'

describe('agenda slots', () => {
  it('converts clinic wall-clock time to UTC and back', () => {
    const at = zonedToUtc(MON, '14:00', TZ)
    expect(at.toISOString()).toBe('2026-12-07T17:00:00.000Z')
    expect(utcToZoned(at, TZ)).toEqual({ day: MON, time: '14:00' })
    // Late evening UTC is still the previous day at the clinic.
    expect(utcToZoned('2026-12-08T01:30:00.000Z', TZ)).toEqual({ day: MON, time: '22:30' })
  })

  it('knows weekdays without depending on the host timezone', () => {
    expect(weekdayOf(MON)).toBe(1)
    expect(weekdayOf(SAT)).toBe(6)
  })

  it('offers hourly slots and skips the lunch pause', () => {
    const times = slotTimesForDay(MON, defaultSettings(), [])
    expect(times).toEqual(['08:00', '09:00', '10:00', '11:00', '13:00', '14:00', '15:00', '16:00', '17:00'])
  })

  it('closes weekends by default and honours overrides both ways', () => {
    const s = defaultSettings()
    expect(slotTimesForDay(SAT, s, [])).toEqual([])
    const open: DayOverride = { day: SAT, is_open: true, start_time: '08:00', end_time: '10:00', reason: null }
    expect(slotTimesForDay(SAT, s, [open])).toEqual(['08:00', '09:00'])
    const blocked: DayOverride = { day: MON, is_open: false, start_time: null, end_time: null, reason: 'Feriado' }
    expect(slotTimesForDay(MON, s, [blocked])).toEqual([])
    expect(resolveDay(MON, s, [blocked])).toMatchObject({ open: false, origin: 'override', reason: 'Feriado' })
  })

  it('removes booked slots and those inside the minimum notice', () => {
    const s = defaultSettings()
    const now = zonedToUtc(MON, '09:30', TZ)
    const free = freeSlots({
      settings: s,
      overrides: [],
      booked: [
        { starts_at: zonedToUtc(MON, '14:00', TZ).toISOString(), status: 'scheduled' },
        { starts_at: zonedToUtc(MON, '15:00', TZ).toISOString(), status: 'cancelled' },
      ],
      now,
      days: 1,
      minNoticeHours: 2,
    })
    // 10:00 and 11:00 are inside the 2h notice; 14:00 is taken; the
    // cancelled 15:00 is free again.
    expect(free).toEqual([{ day: MON, times: ['13:00', '15:00', '16:00', '17:00'], location: '' }])
  })

  it('computes the movable Brazilian holidays', () => {
    const h = brazilHolidays(2027)
    const byName = Object.fromEntries(h.map((x) => [x.name, x.day]))
    // Easter 2027 is March 28.
    expect(byName['Sexta-feira Santa']).toBe('2027-03-26')
    expect(byName['Carnaval (terça-feira)']).toBe('2027-02-09')
    expect(byName['Corpus Christi']).toBe('2027-05-27')
    expect(byName['Natal']).toBe('2027-12-25')
  })
})

describe('parseBooking', () => {
  it('extracts the marker and strips it from the patient text', () => {
    const r = parseBooking('Prontinho, Maria!\n[[AGENDAR|2026-12-10|14:00|Online|Maria da Silva]]')
    expect(r.text).toBe('Prontinho, Maria!')
    expect(r.booking).toEqual({ day: '2026-12-10', time: '14:00', location: 'Online', patientName: 'Maria da Silva' })
  })

  it('strips a malformed marker without booking', () => {
    const r = parseBooking('Ok [[AGENDAR|amanhã|14h|Online|Maria]]')
    expect(r.text).toBe('Ok')
    expect(r.booking).toBeNull()
  })

  it('leaves ordinary replies alone', () => {
    expect(parseBooking('Temos horário na quinta às 14:00.')).toEqual({
      text: 'Temos horário na quinta às 14:00.',
      booking: null,
      confirm: false,
      feedback: null,
    })
  })
})
