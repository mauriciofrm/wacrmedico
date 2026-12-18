import crypto from 'crypto'
import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { supabaseAdmin } from '@/lib/ai/admin-client'
import { encrypt, decrypt } from '@/lib/whatsapp/encryption'
import {
  MetaApiError,
  exchangeSignupCode,
  getPhonePlatformInfo,
  listWabaPhoneNumbers,
  requestBusinessAppSync,
  subscribeWabaToApp,
  verifyPhoneNumber,
} from '@/lib/whatsapp/meta-api'
import { ES_GRAPH_VERSION, embeddedSignupEnv } from '@/lib/whatsapp/coexistence'
import { isNumericMetaId } from '@/lib/whatsapp/waba-pairing'

const SETUP_HINT = 'Falta executar o arquivo whatsapp-coexistencia.sql no SQL Editor do Supabase.'

function bad(message: string, status = 400, extra: Record<string, unknown> = {}) {
  return NextResponse.json({ error: message, ...extra }, { status })
}

/** What Meta said, in a form the clinic can read or pass on. */
function metaText(err: unknown): string {
  if (err instanceof MetaApiError) {
    const code = err.code ? ` (código ${err.code}${err.subcode ? `/${err.subcode}` : ''})` : ''
    return `${err.details || err.message}${code}`
  }
  return err instanceof Error ? err.message : 'erro desconhecido'
}

/** Public address of this deployment, for the webhook override. */
function publicOrigin(request: Request): string {
  const explicit = process.env.NEXT_PUBLIC_SITE_URL?.trim()
  if (explicit) return explicit.replace(/\/+$/, '')
  const host = request.headers.get('x-forwarded-host')?.split(',')[0]?.trim()
  const proto = request.headers.get('x-forwarded-proto')?.split(',')[0]?.trim() || 'https'
  if (host) return `${proto}://${host}`
  return new URL(request.url).origin
}

/**
 * GET /api/whatsapp/embedded-signup  (admin+)
 *
 * What the browser needs to open Meta's Embedded Signup: the app id
 * and the Facebook Login for Business configuration id. Neither is a
 * secret. `available: false` when the deployment was not given them.
 */
export async function GET() {
  try {
    await requireRole('admin')
    const env = embeddedSignupEnv()
    if (!env) return NextResponse.json({ available: false })
    return NextResponse.json({
      available: true,
      app_id: env.appId,
      config_id: env.configId,
      graph_version: ES_GRAPH_VERSION,
    })
  } catch (err) {
    return toErrorResponse(err)
  }
}

/**
 * POST /api/whatsapp/embedded-signup  (admin+)
 *
 * Body: { code, waba_id, phone_number_id?, business_id?, import_phone_data? }
 * — what the Embedded Signup popup returned.
 *
 * Connects a number that stays in use on the WhatsApp Business app:
 *   1. trade the code for the clinic's business token;
 *   2. find and check the number;
 *   3. save the connection (never /register: the phone app already
 *      holds the registration, and registering would log it out);
 *   4. subscribe the WABA, sending its webhooks to THIS deployment —
 *      the Meta app may also serve another system;
 *   5. optionally ask the phone for its contacts and recent chats.
 */
export async function POST(request: Request) {
  try {
    const { accountId, userId } = await requireRole('admin')
    const limit = checkRateLimit(`whatsapp-admin:${userId}`, RATE_LIMITS.whatsappAdmin)
    if (!limit.success) return rateLimitResponse(limit)

    const env = embeddedSignupEnv()
    if (!env) {
      return bad(
        'A conexão pelo cadastro da Meta não está configurada neste servidor (faltam META_ES_APP_ID, META_ES_APP_SECRET e META_ES_CONFIG_ID).',
      )
    }

    const body = await request.json().catch(() => null)
    const code = typeof body?.code === 'string' ? body.code.trim() : ''
    const wabaId = typeof body?.waba_id === 'string' ? body.waba_id.trim() : ''
    let phoneNumberId = typeof body?.phone_number_id === 'string' ? body.phone_number_id.trim() : ''
    const businessId = typeof body?.business_id === 'string' ? body.business_id.trim() : ''
    const importPhoneData = body?.import_phone_data === true
    if (!code) return bad('A Meta não devolveu o código de autorização. Tente conectar de novo.')
    if (!isNumericMetaId(wabaId)) {
      return bad('A Meta não informou a conta do WhatsApp Business. Tente conectar de novo.')
    }
    if (phoneNumberId && !isNumericMetaId(phoneNumberId)) phoneNumberId = ''

    // 1. Business token.
    let accessToken: string
    try {
      accessToken = await exchangeSignupCode({
        appId: env.appId,
        appSecret: env.appSecret,
        code,
      })
    } catch (err) {
      console.error('[embedded-signup] code exchange failed:', err)
      return bad(
        `A Meta recusou a autorização: ${metaText(err)}. O código vale 5 minutos; tente conectar de novo.`,
      )
    }

    // 2. The number.
    let numbers
    try {
      numbers = await listWabaPhoneNumbers({ wabaId, accessToken })
    } catch (err) {
      return bad(`Não foi possível ler os números da conta: ${metaText(err)}`, 502)
    }
    if (!phoneNumberId) {
      if (numbers.length !== 1) {
        return bad(
          numbers.length === 0
            ? 'A conta do WhatsApp Business não tem nenhum número.'
            : 'A conta tem mais de um número e a Meta não informou qual foi conectado. Tente de novo.',
        )
      }
      phoneNumberId = numbers[0].id
    } else if (!numbers.some((n) => n.id === phoneNumberId)) {
      return bad('O número informado pela Meta não pertence a essa conta do WhatsApp Business.')
    }

    const db = supabaseAdmin()
    const { data: claimed, error: claimedError } = await db
      .from('whatsapp_config')
      .select('account_id')
      .eq('phone_number_id', phoneNumberId)
      .neq('account_id', accountId)
      .maybeSingle()
    if (claimedError) return bad('Não foi possível validar o número.', 500)
    if (claimed) return bad('Esse número já está ligado a outra conta deste CRM.', 409)

    let phoneInfo
    let platform = { isOnBizApp: false, platformType: null as string | null }
    try {
      phoneInfo = await verifyPhoneNumber({ phoneNumberId, accessToken })
      platform = await getPhonePlatformInfo({ phoneNumberId, accessToken }).catch(() => platform)
    } catch (err) {
      return bad(`A Meta não confirmou o número: ${metaText(err)}`, 502)
    }

    // 3. Save. The verify token goes in first: Meta checks the webhook
    // address in step 4 by presenting it, and the webhook route looks
    // it up in this table.
    const { data: existing } = await db
      .from('whatsapp_config')
      .select('id, verify_token')
      .eq('account_id', accountId)
      .maybeSingle()
    let verifyToken = ''
    if (existing?.verify_token) {
      try {
        verifyToken = decrypt(existing.verify_token)
      } catch {
        verifyToken = ''
      }
    }
    if (!verifyToken) verifyToken = crypto.randomBytes(24).toString('hex')

    const now = new Date().toISOString()
    const row = {
      phone_number_id: phoneNumberId,
      waba_id: wabaId,
      access_token: encrypt(accessToken),
      verify_token: encrypt(verifyToken),
      status: 'connected',
      connected_at: now,
      // Already registered by the phone app.
      registered_at: now,
      last_registration_error: null,
      updated_at: now,
    }
    const { error: saveError } = existing
      ? await db.from('whatsapp_config').update(row).eq('account_id', accountId)
      : await db.from('whatsapp_config').insert({ account_id: accountId, user_id: userId, ...row })
    if (saveError) {
      console.error('[embedded-signup] save failed:', saveError)
      return bad('Não foi possível salvar a conexão.', 500)
    }

    // 4. Webhooks for this WABA come here, whatever the app's default is.
    const callbackUri = `${publicOrigin(request)}/api/whatsapp/webhook`
    try {
      await subscribeWabaToApp({
        wabaId,
        accessToken,
        override: { callbackUri, verifyToken },
      })
    } catch (err) {
      console.error('[embedded-signup] subscribe failed:', err)
      const message = `A Meta não aceitou enviar as mensagens para ${callbackUri}: ${metaText(err)}`
      await db
        .from('whatsapp_config')
        .update({ status: 'disconnected', connected_at: null, last_registration_error: message })
        .eq('account_id', accountId)
      return bad(message, 502)
    }
    await db
      .from('whatsapp_config')
      .update({ subscribed_apps_at: new Date().toISOString() })
      .eq('account_id', accountId)

    // Columns from migration 066. Without them the number still works;
    // only the coexistence extras (and the right app id for template
    // media) are missing, so say so instead of failing.
    const warnings: string[] = []
    const { error: flagsError } = await db
      .from('whatsapp_config')
      .update({
        coexistence: platform.isOnBizApp,
        onboarded_via: 'embedded_signup',
        business_id: businessId || null,
        coexistence_import: importPhoneData,
      })
      .eq('account_id', accountId)
    if (flagsError) warnings.push(SETUP_HINT)

    // 5. Contacts first, then history — Meta's order. Each can be asked
    // once, within 24 hours of the onboarding.
    let importRequested = false
    if (importPhoneData && platform.isOnBizApp && !flagsError) {
      try {
        await requestBusinessAppSync({ phoneNumberId, accessToken, syncType: 'smb_app_state_sync' })
        await requestBusinessAppSync({ phoneNumberId, accessToken, syncType: 'history' })
        importRequested = true
      } catch (err) {
        console.error('[embedded-signup] app data sync failed:', err)
        warnings.push(`A importação de contatos e conversas não foi iniciada: ${metaText(err)}`)
      }
    }

    return NextResponse.json({
      success: true,
      phone_info: phoneInfo,
      coexistence: platform.isOnBizApp,
      import_requested: importRequested,
      webhook_url: callbackUri,
      warnings,
    })
  } catch (err) {
    return toErrorResponse(err)
  }
}
