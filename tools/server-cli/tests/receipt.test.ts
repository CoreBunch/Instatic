import { expect, test } from 'bun:test'
import {
  operationId,
  receipt,
  siteFingerprint,
  projectFingerprint,
  checkOperation,
} from '../src/installationReceipt'
import { installEnvironment } from '../src/install'
import { environmentValue } from '../src/service'

test('only an explicitly approved first copy may provision the original key', () => {
  const key = Buffer.alloc(32, 1).toString('base64')
  const other = Buffer.alloc(32, 2).toString('base64')
  expect(() => checkOperation('one', undefined, false, key)).toThrow('does not match')
  for (const invalid of ['', key + '\n', key.slice(1), key.replace(/.=$/, 'x=')])
    expect(() => projectFingerprint(invalid)).toThrow()
  const env = installEnvironment('one', undefined, undefined, key)
  expect(environmentValue(env, 'INSTATIC_SECRET_KEY')).toBe(key)
  expect(installEnvironment('one', undefined, env, key)).toBe(env)
  expect(() => installEnvironment('one', undefined, env, other)).toThrow('differs')
})

test('installation identity binds to the service credentials without revealing them', () => {
  const token = 'x'.repeat(43)
  const env = 'INSTATIC_MANAGER_TOKEN=' + token + '\n'
  const record = receipt('studio', '1.0.0', '1'.repeat(32), env, 'a'.repeat(64))
  expect(record.site).toBe('studio')
  expect(record.identity).toMatch(/^[a-f0-9]{64}$/)
  expect(JSON.stringify(record)).not.toContain(token)
  expect(siteFingerprint(env + 'PUBLIC_ORIGIN=https://example.test\n')).toEqual(record.identity)
  expect(siteFingerprint(env.replace(token, 'y'.repeat(43)))).not.toEqual(record.identity)
  for (const raw of [env + env, '', env.replace(token, '')]) expect(() => siteFingerprint(raw)).toThrow()
})

test('only an exact lowercase operation ID is accepted', () => {
  expect(operationId('01ab'.repeat(8))).toBe('01ab'.repeat(8))
  for (const id of ['', '1'.repeat(33), 'a'.repeat(31), 'A'.repeat(32), '0'.repeat(32) + '\n', '../test'])
    expect(() => operationId(id)).toThrow()
})
