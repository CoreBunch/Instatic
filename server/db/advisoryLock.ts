/**
 * Scheduler leader election: the single owner of the `pg_try_advisory_lock` /
 * `pg_advisory_unlock` pair used by every recurring tick loop in the server.
 *
 * In an HA deployment several host instances run the same tick loops. Without
 * coordination they would all fire the same scheduled work (double-publish,
 * double-dispatch). A Postgres advisory lock lets exactly ONE instance be the
 * leader for a tick; everyone else no-ops until the next interval. The lock is
 * released between ticks so a leader crash hands off naturally.
 *
 * The lock belongs to the database SESSION that took it, and only that session
 * can release it. Both statements therefore run on one dedicated connection
 * (`DbClient.withDedicatedConnection`), never on the pooled client, where the
 * unlock could land on another connection and leave the lock held for the life
 * of the pool. The connection sits idle, outside any transaction, while the
 * tick body runs on the pool. Closing it ends the session, so the lock cannot
 * outlive the tick even when the unlock itself fails.
 *
 * SQLite is single-process by definition, so there is no one to coordinate
 * with and the body always runs.
 *
 * Each tick loop passes its OWN lock key (so distinct loops don't contend) and
 * its OWN log prefix (so release failures are attributed to the right module).
 */
import type { DbClient } from './client'

/**
 * Run `fn` only if this instance wins the leader election for `lockKey`,
 * releasing the lock afterwards. Returns `fn`'s result when leader, or
 * `undefined` when another instance is the leader for this tick.
 *
 * Rejects without running `fn` when Postgres cannot be asked for the lock: an
 * instance that does not know whether it leads must not act as the leader.
 */
export async function withSchedulerLeaderLock<T>(
  db: DbClient,
  lockKey: number,
  logPrefix: string,
  fn: () => Promise<T>,
): Promise<T | undefined> {
  if (db.dialect === 'sqlite') return await fn()

  return await db.withDedicatedConnection(async (connection) => {
    const { rows } = await connection<{ got: boolean }>`
      select pg_try_advisory_lock(${lockKey}) as got
    `
    if (!rows[0]?.got) return undefined
    try {
      return await fn()
    } finally {
      await releaseLock(connection, lockKey, logPrefix)
    }
  })
}

/**
 * Release the lock and report anything other than a clean release. Never
 * throws, so it cannot replace the outcome of the tick body.
 *
 * `pg_advisory_unlock` returns false when this session does not hold the lock.
 * On a dedicated connection that means the session was lost mid-tick, so
 * another instance may have led at the same time.
 */
async function releaseLock(connection: DbClient, lockKey: number, logPrefix: string): Promise<void> {
  try {
    const { rows } = await connection<{ released: boolean }>`
      select pg_advisory_unlock(${lockKey}) as released
    `
    if (!rows[0]?.released) {
      console.error(
        `${logPrefix} advisory lock ${lockKey} was no longer held at release: its connection was lost during the tick`,
      )
    }
  } catch (err) {
    console.error(`${logPrefix} failed to release advisory lock ${lockKey}:`, err)
  }
}
