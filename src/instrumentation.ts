// Runs once when the Next.js server boots. The container has no
// external scheduler, so the appointment reminders tick from here.

const REMINDER_INTERVAL_MS = 10 * 60_000
const FIRST_RUN_DELAY_MS = 60_000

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
}
