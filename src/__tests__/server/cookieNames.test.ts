import { describe, expect, test } from 'bun:test'
import { isSessionCookieName } from '../../../server/sessionCookies'
import { scopedCookieName } from '../../../server/cookieNames'

describe('scopedCookieName', () => {
  test('leaves the name alone without a suffix', () => {
    expect(scopedCookieName('instatic_admin_session', undefined)).toBe('instatic_admin_session')
    expect(scopedCookieName('instatic_admin_session', '')).toBe('instatic_admin_session')
  })

  test('appends the suffix, keeping the __Host- prefix first', () => {
    expect(scopedCookieName('instatic_admin_session', '3002')).toBe('instatic_admin_session_3002')
    expect(scopedCookieName('__Host-instatic_member', '3002')).toBe('__Host-instatic_member_3002')
  })

  test('scoped names are still withheld from plugins as Instatic cookies', () => {
    expect(isSessionCookieName(scopedCookieName('instatic_admin_session', '3002'))).toBe(true)
    expect(isSessionCookieName(scopedCookieName('__Host-instatic_member', '3002'))).toBe(true)
  })

  test('rejects a suffix that would break the cookie header', () => {
    expect(() => scopedCookieName('instatic_admin_session', '3002; Path=/')).toThrow('letters and digits')
  })
})
