import { describe, expect, it } from 'vitest'
import {
  attemptBucket,
  attemptLine,
  chunk,
  cleanPipelineMoves,
  daysAgoLabel,
  summarizeAttempts,
  type AttemptRow,
} from './attempts'

const row = (
  deal_id: string,
  created_at: string,
  made_by: AttemptRow['made_by'] = 'equipe',
  channel: AttemptRow['channel'] = 'whatsapp',
): AttemptRow => ({ deal_id, created_at, made_by, channel })

describe('summarizeAttempts', () => {
  it('counts per deal and remembers the latest', () => {
    const map = summarizeAttempts([
      row('a', '2026-12-10T10:00:00Z'),
      row('a', '2026-12-15T10:00:00Z', 'agente', 'whatsapp'),
      row('a', '2026-12-12T10:00:00Z', 'equipe', 'ligacao'),
      row('b', '2026-12-11T10:00:00Z'),
    ])
    expect(map.get('a')).toMatchObject({
      count: 3,
      byTeam: 2,
      byAgent: 1,
      lastAt: '2026-12-15T10:00:00Z',
      lastBy: 'agente',
    })
    expect(map.get('b')?.count).toBe(1)
    expect(map.get('c')).toBeUndefined()
  })
})

describe('attemptBucket', () => {
  const s = (count: number) =>
    summarizeAttempts(
      Array.from({ length: count }, (_, i) => row('a', `2026-12-1${i}T10:00:00Z`)),
    ).get('a')

  it('sorts by the number of attempts', () => {
    expect(attemptBucket(undefined, null)).toBe('none')
    expect(attemptBucket(s(1), null)).toBe('one')
    expect(attemptBucket(s(2), null)).toBe('two')
    expect(attemptBucket(s(3), null)).toBe('three')
    expect(attemptBucket(s(6), null)).toBe('more')
  })

  it('moves to "replied" only when the contact wrote after the last attempt', () => {
    expect(attemptBucket(s(2), '2026-12-09T10:00:00Z')).toBe('two')
    expect(attemptBucket(s(2), '2026-12-11T12:00:00Z')).toBe('replied')
    expect(attemptBucket(undefined, '2026-12-11T12:00:00Z')).toBe('none')
  })
})

describe('labels', () => {
  const now = new Date('2026-12-19T15:00:00Z')

  it('says how long ago', () => {
    expect(daysAgoLabel('2026-12-19T09:00:00Z', now)).toBe('hoje')
    expect(daysAgoLabel('2026-12-18T09:00:00Z', now)).toBe('ontem')
    expect(daysAgoLabel('2026-12-15T09:00:00Z', now)).toBe('há 4 dias')
  })

  it('describes the attempts on a card', () => {
    expect(attemptLine(undefined, now)).toBe('Nenhuma tentativa')
    const map = summarizeAttempts([
      row('a', '2026-12-15T09:00:00Z'),
      row('a', '2026-12-18T09:00:00Z', 'agente'),
    ])
    expect(attemptLine(map.get('a'), now)).toBe(
      '2 tentativas · última ontem, WhatsApp (agente de IA)',
    )
  })
})

describe('chunk', () => {
  it('splits a list', () => {
    expect(chunk([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]])
    expect(chunk([], 2)).toEqual([])
  })
})

describe('cleanPipelineMoves', () => {
  const stage = '0b0f1a52-6c1e-4b5e-9a57-0d3a3f1f8c11'

  it('keeps known statuses that point at a stage', () => {
    expect(
      cleanPipelineMoves({ scheduled: stage, done: '', other: stage, confirmed: 'x' }),
    ).toEqual({ scheduled: stage })
  })

  it('reads nothing from a bad value', () => {
    expect(cleanPipelineMoves(null)).toEqual({})
    expect(cleanPipelineMoves([stage])).toEqual({})
  })
})
