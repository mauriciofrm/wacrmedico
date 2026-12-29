import { describe, expect, it } from 'vitest'
import { cleanNote, daysLate, matchesPending, pendingBucket, pendingWho, type PendingItem } from './pendings'
import { pendingByContact } from './pending'

const item = (over: Partial<PendingItem>): PendingItem => ({
  id: '1',
  contact_id: null,
  patient_name: null,
  description: 'Ligar de volta',
  notes: null,
  due_on: '2026-12-29',
  status: 'open',
  outcome: null,
  closed_at: null,
  ...over,
})

describe('pendingBucket', () => {
  it('sorts open items by their day', () => {
    expect(pendingBucket(item({ due_on: '2026-12-28' }), '2026-12-29')).toBe('late')
    expect(pendingBucket(item({}), '2026-12-29')).toBe('today')
    expect(pendingBucket(item({ due_on: '2027-01-02' }), '2026-12-29')).toBe('soon')
  })
  it('puts done and cancelled items in closed whatever the day', () => {
    expect(pendingBucket(item({ status: 'done', due_on: '2026-01-01' }), '2026-12-29')).toBe('closed')
    expect(pendingBucket(item({ status: 'cancelled' }), '2026-12-29')).toBe('closed')
  })
})

describe('pendingWho / daysLate / matchesPending', () => {
  it('prefers the name written on the item', () => {
    expect(pendingWho(item({ patient_name: 'Typed', contact: { id: 'c', name: 'From CRM' } }))).toBe('Typed')
    expect(pendingWho(item({ patient_name: ' ', contact: { id: 'c', name: 'From CRM' } }))).toBe('From CRM')
    expect(pendingWho(item({}))).toBe('')
  })
  it('counts days across a year change', () => {
    expect(daysLate('2026-12-30', '2027-01-02')).toBe(3)
    expect(daysLate('2027-01-02', '2027-01-02')).toBe(0)
    expect(daysLate('2027-01-05', '2027-01-02')).toBe(0)
  })
  it('ignores accents and case', () => {
    const i = item({ patient_name: 'José', description: 'Enviar relatório' })
    expect(matchesPending(i, 'jose')).toBe(true)
    expect(matchesPending(i, 'RELATORIO')).toBe(true)
    expect(matchesPending(i, 'maria')).toBe(false)
    expect(matchesPending(i, '  ')).toBe(true)
  })
})

describe('cleanNote', () => {
  it('drops tracking codes and keeps the words', () => {
    expect(cleanNote('Criada pela Agenda (paciente novo) [agenda-retorno:ju7slb]')).toBe(
      'Criada pela Agenda (paciente novo)',
    )
    expect(cleanNote('[agenda:9sfs2c]')).toBeNull()
    expect(cleanNote('Ligar [depois das 14h]')).toBe('Ligar [depois das 14h]')
    expect(cleanNote(null)).toBeNull()
  })
})

describe('pendingByContact with written-down items', () => {
  it('counts the ones due today or earlier, not the future ones', () => {
    const map = pendingByContact([], [], new Date('2026-12-29T12:00:00Z'), '2026-12-29', [
      { contact_id: 'a', due_on: '2026-12-20' },
      { contact_id: 'a', due_on: '2026-12-29' },
      { contact_id: 'a', due_on: '2027-01-10' },
      { contact_id: null, due_on: '2026-12-01' },
      { contact_id: 'b', due_on: '2027-02-01' },
    ])
    expect(map.get('a')).toEqual({ count: 2, lines: ['2 pendências anotadas'] })
    expect(map.has('b')).toBe(false)
  })
})
