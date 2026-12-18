import { describe, expect, it } from 'vitest'
import {
  echoIdentity,
  embeddedSignupEnv,
  historySender,
  historyStatus,
  historyText,
  historyThreadIdentity,
  isCoexistenceField,
  isEchoControlType,
  isPlaceholderName,
  metaAppIdFor,
  parseSignupSession,
  stateSyncContact,
} from './coexistence'

describe('embeddedSignupEnv', () => {
  it('needs the app id, its secret and the configuration id', () => {
    expect(embeddedSignupEnv({})).toBeNull()
    expect(embeddedSignupEnv({ META_ES_APP_ID: '123', META_ES_APP_SECRET: 's' })).toBeNull()
    expect(
      embeddedSignupEnv({ META_ES_APP_ID: ' 123 ', META_ES_APP_SECRET: 's', META_ES_CONFIG_ID: '456' }),
    ).toEqual({ appId: '123', appSecret: 's', configId: '456' })
  })

  it('rejects ids that are not numbers', () => {
    expect(
      embeddedSignupEnv({ META_ES_APP_ID: 'abc', META_ES_APP_SECRET: 's', META_ES_CONFIG_ID: '456' }),
    ).toBeNull()
  })
})

describe('metaAppIdFor', () => {
  const env = { META_APP_ID: '111', META_ES_APP_ID: '222' }
  it('uses the signup app for numbers connected through it', () => {
    expect(metaAppIdFor('embedded_signup', env)).toBe('222')
  })
  it('uses the default app otherwise', () => {
    expect(metaAppIdFor('manual', env)).toBe('111')
    expect(metaAppIdFor(undefined, env)).toBe('111')
    expect(metaAppIdFor('embedded_signup', { META_APP_ID: '111' })).toBe('111')
  })
})

describe('parseSignupSession', () => {
  it('reads version 4 session info', () => {
    expect(
      parseSignupSession({ phone_number_id: '106540352242922', waba_id: '102290129340398', business_id: '2329' }),
    ).toEqual({ wabaId: '102290129340398', phoneNumberId: '106540352242922', businessId: '2329' })
  })

  it('reads version 5 session info', () => {
    expect(
      parseSignupSession({
        phone_number_id: '1065',
        is_on_biz_app: true,
        messaging_account_ids: ['1022'],
        business_id: '2329',
      }),
    ).toEqual({ wabaId: '1022', phoneNumberId: '1065', businessId: '2329' })
  })

  it('tolerates a session with only the account', () => {
    expect(parseSignupSession({ waba_id: '1022' })).toEqual({
      wabaId: '1022',
      phoneNumberId: '',
      businessId: '',
    })
    expect(parseSignupSession(null).wabaId).toBe('')
    expect(parseSignupSession({ waba_id: '<script>' }).wabaId).toBe('')
  })
})

describe('echoes', () => {
  it('files the message under the person it was sent to', () => {
    const id = echoIdentity({ to: '5531999990000', to_user_id: 'BR.13491208655302741918' })
    expect(id.phone).toBe('5531999990000')
    expect(id.waUserId).toBe('BR.13491208655302741918')
  })

  it('falls back to the contacts entry for a username-only customer', () => {
    const id = echoIdentity({}, { user_id: 'BR.13491208655302741918' })
    expect(id.phone).toBe('')
    expect(id.waUserId).toBe('BR.13491208655302741918')
  })

  it('knows which echo types are not messages', () => {
    expect(isEchoControlType('revoke')).toBe(true)
    expect(isEchoControlType('edit')).toBe(true)
    expect(isEchoControlType('text')).toBe(false)
  })

  it('recognises the coexistence webhook fields', () => {
    expect(isCoexistenceField('smb_message_echoes')).toBe(true)
    expect(isCoexistenceField('history')).toBe(true)
    expect(isCoexistenceField('messages')).toBe(false)
  })
})

describe('history', () => {
  const business = '5531988887777'

  it('tells the clinic from the patient by the sender number', () => {
    expect(historySender({ from: '5531988887777' }, business)).toBe('agent')
    expect(historySender({ from: '+55 31 98888-7777' }, business)).toBe('agent')
    expect(historySender({ from: '5531999990000' }, business)).toBe('customer')
    expect(historySender({}, business)).toBe('customer')
  })

  it('maps statuses onto the ones the table accepts', () => {
    expect(historyStatus('customer', 'read')).toBe('delivered')
    expect(historyStatus('agent', 'played')).toBe('read')
    expect(historyStatus('agent', 'delivered')).toBe('delivered')
    expect(historyStatus('agent', 'error')).toBe('failed')
    expect(historyStatus('agent', 'pending')).toBe('sent')
    expect(historyStatus('agent', undefined)).toBe('sent')
  })

  it('keeps text and labels media', () => {
    expect(historyText({ id: '1', timestamp: '1', type: 'text', text: { body: 'Olá' } })).toBe('Olá')
    expect(historyText({ id: '1', timestamp: '1', type: 'media_placeholder' })).toBe('[mídia]')
    expect(
      historyText({ id: '1', timestamp: '1', type: 'image', image: { caption: 'Exame' } }),
    ).toBe('[imagem] Exame')
    expect(historyText({ id: '1', timestamp: '1', type: 'poll' })).toBe('[poll]')
  })

  it('takes the contact from the thread', () => {
    expect(historyThreadIdentity({ id: '5531999990000' }).phone).toBe('5531999990000')
    const id = historyThreadIdentity({ context: { wa_id: '5531999990000', username: '@maria' } })
    expect(id.phone).toBe('5531999990000')
    expect(id.waUsername).toBe('maria')
  })
})

describe('contact sync', () => {
  it('reads an added contact', () => {
    expect(
      stateSyncContact({
        type: 'contact',
        action: 'add',
        contact: { full_name: 'Maria Clara', first_name: 'Maria', phone_number: '+55 31 99999-0000' },
      }),
    ).toEqual({ phone: '5531999990000', name: 'Maria Clara' })
  })

  it('ignores removals and entries with no number', () => {
    expect(stateSyncContact({ type: 'contact', action: 'remove', contact: { phone_number: '5531' } })).toBeNull()
    expect(stateSyncContact({ type: 'contact', action: 'add', contact: { full_name: 'X' } })).toBeNull()
  })

  it('only replaces names that are placeholders', () => {
    expect(isPlaceholderName('', '5531999990000')).toBe(true)
    expect(isPlaceholderName('5531999990000', '5531999990000')).toBe(true)
    expect(isPlaceholderName('+55 31 99999-0000', '5531999990000')).toBe(true)
    expect(isPlaceholderName('Maria', '5531999990000')).toBe(false)
  })
})
