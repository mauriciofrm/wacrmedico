import { describe, expect, it } from 'vitest'
import {
  blockedStarts,
  busyInterval,
  desiredEvent,
  eventDiffers,
  eventTitle,
  friendlyGoogleError,
  googleEventId,
  GoogleApiError,
  parseServiceAccountKey,
} from './google'
import { defaultSettings, isGoogleBlockReason, zonedToUtc } from './slots'

const TZ = 'America/Sao_Paulo'
const CAL = 'medica@gmail.com'
// Monday 2026-12-14, 07:00 in São Paulo.
const NOW = zonedToUtc('2026-12-14', '07:00', TZ)

const at = (day: string, time: string) => zonedToUtc(day, time, TZ).toISOString()

describe('parseServiceAccountKey', () => {
  it('accepts a service-account key file', () => {
    const key = parseServiceAccountKey(
      JSON.stringify({
        type: 'service_account',
        client_email: 'crm@proj.iam.gserviceaccount.com',
        private_key: '-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----\n',
      }),
    )
    expect(key?.clientEmail).toBe('crm@proj.iam.gserviceaccount.com')
  })

  it('rejects other JSON and plain text', () => {
    expect(parseServiceAccountKey('{"type":"authorized_user","client_email":"a@b.c"}')).toBeNull()
    expect(parseServiceAccountKey('not json')).toBeNull()
  })
})

describe('event for an appointment', () => {
  const appt = {
    id: '3F2504E0-4F89-11D3-9A0C-0305E82C3301',
    patient_name: 'Maria Clara Souza',
    starts_at: at('2026-12-15', '09:00'),
    ends_at: at('2026-12-15', '10:00'),
    location: 'Contagem',
  }

  it('builds an id Google accepts (0-9, a-v only)', () => {
    expect(googleEventId(appt.id)).toMatch(/^[0-9a-v]{5,1024}$/)
  })

  it('puts only as much of the name as asked into the title', () => {
    expect(eventTitle('Maria Clara Souza', 'generic')).toBe('Consulta')
    expect(eventTitle('Maria Clara Souza', 'first_name')).toBe('Consulta - Maria')
    expect(eventTitle('Maria Clara Souza', 'full_name')).toBe('Consulta - Maria Clara Souza')
    expect(eventTitle('  ', 'full_name')).toBe('Consulta')
  })

  it('sees no difference against itself, even with another time format', () => {
    const wanted = desiredEvent(appt, 'first_name', TZ, 'acc')
    const onGoogle = {
      ...wanted,
      start: { dateTime: '2026-12-15T09:00:00-03:00' },
      end: { dateTime: '2026-12-15T10:00:00-03:00' },
      location: 'Contagem',
    }
    expect(eventDiffers(onGoogle, wanted)).toBe(false)
  })

  it('notices a moved, renamed or deleted event', () => {
    const wanted = desiredEvent(appt, 'first_name', TZ, 'acc')
    expect(
      eventDiffers({ ...wanted, start: { dateTime: at('2026-12-15', '11:00') } }, wanted),
    ).toBe(true)
    expect(eventDiffers({ ...wanted, summary: 'Outra coisa' }, wanted)).toBe(true)
    expect(eventDiffers({ ...wanted, status: 'cancelled' }, wanted)).toBe(true)
  })
})

describe('busyInterval', () => {
  const timed = {
    summary: 'Dentista',
    start: { dateTime: at('2026-12-15', '09:30') },
    end: { dateTime: at('2026-12-15', '10:30') },
  }

  it('keeps a normal event and labels it', () => {
    expect(busyInterval(timed, TZ, CAL)?.label).toBe('Google Agenda: Dentista')
  })

  it('hides the title of a private event', () => {
    expect(busyInterval({ ...timed, visibility: 'private' }, TZ, CAL)?.label).toBe('Google Agenda')
  })

  it('ignores events that do not keep her busy', () => {
    expect(busyInterval({ ...timed, transparency: 'transparent' }, TZ, CAL)).toBeNull()
    expect(busyInterval({ ...timed, status: 'cancelled' }, TZ, CAL)).toBeNull()
    expect(busyInterval({ ...timed, eventType: 'birthday' }, TZ, CAL)).toBeNull()
    expect(
      busyInterval(
        { ...timed, attendees: [{ email: CAL, responseStatus: 'declined' }] },
        TZ,
        CAL,
      ),
    ).toBeNull()
  })

  it('reads an all-day event as the whole clinic day', () => {
    const busy = busyInterval(
      { start: { date: '2026-12-16' }, end: { date: '2026-12-17' } },
      TZ,
      CAL,
    )
    expect(busy?.start).toBe(zonedToUtc('2026-12-16', '00:00', TZ).getTime())
    expect(busy?.end).toBe(zonedToUtc('2026-12-17', '00:00', TZ).getTime())
  })
})

describe('blockedStarts', () => {
  // Default schedule: Mon-Fri 08:00-18:00, 60-minute slots, lunch 12-13.
  const settings = defaultSettings()
  const run = (events: Parameters<typeof blockedStarts>[0]['events']) =>
    blockedStarts({ events, settings, overrides: [], calendarId: CAL, now: NOW, days: 30 })
  const ms = (day: string, time: string) => zonedToUtc(day, time, TZ).getTime()

  it('closes every slot the event overlaps, and only those', () => {
    const blocked = run([
      {
        summary: 'Dentista',
        start: { dateTime: at('2026-12-15', '09:30') },
        end: { dateTime: at('2026-12-15', '10:30') },
      },
    ])
    expect([...blocked.keys()].sort()).toEqual([ms('2026-12-15', '09:00'), ms('2026-12-15', '10:00')])
    expect(blocked.get(ms('2026-12-15', '09:00'))).toBe('Google Agenda: Dentista')
  })

  it('does not close the slot that starts when the event ends', () => {
    const blocked = run([
      {
        start: { dateTime: at('2026-12-15', '09:00') },
        end: { dateTime: at('2026-12-15', '10:00') },
      },
    ])
    expect([...blocked.keys()]).toEqual([ms('2026-12-15', '09:00')])
  })

  it('closes the whole day for a busy all-day event', () => {
    const blocked = run([{ start: { date: '2026-12-16' }, end: { date: '2026-12-17' } }])
    // 08-12 and 13-18 = 9 slots.
    expect(blocked.size).toBe(9)
  })

  it('leaves the day open for an all-day event marked as free', () => {
    const blocked = run([
      { transparency: 'transparent', start: { date: '2026-12-16' }, end: { date: '2026-12-17' } },
    ])
    expect(blocked.size).toBe(0)
  })

  it('skips slots already in the past and days the clinic is closed', () => {
    const blocked = run([
      // Earlier today, already over.
      { start: { dateTime: at('2026-12-14', '05:00') }, end: { dateTime: at('2026-12-14', '06:00') } },
      // A Saturday.
      { start: { dateTime: at('2026-12-19', '09:00') }, end: { dateTime: at('2026-12-19', '10:00') } },
    ])
    expect(blocked.size).toBe(0)
  })
})

describe('messages', () => {
  it('recognises blocks made by the link', () => {
    expect(isGoogleBlockReason('Google Agenda: Dentista')).toBe(true)
    expect(isGoogleBlockReason('Almoço')).toBe(false)
    expect(isGoogleBlockReason(null)).toBe(false)
  })

  it('explains a calendar that was not shared', () => {
    const msg = friendlyGoogleError(new GoogleApiError(404, 'notFound', 'Not Found'), 'crm@x.iam')
    expect(msg).toContain('compartilhada')
    expect(msg).toContain('crm@x.iam')
  })

  it('explains a read-only share', () => {
    expect(friendlyGoogleError(new GoogleApiError(403, 'forbidden', 'Forbidden'))).toContain(
      'Fazer alterações e ver todos os detalhes dos eventos',
    )
  })
})
