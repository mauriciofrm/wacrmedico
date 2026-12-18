import { describe, expect, it } from 'vitest'
import { buildLearnTranscript, nameTokens, redact, type LearnMessage } from './learn'

const msg = (
  conversation_id: string,
  sender_type: LearnMessage['sender_type'],
  content_text: string,
  ai_generated = false,
): LearnMessage => ({ conversation_id, sender_type, content_text, ai_generated })

describe('nameTokens', () => {
  it('keeps the words worth masking', () => {
    expect(nameTokens('Maria Clara de Souza')).toEqual(['Maria', 'Clara', 'Souza'])
    expect(nameTokens('Ana dos Santos')).toEqual(['Ana', 'Santos'])
    expect(nameTokens(null)).toEqual([])
  })
})

describe('redact', () => {
  it('removes phones, e-mails, links and documents', () => {
    const out = redact(
      'Meu número é (31) 99999-0000, e-mail maria@exemplo.com, CPF 123.456.789-09, veja https://x.com/a',
    )
    expect(out).not.toMatch(/99999|maria@|123\.456|https/)
    expect(out).toContain('[número]')
    expect(out).toContain('[e-mail]')
    expect(out).toContain('[link]')
  })

  it('keeps prices and times', () => {
    expect(redact('A consulta custa R$ 450,00 e é às 14:30')).toBe(
      'A consulta custa R$ 450,00 e é às 14:30',
    )
  })

  it('masks the contact name without touching other words', () => {
    expect(redact('Oi, aqui é a Mariana, filha da Ana. Anamnese amanhã?', ['Ana'])).toBe(
      'Oi, aqui é a Mariana, filha da [paciente]. Anamnese amanhã?',
    )
    expect(redact('ANA confirmou', ['Ana'])).toBe('[paciente] confirmou')
  })
})

describe('buildLearnTranscript', () => {
  it('uses only conversations a person answered', () => {
    const { transcript, conversations } = buildLearnTranscript(
      [
        msg('a', 'customer', 'Qual o valor da consulta?'),
        msg('a', 'agent', 'A consulta custa R$ 450,00.'),
        msg('b', 'customer', 'Tem horário?'),
        msg('b', 'bot', 'Temos sim!', true),
        msg('c', 'agent', 'Lembrete enviado'),
      ],
      new Map(),
    )
    expect(conversations).toBe(1)
    expect(transcript).toContain('Paciente: Qual o valor da consulta?')
    expect(transcript).toContain('Atendente: A consulta custa R$ 450,00.')
    expect(transcript).not.toContain('Temos sim')
    expect(transcript).not.toContain('Lembrete')
  })

  it('leaves out what the AI wrote inside a human conversation', () => {
    const { transcript } = buildLearnTranscript(
      [
        msg('a', 'customer', 'Oi'),
        msg('a', 'bot', 'Resposta da IA', true),
        msg('a', 'agent', 'Bom dia!'),
      ],
      new Map(),
    )
    expect(transcript).not.toContain('Resposta da IA')
  })

  it('masks the name of the conversation contact', () => {
    const { transcript } = buildLearnTranscript(
      [msg('a', 'customer', 'Sou a Joana Prado'), msg('a', 'agent', 'Olá Joana!')],
      new Map([['a', ['Joana', 'Prado']]]),
    )
    expect(transcript).not.toMatch(/Joana|Prado/)
  })

  it('stops at the size cap', () => {
    const many: LearnMessage[] = []
    for (let i = 0; i < 20; i++) {
      many.push(msg(`c${i}`, 'customer', 'p'.repeat(100)), msg(`c${i}`, 'agent', 'r'.repeat(100)))
    }
    const { transcript, conversations } = buildLearnTranscript(many, new Map(), 1000)
    expect(conversations).toBeLessThan(20)
    expect(transcript.length).toBeLessThanOrEqual(1000)
  })
})
