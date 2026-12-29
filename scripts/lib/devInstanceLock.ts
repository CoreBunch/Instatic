/**
 * One `bun run dev` per database.
 *
 * Two dev stacks pointed at the same database each run their own collab relay,
 * and both persist their copy of every open document into the same rows, so
 * one stack's edits overwrite the other's. Different worktrees get different
 * SQLite files and run side by side; a second stack on the same database is
 * refused.
 *
 * The lock is a file in the system temp folder named after the database, so
 * it covers a SQLite file reached through any relative path and a Postgres
 * database shared by several checkouts. It holds the owner's PID and editor
 * URL; a lock whose PID is no longer running is taken over.
 */

import { closeSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

export interface DevInstance {
  pid: number
  editorUrl: string
}

/** A stable identity for a `DATABASE_URL`: the absolute file for SQLite, the URL otherwise. */
export function databaseIdentity(databaseUrl: string, cwd: string = process.cwd()): string {
  const sqlitePath = databaseUrl.match(/^(?:sqlite|file):(.*)$/)?.[1]
  return sqlitePath === undefined ? databaseUrl : `sqlite:${resolve(cwd, sqlitePath)}`
}

export function devLockPath(identity: string, dir: string = tmpdir()): string {
  const hash = new Bun.CryptoHasher('sha256').update(identity).digest('hex').slice(0, 16)
  return join(dir, `instatic-dev-${hash}.lock`)
}

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    // EPERM: the PID exists but belongs to another user.
    return typeof err === 'object' && err !== null && 'code' in err && err.code === 'EPERM'
  }
}

function readLock(path: string): DevInstance | null {
  let raw: string
  try {
    raw = readFileSync(path, 'utf8')
  } catch (_err) {
    return null // removed by its owner between our create attempt and this read
  }
  const [pidLine = '', editorUrl = ''] = raw.split('\n')
  const pid = Number(pidLine)
  return Number.isInteger(pid) && pid > 0 ? { pid, editorUrl } : null
}

export type DevLockResult =
  | { ok: true; release: () => void }
  | { ok: false; holder: DevInstance }

/**
 * Take the lock for `identity`, or report the running stack that holds it.
 * A lock left by a stack that has since exited is replaced.
 */
export function acquireDevLock(identity: string, self: DevInstance, dir?: string): DevLockResult {
  const path = devLockPath(identity, dir)
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      // `wx` fails when the file exists, so two stacks starting at once cannot both win.
      const fd = openSync(path, 'wx')
      writeFileSync(fd, `${self.pid}\n${self.editorUrl}\n`)
      closeSync(fd)
      return {
        ok: true,
        release: () => {
          if (readLock(path)?.pid === self.pid) rmSync(path, { force: true })
        },
      }
    } catch (err) {
      const code = typeof err === 'object' && err !== null && 'code' in err ? err.code : undefined
      if (code !== 'EEXIST') throw err
    }
    const holder = readLock(path)
    if (holder && holder.pid !== self.pid && processAlive(holder.pid)) return { ok: false, holder }
    rmSync(path, { force: true })
  }
  throw new Error(`Could not take the dev lock at ${path}.`)
}
