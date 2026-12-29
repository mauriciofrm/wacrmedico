// The Pendencias screen: things to do about a patient by a given day.

export type PendingStatus = 'open' | 'done' | 'cancelled'

export interface PendingItem {
  id: string
  contact_id: string | null
  patient_name: string | null
  description: string
  notes: string | null
  /** 'YYYY-MM-DD' */
  due_on: string
  status: PendingStatus
  outcome: string | null
  closed_at: string | null
  contact?: { id: string; name: string | null } | null
}

export type PendingBucket = 'late' | 'today' | 'soon' | 'closed'

/** Where an item shows: by its day against today's, or closed. */
export function pendingBucket(
  item: Pick<PendingItem, 'status' | 'due_on'>,
  today: string,
): PendingBucket {
  if (item.status !== 'open') return 'closed'
  if (item.due_on < today) return 'late'
  if (item.due_on === today) return 'today'
  return 'soon'
}

export const BUCKET_LABEL: Record<PendingBucket, string> = {
  late: 'Atrasadas',
  today: 'Para hoje',
  soon: 'Próximas',
  closed: 'Concluídas',
}

/**
 * The name to show: the one written on the item, else the CRM contact's.
 * The written one wins because a family can share one phone, and then
 * the contact carries a single name for all of them.
 */
export function pendingWho(item: Pick<PendingItem, 'patient_name' | 'contact'>): string {
  return item.patient_name?.trim() || item.contact?.name?.trim() || ''
}

/**
 * A note without the tracking codes another system left in it, such as
 * `[agenda-retorno:abc123]`. Null when nothing readable is left.
 */
export function cleanNote(notes: string | null | undefined): string | null {
  const text = (notes ?? '')
    .replace(/\s*\[[a-z][a-z-]*:[^\]\s]+\]/gi, '')
    .replace(/[ \t]+\n/g, '\n')
    .trim()
  return text || null
}

/** Whole days an open item is past its day (0 when it is not). */
export function daysLate(dueOn: string, today: string): number {
  const ms = Date.parse(`${today}T00:00:00Z`) - Date.parse(`${dueOn}T00:00:00Z`)
  return ms > 0 ? Math.round(ms / 86_400_000) : 0
}

/** Case- and accent-insensitive match on who or what. */
export function matchesPending(item: PendingItem, term: string): boolean {
  const fold = (s: string) =>
    s
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
  const t = fold(term.trim())
  if (!t) return true
  return fold(`${pendingWho(item)} ${item.description} ${item.notes ?? ''}`).includes(t)
}
