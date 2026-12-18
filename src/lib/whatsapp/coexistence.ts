import { normalizePhone, phonesMatch } from './phone-utils'
import { isBusinessScopedUserId, type WaIdentity } from './wa-identity'

// ============================================================
// WhatsApp Business app coexistence — pure helpers.
//
// A number onboarded through Embedded Signup with the "keep using the
// WhatsApp Business app" option stays on the phone AND works through
// the Cloud API. Three extra webhook fields come with it:
//
//   smb_message_echoes  — what staff typed on the phone
//   smb_app_state_sync  — the phone's contact list
//   history             — the last 180 days of chats
//
// Shapes follow Meta's "Onboarding WhatsApp Business app users" page
// (read 2026-12-18). The handlers live in the webhook route; this file
// holds the parts that need no database, so they can be tested.
// ============================================================

/** Graph API version the browser SDK is initialised with. */
export const ES_GRAPH_VERSION = 'v25.0'

/** How long the AI agent stays quiet in a conversation after someone
 *  answered it from the phone. */
export const PHONE_REPLY_QUIET_MS = 2 * 3_600_000

export const COEXISTENCE_FIELDS = ['smb_message_echoes', 'smb_app_state_sync', 'history'] as const
export type CoexistenceField = (typeof COEXISTENCE_FIELDS)[number]

export function isCoexistenceField(field: unknown): field is CoexistenceField {
  return typeof field === 'string' && (COEXISTENCE_FIELDS as readonly string[]).includes(field)
}

// ---- configuration -----------------------------------------

export interface EmbeddedSignupEnv {
  appId: string
  appSecret: string
  configId: string
}

/** The Meta app used for Embedded Signup, or null when the deployment
 *  has not been given one. */
export function embeddedSignupEnv(
  env: Record<string, string | undefined> = process.env,
): EmbeddedSignupEnv | null {
  const appId = env.META_ES_APP_ID?.trim() ?? ''
  const appSecret = env.META_ES_APP_SECRET?.trim() ?? ''
  const configId = env.META_ES_CONFIG_ID?.trim() ?? ''
  if (!/^\d+$/.test(appId) || !appSecret || !/^\d+$/.test(configId)) return null
  return { appId, appSecret, configId }
}

/** Which Meta app id app-scoped Graph calls should use for a number:
 *  the Embedded Signup app when it was connected through it (its token
 *  belongs to that app), the default app otherwise. */
export function metaAppIdFor(
  onboardedVia: string | null | undefined,
  env: Record<string, string | undefined> = process.env,
): string | undefined {
  if (onboardedVia === 'embedded_signup' && env.META_ES_APP_ID?.trim()) {
    return env.META_ES_APP_ID.trim()
  }
  return env.META_APP_ID
}

// ---- Embedded Signup session info --------------------------

export interface SignupSession {
  wabaId: string
  phoneNumberId: string
  businessId: string
}

const digits = (v: unknown): string => (typeof v === 'string' && /^\d+$/.test(v.trim()) ? v.trim() : '')

/**
 * Read the ids out of the popup's "finished" message. Version 4 of
 * Embedded Signup sends `waba_id`; version 5 sends
 * `messaging_account_ids` instead. `phone_number_id` may be missing in
 * either — the server then looks it up under the WABA.
 */
export function parseSignupSession(data: unknown): SignupSession {
  const d = (data ?? {}) as Record<string, unknown>
  const fromList = Array.isArray(d.messaging_account_ids) ? d.messaging_account_ids[0] : undefined
  const fromWabaIds = Array.isArray(d.waba_ids) ? d.waba_ids[0] : undefined
  return {
    wabaId: digits(d.waba_id) || digits(fromList) || digits(fromWabaIds),
    phoneNumberId: digits(d.phone_number_id),
    businessId: digits(d.business_id),
  }
}

// ---- echoes -------------------------------------------------

export interface EchoMessage {
  id: string
  from?: string
  /** The customer's phone. Absent for a username-only customer. */
  to?: string
  to_user_id?: string
  timestamp: string
  type: string
  text?: { body: string }
}

/** Echo types that are not a message of their own. */
export function isEchoControlType(type: string): boolean {
  return type === 'revoke' || type === 'edit'
}

/** Who a message typed on the phone was sent TO — the contact it
 *  belongs under. */
export function echoIdentity(
  echo: Pick<EchoMessage, 'to' | 'to_user_id'>,
  contact?: { wa_id?: string; user_id?: string },
): WaIdentity {
  const bsuid = echo.to_user_id ?? contact?.user_id ?? ''
  return {
    phone: normalizePhone(echo.to ?? contact?.wa_id ?? ''),
    waUserId: isBusinessScopedUserId(bsuid) ? bsuid.trim() : null,
    waParentUserId: null,
    waUsername: null,
    name: '',
  }
}

// ---- history ------------------------------------------------

export interface HistoryMessage {
  id: string
  from?: string
  from_user_id?: string
  timestamp: string
  type: string
  text?: { body?: string }
  history_context?: { status?: string }
  [key: string]: unknown
}

export interface HistoryThread {
  id?: string
  context?: { wa_id?: string; user_id?: string; username?: string }
  messages?: HistoryMessage[]
}

export interface HistoryChunk {
  metadata?: { phase?: number; chunk_order?: number; progress?: number }
  threads?: HistoryThread[]
  errors?: { code?: number; title?: string; message?: string }[]
}

/** Meta's code for "the business chose not to share its history". */
export const HISTORY_DECLINED_CODE = 2593109

export function historyThreadIdentity(thread: HistoryThread): WaIdentity {
  const bsuid = thread.context?.user_id ?? ''
  const username = thread.context?.username?.trim().replace(/^@/, '') || null
  return {
    phone: normalizePhone(thread.context?.wa_id ?? thread.id ?? ''),
    waUserId: isBusinessScopedUserId(bsuid) ? bsuid.trim() : null,
    waParentUserId: null,
    waUsername: username,
    name: '',
  }
}

/** History has no "from me" flag: a message is the clinic's when its
 *  sender is the clinic's own number. */
export function historySender(
  message: Pick<HistoryMessage, 'from'>,
  businessNumber: string,
): 'agent' | 'customer' {
  return message.from && phonesMatch(message.from, businessNumber) ? 'agent' : 'customer'
}

/** Map the status history reports onto the ones `messages.status` allows. */
export function historyStatus(sender: 'agent' | 'customer', status: string | undefined): string {
  if (sender === 'customer') return 'delivered'
  if (status === 'read' || status === 'played') return 'read'
  if (status === 'delivered') return 'delivered'
  if (status === 'error') return 'failed'
  return 'sent'
}

const HISTORY_LABEL: Record<string, string> = {
  image: '[imagem]',
  video: '[vídeo]',
  audio: '[áudio]',
  document: '[documento]',
  sticker: '[figurinha]',
  location: '[localização]',
  contacts: '[contato]',
  media_placeholder: '[mídia]',
}

/** Text shown for an imported message. Media is not downloaded: the
 *  history only carries placeholders for it. */
export function historyText(message: HistoryMessage): string {
  if (message.type === 'text') return message.text?.body ?? ''
  const part = message[message.type] as { caption?: string } | undefined
  const label = HISTORY_LABEL[message.type] ?? `[${message.type}]`
  return part?.caption ? `${label} ${part.caption}` : label
}

/** Types in the history that are not a message to keep. */
export function isHistorySkippedType(type: string): boolean {
  return type === 'revoke' || type === 'edit' || type === 'reaction' || type === 'system'
}

// ---- contact sync -------------------------------------------

export interface StateSyncItem {
  type?: string
  action?: string
  contact?: {
    full_name?: string
    first_name?: string
    phone_number?: string
    user_id?: string
    username?: string
  }
}

/** A contact the phone knows, or null for anything else (a removal,
 *  an entry with no number). */
export function stateSyncContact(item: StateSyncItem): { phone: string; name: string } | null {
  if (item.type !== 'contact' || item.action !== 'add') return null
  const phone = normalizePhone(item.contact?.phone_number ?? '')
  if (!phone) return null
  const name = (item.contact?.full_name ?? item.contact?.first_name ?? '').trim()
  return { phone, name }
}

/** Whether a stored contact name is only a placeholder (blank or the
 *  number itself), so a real name from the phone may replace it. */
export function isPlaceholderName(name: string | null | undefined, phone: string): boolean {
  const n = (name ?? '').trim()
  if (!n) return true
  const d = normalizePhone(n)
  return d.length >= 8 && /^[\d\s()+-]+$/.test(n) && phonesMatch(d, phone)
}
