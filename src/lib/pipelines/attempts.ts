// Contact attempts on a deal: pure helpers for the "attempts" view of
// the pipeline board.

export type AttemptChannel = 'whatsapp' | 'ligacao' | 'outro'
export type AttemptMadeBy = 'equipe' | 'agente'

export interface AttemptRow {
  id?: string
  deal_id: string
  channel: AttemptChannel
  made_by: AttemptMadeBy
  created_at: string
}

export interface AttemptSummary {
  count: number
  byTeam: number
  byAgent: number
  lastAt: string | null
  lastBy: AttemptMadeBy | null
  lastChannel: AttemptChannel | null
  lastId: string | null
}

export const CHANNEL_LABEL: Record<AttemptChannel, string> = {
  whatsapp: 'WhatsApp',
  ligacao: 'Ligação',
  outro: 'Outro',
}

export const MADE_BY_LABEL: Record<AttemptMadeBy, string> = {
  equipe: 'equipe',
  agente: 'agente de IA',
}

export function emptySummary(): AttemptSummary {
  return {
    count: 0,
    byTeam: 0,
    byAgent: 0,
    lastAt: null,
    lastBy: null,
    lastChannel: null,
    lastId: null,
  }
}

/** One summary per deal that has at least one attempt. */
export function summarizeAttempts(rows: AttemptRow[]): Map<string, AttemptSummary> {
  const map = new Map<string, AttemptSummary>()
  for (const row of rows) {
    const s = map.get(row.deal_id) ?? emptySummary()
    s.count++
    if (row.made_by === 'agente') s.byAgent++
    else s.byTeam++
    if (!s.lastAt || row.created_at > s.lastAt) {
      s.lastAt = row.created_at
      s.lastBy = row.made_by
      s.lastChannel = row.channel
      s.lastId = row.id ?? null
    }
    map.set(row.deal_id, s)
  }
  return map
}

export type AttemptBucket = 'none' | 'one' | 'two' | 'three' | 'more' | 'replied'

export const ATTEMPT_COLUMNS: { id: AttemptBucket; name: string; hint: string }[] = [
  { id: 'none', name: 'Sem tentativa', hint: 'Ninguém procurou ainda' },
  { id: 'one', name: '1ª tentativa', hint: 'Sem resposta depois de 1 contato' },
  { id: 'two', name: '2ª tentativa', hint: 'Sem resposta depois de 2 contatos' },
  { id: 'three', name: '3ª tentativa', hint: 'Sem resposta depois de 3 contatos' },
  { id: 'more', name: '4 ou mais', hint: 'Sem resposta depois de 4 contatos ou mais' },
  { id: 'replied', name: 'Respondeu', hint: 'Escreveu depois da última tentativa' },
]

/**
 * Where a deal sits in the attempts view. A message from the contact
 * after the latest attempt means the follow-up worked.
 */
export function attemptBucket(
  summary: AttemptSummary | undefined,
  lastInboundAt: string | null | undefined,
): AttemptBucket {
  if (!summary || summary.count === 0) return 'none'
  if (lastInboundAt && summary.lastAt && lastInboundAt > summary.lastAt) return 'replied'
  if (summary.count === 1) return 'one'
  if (summary.count === 2) return 'two'
  if (summary.count === 3) return 'three'
  return 'more'
}

/** "hoje" · "ontem" · "há 3 dias" */
export function daysAgoLabel(iso: string, now: Date = new Date()): string {
  const days = Math.floor((now.getTime() - new Date(iso).getTime()) / 86_400_000)
  if (days <= 0) return 'hoje'
  if (days === 1) return 'ontem'
  return `há ${days} dias`
}

export function attemptLine(summary: AttemptSummary | undefined, now: Date = new Date()): string {
  if (!summary || summary.count === 0 || !summary.lastAt) return 'Nenhuma tentativa'
  const count = summary.count === 1 ? '1 tentativa' : `${summary.count} tentativas`
  const channel = summary.lastChannel ? CHANNEL_LABEL[summary.lastChannel] : ''
  const who = summary.lastBy ? MADE_BY_LABEL[summary.lastBy] : ''
  return `${count} · última ${daysAgoLabel(summary.lastAt, now)}, ${channel} (${who})`
}

export function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = []
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size))
  return out
}

// ---- appointment → pipeline stage ---------------------------

/** Appointment statuses that can move a card, in the order shown. */
export const MOVE_EVENTS: { status: string; label: string; hint: string }[] = [
  { status: 'scheduled', label: 'Consulta marcada', hint: 'pela equipe ou pelo agente de IA' },
  { status: 'confirmed', label: 'Presença confirmada', hint: 'o paciente respondeu ao lembrete' },
  { status: 'done', label: 'Consulta realizada', hint: 'marcada como realizada na Agenda' },
  { status: 'no_show', label: 'Paciente faltou', hint: 'marcada como falta na Agenda' },
  { status: 'cancelled', label: 'Consulta cancelada', hint: 'cancelada na Agenda' },
]

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Keep only known statuses pointing at something shaped like an id. */
export function cleanPipelineMoves(value: unknown): Record<string, string> {
  const out: Record<string, string> = {}
  if (!value || typeof value !== 'object' || Array.isArray(value)) return out
  for (const { status } of MOVE_EVENTS) {
    const stage = (value as Record<string, unknown>)[status]
    if (typeof stage === 'string' && UUID.test(stage)) out[status] = stage
  }
  return out
}
