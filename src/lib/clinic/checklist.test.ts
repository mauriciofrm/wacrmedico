import { describe, expect, it } from 'vitest'
import { DEFAULT_CHECKLISTS, isOverdue, liveLine, moveItem, shortTime } from './checklist'

describe('moveItem', () => {
  it('moves one step and stops at the ends', () => {
    expect(moveItem(['a', 'b', 'c'], 'b', -1)).toEqual(['b', 'a', 'c'])
    expect(moveItem(['a', 'b', 'c'], 'b', 1)).toEqual(['a', 'c', 'b'])
    expect(moveItem(['a', 'b', 'c'], 'a', -1)).toEqual(['a', 'b', 'c'])
    expect(moveItem(['a', 'b', 'c'], 'c', 1)).toEqual(['a', 'b', 'c'])
    expect(moveItem(['a', 'b'], 'x', 1)).toEqual(['a', 'b'])
  })
})

describe('isOverdue', () => {
  it('is overdue only after the hour, when not done', () => {
    expect(isOverdue('10:00:00', '10:01', false)).toBe(true)
    expect(isOverdue('10:00:00', '10:00', false)).toBe(false)
    expect(isOverdue('10:00', '09:30', false)).toBe(false)
    expect(isOverdue('10:00', '18:00', true)).toBe(false)
    expect(isOverdue(null, '18:00', false)).toBe(false)
  })
})

describe('shortTime', () => {
  it('keeps hours and minutes', () => {
    expect(shortTime('09:05:00')).toBe('09:05')
    expect(shortTime('')).toBe('')
    expect(shortTime(null)).toBe('')
  })
})

describe('liveLine', () => {
  it('agrees in number', () => {
    expect(liveLine('unconfirmed_tomorrow', 0)).toContain('todas')
    expect(liveLine('unconfirmed_tomorrow', 1)).toContain('1 consulta de amanhã')
    expect(liveLine('unanswered_chats', 3)).toContain('3 conversas')
    expect(liveLine('visits_not_closed', 2)).toContain('2 consultas de hoje')
  })
})

describe('DEFAULT_CHECKLISTS', () => {
  it('has no repeated item in a list', () => {
    for (const list of Object.values(DEFAULT_CHECKLISTS)) {
      const titles = list.map((i) => i.title.toLowerCase())
      expect(new Set(titles).size).toBe(titles.length)
    }
  })
})
