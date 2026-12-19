// Optional schedule for the AI auto-reply: the days and hours in which
// the bot answers on its own. Pure helpers, shared by the settings
// screen and the auto-reply gate.

export interface ScheduleRule {
  /** Weekdays the window STARTS on: 0 = Sunday … 6 = Saturday. */
  days: number[]
  /** "HH:MM". Equal start and end mean the whole day. A start later
   *  than the end runs past midnight into the next day. */
  start: string
  end: string
}

export interface AutoReplySchedule {
  enabled: boolean
  timezone: string
  rules: ScheduleRule[]
}

export const SCHEDULE_MAX_RULES = 10
export const SCHEDULE_DEFAULT_TIMEZONE = 'America/Sao_Paulo'
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/

export function defaultSchedule(): AutoReplySchedule {
  return { enabled: false, timezone: SCHEDULE_DEFAULT_TIMEZONE, rules: [] }
}

function validTimezone(tz: unknown): tz is string {
  if (typeof tz !== 'string' || !tz) return false
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz })
    return true
  } catch {
    return false
  }
}

/** Whatever was stored or posted, reduced to a schedule that is safe
 *  to evaluate. Rules with no day or a malformed time are dropped. */
export function cleanSchedule(value: unknown): AutoReplySchedule {
  const base = defaultSchedule()
  if (!value || typeof value !== 'object' || Array.isArray(value)) return base
  const raw = value as Record<string, unknown>
  const rules: ScheduleRule[] = []
  for (const item of Array.isArray(raw.rules) ? raw.rules : []) {
    if (!item || typeof item !== 'object') continue
    const r = item as Record<string, unknown>
    const days = Array.from(
      new Set(
        (Array.isArray(r.days) ? r.days : []).filter(
          (d): d is number => Number.isInteger(d) && (d as number) >= 0 && (d as number) <= 6,
        ),
      ),
    ).sort((a, b) => a - b)
    if (days.length === 0) continue
    if (typeof r.start !== 'string' || typeof r.end !== 'string') continue
    if (!TIME.test(r.start) || !TIME.test(r.end)) continue
    rules.push({ days, start: r.start, end: r.end })
    if (rules.length >= SCHEDULE_MAX_RULES) break
  }
  return {
    enabled: raw.enabled === true,
    timezone: validTimezone(raw.timezone) ? raw.timezone : base.timezone,
    rules,
  }
}

function minutes(time: string): number {
  const [h, m] = time.split(':').map(Number)
  return h * 60 + m
}

/** Weekday (0 = Sunday) and minutes since midnight at `now` in `tz`. */
export function localMoment(now: Date, timezone: string): { weekday: number; minute: number } {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now)
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? ''
  const weekday = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(get('weekday'))
  return { weekday: Math.max(0, weekday), minute: Number(get('hour')) * 60 + Number(get('minute')) }
}

export function ruleCovers(rule: ScheduleRule, weekday: number, minute: number): boolean {
  const start = minutes(rule.start)
  const end = minutes(rule.end)
  const today = rule.days.includes(weekday)
  if (start === end) return today
  if (start < end) return today && minute >= start && minute < end
  // Past midnight: tonight's part, or the tail of last night's.
  const yesterday = rule.days.includes((weekday + 6) % 7)
  return (today && minute >= start) || (yesterday && minute < end)
}

/**
 * May the bot answer now? No schedule (or one switched off) means yes,
 * always. A schedule switched on with no windows means never — that is
 * what the screen shows, so it is what happens.
 */
export function isWithinSchedule(
  schedule: AutoReplySchedule | null | undefined,
  now: Date = new Date(),
): boolean {
  if (!schedule || !schedule.enabled) return true
  const { weekday, minute } = localMoment(now, schedule.timezone)
  return schedule.rules.some((rule) => ruleCovers(rule, weekday, minute))
}

const DAY_SHORT = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb']

/** "todos os dias, 19:00 às 06:00" · "dom, o dia inteiro" */
export function describeRule(rule: ScheduleRule): string {
  const days =
    rule.days.length === 7 ? 'todos os dias' : rule.days.map((d) => DAY_SHORT[d]).join(', ')
  if (rule.start === rule.end) return `${days}, o dia inteiro`
  const next = minutes(rule.start) > minutes(rule.end) ? ' do dia seguinte' : ''
  return `${days}, ${rule.start} às ${rule.end}${next}`
}
