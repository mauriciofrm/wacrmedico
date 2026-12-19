import { describe, expect, it } from 'vitest'
import { brazilHolidays, holidayOn } from './holidays'

describe('brazilHolidays', () => {
  it('finds the Easter-based days', () => {
    const by = (year: number, name: string) =>
      brazilHolidays(year).filter((h) => h.name === name).map((h) => h.day)
    // Easter: 2025-04-20, 2026-04-05, 2027-03-28.
    expect(by(2025, 'Sexta-feira Santa')).toEqual(['2025-04-18'])
    expect(by(2026, 'Sexta-feira Santa')).toEqual(['2026-04-03'])
    expect(by(2027, 'Sexta-feira Santa')).toEqual(['2027-03-26'])
    expect(by(2026, 'Carnaval')).toEqual(['2026-02-16', '2026-02-17'])
    expect(by(2026, 'Corpus Christi')).toEqual(['2026-06-04'])
    expect(by(2027, 'Carnaval')).toEqual(['2027-02-08', '2027-02-09'])
  })

  it('lists ten national holidays, in order', () => {
    const list = brazilHolidays(2027)
    expect(list.filter((h) => h.national)).toHaveLength(10)
    expect(list.map((h) => h.day)).toEqual([...list.map((h) => h.day)].sort())
  })
})

describe('holidayOn', () => {
  it('names the day', () => {
    expect(holidayOn('2026-12-25')).toMatchObject({ name: 'Natal', national: true })
    expect(holidayOn('2026-02-17')).toMatchObject({ name: 'Carnaval', national: false })
    expect(holidayOn('2026-12-24')).toBeNull()
  })
})
