// Pure helpers for the Rotina checklists.

export type LiveKind = 'unconfirmed_tomorrow' | 'unanswered_chats' | 'visits_not_closed'

export const LIVE_KINDS: { kind: LiveKind; option: string; href: string; linkLabel: string }[] = [
  {
    kind: 'unconfirmed_tomorrow',
    option: 'Consultas de amanhã sem confirmação',
    href: '/agenda',
    linkLabel: 'Ver agenda',
  },
  {
    kind: 'unanswered_chats',
    option: 'Conversas com mensagem não lida',
    href: '/inbox',
    linkLabel: 'Ver conversas',
  },
  {
    kind: 'visits_not_closed',
    option: 'Consultas de hoje ainda não marcadas como realizadas',
    href: '/agenda',
    linkLabel: 'Ver agenda',
  },
]

export function isLiveKind(value: unknown): value is LiveKind {
  return LIVE_KINDS.some((k) => k.kind === value)
}

/** The sentence under a checklist item that carries a live number. */
export function liveLine(kind: LiveKind, count: number): string {
  const one = count === 1
  switch (kind) {
    case 'unconfirmed_tomorrow':
      return count === 0
        ? 'Agora: todas as consultas de amanhã estão confirmadas.'
        : `Agora: ${count} ${one ? 'consulta de amanhã ainda sem confirmação' : 'consultas de amanhã ainda sem confirmação'}.`
    case 'unanswered_chats':
      return count === 0
        ? 'Agora: nenhuma conversa com mensagem não lida.'
        : `Agora: ${count} ${one ? 'conversa com mensagem não lida' : 'conversas com mensagem não lida'}.`
    case 'visits_not_closed':
      return count === 0
        ? 'Agora: nenhuma consulta de hoje esperando ser marcada.'
        : `Agora: ${count} ${one ? 'consulta de hoje já passou e não foi marcada como realizada' : 'consultas de hoje já passaram e não foram marcadas como realizadas'}.`
  }
}

/** '10:00:00' or '10:00' → '10:00'; anything else → ''. */
export function shortTime(value: string | null | undefined): string {
  const m = /^(\d{2}):(\d{2})/.exec(value ?? '')
  return m ? `${m[1]}:${m[2]}` : ''
}

/** Past its deadline hour and still not done? `now` is 'HH:MM'. */
export function isOverdue(dueTime: string | null | undefined, now: string, done: boolean): boolean {
  const due = shortTime(dueTime)
  return !done && due !== '' && now > due
}

/** The id list with one item moved a step up (-1) or down (+1). */
export function moveItem(ids: string[], id: string, step: -1 | 1): string[] {
  const from = ids.indexOf(id)
  const to = from + step
  if (from < 0 || to < 0 || to >= ids.length) return ids
  const next = [...ids]
  next[from] = ids[to]
  next[to] = id
  return next
}

/** Starting lists, offered when a checklist is empty. */
export const DEFAULT_CHECKLISTS: Record<
  'medica' | 'secretaria',
  { title: string; live?: LiveKind }[]
> = {
  medica: [
    { title: 'Verificar a agenda do dia' },
    {
      title:
        'Entrar em contato com os psicólogos dos pacientes agendados para o dia seguinte, quando aplicável',
    },
    { title: 'Enviar o extrato/comprovante de pagamentos para a secretária' },
    {
      title: 'Conferir se existem demandas, mensagens ou pendências que precisam ser respondidas',
      live: 'unanswered_chats',
    },
    { title: 'Marcar consulta realizada', live: 'visits_not_closed' },
    { title: 'Verificar paciente novo e enviar formulário' },
  ],
  secretaria: [
    { title: 'Conferir se os pagamentos das consultas foram realizados' },
    {
      title: 'Conferir se o paciente do dia seguinte confirmou a consulta',
      live: 'unconfirmed_tomorrow',
    },
    { title: 'Conferir se o link de atendimento foi enviado' },
    { title: 'Conferir se a documentação necessária dos pacientes está completa' },
    { title: 'Conferir se todos os pacientes agendados estão cadastrados no AmpliMed' },
    {
      title: 'Conferir se existe alguma conversa ou mensagem em aberto sem resposta',
      live: 'unanswered_chats',
    },
    { title: 'Conferir se enviei as demandas da médica' },
    { title: 'Verificar paciente novo e avisar médica para envio do formulário' },
  ],
}
