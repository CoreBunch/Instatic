import { describe, expect, test } from 'bun:test'
import { authorize, deviceTarget, pairingLifetime, publicKey, type Grant } from '../src/device'
const key =
  'ssh-ed25519 ' +
  Buffer.concat([
    Buffer.from('0000000b7373682d6564323535313900000020', 'hex'),
    Buffer.alloc(32, 42),
  ]).toString('base64')
const grant: Grant = {
  apiVersion: 1,
  device: 'a'.repeat(24),
  host: 'b'.repeat(64),
  identity: 'c'.repeat(64),
  site: 'one',
  key,
  uid: 987,
  issued: 50,
}
const target = deviceTarget(grant)
const state = {
  uid: 987,
  host: grant.host,
  identity: grant.identity,
  active: false,
  revoked: false,
  now: 100,
}
const active = { ...state, active: true }
const confirm = { ...target, action: 'confirm' }
const health = { ...target, action: 'health' }

describe('device approval', () => {
  test('only accepts a canonical unadorned SSH Ed25519 public key', () => {
    expect(publicKey(key + '\n').fingerprint).toMatch(/^SHA256:[a-zA-Z0-9+/]{43}$/)
    for (const bad of [
      key + ' comment',
      key + '\n' + key,
      'command="id" ' + key,
      key.slice(0, -1),
      key.replace('AAAI', 'AAAJ'),
      key.replace('ed25519', 'rsa'),
    ])
      expect(() => publicKey(bad)).toThrow()
  })
  test('approval must be consumed once within five minutes', () => {
    expect(authorize(grant, confirm, state).action).toBe('confirm')
    expect(() => authorize(grant, confirm, active)).toThrow()
    expect(() => authorize(grant, health, state)).toThrow()
    for (const now of [grant.issued - 1, grant.issued + pairingLifetime])
      expect(() => authorize(grant, confirm, { ...state, now })).toThrow()
  })
  test('active key has only site-local read access', () => {
    expect(authorize(grant, health, active).action).toBe('health')
    expect(authorize(grant, { ...target, action: 'backups' }, active).action).toBe('backups')
    const request = { ...target, action: 'tunnel' as const }
    expect(() => authorize(grant, request, active)).toThrow()
    expect(() => authorize({ ...grant, preview: true }, request, active)).toThrow()
    expect(authorize({ ...grant, tunnel: true }, request, active)).toEqual(request)
    expect(() => authorize({ ...grant, tunnel: true }, { ...request, path: '/tmp/other' }, active)).toThrow()
    expect(() => authorize({ ...grant, preview: true }, { ...request, headers: {} }, active)).toThrow()
    for (const change of [
      { action: 'shell' },
      { action: 'status' },
      { action: 'claim' },
      { args: [] },
      { site: 'two' },
      { host: 'd'.repeat(64) },
      { identity: 'd'.repeat(64) },
      { device: 'e'.repeat(24) },
      { apiVersion: 2 },
    ])
      expect(() => authorize(grant, { ...health, ...change }, active)).toThrow()
    for (const change of [
      { revoked: true },
      { uid: 988 },
      { identity: 'd'.repeat(64) },
      { host: 'e'.repeat(64) },
    ])
      expect(() => authorize(grant, health, { ...active, ...change })).toThrow()
  })

  test('monitoring cannot read another site, raw logs or change host configuration', () => {
    const request = { ...target, action: 'diagnostics' as const }
    const monitor = { ...grant, monitor: true as const }
    expect(() => authorize({ ...grant, edits: true, domains: true }, request, active)).toThrow()
    expect(authorize(monitor, request, active)).toEqual(request)
    for (const extra of [
      { site: 'two' },
      { raw: true },
      { action: 'update-policy' },
      { action: 'edit-target' },
      { action: 'sites' },
    ])
      expect(() => authorize(monitor, { ...request, ...extra }, active)).toThrow()
  })

  test('edit target proof is opt-in and accepts no editor data or target overrides', () => {
    const request = { ...target, action: 'edit-target' as const }
    const edits = { ...grant, edits: true as const }
    expect(() => authorize({ ...grant, preview: true, domains: true }, request, active)).toThrow()
    expect(authorize(edits, request, active)).toEqual(request)
    for (const extra of [
      { hostname: 'example.test' },
      { password: 'bad' },
      { site: 'two' },
      { action: 'domain-status' },
      { action: 'domain-check', hostname: 'www.example.test', value: 'proof' },
    ])
      expect(() => authorize(edits, { ...request, ...extra }, active)).toThrow()
    expect(() => authorize(edits, request, { ...active, revoked: true })).toThrow()
  })

  test('domain writes require separate site-bound authorization and exact request fields', () => {
    const domains = { ...grant, domains: true as const }
    const longName = ['a'.repeat(63), 'b'.repeat(63), 'c'.repeat(63), 'd'.repeat(51)].join('.')
    const prepare = { ...target, action: 'domain-prepare', hostname: longName }
    expect(authorize(domains, prepare, active).action).toBe('domain-prepare')
    expect(() => authorize(domains, { ...prepare, hostname: longName + 'd' }, active)).toThrow()
    for (const action of [
      { action: 'domain-status' },
      { action: 'domain-prepare', hostname: 'www.example.test' },
      { action: 'domain-check', hostname: 'www.example.test', value: 'proof' },
      { action: 'domain-attach', hostname: 'www.example.test', value: 'proof' },
    ] as const) {
      const request = { ...target, ...action }
      expect(() => authorize({ ...grant, preview: true }, request, active)).toThrow()
      expect(() => authorize(domains, { ...request, site: 'two' }, active)).toThrow()
      expect(() => authorize(domains, { ...request, command: 'other' }, active)).toThrow()
      expect(() => authorize(domains, request, { ...active, revoked: true })).toThrow()
      expect(authorize(domains, request, active).action).toBe(action.action)
    }
    expect(() =>
      authorize(domains, { ...target, action: 'domain-attach', hostname: 'www.example.test' }, active)
    ).toThrow()
  })
})
