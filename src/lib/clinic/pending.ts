// What is waiting on someone, per patient: the tag on the patients list.

export interface PendingAppointment {
  contact_id: string | null
  status: string
  starts_at: string
  ends_at: string
  reminder_status?: string | null
}

export interface PendingCharge {
  contact_id: string | null
  due_on: string
  paid_at: string | null
}

/** An open item from the Pendencias screen. */
export interface PendingNote {
  contact_id: string | null
  due_on: string
}

export interface PatientPending {
  count: number
  /** One line per kind, for the tooltip. */
  lines: string[]
}

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`
}

/**
 * Counts, for each contact:
 *  - visits whose time has passed and nobody said how they went;
 *  - reminders the system could not send by itself;
 *  - instalments past their due date;
 *  - items written on the Pendencias screen that are due.
 */
export function pendingByContact(
  appointments: PendingAppointment[],
  charges: PendingCharge[],
  now: Date,
  today: string,
  notes: PendingNote[] = [],
): Map<string, PatientPending> {
  const tally = new Map<string, { open: number; reminders: number; late: number; notes: number }>()
  const bucket = (id: string) => {
    let b = tally.get(id)
    if (!b) {
      b = { open: 0, reminders: 0, late: 0, notes: 0 }
      tally.set(id, b)
    }
    return b
  }
  const nowMs = now.getTime()

  for (const a of appointments) {
    if (!a.contact_id) continue
    const live = a.status === 'scheduled' || a.status === 'confirmed'
    if (live && Date.parse(a.ends_at) < nowMs) bucket(a.contact_id).open += 1
    else if (
      a.status === 'scheduled' &&
      Date.parse(a.starts_at) >= nowMs &&
      (a.reminder_status === 'manual' || a.reminder_status === 'failed')
    ) {
      bucket(a.contact_id).reminders += 1
    }
  }
  for (const c of charges) {
    if (c.contact_id && !c.paid_at && c.due_on < today) bucket(c.contact_id).late += 1
  }

  for (const n of notes) {
    if (n.contact_id && n.due_on <= today) bucket(n.contact_id).notes += 1
  }

  const out = new Map<string, PatientPending>()
  for (const [id, b] of tally) {
    const lines: string[] = []
    if (b.open) lines.push(plural(b.open, 'consulta sem desfecho', 'consultas sem desfecho'))
    if (b.reminders) lines.push(plural(b.reminders, 'lembrete para enviar', 'lembretes para enviar'))
    if (b.late) lines.push(plural(b.late, 'parcela vencida', 'parcelas vencidas'))
    if (b.notes) lines.push(plural(b.notes, 'pendência anotada', 'pendências anotadas'))
    const count = b.open + b.reminders + b.late + b.notes
    if (count > 0) out.set(id, { count, lines })
  }
  return out
}
