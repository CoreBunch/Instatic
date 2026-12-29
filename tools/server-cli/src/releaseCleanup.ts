import { createHash, randomUUID } from 'node:crypto'
import { lstatSync, readFileSync, readdirSync, readlinkSync, realpathSync, renameSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { managedDirectory, protectedText, syncDirectory } from './host'
import { validateRelease } from './install'
import { installedService } from './lifecycle'
import { releaseName, verifiedArchive } from './release'
import { lastRestore } from './restore'
import { requireIdle } from './service'
import { siteLabels } from './siteLabel'
import { checkUpdate } from './update'

const releases = '/opt/instatic/releases'
const links = '/opt/instatic/sites'
const present = (path: string) => !!lstatSync(path, { throwIfNoEntry: false })

// Fail closed on a partial installation, unmatched pin, recovery or known
// rollback dependency. Holding the host lock prevents a new reference.
function checkReferences(version: string) {
  const sites = siteLabels()
  if (!present(links)) throw new Error('Review site release directories before cleanup')
  managedDirectory(links)
  const entries = readdirSync(links)
  if (entries.length !== sites.size || entries.some((id) => !sites.has(id)))
    throw new Error('Review site release directories before cleanup')
  for (const id of sites.keys()) {
    requireIdle(id)
    const record = installedService(id)
    const { configDir, release } = record.site
    managedDirectory(join(links, id))
    if (readlinkSync(release) !== join(releases, record.version)) throw new Error('Unexpected release pin')
    const pid = record.field('MainPID')
    if (
      pid !== '0' &&
      readlinkSync('/proc/' + pid + '/exe') !== join(releases, record.version, 'instatic-server')
    )
      throw new Error('Running process differs from the release pin')
    const versions = [record.version]
    const update = join(configDir, 'last-update.json')
    if (present(update)) {
      const previous = checkUpdate(JSON.parse(protectedText(update)), id)
      versions.push(previous.from, previous.to)
    }
    if (present(join(configDir, 'last-restore.json'))) {
      const previous = lastRestore(id)
      versions.push(previous.version)
      if (previous.phase === 'recover') versions.push(previous.from)
    }
    if (versions.includes(version)) throw new Error('Release required by site ' + id)
  }
}

export function checkCleanupPaths(root: string, inputs: string[], mountInfo: string) {
  const inside = (path: string) => path === root || path.startsWith(root + '/')
  if (inputs.some(inside)) throw new Error('Preserve the signed release outside the expanded directory')
  // root contains only fixed path components and a validated release version.
  if (
    !mountInfo.trim() ||
    mountInfo
      .trim()
      .split('\n')
      .some((line) => {
        const target = line.split(' ')[4]
        return !target || inside(target)
      })
  )
    throw new Error('Check mount points before release cleanup')
}

// Only discard a reproducible expanded tree. Keep authenticated distribution
// bytes available for older portable backups, including copies held off-host.
export function cleanupRelease(version: string, dir: string, approval?: string) {
  const name = releaseName(version, process.arch)
  const root = join(releases, version)
  if (!present(root)) throw new Error('Release is not installed')
  managedDirectory(root, 0o755, true)
  checkReferences(version)
  const checksums = 'instatic-server-' + version + '-checksums.txt'
  const inputs = [checksums, checksums + '.sig', name + '.tar.gz'].map((file) =>
    realpathSync(join(dir, file))
  )
  checkCleanupPaths(root, inputs, readFileSync('/proc/self/mountinfo', 'utf8'))
  const trusted = protectedText('/etc/instatic/release.pub', 0o644)
  const { bytes } = verifiedArchive(dir, version, process.arch, trusted)
  const archive = createHash('sha256').update(bytes).digest('hex')
  if (protectedText(join(root, '.archive')) !== archive) throw new Error('Release archive differs')
  validateRelease(root, version, process.arch)
  if (approval === undefined) return { version, archive, removed: false }
  if (approval !== archive) throw new Error('Review the exact release before cleanup')
  const retired = join(releases, '.retired-' + randomUUID())
  renameSync(root, retired)
  syncDirectory(releases)
  rmSync(retired, { recursive: true })
  syncDirectory(releases)
  return { version, archive, removed: true }
}
