import { describe, expect, it } from 'vitest'
import { birthdayWhen, upcomingBirthdays, whatsappLink } from './birthdays'

const row = (id: string, birth_date: string | null, name: string | null = id) => ({ id, name, birth_date })

describe('upcomingBirthdays', () => {
  it('lists the next days, soonest first, with the age', () => {
    const list = upcomingBirthdays(
      [row('c', '1990-12-26'), row('a', '1985-12-19'), row('b', '2000-12-23'), row('far', '1990-03-01'), row('none', null)],
      '2026-12-19',
    )
    expect(list.map((b) => [b.id, b.inDays, b.age])).toEqual([
      ['a', 0, 41],
      ['b', 4, 26],
      ['c', 7, 36],
    ])
  })

  it('crosses the turn of the year', () => {
    const [b] = upcomingBirthdays([row('x', '1980-01-02')], '2026-12-29')
    expect(b).toMatchObject({ inDays: 4, date: '2027-01-02', age: 47 })
  })

  it('leaves out a birthday that passed yesterday', () => {
    expect(upcomingBirthdays([row('x', '1980-12-18')], '2026-12-19')).toEqual([])
  })

  it('celebrates 29 February on the 28th in a common year', () => {
    const [b] = upcomingBirthdays([row('x', '1996-02-29')], '2027-02-25')
    expect(b).toMatchObject({ inDays: 3, date: '2027-02-28' })
    const [leap] = upcomingBirthdays([row('x', '1996-02-29')], '2028-02-25')
    expect(leap).toMatchObject({ inDays: 4, date: '2028-02-29' })
  })

  it('hides an impossible age and names the nameless', () => {
    const [b] = upcomingBirthdays([row('x', '2026-12-20', null)], '2026-12-19')
    expect(b).toMatchObject({ name: 'Sem nome', age: null })
  })
})

describe('birthdayWhen', () => {
  it('says it in words', () => {
    expect([0, 1, 5].map(birthdayWhen)).toEqual(['hoje', 'amanhã', 'em 5 dias'])
  })
})

describe('whatsappLink', () => {
  it('adds the country code to a Brazilian number', () => {
    expect(whatsappLink('(31) 99999-0000')).toBe('https://wa.me/5531999990000')
    expect(whatsappLink('031 3333-0000')).toBe('https://wa.me/553133330000')
  })

  it('keeps a number that already has it', () => {
    expect(whatsappLink('+55 31 99999-0000')).toBe('https://wa.me/5531999990000')
  })

  it('refuses what is not a phone', () => {
    expect(whatsappLink('ramal 12')).toBeNull()
    expect(whatsappLink(null)).toBeNull()
  })
})
