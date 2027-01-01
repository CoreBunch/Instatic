import { randomBytes } from 'node:crypto'
import {
  chmodSync,
  closeSync,
  constants,
  copyFileSync,
  lstatSync,
  mkdirSync,
  openSync,
  readSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeSync,
} from 'node:fs'
import { Database } from 'bun:sqlite'
import { dirname, join } from 'node:path'
import { syncPath } from './host'
import { paths } from './service'

// Everything here reads a site that keeps serving visitors. Its own processes
// can change those files at any moment, so nothing privileged follows a path
// below the site's data directory with a view of the rest of the host.

const cli = '/usr/local/bin/instatic'

/** The site changed under the reader. The caller starts the capture again. */
export class SiteChanged extends Error {
  constructor() {
    super('The site kept changing while it was being saved. Try again in a moment.')
  }
}

export interface Capture {
  id: string
  repository: string
  passwordFile: string
  /** The complete restic command line, without the executable. */
  args: string[]
  /** Read in place of the live SQLite file, or an extra database dump. */
  database: string
}

export interface LiveSite {
  copyDatabase(id: string, target: string): void
  archive(capture: Capture, workspace: string): { exitCode: number | null; output: string }
}

/** Run as the site's own account. Write a consistent copy of its database to standard output. */
export function copyDatabase(id: string) {
  const { dataDir } = paths(id)
  // One name, so that a copy cut off by a power loss is replaced by the next one.
  const copy = join('/var/lib/instatic/tmp', id, 'backup-copy.db')
  rmSync(copy, { recursive: true, force: true })
  try {
    const db = new Database(join(dataDir, 'site.db'), { readwrite: true, create: false })
    try {
      db.exec('PRAGMA busy_timeout = 30000')
      // Under WAL this reads one snapshot while the CMS keeps writing.
      db.query('VACUUM INTO ?').run(copy)
    } finally {
      db.close()
    }
    writeStandardOutput(copy)
  } finally {
    rmSync(copy, { force: true })
  }
}

function writeStandardOutput(path: string) {
  const file = openSync(path, 'r')
  try {
    const buffer = Buffer.allocUnsafe(1024 * 1024)
    for (let size = readSync(file, buffer); size > 0; size = readSync(file, buffer)) {
      let sent = 0
      while (sent < size) sent += writeSync(1, buffer, sent, size - sent)
    }
  } finally {
    closeSync(file)
  }
}

// Visitors come first on a small machine.
const background = ['Nice=10', 'CPUWeight=20', 'IOSchedulingClass=idle', 'OOMScoreAdjust=500']

// The archiver needs root to read the site and its encrypted repository. Give
// it a root directory holding exactly those, so a link planted by the site
// cannot lead anywhere else.
export function archivePlan(capture: Capture, jail: string, nonce: string) {
  if (!/^[a-f0-9]{24}$/.test(nonce)) throw new Error('Invalid capture ID')
  const { id, repository, passwordFile, args, database } = capture
  const { configDir, dataDir } = paths(id)
  const sqlite = database.endsWith('/site.db')
  const properties = [
    'RootDirectory=' + jail,
    'MountAPIVFS=no',
    'WorkingDirectory=/',
    'BindReadOnlyPaths=/usr/lib -/usr/lib64 /usr/bin/restic ' +
      [configDir + '/site.env', dataDir, passwordFile].join(' ') +
      ' ' +
      (sqlite ? database + ':' + dataDir + '/site.db' : database),
    'BindPaths=' + repository,
    'PrivateTmp=yes',
    'PrivateNetwork=yes',
    'PrivateIPC=yes',
    'NoNewPrivileges=yes',
    'RestrictNamespaces=yes',
    'RestrictAddressFamilies=AF_UNIX',
    'CapabilityBoundingSet=CAP_DAC_READ_SEARCH',
    // That capability could otherwise open files outside this root by handle.
    'SystemCallArchitectures=native',
    'SystemCallFilter=~open_by_handle_at ptrace process_vm_readv process_vm_writev pidfd_getfd',
    'UMask=0077',
    'LimitCORE=0',
    ...background,
  ]
  return [
    '--quiet',
    '--collect',
    '--wait',
    '--pipe',
    '--service-type=exec',
    '--unit=instatic.capture.' + nonce + '.service',
    ...properties.map((property) => '--property=' + property),
    '/usr/bin/restic',
    ...args,
  ]
}

/**
 * The copy runs as the site's account, which the site's own processes can
 * interfere with. In a unit of its own nothing outlives it, and it cannot keep
 * the host waiting for ever.
 */
export function copyPlan(id: string, nonce: string) {
  if (!/^[a-f0-9]{24}$/.test(nonce)) throw new Error('Invalid copy ID')
  const { user, dataDir } = paths(id)
  const properties = [
    'User=' + user,
    'Group=' + user,
    'WorkingDirectory=/',
    'ProtectSystem=strict',
    'ReadWritePaths=' + dataDir + ' /var/lib/instatic/tmp/' + id,
    'ProtectHome=yes',
    'PrivateDevices=yes',
    'PrivateTmp=yes',
    'PrivateNetwork=yes',
    'PrivateIPC=yes',
    'ProtectProc=invisible',
    'NoNewPrivileges=yes',
    'RestrictNamespaces=yes',
    'RestrictAddressFamilies=AF_UNIX',
    'CapabilityBoundingSet=',
    'UMask=0077',
    'LimitCORE=0',
    ...background,
    'RuntimeMaxSec=30min',
    'TimeoutStopSec=15s',
  ]
  return [
    '--quiet',
    '--collect',
    '--wait',
    '--pipe',
    '--service-type=exec',
    '--unit=instatic.copy.' + nonce + '.service',
    ...properties.map((property) => '--property=' + property),
    cli,
    'copy-database',
    id,
  ]
}

export const liveSite: LiveSite = {
  copyDatabase(id, target) {
    // The site could keep this file open after its copy has ended, and change
    // it once it is checked. Only a file it has never held goes any further.
    const received = target + '.part'
    const output = openSync(received, 'wx', 0o600)
    try {
      const child = Bun.spawnSync(
        ['/usr/bin/systemd-run', ...copyPlan(id, randomBytes(12).toString('hex'))],
        {
          stdin: 'ignore',
          stdout: output,
          stderr: 'ignore',
          env: { PATH: '/usr/bin:/bin', LANG: 'C' },
        }
      )
      if (!child.success) throw new Error('Could not copy the site database. Check available space.')
      copyFileSync(received, target, constants.COPYFILE_EXCL)
      syncPath(target)
    } finally {
      closeSync(output)
      rmSync(received)
    }
  },
  archive(capture, workspace) {
    const jail = join(workspace, 'root')
    mkdirSync(jail)
    chmodSync(jail, 0o755)
    symlinkSync('usr/lib', join(jail, 'lib'))
    symlinkSync('usr/lib64', join(jail, 'lib64'))
    const child = Bun.spawnSync(
      ['/usr/bin/systemd-run', ...archivePlan(capture, jail, randomBytes(12).toString('hex'))],
      { stdin: 'ignore', stdout: 'pipe', stderr: 'ignore', env: { PATH: '/usr/bin:/bin', LANG: 'C' } }
    )
    rmSync(jail, { recursive: true })
    return { exitCode: child.exitCode, output: child.stdout.toString() }
  },
}

/** One private work directory per site, under the host lock. A leftover belongs to a capture that died. */
export function withWorkspace<T>(directory: string, action: () => T) {
  const parent = lstatSync(dirname(directory))
  if (
    realpathSync(dirname(directory)) !== dirname(directory) ||
    !parent.isDirectory() ||
    parent.uid !== process.getuid?.() ||
    parent.mode & 0o077
  )
    throw new Error('Expected a private backup work directory')
  rmSync(directory, { recursive: true, force: true })
  mkdirSync(directory, { mode: 0o700 })
  try {
    return action()
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}
