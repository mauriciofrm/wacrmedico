import { describe, expect, it } from 'vitest'
import {
  cleanSchedule,
  describeRule,
  isWithinSchedule,
  localMoment,
  type AutoReplySchedule,
} from './schedule'

// São Paulo is UTC-3, no daylight saving.
const at = (iso: string) => new Date(iso)
const ALL = [0, 1, 2, 3, 4, 5, 6]

const clinic: AutoReplySchedule = {
  enabled: true,
  timezone: 'America/Sao_Paulo',
  rules: [
    { days: [0], start: '00:00', end: '00:00' }, // Sundays, whole day
    { days: ALL, start: '19:00', end: '06:00' }, // every night
    { days: ALL, start: '12:00', end: '13:00' }, // lunch
  ],
}

describe('localMoment', () => {
  it('reads the weekday and time in the clinic timezone', () => {
    // 2026-12-21 is a Monday. 02:30 UTC is still Sunday 23:30 in São Paulo.
    expect(localMoment(at('2026-12-21T02:30:00Z'), 'America/Sao_Paulo')).toEqual({
      weekday: 0,
      minute: 23 * 60 + 30,
    })
    expect(localMoment(at('2026-12-21T15:00:00Z'), 'America/Sao_Paulo')).toEqual({
      weekday: 1,
      minute: 12 * 60,
    })
  })
})

describe('isWithinSchedule', () => {
  it('answers at any time when there is no schedule or it is off', () => {
    expect(isWithinSchedule(null, at('2026-12-21T14:00:00Z'))).toBe(true)
    expect(isWithinSchedule({ ...clinic, enabled: false }, at('2026-12-21T14:00:00Z'))).toBe(true)
  })

  it('never answers when switched on with no window', () => {
    expect(isWithinSchedule({ ...clinic, rules: [] }, at('2026-12-21T14:00:00Z'))).toBe(false)
  })

  it('stays quiet during office hours', () => {
    expect(isWithinSchedule(clinic, at('2026-12-21T13:00:00Z'))).toBe(false) // Mon 10:00
    expect(isWithinSchedule(clinic, at('2026-12-21T18:30:00Z'))).toBe(false) // Mon 15:30
  })

  it('answers at lunch, up to but not including the end', () => {
    expect(isWithinSchedule(clinic, at('2026-12-21T15:00:00Z'))).toBe(true) // Mon 12:00
    expect(isWithinSchedule(clinic, at('2026-12-21T15:59:00Z'))).toBe(true) // Mon 12:59
    expect(isWithinSchedule(clinic, at('2026-12-21T16:00:00Z'))).toBe(false) // Mon 13:00
  })

  it('answers through the night, across midnight', () => {
    expect(isWithinSchedule(clinic, at('2026-12-21T22:00:00Z'))).toBe(true) // Mon 19:00
    expect(isWithinSchedule(clinic, at('2026-12-22T05:00:00Z'))).toBe(true) // Tue 02:00
    expect(isWithinSchedule(clinic, at('2026-12-22T08:59:00Z'))).toBe(true) // Tue 05:59
    expect(isWithinSchedule(clinic, at('2026-12-22T09:00:00Z'))).toBe(false) // Tue 06:00
  })

  it('answers all Sunday', () => {
    expect(isWithinSchedule(clinic, at('2026-12-20T17:00:00Z'))).toBe(true) // Sun 14:00
  })

  it('ends a night window on the morning after its last day only', () => {
    const friNight: AutoReplySchedule = {
      enabled: true,
      timezone: 'America/Sao_Paulo',
      rules: [{ days: [5], start: '22:00', end: '06:00' }],
    }
    expect(isWithinSchedule(friNight, at('2026-12-19T06:00:00Z'))).toBe(true) // Sat 03:00
    expect(isWithinSchedule(friNight, at('2026-12-20T06:00:00Z'))).toBe(false) // Sun 03:00
    expect(isWithinSchedule(friNight, at('2026-12-18T06:00:00Z'))).toBe(false) // Fri 03:00
  })
})

describe('cleanSchedule', () => {
  it('drops broken rules and keeps good ones', () => {
    expect(
      cleanSchedule({
        enabled: true,
        timezone: 'Nowhere/Here',
        rules: [
          { days: [1, 1, 9, 2], start: '08:00', end: '12:00' },
          { days: [], start: '08:00', end: '12:00' },
          { days: [3], start: '8h', end: '12:00' },
          'x',
        ],
      }),
    ).toEqual({
      enabled: true,
      timezone: 'America/Sao_Paulo',
      rules: [{ days: [1, 2], start: '08:00', end: '12:00' }],
    })
  })

  it('reads nothing from a bad value', () => {
    expect(cleanSchedule(null)).toEqual({
      enabled: false,
      timezone: 'America/Sao_Paulo',
      rules: [],
    })
  })
})

describe('describeRule', () => {
  it('puts a rule in words', () => {
    expect(describeRule(clinic.rules[0])).toBe('dom, o dia inteiro')
    expect(describeRule(clinic.rules[1])).toBe('todos os dias, 19:00 às 06:00 do dia seguinte')
    expect(describeRule({ days: [1, 3], start: '12:00', end: '13:00' })).toBe(
      'seg, qua, 12:00 às 13:00',
    )
  })
})
