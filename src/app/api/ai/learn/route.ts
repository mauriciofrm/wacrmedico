import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { checkRateLimit, rateLimitResponse } from '@/lib/rate-limit'
import { loadAiConfig } from '@/lib/ai/config'
import { generateReply } from '@/lib/ai/generate'
import { logAiUsage } from '@/lib/ai/usage'
import { supabaseAdmin } from '@/lib/ai/admin-client'
import { AiError } from '@/lib/ai/types'
import {
  LEARN_DAYS,
  LEARN_MAX_CONVERSATIONS,
  LEARN_MAX_MESSAGES,
  LEARN_MIN_CONVERSATIONS,
  LEARN_SYSTEM_PROMPT,
  buildLearnTranscript,
  buildLearnUserMessage,
  nameTokens,
  type LearnMessage,
} from '@/lib/ai/learn'

export const maxDuration = 120

function bad(message: string, status = 400) {
  return NextResponse.json({ error: message }, { status })
}

/**
 * POST /api/ai/learn  (admin+)
 *
 * Reads the account's recent conversations, strips identifying
 * details, and asks the account's own AI provider for a draft
 * "frequent questions + tone" document. Returns the draft only —
 * nothing is saved. The admin reviews it and saves it through
 * POST /api/ai/knowledge.
 */
export async function POST() {
  try {
    const { supabase, accountId, userId } = await requireRole('admin')
    // Each call is one large request on the account's own provider key.
    const limit = checkRateLimit(`ai-learn:${userId}`, { limit: 3, windowMs: 10 * 60_000 })
    if (!limit.success) return rateLimitResponse(limit)

    const config = await loadAiConfig(supabase, accountId, { requireActive: false }).catch(
      () => {
        throw new AiError('A chave de IA salva não pôde ser lida. Salve-a de novo em Configurações.', {
          code: 'key_decrypt_failed',
          status: 400,
        })
      },
    )
    if (!config) return bad('Configure a IA (provedor e chave) antes de usar esta função.')

    const { data: conversations, error: convError } = await supabase
      .from('conversations')
      .select('id, contact:contacts(name)')
      .eq('account_id', accountId)
      .order('last_message_at', { ascending: false, nullsFirst: false })
      .limit(LEARN_MAX_CONVERSATIONS)
    if (convError) {
      console.error('[ai/learn] conversations error:', convError)
      return bad('Não foi possível ler as conversas.', 500)
    }
    const ids = (conversations ?? []).map((c) => c.id as string)
    if (ids.length === 0) return bad('Ainda não há conversas no CRM para aprender.')

    const names = new Map<string, string[]>()
    for (const row of conversations ?? []) {
      const contact = (Array.isArray(row.contact) ? row.contact[0] : row.contact) as
        | { name?: string | null }
        | null
      names.set(row.id as string, nameTokens(contact?.name))
    }

    const since = new Date(Date.now() - LEARN_DAYS * 86_400_000).toISOString()
    const { data: messages, error: msgError } = await supabase
      .from('messages')
      .select('conversation_id, sender_type, content_text, ai_generated')
      .in('conversation_id', ids)
      .eq('content_type', 'text')
      .gte('created_at', since)
      .order('created_at', { ascending: true })
      .limit(LEARN_MAX_MESSAGES)
    if (msgError) {
      console.error('[ai/learn] messages error:', msgError)
      return bad('Não foi possível ler as mensagens.', 500)
    }

    const { transcript, conversations: used } = buildLearnTranscript(
      (messages ?? []) as LearnMessage[],
      names,
    )
    if (used < LEARN_MIN_CONVERSATIONS) {
      return bad(
        `Ainda há poucas conversas respondidas pela equipe (${used}). Tente de novo quando houver pelo menos ${LEARN_MIN_CONVERSATIONS}.`,
      )
    }

    const { text, usage } = await generateReply({
      config,
      systemPrompt: LEARN_SYSTEM_PROMPT,
      messages: [{ role: 'user', content: buildLearnUserMessage(transcript) }],
    })
    if (!text.trim()) return bad('A IA não devolveu nenhum texto. Tente de novo.', 502)

    try {
      void logAiUsage(supabaseAdmin(), {
        accountId,
        conversationId: null,
        mode: 'draft',
        provider: config.provider,
        model: config.model,
        usage,
      })
    } catch (logErr) {
      console.error('[ai/learn] usage log skipped:', logErr)
    }

    return NextResponse.json({ draft: text.trim(), conversations_used: used })
  } catch (err) {
    if (err instanceof AiError) {
      return NextResponse.json({ error: err.message, code: err.code }, { status: err.status })
    }
    return toErrorResponse(err)
  }
}
