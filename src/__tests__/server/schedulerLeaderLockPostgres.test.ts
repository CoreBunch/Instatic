/**
 * The scheduler leader lock on a real Postgres, with two connection pools as
 * two server instances have. Runs when `INSTATIC_TEST_POSTGRES_URL` is set, as
 * CI's test job does. `mailQueuePostgres.test.ts` has the local setup.
 *
 * An advisory lock belongs to the connection that took it. The lock used to be
 * taken and released through the pool, so under concurrent queries the unlock
 * reached another connection, the lock stayed held, and no instance ticked
 * again until the server restarted.
 */
import { afterAll, beforeAll, describe, expect, it, spyOn } from 'bun:test'
import { createDbClient } from '../../../server/db'
import { withSchedulerLeaderLock } from '../../../server/db/advisoryLock'
import type { DbClient } from '../../../server/db/client'

const url = process.env.INSTATIC_TEST_POSTGRES_URL
const LOCK_KEY = 417003211
const PREFIX = '[test-scheduler]'

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

describe.skipIf(!url)('scheduler leader lock on Postgres', () => {
  let first: DbClient
  let second: DbClient

  beforeAll(() => {
    first = createDbClient(url ?? '').db
    second = createDbClient(url ?? '').db
  })

  afterAll(async () => {
    await first?.close()
    await second?.close()
  })

  const lead = <T>(db: DbClient, body: () => Promise<T>) => withSchedulerLeaderLock(db, LOCK_KEY, PREFIX, body)

  async function lockHolders(): Promise<number[]> {
    const { rows } = await second<{ pid: number }>`
      select pid from pg_locks where locktype = 'advisory' and objid = ${LOCK_KEY}
    `
    return rows.map((row) => row.pid)
  }

  it('runs every tick and leaks nothing while the pool serves bursts of queries', async () => {
    let busy = true
    const requests = Array.from({ length: 30 }, async () => {
      while (busy) {
        await first`select pg_sleep(${Math.random() * 0.01})`
        await pause(Math.random() * 40)
      }
    })
    let ran = 0
    try {
      for (let tick = 0; tick < 60; tick += 1) {
        await lead(first, async () => {
          ran += 1
          await first`select 1`
        })
        await pause(5)
      }
    } finally {
      busy = false
      await Promise.all(requests)
    }
    expect(ran).toBe(60)
    expect(await lockHolders()).toEqual([])
    expect(await lead(second, async () => 'led')).toBe('led')
  }, 30_000)

  it('lets one instance lead at a time', async () => {
    const result = await lead(first, async () => {
      expect(await lead(second, async () => 'led')).toBeUndefined()
      // A tick that outlasts the interval is not joined by the next one.
      expect(await lead(first, async () => 'led')).toBeUndefined()
      return 'done'
    })
    expect(result).toBe('done')
    expect(await lead(second, async () => 'led')).toBe('led')
  })

  it('hands over after a body that throws', async () => {
    await expect(lead(first, async () => { throw new Error('boom') })).rejects.toThrow('boom')
    expect(await lockHolders()).toEqual([])
    expect(await lead(second, async () => 'led')).toBe('led')
  })

  it('needs no connection from the pool, so a full pool cannot block the election', async () => {
    let settled = false
    const queries = Promise.all(Array.from({ length: 30 }, () => first`select pg_sleep(1)`)).then(() => { settled = true })
    expect(await lead(first, async () => settled)).toBe(false)
    await queries
  }, 15_000)

  it('reports a lock connection that was lost during the tick', async () => {
    const errorLog = spyOn(console, 'error').mockImplementation(() => {})
    try {
      const result = await lead(first, async () => {
        const [pid] = await lockHolders()
        await second`select pg_terminate_backend(${pid})`
        await pause(100)
        return 'done'
      })
      expect(result).toBe('done')
      // Only this lock's lines: another module's timer may log meanwhile.
      const reports = errorLog.mock.calls.filter(([message]) => String(message).startsWith(PREFIX))
      expect(reports).toHaveLength(1)
    } finally {
      errorLog.mockRestore()
    }
    expect(await lead(second, async () => 'led')).toBe('led')
  })
})
