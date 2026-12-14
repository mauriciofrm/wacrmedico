import { describe, expect, it } from 'vitest'
import { followupText } from './followups'
import {
  buildAgendaPrompt,
  parseBooking,
  withReviewLink,
  type AgendaForAi,
} from './ai-booking'
import { defaultSettings } from './slots'

describe('followupText', () => {
  it('greets by first name and asks about the visit', () => {
    expect(followupText('Maria da Silva', true)).toBe(
      'Olá, Maria! Tudo bem? Queremos saber como foi o seu atendimento na consulta de hoje. Pode nos contar em poucas palavras?',
    )
    expect(followupText('', false)).toContain('Olá! Tudo bem?')
    expect(followupText('João', false)).toContain('na sua última consulta')
  })
})

describe('parseBooking — feedback marker', () => {
  it('reads the classification and hides the marker', () => {
    const good = parseBooking('Que bom saber!\n[[AVALIOU|positiva]]')
    expect(good.feedback).toBe('positive')
    expect(good.text).toBe('Que bom saber!')
    expect(parseBooking('Sinto muito.\n[[AVALIOU|negativa]]').feedback).toBe('negative')
  })

  it('strips a malformed marker without classifying', () => {
    const r = parseBooking('Obrigada! [[AVALIOU|talvez]]')
    expect(r.feedback).toBeNull()
    expect(r.text).toBe('Obrigada!')
  })
})

describe('withReviewLink', () => {
  const link = 'https://g.page/r/abc/review'
  it('appends the link only when it is missing', () => {
    expect(withReviewLink('Obrigada!', link)).toBe(
      `Obrigada!\n\nSe puder, deixe a sua avaliação no Google: ${link}`,
    )
    expect(withReviewLink(`Avalie aqui: ${link}`, link)).toBe(`Avalie aqui: ${link}`)
    expect(withReviewLink('Obrigada!', '')).toBe('Obrigada!')
  })
})

describe('buildAgendaPrompt — feedback', () => {
  const base: AgendaForAi = {
    settings: {
      ...defaultSettings(),
      followupEnabled: true,
      reviewLink: 'https://g.page/r/abc/review',
    },
    free: [],
    upcoming: [],
    pendingConfirmation: null,
    pendingFeedback: { id: 'a1', label: 'segunda-feira, 07/12/2026 às 09:00' },
    now: new Date('2026-12-07T18:00:00Z'),
  }

  it('teaches the feedback markers and carries the review link', () => {
    const prompt = buildAgendaPrompt(base)
    expect(prompt).toContain('[[AVALIOU|positiva]]')
    expect(prompt).toContain('[[AVALIOU|negativa]]')
    expect(prompt).toContain('https://g.page/r/abc/review')
  })

  it('says nothing about feedback when no question is pending', () => {
    expect(buildAgendaPrompt({ ...base, pendingFeedback: null })).not.toContain('AVALIOU')
  })
})
