import type { SupabaseClient } from '@supabase/supabase-js'
import {
  addDays,
  freeSlots,
  isDate,
  isTime,
  settingsFromRow,
  utcToZoned,
  weekdayOf,
  zonedToUtc,
  type AgendaSettings,
  type DayOverride,
  type FreeDay,
} from './slots'

// ============================================================
// Agenda ↔ AI auto-reply bridge.
//
// The bot has no tool-calling: like the handoff sentinel, it books by
// emitting a marker the server parses. The model only ever *proposes*
// a booking — the server re-checks the slot against the live agenda
// and the unique index on appointments decides races, so a
// hallucinated or stale slot can never land in the calendar.
// ============================================================

/** `[[AGENDAR|2026-12-10|14:00|Online|Nome Completo]]` */
const BOOKING_RE = /\[\[\s*AGENDAR\s*\|([^\]]*)\]\]/i
const BOOKING_RE_ALL = /\[\[\s*AGENDAR\s*\|[^\]]*\]\]/gi
/** `[[CONFIRMAR]]` — the patient confirmed their upcoming appointment. */
const CONFIRM_RE_ALL = /\[\[\s*CONFIRMAR\s*\]\]/gi
/** `[[AVALIOU|positiva]]` / `[[AVALIOU|negativa]]` — answer to the post-visit question. */
const FEEDBACK_RE = /\[\[\s*AVALIOU\s*\|\s*(positiva|negativa)\s*\]\]/i
const FEEDBACK_RE_ALL = /\[\[\s*AVALIOU\s*(\|[^\]]*)?\]\]/gi
/** How long after the question an answer still counts as feedback. */
const FEEDBACK_WAIT_MS = 72 * 3_600_000

const WEEKDAYS = [
  'domingo',
  'segunda-feira',
  'terça-feira',
  'quarta-feira',
  'quinta-feira',
  'sexta-feira',
  'sábado',
]

export interface AgendaForAi {
  settings: AgendaSettings
  free: FreeDay[]
  /** The patient's own upcoming appointments, already formatted. */
  upcoming: string[]
  /** Next appointment of this patient still waiting for a confirmation. */
  pendingConfirmation: { id: string; label: string } | null
  /** Past appointment whose "how did it go?" question awaits an answer. */
  pendingFeedback: { id: string; label: string; patientName?: string } | null
  now: Date
}

export interface BookingRequest {
  day: string
  time: string
  location: string
  patientName: string
}

function brDate(day: string): string {
  const [y, m, d] = day.split('-')
  return `${d}/${m}/${y}`
}

/**
 * Load everything the bot needs to offer and book slots. Returns null
 * when the account hasn't turned AI booking on (or has no agenda yet),
 * in which case the prompt is left untouched.
 */
export async function loadAgendaForAi(
  db: SupabaseClient,
  accountId: string,
  contactId: string,
  now: Date = new Date(),
): Promise<AgendaForAi | null> {
  const { data: row } = await db
    .from('agenda_settings')
    .select('*')
    .eq('account_id', accountId)
    .maybeSingle()
  if (!row || (!row.ai_booking_enabled && !row.reminder_enabled && !row.followup_enabled)) {
    return null
  }
  const settings = settingsFromRow(row)

  const today = utcToZoned(now, settings.timezone).day
  const lastDay = addDays(today, settings.aiDaysAhead)
  const rangeEnd = zonedToUtc(addDays(lastDay, 1), '00:00', settings.timezone)

  const [
    { data: overrides },
    { data: booked },
    { data: mine },
    { data: blocked },
    { data: asked },
  ] = await Promise.all([
    db
      .from('agenda_day_overrides')
      .select('day, is_open, start_time, end_time, reason')
      .eq('account_id', accountId)
      .gte('day', today)
      .lte('day', lastDay),
    db
      .from('appointments')
      .select('starts_at, status')
      .eq('account_id', accountId)
      .neq('status', 'cancelled')
      .gte('starts_at', now.toISOString())
      .lt('starts_at', rangeEnd.toISOString()),
    db
      .from('appointments')
      .select('id, starts_at, location, status')
      .eq('account_id', accountId)
      .eq('contact_id', contactId)
      .in('status', ['scheduled', 'confirmed'])
      .gte('starts_at', now.toISOString())
      .order('starts_at', { ascending: true })
      .limit(5),
    // Single slots the team closed by hand. A missing table (migration
    // 062 not applied yet) comes back as an error with null data, which
    // simply means "nothing blocked".
    db
      .from('agenda_blocked_slots')
      .select('starts_at')
      .eq('account_id', accountId)
      .gte('starts_at', now.toISOString())
      .lt('starts_at', rangeEnd.toISOString()),
    // The post-visit question still waiting for this patient's answer.
    // Columns from migration 064; without it this is an error with
    // null data, i.e. "nothing asked".
    db
      .from('appointments')
      .select('id, starts_at, location, patient_name')
      .eq('account_id', accountId)
      .eq('contact_id', contactId)
      .eq('followup_status', 'sent')
      .gt('followup_sent_at', new Date(now.getTime() - FEEDBACK_WAIT_MS).toISOString())
      .order('followup_sent_at', { ascending: false })
      .limit(1),
  ])

  const free = freeSlots({
    settings,
    overrides: (overrides ?? []) as DayOverride[],
    booked: [
      ...(booked ?? []),
      ...(blocked ?? []).map((b) => ({ starts_at: b.starts_at as string, status: 'blocked' })),
    ],
    now,
    days: settings.aiDaysAhead + 1,
    minNoticeHours: settings.aiMinNoticeHours,
  })

  const label = (a: { starts_at: unknown; location: unknown }) => {
    const z = utcToZoned(a.starts_at as string, settings.timezone)
    const where = a.location ? ` (${a.location})` : ''
    return `${WEEKDAYS[weekdayOf(z.day)]}, ${brDate(z.day)} às ${z.time}${where}`
  }
  const upcoming = (mine ?? []).map((a) =>
    a.status === 'confirmed' ? `${label(a)} — presença já confirmada` : label(a),
  )
  const waiting = (mine ?? []).find((a) => a.status === 'scheduled')

  return {
    settings,
    free,
    upcoming,
    pendingConfirmation: waiting ? { id: waiting.id as string, label: label(waiting) } : null,
    pendingFeedback:
      asked && asked.length > 0
        ? {
            id: asked[0].id as string,
            label: label(asked[0]),
            patientName:
              typeof asked[0].patient_name === 'string' ? asked[0].patient_name : '',
          }
        : null,
    now,
  }
}

/** The system-prompt section that teaches the bot the agenda. */
export function buildAgendaPrompt(agenda: AgendaForAi): string {
  const { settings, free, upcoming, pendingConfirmation, pendingFeedback, now } = agenda
  const z = utcToZoned(now, settings.timezone)
  const lines: string[] = [
    settings.aiBookingEnabled
      ? 'APPOINTMENT SCHEDULING — you can book appointments yourself, following these rules strictly. They override any earlier instruction that says only the team confirms dates and times.'
      : 'APPOINTMENTS — you can see this patient\'s appointments but you cannot book, cancel or reschedule: for those, reply with exactly [[HANDOFF]].',
    `Current date and time at the clinic: ${WEEKDAYS[weekdayOf(z.day)]}, ${brDate(z.day)}, ${z.time}. Each appointment lasts ${settings.slotMinutes} minutes.`,
    `Service options: ${settings.locations.join(', ')}.`,
    'VOICE — the patient must feel they are talking to the clinic\'s own staff. Write as the clinic, in the first person plural ("nós", "a gente", "ficamos felizes"). Never mention "a equipe", "a atendente", "o consultório vai" or any third party who would help them, and never say you will pass the conversation to someone. Do not volunteer that you are an assistant, a bot or an AI; if the patient sincerely and directly asks whether they are talking to a person or a robot, do not deny it: say this is the clinic\'s service on WhatsApp, that part of the messages is automatic and that the staff follows the conversation.',
  ]

  if (upcoming.length > 0) {
    lines.push(
      `This patient already has: ${upcoming.join('; ')}. Do not book a duplicate; to cancel or reschedule, reply with exactly [[HANDOFF]] so the team can help.`,
    )
  }

  if (pendingConfirmation) {
    lines.push(
      `The appointment on ${pendingConfirmation.label} is waiting for the patient to confirm attendance (a reminder may have just been sent). If the patient confirms they will attend — "sim", "confirmo", "estarei lá" and similar — thank them in one short sentence and add, on its own last line, exactly: [[CONFIRMAR]]. This is not booking: it applies even if other instructions say only the team confirms appointments. If they say they cannot attend or ask for another date, reply with exactly [[HANDOFF]].`,
    )
  }

  if (pendingFeedback) {
    const review = settings.reviewLink.trim()
    const ownInvite = settings.reviewMessages.length > 0
    lines.push(
      `POST-VISIT FEEDBACK — a message was sent asking how the patient's appointment on ${pendingFeedback.label} went, and the answer is expected now. When the patient answers that question:`,
      `- Satisfied (liked it, it went well, praise): thank them warmly in one or two short sentences${
        ownInvite
          ? ' — do NOT ask for a review, do not mention Google and do not include any link, because the clinic\'s own review invitation is sent as a separate message right after yours'
          : review
            ? `, invite them to leave a review on Google using exactly this link: ${review}`
            : ''
      }${
        settings.aiBookingEnabled
          ? ', then ask whether they would like to leave the return visit already booked (offer slots only if they say yes)'
          : ', then say, speaking as the clinic itself ("nós"), that the return visit can be booked whenever they wish, just by writing here'
      }. Add, on its own last line, exactly: [[AVALIOU|positiva]]`,
      '- Dissatisfied, lukewarm, or reporting any problem: thank them for the honesty in one sentence, say the comment will be passed on to the doctor, do NOT mention reviews or Google, and end with these two lines exactly: [[AVALIOU|negativa]] and [[HANDOFF]]',
      '- Never comment on symptoms, medication, diagnosis or anything clinical. If the answer is about how they feel clinically, or shows distress, reply with exactly [[HANDOFF]].',
      '- Emit [[AVALIOU|...]] only once, for the answer to that question. If the patient writes about something else, just help with that.',
    )
  }

  if (!settings.aiBookingEnabled) return lines.join('\n')

  if (free.length === 0) {
    lines.push(
      'There are NO free slots in the booking window right now. Say so kindly and reply with exactly [[HANDOFF]] so the team can find a time.',
    )
    return lines.join('\n')
  }

  lines.push(
    'Free slots (the ONLY times you may offer — never invent, round or shift a time):',
    ...free.map((d) => {
      const where = d.location ? ` — atendimento: ${d.location}` : ''
      return `- ${d.day} (${WEEKDAYS[weekdayOf(d.day)]}, ${brDate(d.day)})${where}: ${d.times.join(', ')}`
    }),
    'How to book:',
    '1. Ask which service option the patient wants and their full name, if you do not have them yet.',
    '2. Offer at most 3 or 4 slots at a time, closest first, respecting the day/period the patient asked for. When a day lists a specific "atendimento", in-person care that day happens only there.',
    '3. Only when the patient has clearly chosen ONE specific date and time from the list, write your confirmation message and add, on its own last line, exactly: [[AGENDAR|YYYY-MM-DD|HH:MM|service option|patient full name]]',
    '   Example: [[AGENDAR|2026-12-10|14:00|Online|Maria da Silva Souza]]',
    '4. Emit that line once per conversation turn, only for a slot in the list above. The system removes it before the patient sees the message and records the appointment; if the slot was just taken, the system tells the patient and you offer another.',
    '5. Never emit that line while you are still offering options or waiting for the patient to choose.',
    '6. Do NOT hand the conversation off just because the patient asked for an appointment or named a day or time: you have the list. If the time they asked for is not in it, say it is unavailable and offer the closest free ones. Never say the team will check availability.',
    '7. If the patient asks whether the appointment was booked, answer from "This patient already has" above; if nothing is listed there, nothing is booked yet — say so and offer slots.',
  )
  return lines.join('\n')
}

/**
 * Pull the booking marker out of a model reply. `text` always comes
 * back without any marker (well-formed or not) so a malformed one can
 * never leak to the patient.
 */
export function parseBooking(raw: string): {
  text: string
  booking: BookingRequest | null
  /** The model signalled that the patient confirmed attendance. */
  confirm: boolean
  /** The model classified the patient's answer to the post-visit question. */
  feedback: 'positive' | 'negative' | null
} {
  const match = raw.match(BOOKING_RE)
  const confirm = CONFIRM_RE_ALL.test(raw)
  CONFIRM_RE_ALL.lastIndex = 0
  const fb = raw.match(FEEDBACK_RE)
  const feedback = fb ? (fb[1].toLowerCase() === 'positiva' ? 'positive' : 'negative') : null
  const text = raw
    .replace(BOOKING_RE_ALL, '')
    .replace(CONFIRM_RE_ALL, '')
    .replace(FEEDBACK_RE_ALL, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  if (!match) return { text, booking: null, confirm, feedback }
  const [day, time, location, ...nameParts] = match[1].split('|').map((p) => p.trim())
  const patientName = nameParts.join(' ').trim()
  if (!isDate(day) || !isTime(time)) return { text, booking: null, confirm, feedback }
  return {
    text,
    booking: { day, time, location: location ?? '', patientName },
    confirm,
    feedback,
  }
}

export type BookingOutcome =
  | { ok: true; day: string; time: string; location: string }
  | { ok: false; reason: 'unavailable' | 'error' }

/**
 * Record the appointment the bot proposed — if, and only if, that slot
 * is in the free list we showed the model. The unique index on
 * (account_id, starts_at) settles concurrent bookings.
 */
export async function bookFromAi(
  db: SupabaseClient,
  args: {
    agenda: AgendaForAi
    request: BookingRequest
    accountId: string
    userId: string
    contactId: string
    conversationId: string
  },
): Promise<BookingOutcome> {
  const { agenda, request, accountId, userId, contactId, conversationId } = args
  const { settings } = agenda

  const dayEntry = agenda.free.find((d) => d.day === request.day)
  if (!dayEntry || !dayEntry.times.includes(request.time)) {
    return { ok: false, reason: 'unavailable' }
  }

  // Trust the model's location only when it names a configured option.
  const wanted = request.location.toLowerCase()
  const location =
    settings.locations.find((l) => l.toLowerCase() === wanted) ??
    dayEntry.location ??
    ''

  const { data: contact } = await db
    .from('contacts')
    .select('name, phone')
    .eq('id', contactId)
    .eq('account_id', accountId)
    .maybeSingle()

  const startsAt = zonedToUtc(request.day, request.time, settings.timezone)
  const endsAt = new Date(startsAt.getTime() + settings.slotMinutes * 60_000)

  const { error } = await db.from('appointments').insert({
    account_id: accountId,
    user_id: userId,
    contact_id: contactId,
    conversation_id: conversationId,
    patient_name:
      request.patientName || String(contact?.name ?? '') || String(contact?.phone ?? '') || 'Paciente',
    patient_phone: contact?.phone ?? null,
    starts_at: startsAt.toISOString(),
    ends_at: endsAt.toISOString(),
    location: location || null,
    status: 'scheduled',
    source: 'ai',
  })
  // Best-effort: the modality column arrived in migration 063, and a
  // booking must not fail on a database that has not run it yet.
  if (!error) {
    await db
      .from('appointments')
      .update({ visit_type: location.toLowerCase() === 'online' ? 'Online' : 'Presencial' })
      .eq('account_id', accountId)
      .eq('starts_at', startsAt.toISOString())
      .eq('source', 'ai')
      .neq('status', 'cancelled')
  }
  if (error) {
    // 23505 = unique violation → someone else took the slot first.
    if (error.code === '23505') return { ok: false, reason: 'unavailable' }
    console.error('[agenda] AI booking insert failed:', error)
    return { ok: false, reason: 'error' }
  }
  // Show it on the doctor's Google Calendar without waiting for the timer.
  void import('./google')
    .then((m) => m.syncGoogleCalendar(accountId))
    .catch(() => {})
  return { ok: true, day: request.day, time: request.time, location }
}

/** Patient-facing fallbacks, used when the model's own text can't stand. */
export function bookingConfirmationText(o: {
  day: string
  time: string
  location: string
}): string {
  const where = o.location ? ` (${o.location})` : ''
  return `Consulta agendada para ${WEEKDAYS[weekdayOf(o.day)]}, ${brDate(o.day)}, às ${o.time}${where}. Se precisar remarcar, é só avisar por aqui.`
}

export const ATTENDANCE_CONFIRMED_TEXT = 'Presença confirmada. Até lá!'

/** Mark the patient's waiting appointment as confirmed. */
export async function confirmFromAi(
  db: SupabaseClient,
  accountId: string,
  appointmentId: string,
): Promise<void> {
  const { error } = await db
    .from('appointments')
    .update({ status: 'confirmed' })
    .eq('id', appointmentId)
    .eq('account_id', accountId)
    .eq('status', 'scheduled')
  if (error) console.error('[agenda] AI confirmation failed:', error)
}

/** Store what the patient answered to the post-visit question. */
export async function recordFeedbackFromAi(
  db: SupabaseClient,
  accountId: string,
  appointmentId: string,
  feedback: 'positive' | 'negative',
): Promise<void> {
  const { error } = await db
    .from('appointments')
    .update({ followup_status: feedback })
    .eq('id', appointmentId)
    .eq('account_id', accountId)
    .eq('followup_status', 'sent')
  if (error) console.error('[agenda] AI feedback record failed:', error)
}

/** Guarantee the review link reaches a satisfied patient even when the
 *  model left it out or mangled it. */
export function withReviewLink(text: string, reviewLink: string): string {
  const link = reviewLink.trim()
  if (!link || text.includes(link)) return text
  const invite = `Se puder, deixe a sua avaliação no Google: ${link}`
  return text ? `${text}\n\n${invite}` : invite
}

export const FEEDBACK_THANKS_TEXT = 'Obrigada por contar como foi. Ficamos felizes em saber!'

export const BOOKING_UNAVAILABLE_TEXT =
  'Esse horário acabou de ficar indisponível. Posso te passar outras opções de dia e horário?'

/** Was the attendance reminder already sent for this appointment? Any
 *  failure reads as "no". */
export async function reminderWasSent(
  db: SupabaseClient,
  accountId: string,
  appointmentId: string,
): Promise<boolean> {
  try {
    const { data, error } = await db
      .from('appointments')
      .select('id')
      .eq('id', appointmentId)
      .eq('account_id', accountId)
      .not('reminder_sent_at', 'is', null)
      .maybeSingle()
    return !error && Boolean(data)
  } catch {
    return false
  }
}

/**
 * The agenda reduced to "an automatic message is waiting for this
 * patient's answer": a reminder that was sent, or the post-visit
 * question. Null when nothing is waiting. Used when the general chat
 * assistant is off, so the bot reads that one answer and nothing else.
 */
export async function loadAgendaAwaitingAnswer(
  db: SupabaseClient,
  accountId: string,
  contactId: string,
): Promise<AgendaForAi | null> {
  try {
    const agenda = await loadAgendaForAi(db, accountId, contactId)
    if (!agenda) return null
    let pendingConfirmation = agenda.settings.reminderEnabled ? agenda.pendingConfirmation : null
    if (pendingConfirmation && !(await reminderWasSent(db, accountId, pendingConfirmation.id))) {
      pendingConfirmation = null
    }
    const pendingFeedback = agenda.settings.followupEnabled ? agenda.pendingFeedback : null
    if (!pendingConfirmation && !pendingFeedback) return null
    return {
      ...agenda,
      settings: { ...agenda.settings, aiBookingEnabled: false },
      free: [],
      pendingConfirmation,
      pendingFeedback,
    }
  } catch (err) {
    console.warn('[agenda] awaiting-answer lookup failed:', err)
    return null
  }
}

/** Appended to the agenda prompt when only that answer may be read. */
export const ANSWER_ONLY_PROMPT =
  'RESTRICTED MODE — the clinic\'s general chat assistant is switched off for this conversation right now; a person answers it. Your ONLY job is to recognise the patient\'s answer to the automatic message described above (the attendance confirmation and/or the post-visit question) and respond to it exactly as instructed there. Do not answer questions, do not give information, do not offer times. If the latest message is anything other than that answer, reply with exactly [[HANDOFF]] and nothing else.'

const YES_WORDS =
  /\b(sim|confirmo|confirmado|confirmada|confirmar|confirmadissimo|estarei|irei|vou|vou sim|claro|com certeza|ok|okay|certo|tudo certo|combinado|fechado|beleza|blz|positivo|presente|pode sim|pode confirmar|ta confirmado|esta confirmado|presenca confirmada)\b/
const NOT_A_PLAIN_YES =
  /\b(nao|nunca|infelizmente|remarcar|remarca|desmarcar|desmarca|cancelar|cancela|adiar|mudar|trocar|outro dia|outra data|outro horario|talvez|acho|mas|porem|so que|duvida|quanto|como|onde|qual|quando)\b/

/**
 * Is this message a plain "yes, I will be there"? Deliberately strict:
 * short, with a yes word, no question and nothing that hints at a
 * change of plans. Anything less clear is left to the AI or the team.
 */
export function isClearYes(text: string): boolean {
  if (/[?]/.test(text)) return false
  const thumbsUp = /\u{1F44D}/u.test(text)
  const plain = text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (!plain) return thumbsUp
  if (plain.split(' ').length > 8) return false
  if (NOT_A_PLAIN_YES.test(plain)) return false
  return YES_WORDS.test(plain) || thumbsUp
}
