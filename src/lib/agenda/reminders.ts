import { supabaseAdmin } from '@/lib/ai/admin-client'
import { engineSendText } from '@/lib/flows/meta-send'
import { engineSendTemplate } from '@/lib/automations/meta-send'
import { addDays, pickReviewMessage, settingsFromRow, utcToZoned, weekdayOf } from './slots'

// ============================================================
// Appointment reminders.
//
// Runs on a timer inside the server (see src/instrumentation.ts) —
// this deployment has no external scheduler. Each pass picks the
// appointments entering the reminder window and messages the patient
// on WhatsApp, asking them to confirm. The AI auto-reply then reads
// the answer and marks the appointment confirmed.
//
// WhatsApp only allows free text within 24h of the patient's last
// message. Outside that window we need an approved template; without
// one the reminder is flagged 'manual' and shows up as a pending item
// for the team instead of being silently dropped.
// ============================================================

const WEEKDAYS = [
  'domingo',
  'segunda-feira',
  'terça-feira',
  'quarta-feira',
  'quinta-feira',
  'sexta-feira',
  'sábado',
]

/** Reminders only go out in daytime, clinic-local. */
const QUIET_BEFORE_HOUR = 8
const QUIET_FROM_HOUR = 20
/** Leave a margin under Meta's 24h session window. */
const SESSION_WINDOW_MS = 23.5 * 3_600_000
/** A patient who just booked does not need a reminder minutes later. */
const FRESH_BOOKING_MS = 3 * 3_600_000

export type ReminderStatus = 'sent' | 'manual' | 'failed'

function brDate(day: string): string {
  const [, m, d] = day.split('-')
  return `${d}/${m}`
}

/** "amanhã, 08/12" · "hoje" · "quarta-feira, 10/12" */
export function whenLabel(day: string, today: string): string {
  if (day === today) return 'hoje'
  if (day === addDays(today, 1)) return `amanhã, ${brDate(day)}`
  return `${WEEKDAYS[weekdayOf(day)]}, ${brDate(day)}`
}

export function reminderText(args: {
  patientName: string
  day: string
  time: string
  today: string
  location: string | null
}): string {
  const first = args.patientName.trim().split(/\s+/)[0] || ''
  const hello = first ? `Olá, ${first}!` : 'Olá!'
  const where = args.location ? ` (${args.location})` : ''
  return `${hello} Passando para lembrar da sua consulta ${whenLabel(args.day, args.today)}, às ${args.time}${where}. Você confirma a presença?`
}

/**
 * A reminder the clinic wrote, with the appointment filled in:
 * {nome} first name, {data} "amanhã, 05/12", {hora} "09:00",
 * {local} the place (nothing when the appointment has none).
 */
export function renderReminderMessage(
  template: string,
  args: Parameters<typeof reminderText>[0],
): string {
  const first = args.patientName.trim().split(/\s+/)[0] || ''
  return template
    .replace(/\r\n?/g, '\n')
    .replace(first ? /\{nome\}/gi : /,?[ \t]*\{nome\}/gi, first)
    .replace(/\{data\}/gi, whenLabel(args.day, args.today))
    .replace(/\{hora\}/gi, args.time)
    .replace(/\{local\}/gi, args.location ?? '')
    .replace(/[ \t]+$/gm, '')
    .replace(/\(\s*\)/g, '')
    .replace(/ +([,.!?])/g, '$1')
    .trim()
}

export async function runAppointmentReminders(now: Date = new Date()): Promise<number> {
  const db = supabaseAdmin()
  const { data: accounts, error } = await db
    .from('agenda_settings')
    .select('*')
    .eq('reminder_enabled', true)
  // An error here is almost always migration 063 not applied yet.
  if (error || !accounts) return 0

  let handled = 0
  for (const row of accounts) {
    const accountId = row.account_id as string
    const settings = settingsFromRow(row)
    const zNow = utcToZoned(now, settings.timezone)
    const hour = Number(zNow.time.slice(0, 2))
    if (hour < QUIET_BEFORE_HOUR || hour >= QUIET_FROM_HOUR) continue

    const until = new Date(now.getTime() + settings.reminderHoursBefore * 3_600_000)
    const { data: due } = await db
      .from('appointments')
      .select('id, contact_id, conversation_id, patient_name, starts_at, location')
      .eq('account_id', accountId)
      .eq('status', 'scheduled')
      .is('reminder_sent_at', null)
      .not('contact_id', 'is', null)
      .lt('created_at', new Date(now.getTime() - FRESH_BOOKING_MS).toISOString())
      .gt('starts_at', now.toISOString())
      .lte('starts_at', until.toISOString())
      .order('starts_at')
      .limit(50)
    if (!due || due.length === 0) continue

    const { data: wa } = await db
      .from('whatsapp_config')
      .select('user_id')
      .eq('account_id', accountId)
      .maybeSingle()
    const ownerUserId = (wa?.user_id as string | undefined) ?? null

    for (const appt of due) {
      // Claim first: a second pass (or a second server instance) that
      // sees the same row finds reminder_sent_at already set.
      const { data: claimed } = await db
        .from('appointments')
        .update({ reminder_sent_at: now.toISOString() })
        .eq('id', appt.id)
        .is('reminder_sent_at', null)
        .select('id')
      if (!claimed || claimed.length === 0) continue

      let status: ReminderStatus = 'manual'
      try {
        const contactId = appt.contact_id as string
        const { data: conv } = await db
          .from('conversations')
          .select('id, last_inbound_at')
          .eq('account_id', accountId)
          .eq('contact_id', contactId)
          .order('last_message_at', { ascending: false, nullsFirst: false })
          .limit(1)
          .maybeSingle()

        if (conv && ownerUserId) {
          const z = utcToZoned(appt.starts_at as string, settings.timezone)
          const lastInbound = conv.last_inbound_at
            ? new Date(conv.last_inbound_at as string).getTime()
            : 0
          const windowOpen = now.getTime() - lastInbound < SESSION_WINDOW_MS
          const base = {
            accountId,
            userId: ownerUserId,
            conversationId: conv.id as string,
            contactId,
          }
          if (windowOpen) {
            const details = {
              patientName: appt.patient_name as string,
              day: z.day,
              time: z.time,
              today: zNow.day,
              location: (appt.location as string | null) ?? null,
            }
            const own = pickReviewMessage(settings.reminderMessages)
            await engineSendText({
              ...base,
              text: own ? renderReminderMessage(own, details) : reminderText(details),
              aiGenerated: true,
            })
            status = 'sent'
          } else if (settings.reminderTemplateName) {
            // Template body: {{1}} first name, {{2}} date, {{3}} time.
            await engineSendTemplate({
              ...base,
              templateName: settings.reminderTemplateName,
              language: settings.reminderTemplateLanguage,
              params: [
                (appt.patient_name as string).trim().split(/\s+/)[0] || 'paciente',
                whenLabel(z.day, zNow.day),
                z.time,
              ],
            })
            status = 'sent'
          }
        }
      } catch (err) {
        console.error('[agenda] reminder send failed:', err)
        status = 'failed'
      }

      await db.from('appointments').update({ reminder_status: status }).eq('id', appt.id)
      handled++
    }
  }
  return handled
}
