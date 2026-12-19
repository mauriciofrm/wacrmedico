// "Primeira consulta": a visit by a patient the CRM has never seen
// attended before. The team can overrule the guess per appointment.

export interface VisitLike {
  id: string
  contact_id: string | null
  starts_at: string
  status: string
  /** Manual answer; null/undefined means "work it out". */
  first_visit?: boolean | null
}

export interface DoneVisit {
  contact_id: string | null
  starts_at: string
}

/**
 * True when the appointment is the patient's first visit. Without a
 * manual answer it is a first visit when the appointment is linked to
 * a contact that has no attended appointment before it.
 */
export function isFirstVisit(appointment: VisitLike, done: DoneVisit[]): boolean {
  if (appointment.first_visit === true) return true
  if (appointment.first_visit === false) return false
  if (!appointment.contact_id || appointment.status === 'cancelled') return false
  const start = Date.parse(appointment.starts_at)
  return !done.some(
    (d) => d.contact_id === appointment.contact_id && Date.parse(d.starts_at) < start,
  )
}

interface QueryClient {
  from(table: string): any // eslint-disable-line @typescript-eslint/no-explicit-any
}

/** Attended appointments of the given contacts, for `isFirstVisit`. */
export async function loadDoneVisits(
  supabase: QueryClient,
  accountId: string,
  contactIds: (string | null)[],
): Promise<DoneVisit[]> {
  const ids = Array.from(new Set(contactIds.filter((id): id is string => Boolean(id))))
  if (ids.length === 0) return []
  const { data, error } = await supabase
    .from('appointments')
    .select('contact_id, starts_at')
    .eq('account_id', accountId)
    .eq('status', 'done')
    .in('contact_id', ids)
    .limit(5000)
  return error ? [] : ((data ?? []) as DoneVisit[])
}
