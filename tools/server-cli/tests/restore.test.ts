import { test, expect } from 'bun:test'
import { confirmation, restoreStep } from '../src/restore'
import { isolatedBoot } from '../src/rehearse'
test('restore approval commits to export, version and exact target identity', () => {
  const key = '1'.repeat(64),
    other = '2'.repeat(64)
  const value = confirmation('one', '1.0.0', key, key)
  for (const changed of [
    confirmation('two', '1.0.0', key, key),
    confirmation('one', '1.0.1', key, key),
    confirmation('one', '1.0.0', other, key),
    confirmation('one', '1.0.0', key, other),
  ])
    expect(changed).not.toBe(value)
  expect(() => confirmation('one', '1.0.0', key, 'latest')).toThrow()
})
test('resume cannot promote an unprotected tree', () => {
  for (let i = 0; i < 8; i++) {
    const run = () => restoreStep(!!(i & 4), !!(i & 2), !!(i & 1))
    if (i === 6) expect(run()).toBe('preserve')
    else if (i === 5) expect(run()).toBe('install')
    else if (i === 3) expect(run()).toBe('complete')
    else expect(run).toThrow()
  }
})
test('an isolation setup cannot move a live or another site directory', async () => {
  for (const path of [
    '/var/lib/instatic/sites/one',
    '/var/lib/instatic/restores/two/restore-AAA111',
    '/tmp/restore-a',
  ])
    await expect(isolatedBoot('one', '1.0.0', path)).rejects.toThrow('staging')
})
