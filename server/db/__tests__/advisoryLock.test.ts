import { afterEach, beforeEach, describe, expect, it, spyOn, type Mock } from 'bun:test'
import { createSqliteClient } from '../sqlite'
import type { DbClient } from '../client'
import { withSchedulerLeaderLock } from '../advisoryLock'

const LOCK_KEY = 123456
const PREFIX = '[test-scheduler]'

/**
 * Fake Postgres client that answers only the two advisory-lock statements, and
 * only on a dedicated connection. Issuing either on the pooled client throws:
 * that is the bug this module exists to prevent. The real thing is tested in
 * `src/__tests__/server/schedulerLeaderLockPostgres.test.ts`.
 */
function makeFakePostgres(opts: {
  got?: boolean
  released?: boolean
  acquireError?: Error
  releaseError?: Error
}): { db: DbClient; calls: string[] } {
  const calls: string[] = []
  const connection = (async (strings: TemplateStringsArray) => {
    const sql = strings.join('?')
    if (sql.includes('pg_try_advisory_lock')) {
      calls.push('lock')
      if (opts.acquireError) throw opts.acquireError
      return { rows: [{ got: opts.got ?? true }], rowCount: 1 }
    }
    if (sql.includes('pg_advisory_unlock')) {
      calls.push('unlock')
      if (opts.releaseError) throw opts.releaseError
      return { rows: [{ released: opts.released ?? true }], rowCount: 1 }
    }
    throw new Error(`unexpected statement: ${sql}`)
  }) as unknown as DbClient

  const pooled = (async () => {
    throw new Error('lock statement issued on the pooled client')
  }) as unknown as DbClient
  pooled.withDedicatedConnection = async (fn) => {
    calls.push('open')
    try {
      return await fn(connection)
    } finally {
      calls.push('close')
    }
  }
  return { db: Object.assign(pooled, { dialect: 'postgres' as const }), calls }
}

let errorLog: Mock<typeof console.error>
beforeEach(() => {
  errorLog = spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => errorLog.mockRestore())

describe('withSchedulerLeaderLock on Postgres', () => {
  it('locks, runs the body and unlocks on one dedicated connection', async () => {
    const { db, calls } = makeFakePostgres({})
    const result = await withSchedulerLeaderLock(db, LOCK_KEY, PREFIX, async () => {
      calls.push('body')
      return 'done'
    })
    expect(result).toBe('done')
    expect(calls).toEqual(['open', 'lock', 'body', 'unlock', 'close'])
    expect(errorLog).not.toHaveBeenCalled()
  })

  it('skips the body and does not unlock when another instance is leader', async () => {
    const { db, calls } = makeFakePostgres({ got: false })
    const result = await withSchedulerLeaderLock(db, LOCK_KEY, PREFIX, async () => {
      calls.push('body')
      return 'done'
    })
    expect(result).toBeUndefined()
    expect(calls).toEqual(['open', 'lock', 'close'])
  })

  it('releases the lock when the body throws, and rethrows its error', async () => {
    const { db, calls } = makeFakePostgres({})
    await expect(
      withSchedulerLeaderLock(db, LOCK_KEY, PREFIX, async () => {
        throw new Error('boom')
      }),
    ).rejects.toThrow('boom')
    expect(calls).toEqual(['open', 'lock', 'unlock', 'close'])
  })

  it('does not lead when Postgres fails to answer', async () => {
    const { db, calls } = makeFakePostgres({ acquireError: new Error('connection refused') })
    await expect(
      withSchedulerLeaderLock(db, LOCK_KEY, PREFIX, async () => {
        calls.push('body')
      }),
    ).rejects.toThrow('connection refused')
    expect(calls).toEqual(['open', 'lock', 'close'])
  })

  it('reports an unlock that released nothing, and keeps the result', async () => {
    const { db } = makeFakePostgres({ released: false })
    expect(await withSchedulerLeaderLock(db, LOCK_KEY, PREFIX, async () => 'done')).toBe('done')
    expect(errorLog).toHaveBeenCalledTimes(1)
    expect(String(errorLog.mock.calls[0]?.[0])).toContain(`${PREFIX} advisory lock ${LOCK_KEY} was no longer held`)
  })

  it('reports an unlock that threw without hiding the error of the body', async () => {
    const { db } = makeFakePostgres({ releaseError: new Error('connection closed') })
    await expect(
      withSchedulerLeaderLock(db, LOCK_KEY, PREFIX, async () => {
        throw new Error('boom')
      }),
    ).rejects.toThrow('boom')
    expect(errorLog).toHaveBeenCalledTimes(1)
    expect(String(errorLog.mock.calls[0]?.[0])).toContain(`${PREFIX} failed to release advisory lock ${LOCK_KEY}`)
  })
})

describe('withSchedulerLeaderLock on SQLite', () => {
  it('always runs the body', async () => {
    const db = createSqliteClient(':memory:')
    expect(await withSchedulerLeaderLock(db, LOCK_KEY, PREFIX, async () => 42)).toBe(42)
    await db.close()
  })
})
