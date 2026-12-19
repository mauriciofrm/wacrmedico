import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { checkRateLimit, rateLimitResponse } from '@/lib/rate-limit'
import { sendReminderNow } from '@/lib/agenda/reminders'
import { sendFollowupNow } from '@/lib/agenda/followups'

const NOT_SENT: Record<string, string> = {
  manual:
    'Não foi enviado: o paciente não escreveu nas últimas 24 horas e não há modelo da Meta configurado (ou ele ainda não tem conversa no WhatsApp).',
  failed: 'O envio falhou. Confira se o WhatsApp está conectado.',
}

/**
 * POST /api/agenda/send-now  (agent+)
 * body: { appointment_id, kind: 'reminder' | 'followup' }
 *
 * Send the reminder or the post-visit question for one appointment
 * immediately instead of waiting for the timer.
 */
export async function POST(request: Request) {
  try {
    const { accountId, userId } = await requireRole('agent')
    const limit = checkRateLimit(`agenda-send-now:${userId}`, { limit: 10, windowMs: 60_000 })
    if (!limit.success) return rateLimitResponse(limit)

    const body = await request.json().catch(() => null)
    const appointmentId = typeof body?.appointment_id === 'string' ? body.appointment_id : ''
    const kind = body?.kind
    if (!appointmentId || (kind !== 'reminder' && kind !== 'followup')) {
      return NextResponse.json({ error: 'Pedido inválido.' }, { status: 400 })
    }
    const result =
      kind === 'reminder'
        ? await sendReminderNow(accountId, appointmentId)
        : await sendFollowupNow(accountId, appointmentId)
    if (!result.ok) {
      return NextResponse.json(
        { error: result.error ?? NOT_SENT[result.status ?? ''] ?? 'Não foi possível enviar.' },
        { status: 400 },
      )
    }
    return NextResponse.json({ success: true })
  } catch (err) {
    return toErrorResponse(err)
  }
}
