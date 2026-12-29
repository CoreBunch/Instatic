import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { acquireDevLock, databaseIdentity, devLockPath } from './devInstanceLock'

let dir: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'instatic-dev-lock-test-'))
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

/** A PID that is not running: spawn a process and wait for it to exit. */
async function deadPid(): Promise<number> {
  const child = Bun.spawn(['true'])
  await child.exited
  return child.pid
}

describe('databaseIdentity', () => {
  test('resolves a relative SQLite path against the working directory', () => {
    expect(databaseIdentity('sqlite:./.tmp/dev.db', '/work/a')).toBe('sqlite:/work/a/.tmp/dev.db')
    expect(databaseIdentity('sqlite:./.tmp/dev.db', '/work/b')).not.toBe(
      databaseIdentity('sqlite:./.tmp/dev.db', '/work/a'),
    )
  })

  test('treats two spellings of one SQLite file as the same database', () => {
    expect(databaseIdentity('sqlite:.tmp/dev.db', '/work/a')).toBe(databaseIdentity('file:./.tmp/dev.db', '/work/a'))
  })

  test('keeps a Postgres URL as is', () => {
    expect(databaseIdentity('postgres://u@127.0.0.1:5433/instatic')).toBe('postgres://u@127.0.0.1:5433/instatic')
  })
})

describe('acquireDevLock', () => {
  const identity = 'sqlite:/work/a/.tmp/dev.db'

  test('refuses a second stack while the first is running', () => {
    const first = acquireDevLock(identity, { pid: process.pid, editorUrl: 'http://localhost:5173' }, dir)
    expect(first.ok).toBe(true)
    const second = acquireDevLock(identity, { pid: process.pid + 1, editorUrl: 'http://localhost:5174' }, dir)
    expect(second).toEqual({ ok: false, holder: { pid: process.pid, editorUrl: 'http://localhost:5173' } })
  })

  test('lets stacks on different databases run together', () => {
    expect(acquireDevLock(identity, { pid: process.pid, editorUrl: 'a' }, dir).ok).toBe(true)
    expect(acquireDevLock('sqlite:/work/b/.tmp/dev.db', { pid: process.pid, editorUrl: 'b' }, dir).ok).toBe(true)
  })

  test('takes over a lock left by a stack that has exited', async () => {
    writeFileSync(devLockPath(identity, dir), `${await deadPid()}\nhttp://localhost:5173\n`)
    const result = acquireDevLock(identity, { pid: process.pid, editorUrl: 'http://localhost:5175' }, dir)
    expect(result.ok).toBe(true)
    expect(readFileSync(devLockPath(identity, dir), 'utf8')).toBe(`${process.pid}\nhttp://localhost:5175\n`)
  })

  test('release removes the lock so the next stack can start', () => {
    const result = acquireDevLock(identity, { pid: process.pid, editorUrl: 'a' }, dir)
    if (!result.ok) throw new Error('expected the lock')
    result.release()
    expect(existsSync(devLockPath(identity, dir))).toBe(false)
  })
})
