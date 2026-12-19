// Brazilian holidays for the agenda calendar.

export interface Holiday {
  /** YYYY-MM-DD */
  day: string
  name: string
  /** False for the customary days off that are not national holidays. */
  national: boolean
}

function pad(n: number): string {
  return String(n).padStart(2, '0')
}

/** Easter Sunday (Gregorian), as [month, day]. */
function easter(year: number): [number, number] {
  const a = year % 19
  const b = Math.floor(year / 100)
  const c = year % 100
  const d = Math.floor(b / 4)
  const e = b % 4
  const f = Math.floor((b + 8) / 25)
  const g = Math.floor((b - f + 1) / 3)
  const h = (19 * a + b - d - g + 15) % 30
  const i = Math.floor(c / 4)
  const k = c % 4
  const l = (32 + 2 * e + 2 * i - h - k) % 7
  const m = Math.floor((a + 11 * h + 22 * l) / 451)
  const month = Math.floor((h + l - 7 * m + 114) / 31)
  const day = ((h + l - 7 * m + 114) % 31) + 1
  return [month, day]
}

function shift(year: number, month: number, day: number, days: number): string {
  const d = new Date(Date.UTC(year, month - 1, day + days))
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`
}

/** National holidays plus Carnival and Corpus Christi, in date order. */
export function brazilHolidays(year: number): Holiday[] {
  const [em, ed] = easter(year)
  const fixed: [string, string][] = [
    ['01-01', 'Confraternização Universal'],
    ['04-21', 'Tiradentes'],
    ['05-01', 'Dia do Trabalho'],
    ['09-07', 'Independência do Brasil'],
    ['10-12', 'Nossa Senhora Aparecida'],
    ['11-02', 'Finados'],
    ['11-15', 'Proclamação da República'],
    ['11-20', 'Consciência Negra'],
    ['12-25', 'Natal'],
  ]
  const list: Holiday[] = [
    ...fixed.map(([md, name]) => ({ day: `${year}-${md}`, name, national: true })),
    { day: shift(year, em, ed, -2), name: 'Sexta-feira Santa', national: true },
    { day: shift(year, em, ed, -48), name: 'Carnaval', national: false },
    { day: shift(year, em, ed, -47), name: 'Carnaval', national: false },
    { day: shift(year, em, ed, 60), name: 'Corpus Christi', national: false },
  ]
  return list.sort((a, b) => a.day.localeCompare(b.day))
}

/** The holiday on a day, if any. */
export function holidayOn(day: string): Holiday | null {
  const year = Number(day.slice(0, 4))
  if (!year) return null
  return brazilHolidays(year).find((h) => h.day === day) ?? null
}
