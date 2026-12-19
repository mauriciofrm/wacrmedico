// ============================================================
// Agenda — pure scheduling logic (no DB, no React).
//
// Shared by the calendar page (browser) and the AI auto-reply
// (server), so both always agree on which slots exist and which
// are free. Dates travel as 'YYYY-MM-DD' and times as 'HH:MM' in
// the clinic's own timezone; only `appointments.starts_at` is UTC.
// ============================================================

export interface DayHours {
  enabled: boolean
  start: string
  end: string
  /** Optional pause (lunch). Both empty = no pause. */
  breakStart: string
  breakEnd: string
  /** Where the doctor is on this weekday; '' = any location. */
  location: string
}

export interface AgendaSettings {
  slotMinutes: number
  timezone: string
  /** Keyed by weekday, '0' = Sunday … '6' = Saturday. */
  weekly: Record<string, DayHours>
  locations: string[]
  aiBookingEnabled: boolean
  aiDaysAhead: number
  aiMinNoticeHours: number
  /** Send a WhatsApp reminder before each appointment. */
  reminderEnabled: boolean
  reminderHoursBefore: number
  /** Approved Meta template used when the 24h window is closed; '' = none. */
  reminderTemplateName: string
  reminderTemplateLanguage: string
  /** Ask how the visit went, some hours after it is marked done. */
  followupEnabled: boolean
  followupHoursAfter: number
  /** Approved Meta template for the follow-up question; '' = none. */
  followupTemplateName: string
  /** Google review page offered to patients who liked the visit. */
  reviewLink: string
  /** Up to three invitation texts written by the clinic; one is sent
   *  as written. Empty = the AI words the invitation itself. */
  reviewMessages: string[]
  /** Up to three reminder texts written by the clinic, alternated.
   *  Empty = the built-in reminder. */
  reminderMessages: string[]
  /** Up to three ways of asking how the visit went, alternated.
   *  Empty = the built-in question. */
  followupMessages: string[]
}

export interface DayOverride {
  day: string
  is_open: boolean
  start_time: string | null
  end_time: string | null
  reason: string | null
}

export interface BookedSlot {
  starts_at: string
  status: string
}

/** Reason given to slots closed by the Google Calendar link. */
export const GOOGLE_BLOCK_PREFIX = 'Google Agenda'

/** Whether a blocked slot was closed by the Google link rather than by
 *  hand. Read from the reason so the Agenda screen also works on a
 *  database that has no `source` column yet. */
export function isGoogleBlockReason(reason: string | null | undefined): boolean {
  return typeof reason === 'string' && reason.startsWith(GOOGLE_BLOCK_PREFIX)
}

export const DEFAULT_LOCATIONS = ['Contagem', 'Belo Horizonte', 'Online']

function defaultDay(enabled: boolean): DayHours {
  return {
    enabled,
    start: '08:00',
    end: '18:00',
    breakStart: '12:00',
    breakEnd: '13:00',
    location: '',
  }
}

export function defaultSettings(): AgendaSettings {
  const weekly: Record<string, DayHours> = {}
  for (let d = 0; d < 7; d++) weekly[String(d)] = defaultDay(d >= 1 && d <= 5)
  return {
    slotMinutes: 60,
    timezone: 'America/Sao_Paulo',
    weekly,
    locations: [...DEFAULT_LOCATIONS],
    aiBookingEnabled: false,
    aiDaysAhead: 14,
    aiMinNoticeHours: 12,
    reminderEnabled: false,
    reminderHoursBefore: 24,
    reminderTemplateName: '',
    reminderTemplateLanguage: 'pt_BR',
    followupEnabled: false,
    followupHoursAfter: 2,
    followupTemplateName: '',
    reviewLink: '',
    reviewMessages: [],
    reminderMessages: [],
    followupMessages: [],
  }
}

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

export function isTime(v: unknown): v is string {
  return typeof v === 'string' && TIME_RE.test(v)
}

export function isDate(v: unknown): v is string {
  return typeof v === 'string' && DATE_RE.test(v)
}

/** Normalise a DB row (or nothing) into a complete settings object. */
export function settingsFromRow(
  row: Record<string, unknown> | null | undefined,
): AgendaSettings {
  const base = defaultSettings()
  if (!row) return base
  const weeklyRaw = (row.weekly ?? {}) as Record<string, Partial<DayHours>>
  const weekly: Record<string, DayHours> = {}
  for (let d = 0; d < 7; d++) {
    const k = String(d)
    const raw = weeklyRaw[k]
    const def = base.weekly[k]
    weekly[k] = raw
      ? {
          enabled: Boolean(raw.enabled),
          start: isTime(raw.start) ? raw.start : def.start,
          end: isTime(raw.end) ? raw.end : def.end,
          breakStart: isTime(raw.breakStart) ? raw.breakStart : '',
          breakEnd: isTime(raw.breakEnd) ? raw.breakEnd : '',
          location: typeof raw.location === 'string' ? raw.location : '',
        }
      : def
  }
  const locs = Array.isArray(row.locations)
    ? row.locations.filter((l): l is string => typeof l === 'string' && !!l.trim())
    : []
  const num = (v: unknown, fallback: number) =>
    typeof v === 'number' && Number.isFinite(v) ? v : fallback
  return {
    slotMinutes: num(row.slot_minutes, base.slotMinutes),
    timezone: typeof row.timezone === 'string' && row.timezone ? row.timezone : base.timezone,
    weekly,
    locations: locs.length > 0 ? locs : base.locations,
    aiBookingEnabled: Boolean(row.ai_booking_enabled),
    aiDaysAhead: num(row.ai_days_ahead, base.aiDaysAhead),
    aiMinNoticeHours: num(row.ai_min_notice_hours, base.aiMinNoticeHours),
    reminderEnabled: Boolean(row.reminder_enabled),
    reminderHoursBefore: num(row.reminder_hours_before, base.reminderHoursBefore),
    reminderTemplateName:
      typeof row.reminder_template_name === 'string' ? row.reminder_template_name : '',
    reminderTemplateLanguage:
      typeof row.reminder_template_language === 'string' && row.reminder_template_language
        ? row.reminder_template_language
        : base.reminderTemplateLanguage,
    followupEnabled: Boolean(row.followup_enabled),
    followupHoursAfter: num(row.followup_hours_after, base.followupHoursAfter),
    followupTemplateName:
      typeof row.followup_template_name === 'string' ? row.followup_template_name : '',
    reviewLink: typeof row.review_link === 'string' ? row.review_link : '',
    reviewMessages: cleanReviewMessages(row.review_messages),
    reminderMessages: cleanReviewMessages(row.reminder_messages),
    followupMessages: cleanReviewMessages(row.followup_messages),
  }
}

export function settingsToRow(s: AgendaSettings) {
  return {
    slot_minutes: s.slotMinutes,
    timezone: s.timezone,
    weekly: s.weekly,
    locations: s.locations,
    ai_booking_enabled: s.aiBookingEnabled,
    ai_days_ahead: s.aiDaysAhead,
    ai_min_notice_hours: s.aiMinNoticeHours,
    reminder_enabled: s.reminderEnabled,
    reminder_hours_before: s.reminderHoursBefore,
    reminder_template_name: s.reminderTemplateName.trim() || null,
    reminder_template_language: s.reminderTemplateLanguage.trim() || 'pt_BR',
    ...followupToRow(s),
    ...reviewMessagesToRow(s),
  }
}

export const REVIEW_MESSAGES_MAX = 3
export const REVIEW_MESSAGE_MAX_CHARS = 1000

/** Keep the texts the clinic wrote: no empty ones, at most three,
 *  line breaks untouched apart from Windows line endings. */
export function cleanReviewMessages(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value
    .filter((item): item is string => typeof item === 'string')
    .map((item) => item.replace(/\r\n?/g, '\n').trim().slice(0, REVIEW_MESSAGE_MAX_CHARS))
    .filter(Boolean)
    .slice(0, REVIEW_MESSAGES_MAX)
}

/** The columns added by migration 067, kept apart for the same reason
 *  as `followupToRow`. */
export function reviewMessagesToRow(s: AgendaSettings) {
  return {
    review_messages: cleanReviewMessages(s.reviewMessages),
    reminder_messages: cleanReviewMessages(s.reminderMessages),
    followup_messages: cleanReviewMessages(s.followupMessages),
  }
}

/** One of the clinic's invitation texts, or '' when there are none. */
export function pickReviewMessage(
  messages: string[],
  random: () => number = Math.random,
): string {
  const list = cleanReviewMessages(messages)
  if (list.length === 0) return ''
  return list[Math.min(list.length - 1, Math.floor(random() * list.length))]
}

/**
 * The invitation exactly as the clinic wrote it, with the review link
 * in place of `{link}` — or on a line of its own at the end when the
 * text has no `{link}` and does not already carry the link. `{nome}`
 * becomes the patient's first name.
 */
export function renderReviewMessage(
  template: string,
  reviewLink: string,
  patientName: string = '',
): string {
  const link = reviewLink.trim()
  const first = patientName.trim().split(/\s+/)[0] || ''
  // `{nome}` is the patient's first name. With no name on file, drop
  // it together with the comma or space that led up to it.
  const text = template
    .replace(/\r\n?/g, '\n')
    .replace(first ? /\{nome\}/gi : /,?[ \t]*\{nome\}/gi, first)
    .trim()
  if (/\{link\}/i.test(text)) {
    return text.replace(/\{link\}/gi, link).replace(/[ \t]+$/gm, '').trim()
  }
  if (!link || text.includes(link)) return text
  return `${text}\n${link}`
}

/** The columns added by migration 064, kept apart so a database that
 *  has not run it yet can still save the rest of the settings. */
export function followupToRow(s: AgendaSettings) {
  return {
    followup_enabled: s.followupEnabled,
    followup_hours_after: s.followupHoursAfter,
    followup_template_name: s.followupTemplateName.trim() || null,
    review_link: s.reviewLink.trim() || null,
  }
}

// ---- date helpers -----------------------------------------

export function toMinutes(time: string): number {
  const [h, m] = time.split(':').map(Number)
  return h * 60 + m
}

export function fromMinutes(total: number): string {
  const h = Math.floor(total / 60)
  const m = total % 60
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`
}

/** Weekday (0 = Sunday) of a calendar date, independent of any timezone. */
export function weekdayOf(day: string): number {
  return new Date(`${day}T12:00:00Z`).getUTCDay()
}

export function addDays(day: string, n: number): string {
  const d = new Date(`${day}T12:00:00Z`)
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}

/** Offset (ms) of `tz` from UTC at the given instant. */
function tzOffsetMs(instant: Date, tz: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(instant)
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value)
  const asUtc = Date.UTC(
    get('year'),
    get('month') - 1,
    get('day'),
    get('hour'),
    get('minute'),
    get('second'),
  )
  return asUtc - Math.floor(instant.getTime() / 1000) * 1000
}

/** The UTC instant of a wall-clock date + time in `tz`. */
export function zonedToUtc(day: string, time: string, tz: string): Date {
  const [y, mo, d] = day.split('-').map(Number)
  const [h, mi] = time.split(':').map(Number)
  const guess = Date.UTC(y, mo - 1, d, h, mi)
  // Two passes so a DST boundary between guess and result still lands right.
  const first = guess - tzOffsetMs(new Date(guess), tz)
  return new Date(guess - tzOffsetMs(new Date(first), tz))
}

/** Wall-clock date + time in `tz` of a UTC instant. */
export function utcToZoned(
  instant: Date | string,
  tz: string,
): { day: string; time: string } {
  const date = typeof instant === 'string' ? new Date(instant) : instant
  const shifted = new Date(date.getTime() + tzOffsetMs(date, tz))
  const iso = shifted.toISOString()
  return { day: iso.slice(0, 10), time: iso.slice(11, 16) }
}

// ---- availability -----------------------------------------

export interface ResolvedDay {
  open: boolean
  /** Why it is closed/open, when an override says so. */
  reason: string | null
  /** 'override' when a per-date exception decided it. */
  origin: 'weekly' | 'override'
  hours: DayHours | null
}

/** What the schedule says about one calendar date. */
export function resolveDay(
  day: string,
  settings: AgendaSettings,
  overrides: DayOverride[],
): ResolvedDay {
  const weekly = settings.weekly[String(weekdayOf(day))]
  const ov = overrides.find((o) => o.day === day)
  if (ov) {
    if (!ov.is_open) {
      return { open: false, reason: ov.reason, origin: 'override', hours: null }
    }
    return {
      open: true,
      reason: ov.reason,
      origin: 'override',
      hours: {
        enabled: true,
        start: isTime(ov.start_time) ? ov.start_time : weekly.start,
        end: isTime(ov.end_time) ? ov.end_time : weekly.end,
        breakStart: '',
        breakEnd: '',
        location: weekly.location,
      },
    }
  }
  if (!weekly.enabled) {
    return { open: false, reason: null, origin: 'weekly', hours: null }
  }
  return { open: true, reason: null, origin: 'weekly', hours: weekly }
}

/** Every slot start ('HH:MM') the schedule offers on a date. */
export function slotTimesForDay(
  day: string,
  settings: AgendaSettings,
  overrides: DayOverride[],
): string[] {
  const { open, hours } = resolveDay(day, settings, overrides)
  if (!open || !hours) return []
  const step = Math.max(10, settings.slotMinutes)
  const start = toMinutes(hours.start)
  const end = toMinutes(hours.end)
  const hasBreak = isTime(hours.breakStart) && isTime(hours.breakEnd)
  const bStart = hasBreak ? toMinutes(hours.breakStart) : 0
  const bEnd = hasBreak ? toMinutes(hours.breakEnd) : 0
  const out: string[] = []
  for (let t = start; t + step <= end; t += step) {
    // Skip slots that overlap the pause.
    if (hasBreak && bEnd > bStart && t < bEnd && t + step > bStart) continue
    out.push(fromMinutes(t))
  }
  return out
}

export interface FreeDay {
  day: string
  times: string[]
  location: string
}

/**
 * Free slots from `now` for the next `days` calendar days (today
 * included), honouring the minimum notice and skipping anything with a
 * live (non-cancelled) appointment at that start time.
 */
export function freeSlots(args: {
  settings: AgendaSettings
  overrides: DayOverride[]
  booked: BookedSlot[]
  now: Date
  days: number
  minNoticeHours: number
}): FreeDay[] {
  const { settings, overrides, booked, now, days, minNoticeHours } = args
  const tz = settings.timezone
  const taken = new Set(
    booked
      .filter((b) => b.status !== 'cancelled')
      .map((b) => new Date(b.starts_at).getTime()),
  )
  const earliest = now.getTime() + minNoticeHours * 3_600_000
  const today = utcToZoned(now, tz).day
  const out: FreeDay[] = []
  for (let i = 0; i < days; i++) {
    const day = addDays(today, i)
    const resolved = resolveDay(day, settings, overrides)
    const times = slotTimesForDay(day, settings, overrides).filter((time) => {
      const at = zonedToUtc(day, time, tz).getTime()
      return at >= earliest && !taken.has(at)
    })
    if (times.length > 0) {
      out.push({ day, times, location: resolved.hours?.location ?? '' })
    }
  }
  return out
}

// ---- Brazilian national holidays ---------------------------

/** Easter Sunday (Gregorian) — anonymous "Meeus/Jones/Butcher" algorithm. */
function easter(year: number): string {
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
  const dayOfMonth = ((h + l - 7 * m + 114) % 31) + 1
  return `${year}-${String(month).padStart(2, '0')}-${String(dayOfMonth).padStart(2, '0')}`
}

/**
 * National holidays plus the customary optional days (Carnaval and
 * Corpus Christi). State and municipal holidays are not included —
 * block those by hand on the calendar.
 */
export function brazilHolidays(year: number): { day: string; name: string }[] {
  const e = easter(year)
  const list = [
    { day: `${year}-01-01`, name: 'Confraternização Universal' },
    { day: addDays(e, -48), name: 'Carnaval (segunda-feira)' },
    { day: addDays(e, -47), name: 'Carnaval (terça-feira)' },
    { day: addDays(e, -2), name: 'Sexta-feira Santa' },
    { day: `${year}-04-21`, name: 'Tiradentes' },
    { day: `${year}-05-01`, name: 'Dia do Trabalho' },
    { day: addDays(e, 60), name: 'Corpus Christi' },
    { day: `${year}-09-07`, name: 'Independência do Brasil' },
    { day: `${year}-10-12`, name: 'Nossa Senhora Aparecida' },
    { day: `${year}-11-02`, name: 'Finados' },
    { day: `${year}-11-15`, name: 'Proclamação da República' },
    { day: `${year}-11-20`, name: 'Dia da Consciência Negra' },
    { day: `${year}-12-25`, name: 'Natal' },
  ]
  return list.sort((a, b) => a.day.localeCompare(b.day))
}
