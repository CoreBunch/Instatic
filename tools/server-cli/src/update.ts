import {
  admitDestination,
  environmentHash,
  prepareCopy,
  resolveDestination,
  verifySwitch,
} from './postgresCutover'
import { randomUUID } from 'node:crypto'
import { lstatSync, mkdtempSync, rmSync, readlinkSync, renameSync, symlinkSync, unlinkSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { Type, type Static } from '@sinclair/typebox'
import { Value } from '@sinclair/typebox/value'
import { localBackup } from './backup'
import { handleBackup } from './backupCommands'
import { discardExport } from './backupExport'
import { SiteId } from './contract'
import { createOnce, managedDirectory, protectedText, replace, run, syncDirectory, uninterrupted } from './host'
import { checkData, probeSite, stageRelease, validateRelease, waitForSite } from './install'
import { admitVisitors, holdVisitors, pauseVisitors, visitorsHeld } from './proxy'
import {
  checkSavedDatabaseSpace,
  discardSavedDatabase,
  putBackDatabase,
  saveDatabase,
} from './savedDatabase'
import { installedService, requireStartable, stopSite } from './lifecycle'
import { rehearse } from './rehearse'
import { paths, requireIdle } from './service'
import { goBack, switchOver, VersionRejected, type SwitchableSite } from './switchover'

export const StableVersion = Type.String({
  pattern: '^(0|[1-9][0-9]*)[.](0|[1-9][0-9]*)[.](0|[1-9][0-9]*)$',
  maxLength: 64,
})
const digest = Type.String({ pattern: '^[0-9a-f]{64}$' })
const base = { id: SiteId, from: StableVersion, to: StableVersion }
const closed = { additionalProperties: false }
const Journal = Type.Union([
  Type.Object({ ...base, phase: Type.Literal('prepare') }, closed),
  Type.Object({ ...base, phase: Type.Literal('return'), rejected: Type.Boolean() }, closed),
  Type.Object(
    {
      ...base,
      phase: Type.Literal('switch'),
      snapshot: digest,
      exportId: digest,
      archive: digest,
      postgres: Type.Optional(
        Type.Object(
          { prior: digest, next: digest, staging: Type.String({ pattern: '^restore-[a-zA-Z0-9]{6,32}$' }) },
          closed
        )
      ),
    },
    closed
  ),
])
type Change = Static<typeof Journal>

export function checkUpdate(input: unknown, id: string): Change {
  if (!Value.Check(Journal, input) || input.id !== id)
    throw new Error('Expected an exact stable release and matching site')
  requireNewer(input.from, input.to)
  return input
}

export function requireNewer(from: string, to: string) {
  if (!Value.Check(StableVersion, from) || !Value.Check(StableVersion, to))
    throw new Error('Expected stable release versions')
  const old = from.split('.').map(BigInt)
  const next = to.split('.').map(BigInt)
  const i = old.findIndex((v, i) => v !== next[i])
  if (i < 0 || next[i]! < old[i]!) throw new Error('Update requires a newer release')
}

const exists = (p: string) => !!lstatSync(p, { throwIfNoEntry: false })
const ctl = (...args: string[]) => run('/usr/bin/systemctl', args)

function files(id: string) {
  const site = paths(id)
  return { ...site, journal: join(site.configDir, 'update.json'), hold: join(site.configDir, 'update-hold') }
}

// Both forward upgrades and approved recovery use the same held pin switch.
// Callers must stage and verify the matching data before exposing this release.
export function switchRelease(
  record: ReturnType<typeof installedService>,
  from: string,
  to: string,
  archive: string
) {
  const { configDir, release } = record.site
  const destination = '/opt/instatic/releases/' + to

  if (record.field('ActiveState') !== 'inactive') throw new Error('Expected a stopped site')
  managedDirectory(dirname(release), 0o755, true)
  managedDirectory(destination, 0o755, true)
  if (protectedText(join(destination, '.archive')) !== archive) throw new Error('Update archive changed')
  validateRelease(destination, to, process.arch)
  const current = readlinkSync(release)
  if (current !== destination) {
    if (current !== '/opt/instatic/releases/' + from) throw new Error('Unexpected current release')
    const temporary = release + '.' + randomUUID()
    symlinkSync(destination, temporary)
    renameSync(temporary, release)
  }
  syncDirectory(dirname(release))
  for (const name of ['install-version', 'install-complete']) replace(join(configDir, name), to, 0o600)
  syncDirectory(configDir)
}

type Switch = Extract<Change, { phase: 'switch' }>

function checkStorage(record: ReturnType<typeof installedService>) {
  if (!checkData(record.id, record.uid, record.sqlite).initialized)
    throw new Error('Review site storage before resuming the update')
}

function isHeld(id: string) {
  const { hold, unit } = files(id)
  if (!exists(hold)) return false
  if (protectedText(hold) !== unit) throw new Error('Unexpected update hold')
  return true
}

function hold(id: string) {
  const { hold, configDir, unit } = files(id)
  createOnce(hold, unit)
  syncDirectory(configDir)
}

const runs = (id: string, version: string) =>
  readlinkSync(paths(id).release) === '/opt/instatic/releases/' + version

function release(id: string, version: string) {
  const { hold, configDir } = files(id)
  const ready = installedService(id)
  if (ready.version !== version) throw new Error('Release change incomplete')
  requireStartable(ready)
  if (isHeld(id)) {
    unlinkSync(hold)
    syncDirectory(configDir)
  }
  return ready
}

function start({ site, field }: ReturnType<typeof installedService>) {
  if (field('ActiveState') === 'active') return
  ctl('reset-failed', site.unit)
  // Starting completes only once visitors are let in. Do not wait for that.
  ctl('start', '--no-block', site.unit)
}

function requireHealthy(health: Awaited<ReturnType<typeof probeSite>>, version: string) {
  if (health.version !== version || health.needsSetup)
    throw new Error('Site did not return with the expected version and owner')
}

// A version that crashes on its first start will not do better on the next.
// Give up at once instead of keeping visitors waiting.
async function firstStart(record: ReturnType<typeof installedService>, version: string) {
  const { id, field, site } = record
  const deadline = Date.now() + 30000
  while (true) {
    try {
      requireHealthy(await probeSite(id), version)
      return
    } catch (cause) {
      // While the unit waits to admit visitors, systemd neither restarts nor
      // fails a process that has already ended.
      const ended = field('SubState') === 'start-post' && field('MainPID') === '0'
      const crashed = ended || field('NRestarts') !== '0' || field('ActiveState') === 'failed'
      if (crashed || Date.now() > deadline) {
        // A host that shuts down stops the site as well.
        if (ctl('show', '--property=SystemState', '--value') === 'stopping') throw cause
        throw new VersionRejected(
          'The new version is not healthy. Check ' + site.unit + ' in the system journal.',
          { cause }
        )
      }
      await Bun.sleep(100)
    }
  }
}

const rejectedRelease = 'rejected-update.json'

/** The version that did not start on this site, until an update succeeds. */
export function rejectedUpdate(id: string) {
  const path = join(paths(id).configDir, rejectedRelease)
  return exists(path) ? checkUpdate(JSON.parse(protectedText(path)), id).to : null
}

function finish(change: Change) {
  const { id } = change
  const { configDir, journal } = files(id)
  const rejected = join(configDir, rejectedRelease)
  if (change.phase === 'switch') {
    replace(join(configDir, 'last-update.json'), JSON.stringify(change), 0o600)
    if (exists(rejected)) unlinkSync(rejected)
  }
  // The nightly check must not try the same version on the live site again.
  if (change.phase === 'return' && change.rejected) replace(rejected, JSON.stringify(change), 0o600)
  unlinkSync(journal)
  syncDirectory(configDir)
  discardSavedDatabase(id)
}

/** Nothing was switched. Make sure the untouched site runs, and forget the attempt. */
async function abandon(change: Change) {
  const { id, from } = change
  checkStorage(installedService(id))
  start(release(id, from))
  requireHealthy(await waitForSite(id), from)
  finish(change)
  return { id, version: from, healthy: true }
}

/** What the steps of a switch do on this host. */
function switchable(change: Change): SwitchableSite {
  const { id } = change
  const { configDir, journal } = files(id)
  const record = installedService(id, change)
  return {
    isHeld: () => isHeld(id),
    hold: () => hold(id),
    release: (version) => void release(id, version),
    runs: (version) => runs(id, version),
    pin: (version) =>
      switchRelease(record, version === change.to ? change.from : change.to, version, releaseArchive(change, version)),
    visitorsHeld: () => visitorsHeld(id),
    holdVisitors: () => holdVisitors(id),
    admitVisitors: () => admitVisitors(id),
    pauseVisitors: () => pauseVisitors(id),
    stop: () => stopSite(record),
    start: () => start(record),
    saveDatabase: () => saveDatabase(id, record.uid),
    putBackDatabase: () => putBackDatabase(id, record.uid),
    firstStart: (version) => firstStart(record, version),
    healthy: async (version) => requireHealthy(await waitForSite(id), version),
    admitted: () => admitted(record),
    decideReturn(rejected) {
      change = checkUpdate({ id, from: change.from, to: change.to, phase: 'return', rejected }, id)
      replace(journal, JSON.stringify(change), 0o600)
      syncDirectory(configDir)
    },
    finish: () => finish(change),
  }
}

// The decision to switch names the exact archive that was rehearsed.
const releaseArchive = (change: Change, version: string) =>
  change.phase === 'switch' && version === change.to
    ? change.archive
    : protectedText(join('/opt/instatic/releases', version, '.archive'))

async function switchSqlite(change: Switch) {
  const { id, from, to } = change
  const record = installedService(id, change)
  if (!record.sqlite) throw new Error('Unexpected site database')
  checkStorage(record)
  await uninterrupted(() => switchOver(switchable(change), from, to))
  return { id, version: to, healthy: true, snapshot: change.snapshot, exportId: change.exportId }
}

async function admitted({ field }: ReturnType<typeof installedService>) {
  const deadline = Date.now() + 10000
  while (field('ActiveState') !== 'active') {
    if (Date.now() > deadline) throw new Error('Visitors cannot reach the new version. Check the site service.')
    await Bun.sleep(100)
  }
}

// PostgreSQL moves to a new database, prepared while the site is stopped.
// Once that switch is durable it only goes forward: the new CMS could already
// have accepted a request.
async function switchPostgres(change: Switch, postgres: NonNullable<Switch['postgres']>) {
  const { id, from, to } = change
  const { configDir } = files(id)
  const record = installedService(id, change)
  if (record.sqlite) throw new Error('Unexpected site database')
  checkStorage(record)
  const held = isHeld(id)
  const work = join('/var/lib/instatic/restores', id, postgres.staging)
  const file = join(configDir, 'site.env')
  const live = protectedText(file)
  const next = await verifySwitch(id, work, live, postgres, held)
  if (live !== next) {
    if (record.field('ActiveState') !== 'inactive') throw new Error('Expected stopped site')
    replace(file, next, 0o600)
    syncDirectory(configDir)
  }
  if (held) switchRelease(record, from, to, change.archive)
  start(release(id, to))
  requireHealthy(await waitForSite(id), to)
  finish(change)
  return { id, version: to, healthy: true, snapshot: change.snapshot, exportId: change.exportId }
}

export function pendingUpdate(id: string) {
  const { configDir, journal } = files(id)
  if (!exists(configDir)) throw new Error('Site is not installed')
  managedDirectory(configDir, 0o700)
  if (!exists(journal)) throw new Error('There is no pending update for this site')
  const value: unknown = JSON.parse(protectedText(journal))
  if (exists(join(configDir, 'restore.json')) || exists(join(configDir, 'restore-hold')))
    throw new Error('Pending recovery. Run instatic restore-resume ' + id)
  return checkUpdate(value, id)
}

export async function resumeUpdate(id: string) {
  const change = pendingUpdate(id)
  if (change.phase === 'prepare') return abandon(change)
  if (change.phase === 'return') {
    await uninterrupted(() => goBack(switchable(change), change.from, change.to))
    return { id, version: change.from, healthy: true }
  }
  return change.postgres ? switchPostgres(change, change.postgres) : switchSqlite(change)
}

export type UpdateDatabase = {
  file: string
  verify?: (current: string, url: string) => void
  consume?: (current: string, url: string) => void
}

export async function update(id: string, to: string, dir: string, database?: UpdateDatabase) {
  requireIdle(id)
  const record = installedService(id)
  const { version: from, field } = record
  const prepare = checkUpdate({ id, from, to, phase: 'prepare' }, id)
  const { configDir, journal } = files(id)
  const url = resolveDestination(record.sqlite, database?.file)
  const current = protectedText(join(configDir, 'site.env'))
  if (url) database?.verify?.(current, url)
  if (url) await admitDestination(id, current, url)
  requireStartable(record)
  const health = await probeSite(id)
  if (field('ActiveState') !== 'active' || health.needsSetup || health.version !== from)
    throw new Error('Update requires a healthy, claimed site')
  const target = stageRelease(to, dir)
  const archive = protectedText(join(target, '.archive'))
  await handleBackup(['backup', 'list', id])
  if (record.sqlite) {
    discardSavedDatabase(id)
    checkSavedDatabaseSpace(id)
  }
  // Consume a one-use grant durably before any interruption or database write.
  if (url) database?.consume?.(current, url)
  createOnce(journal, JSON.stringify(prepare))
  syncDirectory(configDir)
  let exportId: string | undefined
  // Once the old version runs on its own data again, nothing will ever return
  // to this export. The local snapshot it was made from stays.
  const discardUnused = () => {
    if (exportId && !exists(journal) && runs(id, from)) discardExport(localBackup(id), exportId)
  }
  try {
    // SQLite sites are saved and rehearsed while they keep serving visitors.
    if (url) {
      hold(id)
      stopSite(record)
    }
    const copy = await handleBackup(['backup', 'create', id], undefined, 'protect')
    if (
      !('sourceSnapshotId' in copy) ||
      copy.version !== from ||
      copy.database !== (url ? 'postgres' : 'sqlite')
    )
      throw new Error('Unconfirmed recovery point')
    exportId = copy.exportId
    const snapshot = copy.sourceSnapshotId
    let postgres
    if (url) {
      const staged = await handleBackup(['backup', 'import', id, copy.exportId])
      if (!('directory' in staged)) throw new Error('Missing PostgreSQL export')
      let next
      try {
        if (
          !('id' in staged) ||
          !('databaseDump' in staged) ||
          typeof staged.databaseDump !== 'string' ||
          staged.id !== copy.exportId ||
          staged.version !== from ||
          staged.database !== 'postgres'
        )
          throw new Error('Missing PostgreSQL export')
        if (protectedText(join(staged.directory, configDir, 'site.env')) !== current)
          throw new Error('Backup configuration changed')
        next = await prepareCopy(id, to, current, current, staged.databaseDump, url, false)
      } finally {
        rmSync(staged.directory, { recursive: true, force: true })
      }
      const work = mkdtempSync(join(dirname(staged.directory), 'restore-'))
      createOnce(join(work, 'prior.env'), current)
      createOnce(join(work, 'replacement.env'), next)
      syncDirectory(work)
      syncDirectory(dirname(work))
      postgres = { prior: environmentHash(current), next: environmentHash(next), staging: basename(work) }
    } else
      for (const version of [from, to]) {
        const probe = await rehearse(id, snapshot, version)
        if (probe.needsSetup || probe.sourceVersion !== from || probe.version !== version)
          throw new Error('Recovery rehearsal failed')
      }
    const change = checkUpdate(
      {
        id,
        from,
        to,
        phase: 'switch',
        snapshot,
        exportId: copy.exportId,
        archive,
        ...(postgres && { postgres }),
      },
      id
    )
    // The backup, and whatever else the host did meanwhile, took space too.
    if (!url) checkSavedDatabaseSpace(id)
    replace(journal, JSON.stringify(change), 0o600)
  } catch (error) {
    // Read the durable decision, including after any error during replacement.
    await resumeUpdate(id)
    discardUnused()
    throw error
  }
  syncDirectory(configDir)
  try {
    return await resumeUpdate(id)
  } catch (error) {
    discardUnused()
    throw error
  }
}
