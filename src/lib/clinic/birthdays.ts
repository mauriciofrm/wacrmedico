// Pure helpers for the birthdays list and the psychologist contacts.

export interface BirthdayRow {
  id: string
  name: string | null
  birth_date: string | null
}

export interface UpcomingBirthday {
  id: string
  name: string
  /** Days from today: 0 is today. */
  inDays: number
  /** The date it falls on this time, YYYY-MM-DD. */
  date: string
  /** Age being completed; null when the year looks wrong. */
  age: number | null
}

function isLeap(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0
}

function dayNumber(year: number, month: number, day: number): number {
  return Math.round(Date.UTC(year, month - 1, day) / 86_400_000)
}

/**
 * Birthdays falling within `days` days from `today` (inclusive of
 * today), soonest first. Someone born on 29 February is celebrated on
 * 28 February in a year without it.
 */
export function upcomingBirthdays(
  rows: BirthdayRow[],
  today: string,
  days = 7,
): UpcomingBirthday[] {
  const [ty, tm, td] = today.split('-').map(Number)
  if (!ty || !tm || !td) return []
  const todayNumber = dayNumber(ty, tm, td)
  const out: UpcomingBirthday[] = []

  for (const row of rows) {
    const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(row.birth_date ?? '')
    if (!match) continue
    const [by, bm, bd] = [Number(match[1]), Number(match[2]), Number(match[3])]
    for (const year of [ty, ty + 1]) {
      const day = bm === 2 && bd === 29 && !isLeap(year) ? 28 : bd
      const inDays = dayNumber(year, bm, day) - todayNumber
      if (inDays < 0) continue
      if (inDays <= days) {
        const age = year - by
        out.push({
          id: row.id,
          name: row.name?.trim() || 'Sem nome',
          inDays,
          date: `${year}-${String(bm).padStart(2, '0')}-${String(day).padStart(2, '0')}`,
          age: age > 0 && age < 120 ? age : null,
        })
      }
      break
    }
  }
  return out.sort((a, b) => a.inDays - b.inDays || a.name.localeCompare(b.name, 'pt-BR'))
}

export function birthdayWhen(inDays: number): string {
  if (inDays === 0) return 'hoje'
  if (inDays === 1) return 'amanhã'
  return `em ${inDays} dias`
}

/**
 * WhatsApp link for a phone typed by hand. Brazilian numbers written
 * without the country code (10 or 11 digits) get 55 in front. Null
 * when there are too few digits to be a phone.
 */
export function whatsappLink(phone: string | null | undefined): string | null {
  const digits = (phone ?? '').replace(/\D/g, '').replace(/^0+/, '')
  if (digits.length < 10 || digits.length > 15) return null
  const full = digits.length <= 11 ? `55${digits}` : digits
  return `https://wa.me/${full}`
}
