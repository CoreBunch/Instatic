import { expect, test } from 'bun:test'
import { recoveryUnit, settle } from '../src/startupRecovery'

test('the server looks for interrupted changes on every start, and only then runs', () => {
  for (const name of ['restore.json', 'update.json', 'domain-change.json'])
    expect(recoveryUnit).toContain('ConditionPathExistsGlob=|/etc/instatic/sites/*/' + name)
  expect(recoveryUnit).toContain('ExecStart=/usr/local/bin/instatic recover\n')
  expect(recoveryUnit).toContain('WantedBy=multi-user.target')
})

test('a change is settled once its journal is gone, even if it had to go back', async () => {
  let pending = true
  const journal = (resume: () => Promise<unknown>) => ({ pending: () => pending, resume })
  // Still open: keep the journal and let systemd try again.
  await expect(settle(journal(async () => Promise.reject(new Error('Database unavailable'))))).rejects.toThrow('unavailable')
  const goBack = async () => {
    pending = false
    throw new Error('The site is back on 1.1.0.')
  }
  expect(await settle(journal(goBack))).toBe('The site is back on 1.1.0.')
  expect(await settle(journal(async () => Promise.reject(new Error('must not run'))))).toBeNull()
  pending = true
  expect(await settle(journal(async () => { pending = false }))).toBe('Finished')
})
