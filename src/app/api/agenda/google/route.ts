import { NextResponse } from 'next/server'
import { getCurrentAccount, requireRole, toErrorResponse } from '@/lib/auth/account'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { supabaseAdmin } from '@/lib/ai/admin-client'
import { encrypt, decrypt } from '@/lib/whatsapp/encryption'
import {
  friendlyGoogleError,
  parseServiceAccountKey,
  syncGoogleCalendar,
  testGoogleConnection,
  type ServiceAccountKey,
} from '@/lib/agenda/google'

const SETUP_HINT = 'Falta executar o arquivo google-agenda.sql no SQL Editor do Supabase.'
const TITLE_MODES = ['generic', 'first_name', 'full_name']

function bad(message: string, status = 400) {
  return NextResponse.json({ error: message }, { status })
}

/** 42P01 / PGRST205 = the table from migration 065 is not there yet. */
function missingTable(error: { code?: string } | null): boolean {
  return error?.code === '42P01' || error?.code === 'PGRST205'
}

/**
 * GET /api/agenda/google
 *
 * Any member may read the state of the link. The key itself is never
 * returned — only whether one is stored and which service account it
 * belongs to (that address is what the calendar gets shared with).
 */
export async function GET() {
  try {
    const { accountId } = await getCurrentAccount()
    const { data, error } = await supabaseAdmin()
      .from('agenda_google')
      .select('enabled, calendar_id, title_mode, client_email, private_key_enc, last_sync_at, last_error')
      .eq('account_id', accountId)
      .maybeSingle()
    if (error) {
      if (missingTable(error)) return NextResponse.json({ available: false })
      console.error('[agenda/google GET]', error)
      return bad('Não foi possível carregar a ligação com o Google.', 500)
    }
    return NextResponse.json({
      available: true,
      enabled: Boolean(data?.enabled),
      calendar_id: data?.calendar_id ?? '',
      title_mode: data?.title_mode ?? 'first_name',
      client_email: data?.client_email ?? '',
      has_key: Boolean(data?.private_key_enc),
      last_sync_at: data?.last_sync_at ?? null,
      last_error: data?.last_error ?? null,
    })
  } catch (err) {
    return toErrorResponse(err)
  }
}

/**
 * POST /api/agenda/google  (admin+)
 *
 * Body: { enabled, calendar_id, title_mode, key_json? }. `key_json` is
 * the content of the service-account key file and is sent only when a
 * new one is chosen; otherwise the stored key is reused. Turning the
 * link on is refused unless Google accepts the key and the calendar
 * can be written to.
 */
export async function POST(request: Request) {
  try {
    const { accountId, userId } = await requireRole('admin')
    const limit = checkRateLimit(`agenda-google:${userId}`, RATE_LIMITS.adminAction)
    if (!limit.success) return rateLimitResponse(limit)

    const body = await request.json().catch(() => null)
    if (!body || typeof body !== 'object') return bad('Pedido inválido.')

    const enabled = body.enabled === true
    const calendarId = typeof body.calendar_id === 'string' ? body.calendar_id.trim() : ''
    const titleMode = TITLE_MODES.includes(body.title_mode) ? body.title_mode : 'first_name'
    const keyJson = typeof body.key_json === 'string' ? body.key_json : ''

    const db = supabaseAdmin()
    const { data: existing, error: loadError } = await db
      .from('agenda_google')
      .select('client_email, private_key_enc')
      .eq('account_id', accountId)
      .maybeSingle()
    if (loadError) {
      if (missingTable(loadError)) return bad(SETUP_HINT)
      console.error('[agenda/google POST] load', loadError)
      return bad('Não foi possível salvar.', 500)
    }

    let key: ServiceAccountKey | null = null
    let privateKeyEnc: string | null = existing?.private_key_enc ?? null
    if (keyJson) {
      key = parseServiceAccountKey(keyJson)
      if (!key) {
        return bad(
          'Esse arquivo não é uma chave de conta de serviço do Google. Use o arquivo .json baixado em "Chaves" no Google Cloud.',
        )
      }
      privateKeyEnc = encrypt(key.privateKey)
    } else if (existing?.private_key_enc && existing.client_email) {
      key = {
        clientEmail: existing.client_email,
        privateKey: decrypt(existing.private_key_enc),
      }
    }

    if (enabled) {
      if (!key) return bad('Envie o arquivo da chave do Google.')
      if (!calendarId) return bad('Preencha o e-mail da agenda do Google.')
      try {
        await testGoogleConnection(key, calendarId)
      } catch (err) {
        return bad(friendlyGoogleError(err, key.clientEmail))
      }
    }

    const { error: saveError } = await db.from('agenda_google').upsert(
      {
        account_id: accountId,
        enabled,
        calendar_id: calendarId || null,
        title_mode: titleMode,
        client_email: key?.clientEmail ?? null,
        private_key_enc: privateKeyEnc,
        last_error: null,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'account_id' },
    )
    if (saveError) {
      console.error('[agenda/google POST] save', saveError)
      return bad('Não foi possível salvar.', 500)
    }

    if (!enabled) {
      // Slots closed by the link reopen as soon as it is turned off.
      await db
        .from('agenda_blocked_slots')
        .delete()
        .eq('account_id', accountId)
        .eq('source', 'google')
        .gte('starts_at', new Date().toISOString())
      return NextResponse.json({ saved: true, client_email: key?.clientEmail ?? '' })
    }

    const sync = await syncGoogleCalendar(accountId)
    return NextResponse.json({ saved: true, client_email: key?.clientEmail ?? '', sync })
  } catch (err) {
    return toErrorResponse(err)
  }
}
