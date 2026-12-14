import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { checkRateLimit, rateLimitResponse } from '@/lib/rate-limit'
import { syncGoogleCalendar } from '@/lib/agenda/google'

/**
 * POST /api/agenda/google/sync  (agent+)
 *
 * Run the Google Calendar sync for the caller's account right now.
 * The Agenda screen calls it after an appointment is saved or
 * cancelled, so the doctor's phone shows the change without waiting
 * for the timer. Does nothing when the link is off.
 */
export async function POST() {
  try {
    const { accountId } = await requireRole('agent')
    const limit = checkRateLimit(`agenda-google-sync:${accountId}`, {
      limit: 30,
      windowMs: 60_000,
    })
    if (!limit.success) return rateLimitResponse(limit)
    return NextResponse.json(await syncGoogleCalendar(accountId))
  } catch (err) {
    return toErrorResponse(err)
  }
}
