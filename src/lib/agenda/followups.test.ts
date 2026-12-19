import { describe, expect, it } from 'vitest'
import { followupQuestion, followupText } from './followups'
import {
  buildAgendaPrompt,
  parseBooking,
  withReviewLink,
  type AgendaForAi,
} from './ai-booking'
import {
  cleanReviewMessages,
  defaultSettings,
  pickReviewMessage,
  renderReviewMessage,
} from './slots'

describe('followupText', () => {
  it('greets by first name and asks about the visit', () => {
    expect(followupText('Maria da Silva', true)).toBe(
      'Olá, Maria! Tudo bem? Queremos saber como foi o seu atendimento na consulta de hoje. Pode nos contar em poucas palavras?',
    )
    expect(followupText('', false)).toContain('Olá! Tudo bem?')
    expect(followupText('João', false)).toContain('na sua última consulta')
  })
})

describe('followupQuestion', () => {
  it('uses the clinic text, with the first name and line breaks', () => {
    expect(
      followupQuestion(['Oi, {nome}!\n*Como foi a sua consulta?*'], 'Maria da Silva', true, () => 0),
    ).toBe('Oi, Maria!\n*Como foi a sua consulta?*')
  })

  it('falls back to the built-in question', () => {
    expect(followupQuestion([], 'Maria', true)).toBe(followupText('Maria', true))
    expect(followupQuestion(['  '], 'Maria', false)).toBe(followupText('Maria', false))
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
      reviewMessages: [],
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

  it('leaves the invitation to the clinic when it wrote its own', () => {
    const prompt = buildAgendaPrompt({
      ...base,
      settings: { ...base.settings, reviewMessages: ['Avalie a gente'] },
    })
    expect(prompt).toContain('do NOT ask for a review')
    expect(prompt).not.toContain('https://g.page/r/abc/review')
  })

  it('says nothing about feedback when no question is pending', () => {
    expect(buildAgendaPrompt({ ...base, pendingFeedback: null })).not.toContain('AVALIOU')
  })
})

describe('review invitation texts', () => {
  const link = 'https://g.page/r/abc/review'

  it('keeps line breaks and bold marks as written', () => {
    const text = '*Um convite especial*. ☺️\n*Sua avaliação ajuda outras pessoas*.\n*Agradecemos* ☺️'
    expect(renderReviewMessage(text, link)).toBe(`${text}\n${link}`)
  })

  it('puts the link where {link} is', () => {
    expect(renderReviewMessage('Avalie aqui:\n{link}\nObrigada!', link)).toBe(
      `Avalie aqui:\n${link}\nObrigada!`,
    )
  })

  it('does not repeat a link the text already has', () => {
    expect(renderReviewMessage(`Avalie: ${link}`, link)).toBe(`Avalie: ${link}`)
  })

  it('calls the patient by the first name', () => {
    expect(renderReviewMessage('Olá, {nome}!\nAvalie a gente', '', 'Maria da Silva')).toBe(
      'Olá, Maria!\nAvalie a gente',
    )
    expect(renderReviewMessage('Olá, {nome}!\nAvalie a gente', '', '')).toBe(
      'Olá!\nAvalie a gente',
    )
  })

  it('works without a link', () => {
    expect(renderReviewMessage('Avalie a gente\n{link}', '')).toBe('Avalie a gente')
    expect(renderReviewMessage('Avalie a gente', '')).toBe('Avalie a gente')
  })

  it('normalises Windows line endings', () => {
    expect(renderReviewMessage('a\r\nb', '')).toBe('a\nb')
  })

  it('drops empty texts and keeps at most three', () => {
    expect(cleanReviewMessages(['a', '  ', 'b', 'c', 'd', 5])).toEqual(['a', 'b', 'c'])
    expect(cleanReviewMessages(null)).toEqual([])
  })

  it('alternates between the texts', () => {
    const list = ['um', 'dois', 'três']
    expect(pickReviewMessage(list, () => 0)).toBe('um')
    expect(pickReviewMessage(list, () => 0.5)).toBe('dois')
    expect(pickReviewMessage(list, () => 0.999)).toBe('três')
    expect(pickReviewMessage([], () => 0)).toBe('')
  })
})
