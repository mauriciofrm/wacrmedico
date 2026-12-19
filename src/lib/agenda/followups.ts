import { supabaseAdmin } from '@/lib/ai/admin-client'
import { engineSendText } from '@/lib/flows/meta-send'
import { engineSendTemplate } from '@/lib/automations/meta-send'
import { pickReviewMessage, renderReviewMessage, settingsFromRow, utcToZoned } from './slots'

// ============================================================
// Post-visit follow-up.
//
// Some hours after an appointment is marked done, the patient gets a
// WhatsApp message asking how the visit went. The AI auto-reply reads
// the answer (see ai-booking.ts): a satisfied patient is invited to
// review the clinic on Google and to book the return visit; anything
// else goes to the team.
//
// Same timer and same 24h-window rules as the reminders.
// ============================================================

const QUIET_BEFORE_HOUR = 8
const QUIET_FROM_HOUR = 20
const SESSION_WINDOW_MS = 23.5 * 3_600_000
/** Never ask about a visit that ended longer ago than this — turning
 *  the feature on must not message the whole history. */
const MAX_AGE_MS = 48 * 3_600_000
/** A patient who comes every week is asked at most once in this span. */
const REPEAT_GAP_MS = 30 * 24 * 3_600_000

export type FollowupStatus =
  | 'sent'
  | 'manual'
  | 'failed'
  | 'skipped'
  | 'positive'
  | 'negative'

export function followupText(patientName: string, sameDay: boolean): string {
  const first = patientName.trim().split(/\s+/)[0] || ''
  const hello = first ? `Olá, ${first}!` : 'Olá!'
  const when = sameDay ? 'na consulta de hoje' : 'na sua última consulta'
  return `${hello} Tudo bem? Queremos saber como foi o seu atendimento ${when}. Pode nos contar em poucas palavras?`
}

/** The clinic's own question when it wrote one, else the built-in. */
export function followupQuestion(
  own: string[],
  patientName: string,
  sameDay: boolean,
  random: () => number = Math.random,
): string {
  const template = pickReviewMessage(own, random)
  return template
    ? renderReviewMessage(template, '', patientName)
    : followupText(patientName, sameDay)
}

export async function runPostVisitFollowups(now: Date = new Date()): Promise<number> {
  const db = supabaseAdmin()
  const { data: accounts, error } = await db
    .from('agenda_settings')
    .select('*')
    .eq('followup_enabled', true)
  // An error here is almost always migration 064 not applied yet.
  if (error || !accounts) return 0

  let handled = 0
  for (const row of accounts) {
    const accountId = row.account_id as string
    const settings = settingsFromRow(row)
    const zNow = utcToZoned(now, settings.timezone)
    const hour = Number(zNow.time.slice(0, 2))
    if (hour < QUIET_BEFORE_HOUR || hour >= QUIET_FROM_HOUR) continue

    const endedBefore = new Date(now.getTime() - settings.followupHoursAfter * 3_600_000)
    const { data: due } = await db
      .from('appointments')
      .select('id, contact_id, patient_name, ends_at')
      .eq('account_id', accountId)
      .eq('status', 'done')
      .is('followup_sent_at', null)
      .not('contact_id', 'is', null)
      .lte('ends_at', endedBefore.toISOString())
      .gt('ends_at', new Date(now.getTime() - MAX_AGE_MS).toISOString())
      .order('ends_at')
      .limit(50)
    if (!due || due.length === 0) continue

    const { data: wa } = await db
      .from('whatsapp_config')
      .select('user_id')
      .eq('account_id', accountId)
      .maybeSingle()
    const ownerUserId = (wa?.user_id as string | undefined) ?? null

    for (const appt of due) {
      // Claim first, so a second pass never asks twice.
      const { data: claimed } = await db
        .from('appointments')
        .update({ followup_sent_at: now.toISOString() })
        .eq('id', appt.id)
        .is('followup_sent_at', null)
        .select('id')
      if (!claimed || claimed.length === 0) continue

      const status = await deliverFollowup(db, {
        accountId,
        settings,
        ownerUserId,
        appt,
        now,
        respectRepeatGap: true,
      })

      await db.from('appointments').update({ followup_status: status }).eq('id', appt.id)
      handled++
    }
  }
  return handled
}

type Db = ReturnType<typeof supabaseAdmin>

/** Ask one patient about one visit. 'manual' = nothing went out: no
 *  conversation, or the 24h window is closed and there is no template. */
async function deliverFollowup(
  db: Db,
  args: {
    accountId: string
    settings: ReturnType<typeof settingsFromRow>
    ownerUserId: string | null
    appt: { id: unknown; contact_id: unknown; patient_name: unknown; ends_at: unknown }
    now: Date
    respectRepeatGap: boolean
  },
): Promise<FollowupStatus> {
  const { accountId, settings, ownerUserId, appt, now } = args
  const contactId = appt.contact_id as string
  const zNow = utcToZoned(now, settings.timezone)
  try {
    if (args.respectRepeatGap) {
      const { data: recent } = await db
        .from('appointments')
        .select('id')
        .eq('account_id', accountId)
        .eq('contact_id', contactId)
        .neq('id', appt.id)
        .in('followup_status', ['sent', 'positive', 'negative'])
        .gt('followup_sent_at', new Date(now.getTime() - REPEAT_GAP_MS).toISOString())
        .limit(1)
      if (recent && recent.length > 0) return 'skipped'
    }

    const { data: conv } = await db
      .from('conversations')
      .select('id, last_inbound_at')
      .eq('account_id', accountId)
      .eq('contact_id', contactId)
      .order('last_message_at', { ascending: false, nullsFirst: false })
      .limit(1)
      .maybeSingle()
    if (!conv || !ownerUserId) return 'manual'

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
    const name = appt.patient_name as string
    if (windowOpen) {
      const sameDay = utcToZoned(appt.ends_at as string, settings.timezone).day === zNow.day
      await engineSendText({
        ...base,
        text: followupQuestion(settings.followupMessages, name, sameDay),
        aiGenerated: true,
      })
      return 'sent'
    }
    if (settings.followupTemplateName) {
      // Template body: {{1}} first name.
      await engineSendTemplate({
        ...base,
        templateName: settings.followupTemplateName,
        language: settings.reminderTemplateLanguage,
        params: [name.trim().split(/\s+/)[0] || 'paciente'],
      })
      return 'sent'
    }
    return 'manual'
  } catch (err) {
    console.error('[agenda] follow-up send failed:', err)
    return 'failed'
  }
}

/**
 * Ask how the visit went right now, on the team's request — no waiting
 * for the hours after the visit, the daytime hours or the 30-day gap.
 */
export async function sendFollowupNow(
  accountId: string,
  appointmentId: string,
  now: Date = new Date(),
): Promise<{ ok: boolean; status?: string; error?: string }> {
  const db = supabaseAdmin()
  const { data: row } = await db
    .from('agenda_settings')
    .select('*')
    .eq('account_id', accountId)
    .maybeSingle()
  if (!row || !row.followup_enabled) {
    return { ok: false, error: 'Ligue primeiro “Perguntar como foi a consulta pelo WhatsApp” nos horários de atendimento.' }
  }
  const { data: appt } = await db
    .from('appointments')
    .select('id, contact_id, patient_name, ends_at, status')
    .eq('account_id', accountId)
    .eq('id', appointmentId)
    .maybeSingle()
  if (!appt) return { ok: false, error: 'Consulta não encontrada.' }
  if (!appt.contact_id) {
    return { ok: false, error: 'Esta consulta não está vinculada a um paciente do cadastro.' }
  }
  if (appt.status !== 'done') {
    return { ok: false, error: 'A pergunta só vale para consulta com situação “Realizada”. Salve a consulta assim antes.' }
  }
  const { data: wa } = await db
    .from('whatsapp_config')
    .select('user_id')
    .eq('account_id', accountId)
    .maybeSingle()

  await db.from('appointments').update({ followup_sent_at: now.toISOString() }).eq('id', appt.id)
  const status = await deliverFollowup(db, {
    accountId,
    settings: settingsFromRow(row),
    ownerUserId: (wa?.user_id as string | undefined) ?? null,
    appt,
    now,
    respectRepeatGap: false,
  })
  await db.from('appointments').update({ followup_status: status }).eq('id', appt.id)
  return { ok: status === 'sent', status }
}
