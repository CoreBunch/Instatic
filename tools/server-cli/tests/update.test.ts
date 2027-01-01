import { expect, test } from 'bun:test'
import { checkUpdate } from '../src/update'
import { serviceUnit } from '../src/service'

const base = { id: 'one', from: '1.2.9', to: '1.2.10', phase: 'prepare' }
const hash = 'a'.repeat(64)
test('manual upgrade accepts only exact, strictly newer stable versions', () => {
  for (const to of ['1.2.10', '1.10.0', '2.0.0', '1.2.9007199254740993'])
    expect(checkUpdate({ ...base, to }, 'one').to).toBe(to)
  for (const to of [
    '1.2.8',
    '1.2.9',
    '1.0.10',
    '0.9.9',
    'latest',
    '2.0.0-dev',
    '1.2.010',
    '2.0.0\n',
    '../2.0.0',
  ])
    expect(() => checkUpdate({ ...base, to }, 'one')).toThrow()
})
test('a forward switch requires a complete site-specific protected decision', () => {
  const record = { ...base, phase: 'switch' as const, snapshot: hash, exportId: hash, archive: hash }
  expect(checkUpdate(record, 'one')).toEqual(record)
  for (const change of [
    { ...record, id: 'two' },
    { ...record, phase: 'prepare' },
    { ...record, archive: 'abc' },
    { ...record, extra: true },
    { ...record, exportId: '../key' },
    { ...base, phase: 'switch' },
  ])
    expect(() => checkUpdate(change, 'one')).toThrow()
  expect(serviceUnit('one', 'sqlite')).toContain('ConditionPathExists=!/etc/instatic/sites/one/update-hold\n')
})

test('a return only names both versions and cannot carry a switch decision', () => {
  const back = { ...base, phase: 'return' as const, rejected: true }
  expect(checkUpdate(back, 'one')).toEqual(back)
  expect(() => checkUpdate({ ...back, exportId: hash }, 'one')).toThrow()
})
