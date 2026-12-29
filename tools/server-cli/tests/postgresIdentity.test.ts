import { expect, test } from 'bun:test'
import { databaseDecision } from '../src/postgresIdentity'
import { environmentValue } from '../src/service'
import { installEnvironment } from '../src/install'

const id = 'one'
const identity = '1'.repeat(64)
const empty = { marker: false, owned: false, occupied: false, migrations: false, cms: false }
const reserved = { ...empty, marker: true, owned: true }
const migrating = { ...reserved, occupied: true, migrations: true }
const live = { ...migrating, cms: true }
const binding = { site_id: id, installation: identity, initialized: false }
const active = { ...binding, initialized: true }
const check = (
  phase: 'reserve' | 'verify' | 'complete' | 'ready',
  state: unknown,
  rows: unknown = [binding]
) => databaseDecision({ phase, id, identity }, [state], rows)

test('only initial admission reserves an empty target, even on a retry after the unit was written', () => {
  expect(databaseDecision({ phase: 'empty' }, [empty], null)).toBe('empty')
  for (const state of [reserved, { ...reserved, owned: false }, { ...empty, occupied: true }, live])
    expect(() => databaseDecision({ phase: 'empty' }, [state], null)).toThrow('occupied')
  expect(check('reserve', empty, null)).toBe('reserve')
  expect(check('reserve', reserved)).toBe('verified')
  for (const phase of ['verify', 'complete'] as const) {
    expect(() => check(phase, empty, null)).toThrow('reservation')
    expect(() => check(phase, { ...live, marker: false, owned: false }, null)).toThrow('reservation')
  }
  expect(() => check('reserve', { ...empty, occupied: true }, null)).toThrow('reservation')
})

test('interrupted migrations can resume, a completed site cannot silently reinitialize', () => {
  expect(() => check('ready', live)).toThrow('Unfinished')
  expect(check('ready', live, [active])).toBe('verified')
  expect(check('verify', reserved)).toBe('verified')
  expect(check('verify', migrating)).toBe('verified')
  expect(check('complete', live)).toBe('complete')
  expect(check('complete', live, [active])).toBe('verified')
  expect(check('verify', live, [active])).toBe('verified')
  expect(() => check('verify', { ...reserved, occupied: true })).toThrow('schema')
  expect(() => check('complete', migrating)).toThrow('schema')
  for (const state of [reserved, migrating]) expect(() => check('verify', state, [active])).toThrow('schema')
})

test('a different installation or ambiguous marker blocks every action', () => {
  for (const phase of ['reserve', 'verify', 'complete'] as const) {
    for (const rows of [
      [],
      [binding, binding],
      [{ ...binding, installation: '2'.repeat(64) }],
      [{ ...binding, site_id: 'two' }],
    ])
      expect(() => check(phase, live, rows)).toThrow('identity')
    expect(() => check(phase, { ...live, owned: false })).toThrow('identity')
  }
})

test('installation identity is independent of the Manager token and survives config validation', () => {
  const url = 'postgresql://cms:example@localhost/fixture'
  const first = installEnvironment(id, url)
  const read = (env: string) => environmentValue(env, 'INSTATIC_POSTGRES_ID')
  expect(read(first)).toMatch(/^[a-f0-9]{64}$/)
  expect(read(first)).not.toBe(read(installEnvironment(id, url)))
  const rotated = first.replace(/INSTATIC_MANAGER_TOKEN=.+/, 'INSTATIC_MANAGER_TOKEN=' + 't'.repeat(43))
  expect(read(installEnvironment(id, url, rotated))).toBe(read(first))
  expect(() => installEnvironment(id, url, first.replace(/INSTATIC_POSTGRES_ID=.+\n/, ''))).toThrow()
  expect(() => installEnvironment(id, url, first.replace(read(first), 'short'))).toThrow()
})
