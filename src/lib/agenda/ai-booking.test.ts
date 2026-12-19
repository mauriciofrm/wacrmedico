import { describe, expect, it } from 'vitest'
import { isClearYes } from './ai-booking'

describe('isClearYes', () => {
  it('accepts a plain confirmation', () => {
    for (const text of [
      'sim, confirmo',
      'Sim',
      'SIM!',
      'Confirmado ☺️',
      'confirmo a presença',
      'Estarei lá',
      'ok',
      'Pode confirmar',
      'Tá confirmado, obrigada',
      '👍',
      'com certeza',
      'confirmo',
      'Confirmado',
      'vou sim',
      'Vou sim 😊🙏',
      'confirmo ✅',
      'Confirmado!! ❤️',
      'vou',
      'Claro, estarei aí 😉',
      'blz',
      '✅ confirmada',
    ]) {
      expect(isClearYes(text), text).toBe(true)
    }
  })

  it('rejects anything that is not a plain yes', () => {
    for (const text of [
      'não vou poder ir',
      'sim, mas preciso mudar o horário',
      'confirmo, qual o endereço?',
      'acho que sim',
      'preciso remarcar',
      'quanto custa a consulta',
      'oi',
      'simone vai comigo',
      'vou tentar, mas talvez atrase',
      'não vou',
      '😢',
      '',
      'sim eu vou e queria aproveitar para perguntar sobre a receita do remedio novo',
    ]) {
      expect(isClearYes(text), text).toBe(false)
    }
  })
})
