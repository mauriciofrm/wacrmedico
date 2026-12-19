import { describe, expect, it } from 'vitest'
import { reminderText, renderReminderMessage, whenLabel } from './reminders'
import { buildAgendaPrompt, parseBooking, type AgendaForAi } from './ai-booking'
import { defaultSettings } from './slots'

describe('whenLabel', () => {
  it('names today and tomorrow, and falls back to the weekday', () => {
    expect(whenLabel('2026-12-04', '2026-12-04')).toBe('hoje')
    expect(whenLabel('2026-12-05', '2026-12-04')).toBe('amanhã, 05/12')
    expect(whenLabel('2026-12-07', '2026-12-04')).toBe('segunda-feira, 07/12')
  })
})

describe('reminderText', () => {
  it('greets by first name and asks for a confirmation', () => {
    const text = reminderText({
      patientName: 'Maria da Silva',
      day: '2026-12-05',
      time: '09:00',
      today: '2026-12-04',
      location: 'Online',
    })
    expect(text).toBe(
      'Olá, Maria! Passando para lembrar da sua consulta amanhã, 05/12, às 09:00 (Online). Você confirma a presença?',
    )
  })
})

describe('renderReminderMessage', () => {
  const details = {
    patientName: 'Maria da Silva',
    day: '2026-12-05',
    time: '09:00',
    today: '2026-12-04',
    location: 'Online' as string | null,
  }

  it('fills in the appointment and keeps the line breaks', () => {
    expect(
      renderReminderMessage(
        'Olá, {nome}!\n*Sua consulta é {data}, às {hora}* ({local}).\nVocê confirma?',
        details,
      ),
    ).toBe('Olá, Maria!\n*Sua consulta é amanhã, 05/12, às 09:00* (Online).\nVocê confirma?')
  })

  it('leaves no gap when the appointment has no place', () => {
    expect(
      renderReminderMessage('Consulta {data} às {hora} ({local}). Confirma?', {
        ...details,
        location: null,
      }),
    ).toBe('Consulta amanhã, 05/12 às 09:00. Confirma?')
  })
})

describe('parseBooking — confirmation marker', () => {
  it('detects and strips [[CONFIRMAR]]', () => {
    const r = parseBooking('Obrigada, até amanhã!\n[[CONFIRMAR]]')
    expect(r.confirm).toBe(true)
    expect(r.text).toBe('Obrigada, até amanhã!')
    expect(r.booking).toBeNull()
  })

  it('reports no confirmation on a plain reply, call after call', () => {
    expect(parseBooking('[[CONFIRMAR]]').confirm).toBe(true)
    expect(parseBooking('Tudo bem?').confirm).toBe(false)
    expect(parseBooking('[[CONFIRMAR]]').confirm).toBe(true)
  })
})

describe('buildAgendaPrompt', () => {
  const base: AgendaForAi = {
    settings: { ...defaultSettings(), aiBookingEnabled: false, reminderEnabled: true },
    free: [{ day: '2026-12-07', times: ['09:00'], location: '' }],
    upcoming: ['segunda-feira, 07/12/2026 às 09:00'],
    pendingConfirmation: { id: 'a1', label: 'segunda-feira, 07/12/2026 às 09:00' },
    pendingFeedback: null,
    now: new Date('2026-12-04T15:00:00Z'),
  }

  it('teaches confirmation but not booking when only reminders are on', () => {
    const prompt = buildAgendaPrompt(base)
    expect(prompt).toContain('[[CONFIRMAR]]')
    expect(prompt).not.toContain('[[AGENDAR|')
  })

  it('teaches booking when the bot may book', () => {
    const prompt = buildAgendaPrompt({
      ...base,
      settings: { ...base.settings, aiBookingEnabled: true },
      pendingConfirmation: null,
    })
    expect(prompt).toContain('[[AGENDAR|')
    expect(prompt).not.toContain('[[CONFIRMAR]]')
  })
})
