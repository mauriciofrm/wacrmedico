import { NextResponse } from 'next/server'
import { getCurrentAccount, requireRole, toErrorResponse } from '@/lib/auth/account'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { cleanSchedule } from '@/lib/ai/schedule'

const SETUP_HINT = 'Falta executar o arquivo horarios-do-agente.sql no SQL Editor do Supabase.'

/**
 * GET /api/ai/schedule
 *
 * The days and hours in which the AI auto-reply answers. `available`
 * is false when the database has not run migration 070 yet;
 * `configured` is false when the account has no AI set up.
 */
export async function GET() {
  try {
    const { supabase, accountId } = await getCurrentAccount()
    const { data, error } = await supabase
      .from('ai_configs')
      .select('auto_reply_schedule')
      .eq('account_id', accountId)
      .maybeSingle()
    if (error) return NextResponse.json({ available: false, configured: false })
    return NextResponse.json({
      available: true,
      configured: Boolean(data),
      schedule: cleanSchedule(data?.auto_reply_schedule),
    })
  } catch (err) {
    return toErrorResponse(err)
  }
}

/** POST /api/ai/schedule  (admin+) — body: { schedule } */
export async function POST(request: Request) {
  try {
    const { supabase, accountId, userId } = await requireRole('admin')
    const limit = checkRateLimit(`ai-schedule:${userId}`, RATE_LIMITS.adminAction)
    if (!limit.success) return rateLimitResponse(limit)

    const body = await request.json().catch(() => null)
    const schedule = cleanSchedule(body?.schedule)
    const { data, error } = await supabase
      .from('ai_configs')
      .update({ auto_reply_schedule: schedule })
      .eq('account_id', accountId)
      .select('account_id')
    if (error) {
      return NextResponse.json(
        { error: error.code === 'PGRST204' ? SETUP_HINT : 'Não foi possível salvar os horários.' },
        { status: error.code === 'PGRST204' ? 400 : 500 },
      )
    }
    if (!data || data.length === 0) {
      return NextResponse.json(
        { error: 'Salve primeiro a configuração do agente de IA (provedor e chave).' },
        { status: 400 },
      )
    }
    return NextResponse.json({ success: true, schedule })
  } catch (err) {
    return toErrorResponse(err)
  }
}
