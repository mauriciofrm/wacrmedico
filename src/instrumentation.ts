// Runs once when the Next.js server boots. The container has no
// external scheduler, so the appointment reminders tick from here.

const REMINDER_INTERVAL_MS = 10 * 60_000
const FIRST_RUN_DELAY_MS = 60_000
const GOOGLE_INTERVAL_MS = 5 * 60_000

export async function register() {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return
  // Needs the service-role key; without it (build, local preview)
  // there is nothing to do.
  if (!process.env.SUPABASE_SERVICE_ROLE_KEY || !process.env.NEXT_PUBLIC_SUPABASE_URL) return

  const g = globalThis as { __agendaReminderTimer?: ReturnType<typeof setInterval> }
  if (g.__agendaReminderTimer) return

  const tick = async () => {
    try {
      const { runAppointmentReminders } = await import('@/lib/agenda/reminders')
      await runAppointmentReminders()
    } catch (err) {
      console.error('[agenda] reminder pass failed:', err)
    }
    try {
      const { runPostVisitFollowups } = await import('@/lib/agenda/followups')
      await runPostVisitFollowups()
    } catch (err) {
      console.error('[agenda] follow-up pass failed:', err)
    }
  }
  g.__agendaReminderTimer = setInterval(tick, REMINDER_INTERVAL_MS)
  setTimeout(tick, FIRST_RUN_DELAY_MS)

  // Google Calendar runs on its own, shorter beat: a block the doctor
  // adds on her phone should close the slot here within minutes.
  const googleTick = async () => {
    try {
      const { runGoogleCalendarSync } = await import('@/lib/agenda/google')
      await runGoogleCalendarSync()
    } catch (err) {
      console.error('[agenda] Google Calendar pass failed:', err)
    }
  }
  setInterval(googleTick, GOOGLE_INTERVAL_MS)
  setTimeout(googleTick, FIRST_RUN_DELAY_MS + 30_000)
}
