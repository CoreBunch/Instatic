import { expect, test } from 'bun:test'
import { resolveDestination, targetApproval } from '../src/postgresCutover'
import { siteEnvironment } from '../src/service'

test('a cutover requires a database file only for PostgreSQL', () => {
  expect(resolveDestination(true)).toBeUndefined()
  expect(() => resolveDestination(true, '/bogus')).toThrow('SQLite')
  expect(() => resolveDestination(false)).toThrow('--postgres-file')
})

test('approval binds the reviewed export and both configurations without disclosing credentials', () => {
  const prior = siteEnvironment({
    id: 'alpha',
    databaseUrl: 'postgres://cms:original@localhost/source',
    managerToken: 'A'.repeat(43),
    secretKey: Buffer.alloc(32, 1).toString('base64'),
  })
  const url = 'postgres://recovery:private@localhost/target'
  const confirm = targetApproval('review', prior, url)
  expect(confirm).toMatch(/^[a-f0-9]{64}$/)
  expect(targetApproval('review', prior, url)).toBe(confirm)
  expect(targetApproval('other', prior, url)).not.toBe(confirm)
  expect(targetApproval('review', prior.replace('original', 'changed'), url)).not.toBe(confirm)
  for (const field of ['recovery', 'private', 'localhost', 'target'])
    expect(targetApproval('review', prior, url.replace(field, 'other'))).not.toBe(confirm)
})
