import crypto from 'crypto'
import { supabaseAdmin } from '@/lib/ai/admin-client'
import { decrypt } from '@/lib/whatsapp/encryption'
import {
  GOOGLE_BLOCK_PREFIX as BLOCK_PREFIX,
  addDays,
  settingsFromRow,
  slotTimesForDay,
  utcToZoned,
  zonedToUtc,
  type AgendaSettings,
  type DayOverride,
} from './slots'

// ============================================================
// Two-way link with Google Calendar.
//
//   CRM -> Google: every live appointment becomes an event on the
//     doctor's calendar (created, moved, or removed as it changes).
//   Google -> CRM: anything else that keeps her busy on that calendar
//     closes the overlapping slots, so neither the team nor the AI
//     agent books over it.
//
// The CRM stays the source of truth for consultations: an event it
// created that is edited or deleted in Google is put back.
//
// Auth is a Google service account the calendar is shared with — no
// OAuth consent screen, no refresh token to expire. The key lives
// encrypted in `agenda_google` and never leaves the server.
// ============================================================

const TOKEN_URL = 'https://oauth2.googleapis.com/token'
const API_BASE = 'https://www.googleapis.com/calendar/v3/calendars'
const SCOPE = 'https://www.googleapis.com/auth/calendar.events'
/** How far ahead appointments are mirrored and slots are closed. */
export const SYNC_DAYS_AHEAD = 180
/** Appointments that started up to this long ago are still kept right. */
const SYNC_PAST_MS = 24 * 3_600_000

export type TitleMode = 'generic' | 'first_name' | 'full_name'

export interface ServiceAccountKey {
  clientEmail: string
  privateKey: string
}

export interface GoogleEvent {
  id?: string
  status?: string
  summary?: string
  location?: string
  transparency?: string
  visibility?: string
  eventType?: string
  start?: { dateTime?: string; date?: string; timeZone?: string }
  end?: { dateTime?: string; date?: string; timeZone?: string }
  attendees?: { email?: string; self?: boolean; responseStatus?: string }[]
  extendedProperties?: { private?: Record<string, string> }
}

export interface AppointmentForSync {
  id: string
  patient_name: string
  starts_at: string
  ends_at: string
  location: string | null
}

export interface SyncResult {
  ok: boolean
  /** Not configured / turned off — nothing was attempted. */
  skipped?: boolean
  error?: string
  created: number
  updated: number
  removed: number
  blocked: number
}

export class GoogleApiError extends Error {
  status: number
  reason: string
  constructor(status: number, reason: string, message: string) {
    super(message)
    this.status = status
    this.reason = reason
  }
}

// ---- pure helpers ------------------------------------------

/** Read the JSON key file Google hands out for a service account. */
export function parseServiceAccountKey(text: string): ServiceAccountKey | null {
  try {
    const json = JSON.parse(text) as Record<string, unknown>
    const clientEmail = typeof json.client_email === 'string' ? json.client_email.trim() : ''
    const privateKey = typeof json.private_key === 'string' ? json.private_key : ''
    if (json.type !== 'service_account') return null
    if (!clientEmail.includes('@') || !privateKey.includes('PRIVATE KEY')) return null
    return { clientEmail, privateKey }
  } catch {
    return null
  }
}

/** Stable event id for an appointment, so creating it twice is
 *  impossible. Google accepts base32hex (0-9, a-v); a UUID without
 *  dashes is plain hex. */
export function googleEventId(appointmentId: string): string {
  return `crm${appointmentId.replace(/-/g, '').toLowerCase()}`
}

export function eventTitle(patientName: string, mode: TitleMode): string {
  const name = patientName.trim()
  if (mode === 'generic' || !name) return 'Consulta'
  if (mode === 'full_name') return `Consulta - ${name}`
  return `Consulta - ${name.split(/\s+/)[0]}`
}

export function desiredEvent(
  appt: AppointmentForSync,
  mode: TitleMode,
  timezone: string,
  accountId: string,
): GoogleEvent {
  return {
    id: googleEventId(appt.id),
    status: 'confirmed',
    summary: eventTitle(appt.patient_name, mode),
    location: appt.location?.trim() || '',
    transparency: 'opaque',
    start: { dateTime: new Date(appt.starts_at).toISOString(), timeZone: timezone },
    end: { dateTime: new Date(appt.ends_at).toISOString(), timeZone: timezone },
    extendedProperties: { private: { crmAccount: accountId, crmAppt: appt.id } },
  }
}

function instant(v: { dateTime?: string } | undefined): number {
  return v?.dateTime ? new Date(v.dateTime).getTime() : NaN
}

/** True when the event on Google no longer matches the appointment. */
export function eventDiffers(existing: GoogleEvent, wanted: GoogleEvent): boolean {
  return (
    existing.status === 'cancelled' ||
    (existing.summary ?? '') !== (wanted.summary ?? '') ||
    (existing.location ?? '') !== (wanted.location ?? '') ||
    instant(existing.start) !== instant(wanted.start) ||
    instant(existing.end) !== instant(wanted.end)
  )
}

/** The time an event of hers keeps the doctor busy, or null when it
 *  does not (marked free, declined, a birthday, a working location). */
export function busyInterval(
  event: GoogleEvent,
  timezone: string,
  calendarId: string,
): { start: number; end: number; label: string } | null {
  if (event.status === 'cancelled') return null
  if (event.transparency === 'transparent') return null
  if (event.eventType === 'workingLocation' || event.eventType === 'birthday') return null
  const me = event.attendees?.find(
    (a) => a.self || (a.email ?? '').toLowerCase() === calendarId.toLowerCase(),
  )
  if (me?.responseStatus === 'declined') return null

  let start: number
  let end: number
  if (event.start?.dateTime && event.end?.dateTime) {
    start = new Date(event.start.dateTime).getTime()
    end = new Date(event.end.dateTime).getTime()
  } else if (event.start?.date && event.end?.date) {
    // All-day: `end.date` is exclusive.
    start = zonedToUtc(event.start.date, '00:00', timezone).getTime()
    end = zonedToUtc(event.end.date, '00:00', timezone).getTime()
  } else {
    return null
  }
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return null

  const hidden = event.visibility === 'private' || event.visibility === 'confidential'
  const title = (event.summary ?? '').trim().slice(0, 60)
  const label = hidden || !title ? BLOCK_PREFIX : `${BLOCK_PREFIX}: ${title}`
  return { start, end, label }
}

/** Slot starts (ms since epoch -> reason) that her own Google events
 *  overlap, from `now` to the end of the sync window. */
export function blockedStarts(args: {
  events: GoogleEvent[]
  settings: AgendaSettings
  overrides: DayOverride[]
  calendarId: string
  now: Date
  days: number
}): Map<number, string> {
  const { events, settings, overrides, calendarId, now, days } = args
  const tz = settings.timezone
  const stepMs = Math.max(10, settings.slotMinutes) * 60_000
  const today = utcToZoned(now, tz).day
  const lastDay = addDays(today, days)
  const out = new Map<number, string>()
  const slotCache = new Map<string, string[]>()

  for (const event of events) {
    const busy = busyInterval(event, tz, calendarId)
    if (!busy || busy.end <= now.getTime()) continue
    let day = utcToZoned(new Date(busy.start), tz).day
    if (day < today) day = today
    // `end` is exclusive, so step back 1 ms to find the last day touched.
    let until = utcToZoned(new Date(busy.end - 1), tz).day
    if (until > lastDay) until = lastDay
    for (; day <= until; day = addDays(day, 1)) {
      let times = slotCache.get(day)
      if (!times) {
        times = slotTimesForDay(day, settings, overrides)
        slotCache.set(day, times)
      }
      for (const time of times) {
        const at = zonedToUtc(day, time, tz).getTime()
        if (at < now.getTime()) continue
        if (at < busy.end && at + stepMs > busy.start && !out.has(at)) out.set(at, busy.label)
      }
    }
  }
  return out
}

/** A message the clinic can act on, in place of Google's own wording. */
export function friendlyGoogleError(err: unknown, clientEmail = ''): string {
  if (err instanceof GoogleApiError) {
    const who = clientEmail ? ` (${clientEmail})` : ''
    if (err.reason === 'invalid_grant' || err.reason === 'invalid_client') {
      return 'A chave do Google não é válida ou foi apagada no Google Cloud. Envie uma chave nova.'
    }
    if (err.reason === 'accessNotConfigured' || /has not been used|is disabled/i.test(err.message)) {
      return 'A API do Google Agenda não está ativada no projeto do Google Cloud.'
    }
    if (err.status === 404) {
      return `Agenda não encontrada. Confira o e-mail da agenda e se ela foi compartilhada com a conta de serviço${who}.`
    }
    if (err.status === 403) {
      return `Sem permissão para alterar a agenda. No compartilhamento com a conta de serviço${who}, escolha "Fazer alterações e ver todos os detalhes dos eventos".`
    }
    if (err.status === 401) {
      return 'O Google recusou a chave. Envie uma chave nova.'
    }
    return `O Google respondeu com erro ${err.status}: ${err.message.slice(0, 160)}`
  }
  if (err instanceof Error) return `Não foi possível falar com o Google: ${err.message.slice(0, 160)}`
  return 'Não foi possível falar com o Google.'
}

// ---- Google API --------------------------------------------

function b64url(input: string | Buffer): string {
  return Buffer.from(input).toString('base64url')
}

const tokenCache = new Map<string, { token: string; expiresAt: number }>()

async function readError(res: Response): Promise<GoogleApiError> {
  let reason = ''
  let message = res.statusText
  try {
    const body = (await res.json()) as {
      error?: string | { message?: string; errors?: { reason?: string }[]; status?: string }
      error_description?: string
    }
    if (typeof body.error === 'string') {
      reason = body.error
      message = body.error_description ?? body.error
    } else if (body.error) {
      reason = body.error.errors?.[0]?.reason ?? body.error.status ?? ''
      message = body.error.message ?? message
    }
  } catch {
    // Not JSON — keep the status text.
  }
  return new GoogleApiError(res.status, reason, message)
}

export async function getAccessToken(key: ServiceAccountKey): Promise<string> {
  const cached = tokenCache.get(key.clientEmail)
  if (cached && cached.expiresAt > Date.now() + 60_000) return cached.token

  const iat = Math.floor(Date.now() / 1000)
  const unsigned = `${b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))}.${b64url(
    JSON.stringify({ iss: key.clientEmail, scope: SCOPE, aud: TOKEN_URL, iat, exp: iat + 3600 }),
  )}`
  let signature: string
  try {
    signature = crypto.createSign('RSA-SHA256').update(unsigned).sign(key.privateKey, 'base64url')
  } catch {
    throw new GoogleApiError(400, 'invalid_grant', 'private key could not be read')
  }
  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: `${unsigned}.${signature}`,
    }),
    signal: AbortSignal.timeout(20_000),
  })
  if (!res.ok) throw await readError(res)
  const body = (await res.json()) as { access_token: string; expires_in?: number }
  tokenCache.set(key.clientEmail, {
    token: body.access_token,
    expiresAt: Date.now() + (body.expires_in ?? 3600) * 1000,
  })
  return body.access_token
}

async function call<T>(
  token: string,
  method: string,
  calendarId: string,
  path: string,
  body?: unknown,
): Promise<T | null> {
  const res = await fetch(`${API_BASE}/${encodeURIComponent(calendarId)}/events${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(20_000),
  })
  if (!res.ok) throw await readError(res)
  if (res.status === 204) return null
  return (await res.json()) as T
}

async function listEvents(
  token: string,
  calendarId: string,
  timeMin: Date,
  timeMax: Date,
): Promise<GoogleEvent[]> {
  const out: GoogleEvent[] = []
  let pageToken = ''
  // 20 pages x 2500 is far beyond any real calendar; the cap only
  // stops a misbehaving response from looping forever.
  for (let page = 0; page < 20; page++) {
    const qs = new URLSearchParams({
      singleEvents: 'true',
      showDeleted: 'false',
      maxResults: '2500',
      timeMin: timeMin.toISOString(),
      timeMax: timeMax.toISOString(),
    })
    if (pageToken) qs.set('pageToken', pageToken)
    const data = await call<{ items?: GoogleEvent[]; nextPageToken?: string }>(
      token,
      'GET',
      calendarId,
      `?${qs.toString()}`,
    )
    out.push(...(data?.items ?? []))
    pageToken = data?.nextPageToken ?? ''
    if (!pageToken) break
  }
  return out
}

/** Create the event, or bring it back when that id was used before
 *  (an event deleted on Google keeps its id reserved). */
async function putEvent(token: string, calendarId: string, wanted: GoogleEvent): Promise<void> {
  try {
    await call(token, 'POST', calendarId, '', wanted)
  } catch (err) {
    if (!(err instanceof GoogleApiError) || err.status !== 409) throw err
    await call(token, 'PATCH', calendarId, `/${wanted.id}`, wanted)
  }
}

async function deleteEvent(token: string, calendarId: string, id: string): Promise<void> {
  try {
    await call(token, 'DELETE', calendarId, `/${id}`)
  } catch (err) {
    // Already gone is what we wanted.
    if (err instanceof GoogleApiError && (err.status === 404 || err.status === 410)) return
    throw err
  }
}

/** Prove the key works and the calendar is shared with write access,
 *  by creating and removing a throwaway event in the year 2000. */
export async function testGoogleConnection(
  key: ServiceAccountKey,
  calendarId: string,
): Promise<void> {
  const token = await getAccessToken(key)
  const probe = await call<GoogleEvent>(token, 'POST', calendarId, '', {
    summary: 'Teste de ligação do CRM',
    transparency: 'transparent',
    start: { dateTime: '2000-01-03T12:00:00Z' },
    end: { dateTime: '2000-01-03T12:10:00Z' },
  })
  if (probe?.id) await deleteEvent(token, calendarId, probe.id)
}

// ---- the sync itself ---------------------------------------

const EMPTY: Omit<SyncResult, 'ok'> = { created: 0, updated: 0, removed: 0, blocked: 0 }

async function doSync(accountId: string, now: Date): Promise<SyncResult> {
  const db = supabaseAdmin()
  const { data: cfg, error: cfgError } = await db
    .from('agenda_google')
    .select('*')
    .eq('account_id', accountId)
    .maybeSingle()
  // An error here is migration 065 not applied yet.
  if (cfgError || !cfg || !cfg.enabled || !cfg.calendar_id || !cfg.private_key_enc || !cfg.client_email) {
    return { ok: false, skipped: true, ...EMPTY }
  }
  const calendarId = String(cfg.calendar_id)
  const clientEmail = String(cfg.client_email)
  const mode = (['generic', 'first_name', 'full_name'] as const).includes(cfg.title_mode)
    ? (cfg.title_mode as TitleMode)
    : 'first_name'

  const result: SyncResult = { ok: true, ...EMPTY }
  try {
    const key: ServiceAccountKey = { clientEmail, privateKey: decrypt(String(cfg.private_key_enc)) }
    const token = await getAccessToken(key)

    const { data: settingsRow } = await db
      .from('agenda_settings')
      .select('*')
      .eq('account_id', accountId)
      .maybeSingle()
    const settings = settingsFromRow(settingsRow)
    const tz = settings.timezone
    const today = utcToZoned(now, tz).day
    const timeMin = new Date(now.getTime() - SYNC_PAST_MS)
    const timeMax = zonedToUtc(addDays(today, SYNC_DAYS_AHEAD + 1), '00:00', tz)

    const [events, { data: appts, error: apptError }, { data: overrides }] = await Promise.all([
      listEvents(token, calendarId, timeMin, timeMax),
      db
        .from('appointments')
        .select('id, patient_name, starts_at, ends_at, location')
        .eq('account_id', accountId)
        .neq('status', 'cancelled')
        .gte('starts_at', timeMin.toISOString())
        .lt('starts_at', timeMax.toISOString()),
      db
        .from('agenda_day_overrides')
        .select('day, is_open, start_time, end_time, reason')
        .eq('account_id', accountId)
        .gte('day', today)
        .lte('day', addDays(today, SYNC_DAYS_AHEAD)),
    ])
    // Without the appointment list, "not in the list" would wrongly
    // read as "cancelled" and wipe her events.
    if (apptError) throw new Error(apptError.message)

    const ours = new Map<string, GoogleEvent>()
    const hers: GoogleEvent[] = []
    for (const e of events) {
      if (e.extendedProperties?.private?.crmAccount === accountId && e.id) ours.set(e.id, e)
      else hers.push(e)
    }

    // CRM -> Google
    const wantedIds = new Set<string>()
    let failures = 0
    let firstFailure: unknown = null
    for (const appt of (appts ?? []) as AppointmentForSync[]) {
      const wanted = desiredEvent(appt, mode, tz, accountId)
      wantedIds.add(wanted.id!)
      const existing = ours.get(wanted.id!)
      try {
        if (!existing) {
          await putEvent(token, calendarId, wanted)
          result.created++
        } else if (eventDiffers(existing, wanted)) {
          await call(token, 'PATCH', calendarId, `/${wanted.id}`, wanted)
          result.updated++
        }
      } catch (err) {
        failures++
        firstFailure ??= err
      }
    }
    for (const id of ours.keys()) {
      if (wantedIds.has(id)) continue
      try {
        await deleteEvent(token, calendarId, id)
        result.removed++
      } catch (err) {
        failures++
        firstFailure ??= err
      }
    }

    // Google -> CRM
    const wantedBlocks = blockedStarts({
      events: hers,
      settings,
      overrides: (overrides ?? []) as DayOverride[],
      calendarId,
      now,
      days: SYNC_DAYS_AHEAD,
    })
    const { data: current, error: blockError } = await db
      .from('agenda_blocked_slots')
      .select('id, starts_at, reason')
      .eq('account_id', accountId)
      .eq('source', 'google')
      .gte('starts_at', now.toISOString())
    if (blockError) throw new Error(blockError.message)

    const stale: string[] = []
    const kept = new Set<number>()
    for (const row of current ?? []) {
      const at = new Date(row.starts_at as string).getTime()
      if (wantedBlocks.get(at) === row.reason) kept.add(at)
      else stale.push(row.id as string)
    }
    for (let i = 0; i < stale.length; i += 200) {
      await db.from('agenda_blocked_slots').delete().in('id', stale.slice(i, i + 200))
    }
    const fresh = [...wantedBlocks.entries()]
      .filter(([at]) => !kept.has(at))
      .map(([at, reason]) => ({
        account_id: accountId,
        starts_at: new Date(at).toISOString(),
        reason,
        source: 'google',
      }))
    for (let i = 0; i < fresh.length; i += 200) {
      // A slot the team already closed by hand stays theirs.
      const { error } = await db
        .from('agenda_blocked_slots')
        .upsert(fresh.slice(i, i + 200), {
          onConflict: 'account_id,starts_at',
          ignoreDuplicates: true,
        })
      if (error) throw new Error(error.message)
    }
    result.blocked = wantedBlocks.size

    if (failures > 0) {
      result.ok = false
      result.error = friendlyGoogleError(firstFailure, clientEmail)
    }
  } catch (err) {
    result.ok = false
    result.error = friendlyGoogleError(err, clientEmail)
    console.error('[agenda] Google Calendar sync failed:', err)
  }

  await db
    .from('agenda_google')
    .update({
      last_sync_at: now.toISOString(),
      last_error: result.ok ? null : (result.error ?? 'erro'),
    })
    .eq('account_id', accountId)
  return result
}

// One sync at a time per account: the timer, the "sync now" button and
// a just-saved appointment may all ask at once, and two overlapping
// passes would fight over the same events.
const queue = new Map<string, Promise<SyncResult>>()

export function syncGoogleCalendar(accountId: string, now?: Date): Promise<SyncResult> {
  const previous = queue.get(accountId) ?? Promise.resolve(null)
  const next = previous
    .catch(() => null)
    .then(() => doSync(accountId, now ?? new Date()))
  queue.set(accountId, next)
  void next.finally(() => {
    if (queue.get(accountId) === next) queue.delete(accountId)
  })
  return next
}

/** Timer entry point: every account that turned the link on. */
export async function runGoogleCalendarSync(): Promise<number> {
  const db = supabaseAdmin()
  const { data, error } = await db.from('agenda_google').select('account_id').eq('enabled', true)
  if (error || !data) return 0
  for (const row of data) await syncGoogleCalendar(row.account_id as string)
  return data.length
}
