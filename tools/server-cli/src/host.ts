import { Database } from 'bun:sqlite'
import {
  chmodSync,
  closeSync,
  openSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  renameSync,
  readFileSync,
  writeFileSync,
  linkSync,
  unlinkSync,
} from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { inspectRequest } from './contract'
import { inspectHost } from './inspect'

export function requireHost() {
  const result = inspectRequest({ apiVersion: 1, command: 'inspect' }, 'host', inspectHost)
  if (!result.ok || !result.host.privileged)
    throw new Error('Run this operation as root on the target Linux host.')
  if (result.blockers.length) throw new Error(result.blockers.join(' '))
}

// Each managed parent is created underneath a trusted parent. Never follow a
// pre-existing symlink, write into a user-owned directory or adopt loose config.
export function managedDirectory(path: string, mode = 0o755, serviceAccess = false) {
  let current = '/'
  for (const part of resolve(path).split('/').filter(Boolean)) {
    current = join(current, part)
    const expected = current === path ? mode : 0o755
    if (!lstatSync(current, { throwIfNoEntry: false })) {
      try {
        mkdirSync(current, { mode: expected })
        // The installer can run with umask 0077. Adjust only our own creation.
        chmodSync(current, expected)
        syncPath(dirname(current))
      } catch (error) {
        // Two first-use processes can reach the lock directory together.
        // Validate the winner's path below without changing its permissions.
        if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw error
      }
    }
    const meta = lstatSync(current)
    if (!meta.isDirectory() || meta.uid !== 0 || meta.mode & 0o777 & ~expected) {
      throw new Error('Refusing to use unsafe directory ' + current)
    }
    if (serviceAccess && !(meta.mode & 0o001)) {
      throw new Error('Service cannot traverse existing directory ' + current)
    }
  }
}

export function protectedText(path: string, mode = 0o600) {
  const stat = lstatSync(path)
  if (!stat.isFile() || stat.uid !== 0 || stat.mode & 0o777 & ~mode)
    throw new Error('Unsafe permissions for ' + path)
  return readFileSync(path, 'utf8')
}

export function replace(path: string, text: string, mode: number) {
  const temp = path + '.' + randomUUID()
  writeFileSync(temp, text, { flag: 'wx', mode, flush: true })
  chmodSync(temp, mode)
  renameSync(temp, path)
}

// First writer wins. An interruption can only leave an unreferenced private file.
export function createOnce(path: string, text: string, mode = 0o600) {
  if (lstatSync(path, { throwIfNoEntry: false })) {
    if (protectedText(path, mode) !== text) throw new Error('Existing configuration differs at ' + path)
    syncPath(dirname(path))
    return
  }
  const tmp = join(dirname(path), '.pending-' + randomUUID())
  writeFileSync(tmp, text, { flag: 'wx', mode, flush: true })
  try {
    chmodSync(tmp, mode)
    syncPath(tmp)
    linkSync(tmp, path)
  } finally {
    unlinkSync(tmp)
  }
  // Persist the name as well as file contents before acknowledging a grant,
  // identity or recovery hold. A reboot must not reopen an approved operation.
  syncPath(dirname(path))
}

export class HostBusy extends Error {
  constructor() {
    super('Another host operation is running. Retry after it completes.')
  }
}

// Let the OS release this lock on process exit, including a failed installation.
// No command arguments or secrets are persisted in the lock database.
export async function exclusive<T>(action: () => Promise<T>, waitForBackup = false) {
  requireHost()
  managedDirectory('/run/instatic.admin', 0o700)
  const db = new Database('/run/instatic.admin/lock.db')
  try {
    // Let scheduled captures queue behind maintenance for at most 30 minutes.
    // Interactive callers must still get an immediate busy response.
    db.exec(waitForBackup ? 'PRAGMA busy_timeout = 1800000' : 'PRAGMA busy_timeout = 0')
    try {
      db.exec('BEGIN EXCLUSIVE')
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'SQLITE_BUSY') throw new HostBusy()
      throw error
    }
    return await action()
  } finally {
    db.close()
  }
}

let detached = false

/** Keep going when somebody presses Ctrl-C or the connection closes between two steps that belong together. */
export async function uninterrupted<T>(action: () => Promise<T>) {
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const
  const ignore = () => {}
  for (const signal of signals) process.on(signal, ignore)
  // A terminal signals every process in the foreground, so the commands that
  // these steps run need a group of their own.
  detached = true
  try {
    return await action()
  } finally {
    detached = false
    for (const signal of signals) process.off(signal, ignore)
  }
}

export function spawn(command: string, args: string[], input?: Uint8Array) {
  return Bun.spawnSync([command, ...args], {
    stdin: input ?? 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
    detached,
    env: { PATH: '/usr/sbin:/usr/bin:/sbin:/bin', LANG: 'C' },
  })
}

export function run(command: string, args: string[], input?: Uint8Array) {
  const child = spawn(command, args, input)
  if (!child.success) throw new Error(command + ' failed, exit ' + child.exitCode)
  return child.stdout.toString().trim()
}

export function syncPath(path: string) {
  const fd = openSync(path, 'r')
  try {
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
}
export { syncPath as syncDirectory }
