// ============================================================
// "Learn from conversations": turn what the team actually answered
// into a draft knowledge-base document for a human to review.
//
// Pure helpers only. Nothing here stores anything; the draft goes back
// to the admin, who edits it and saves it through the normal
// knowledge-base route. Identifying details are stripped BEFORE the
// transcript leaves this process, and the prompt forbids them again.
// ============================================================

export const LEARN_DAYS = 90
export const LEARN_MAX_CONVERSATIONS = 60
export const LEARN_MAX_MESSAGES = 2500
/** Cap on what is sent to the model in one request. */
export const LEARN_MAX_CHARS = 60_000
/** Longest single message kept; long ones are usually pasted documents. */
const MESSAGE_MAX_CHARS = 600
/** A conversation teaches nothing unless a person on the team replied. */
export const LEARN_MIN_CONVERSATIONS = 3

export interface LearnMessage {
  conversation_id: string
  sender_type: 'customer' | 'agent' | 'bot'
  content_text: string | null
  ai_generated?: boolean | null
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** Words of a contact's name worth masking (skips "de", "da", initials). */
export function nameTokens(name: string | null | undefined): string[] {
  if (!name) return []
  return name
    .split(/\s+/)
    .map((part) => part.replace(/[^\p{L}]/gu, ''))
    .filter((part) => part.length >= 3 && !/^(dos|das|del)$/i.test(part))
}

/**
 * Remove what identifies a person: e-mails, links, document numbers,
 * phone numbers and other long digit runs, and the contact's own name.
 * Other people's names can still slip through — hence the prompt rule
 * and the human review before anything is saved.
 */
export function redact(text: string, names: string[] = []): string {
  let out = text
    .replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, '[e-mail]')
    .replace(/https?:\/\/\S+/gi, '[link]')
    .replace(/\b\d{3}\.?\d{3}\.?\d{3}-?\d{2}\b/g, '[documento]')
    .replace(/\+?\d[\d\s().-]{7,}\d/g, '[número]')
  for (const name of names) {
    out = out.replace(
      new RegExp(`(?<![\\p{L}])${escapeRegExp(name)}(?![\\p{L}])`, 'giu'),
      '[paciente]',
    )
  }
  return out
}

/**
 * Build the anonymised transcript. Keeps only conversations where a
 * person on the team wrote something (messages the AI sent are not a
 * source of truth to learn from), newest conversations first, until
 * the size cap.
 */
export function buildLearnTranscript(
  messages: LearnMessage[],
  namesByConversation: Map<string, string[]>,
  maxChars: number = LEARN_MAX_CHARS,
): { transcript: string; conversations: number } {
  const groups = new Map<string, LearnMessage[]>()
  for (const message of messages) {
    if (message.sender_type === 'bot' || message.ai_generated) continue
    if (!message.content_text?.trim()) continue
    const list = groups.get(message.conversation_id) ?? []
    list.push(message)
    groups.set(message.conversation_id, list)
  }

  const blocks: string[] = []
  let size = 0
  for (const [conversationId, list] of groups) {
    if (!list.some((m) => m.sender_type === 'agent')) continue
    if (!list.some((m) => m.sender_type === 'customer')) continue
    const names = namesByConversation.get(conversationId) ?? []
    const lines = list.map((m) => {
      const text = redact(m.content_text!.trim(), names).slice(0, MESSAGE_MAX_CHARS)
      return `${m.sender_type === 'customer' ? 'Paciente' : 'Atendente'}: ${text}`
    })
    const block = `--- Conversa ${blocks.length + 1} ---\n${lines.join('\n')}`
    if (size + block.length > maxChars) break
    blocks.push(block)
    size += block.length + 2
  }
  return { transcript: blocks.join('\n\n'), conversations: blocks.length }
}

export const LEARN_SYSTEM_PROMPT = `Você ajuda um consultório médico a preparar um material de apoio para o atendimento por WhatsApp.

Você vai receber trechos de conversas entre pacientes e a atendente, já sem dados de identificação. A partir deles, escreva em português do Brasil um documento curto com duas partes:

1. PERGUNTAS FREQUENTES: as dúvidas administrativas que mais se repetem e a resposta que a atendente costuma dar. Só entram assuntos como agendamento, remarcação, horários, valores, formas de pagamento, convênios, endereço, consulta on-line, documentos, recibos e pedidos de receita.
2. JEITO DE ATENDER: de 4 a 6 frases curtas descrevendo o tom da atendente (saudação, tratamento, nível de formalidade, como encerra).

Regras obrigatórias:
- Nunca inclua nome de pessoa, telefone, e-mail, endereço de paciente, data de consulta de alguém ou qualquer dado que identifique um paciente.
- Nunca inclua sintomas, diagnósticos, medicamentos, doses ou qualquer detalhe clínico de um paciente.
- Use apenas o que aparece nas conversas. Não invente valores, horários ou regras. Se as respostas da atendente divergem entre si, escreva "(confirmar)" ao lado.
- Escreva respostas gerais, que sirvam para qualquer paciente.
- No máximo 12 perguntas e 600 palavras no total.
- Texto simples, sem tabelas.`

export function buildLearnUserMessage(transcript: string): string {
  return `Conversas:\n\n${transcript}\n\nEscreva o documento.`
}
