import { expect, test } from 'bun:test'
import { adminRequest } from '../src/administer'
import { authorize, type Grant } from '../src/device'

test('administrator operations cannot be dispatched with a paired key', () => {
  const target = {
    apiVersion: 1,
    device: 'a'.repeat(24),
    host: 'b'.repeat(64),
    identity: 'c'.repeat(64),
    site: 'garden',
  } as const
  const grant: Grant = {
    ...target,
    uid: 750,
    key: 'fixture',
    issued: 2,
    domains: true,
    edits: true,
    monitor: true,
    preview: true,
  }
  const state = { ...target, active: true, revoked: false, now: 100, uid: 750 }
  for (const action of [
    { action: 'setup-owner', owner: { siteName: 'Garden', email: 'owner@example.test', password: 'synthetic-only' } },
    { action: 'restart' },
    { action: 'disconnect' },
    { action: 'domain-detach', hostname: 'garden.example.test' },
    { action: 'remove-check' },
    { action: 'remove', confirm: 'd'.repeat(64) },
    { action: 'backup-create' },
    { action: 'backup-schedule', keepDays: 30 },
    { action: 'update-manual' },
    { action: 'update-security', origin: 'https://mirror.example.org', once: false },
    { action: 'update-security', origin: 'https://mirror.example.org', once: true },
  ] as const) {
    const request = { ...target, ...action }
    expect(adminRequest(JSON.stringify(request))).toEqual(request)
    expect(() => authorize(grant, request, state)).toThrow()
    for (const field of [
      { args: [] },
      { site: '../other' },
      { device: null },
      { host: '' },
      { apiVersion: 2 },
      { identity: 'bad' },
    ])
      expect(() => adminRequest(JSON.stringify({ ...request, ...field }))).toThrow()
  }
  for (const keepDays of [0, -5, 1.3, 10000, '7'])
    expect(() => adminRequest(JSON.stringify({ ...target, action: 'backup-schedule', keepDays }))).toThrow()
  const valid = { siteName: 'Garden', email: 'owner@example.test', password: 'synthetic-only' }
  for (const owner of [null, {}, { ...valid, password: '' }, { ...valid, role: 'owner' }])
    expect(() => adminRequest(JSON.stringify({ ...target, action: 'setup-owner', owner }))).toThrow()
})
