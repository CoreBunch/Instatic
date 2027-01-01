import { createHash, randomUUID } from 'node:crypto'
import { chmodSync, lstatSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { requireNoTransfer } from './backup'
import { createOnce, managedDirectory, protectedText, run, syncPath } from './host'
import { refreshProxy } from './proxy'
import { installRecovery } from './startupRecovery'
import { installRenewal } from './systemUpdates'
import { verifiedCli } from './release'
import { removalRecord } from './removal'
import { paths, requireIdle } from './service'
import { siteLabels } from './siteLabel'
import { requireNewer } from './update'

const bin = '/usr/local/bin/instatic'
const records = '/etc/instatic/cli'
const exists = (path: string) => !!lstatSync(path, { throwIfNoEntry: false })
const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')

function requireQuietHost() {
  for (const id of siteLabels().keys()) {
    const { configDir, dataDir } = paths(id)
    const removed = removalRecord(id)
    if (removed?.complete) continue
    requireIdle(id)
    if (protectedText(join(configDir, 'install-complete')) !== protectedText(join(configDir, 'install-version')) ||
        (exists(join(configDir, 'bootstrap.json')) && !exists(join(configDir, 'bootstrap-complete'))) ||
        exists('/run/instatic.admin/backup-' + id + '.restart'))
      throw new Error('Finish the pending installation or backup for ' + id)
    requireNoTransfer(dataDir)
  }
}

// The receipt is indexed by the authenticated executable digest. Write it
// before rename so either visible binary has a durable version after a crash.
export function replaceExecutable(path: string, bytes: Buffer, validate: (candidate: string) => void) {
  const temp = path + '.' + randomUUID()
  try {
    writeFileSync(temp, bytes, { flag: 'wx', mode: 0o700, flush: true })
    chmodSync(temp, 0o755)
    syncPath(temp)
    validate(temp)
    renameSync(temp, path)
    syncPath(dirname(path))
  } finally {
    if (exists(temp)) unlinkSync(temp)
  }
}

function installHostUnits() {
  installRecovery()
  installRenewal()
}

// Called under exclusive(). Never run the previous executable to determine
// its version or take the installed version from an untrusted release folder.
export function installCli(version: string, dir: string, upgrade: boolean) {
  managedDirectory(dirname(bin), 0o755, true)
  managedDirectory(records, 0o700)
  const bytes = verifiedCli(dir, version, process.arch, protectedText('/etc/instatic/release.pub', 0o644))
  const next = digest(bytes)
  let previous: string | null = null
  if (exists(bin)) {
    const stat = lstatSync(bin)
    if (!stat.isFile() || stat.uid !== 0 || stat.mode & 0o7022 || stat.nlink !== 1 || stat.size > 256 * 1024 * 1024)
      throw new Error('Check installed CLI permissions')
    const current = digest(readFileSync(bin))
    if (current === next) {
      if (run(bin, ['cli-version']) !== version) throw new Error('Unexpected installed version')
      createOnce(join(records, next), version)
      // Release 1.1.0 replaces itself without the files below.
      if (upgrade) {
        requireQuietHost()
        refreshProxy()
      }
      installHostUnits()
      return { changed: false, version }
    }
    if (!upgrade) throw new Error('Use instatic upgrade-cli VERSION DIRECTORY first')
    if (!exists(join(records, current))) throw new Error('Cannot verify installed CLI. Review the trusted installation.')
    previous = protectedText(join(records, current))
    requireNewer(previous, version)
    requireQuietHost()
  } else if (upgrade) throw new Error('Expected an installed CLI')
  replaceExecutable(bin, bytes, candidate => {
    if (run(candidate, ['cli-version']) !== version) throw new Error('CLI version differs from the signed release')
    run(candidate, ['doctor', '--json'])
    createOnce(join(records, next), version)
    // The tool on disk still accepts being upgraded if this stops half way.
    if (upgrade) refreshProxy()
  })
  installHostUnits()
  return { changed: true, previous, version }
}
