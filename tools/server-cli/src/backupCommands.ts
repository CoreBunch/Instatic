import { Type } from '@sinclair/typebox'
import { Value } from '@sinclair/typebox/value'
import { lstatSync, readdirSync, unlinkSync } from 'node:fs'
import { dirname, join } from 'node:path'
import {
  captureBackup,
  initRepository,
  listBackups,
  localBackup,
  postgresUrl,
  stageRestore,
  verifyBackups,
} from './backup'
import { s3Backup, s3Dir } from './backupS3'
import { SiteId } from './contract'
import { createOnce, managedDirectory, protectedText, replace, run } from './host'
import { dumpParent } from './postgresBackup'
import { waitForSite } from './install'
import { environmentValue, paths, serviceUnit } from './service'
import { postgresIdentity } from './postgresIdentity'
import { exportSnapshot, importSnapshot } from './backupExport'
import { checkSpace } from './storage'

const cli = '/usr/local/bin/instatic'
const units = '/etc/systemd/system'
const network = '[Service]\nRestrictAddressFamilies=AF_UNIX AF_INET AF_INET6\n'
const local = {
  checkSpace,
  exportSnapshot,
  importSnapshot,
  createOnce,
  managedDirectory,
  protectedText,
  waitForSite,
  captureBackup,
  initRepository,
  s3Backup,
  clearIntent: (path: string) => unlinkSync(path),
  listBackups,
  stageRestore,
  verifyBackups,
  systemctl: (...args: string[]) => run('/usr/bin/systemctl', args),
  exists: (path: string) => !!lstatSync(path, { throwIfNoEntry: false }),
  dropIns(file: string) {
    const dir = file + '.d'
    const stat = lstatSync(dir, { throwIfNoEntry: false })
    if (!stat) return []
    if (!stat.isDirectory() || stat.uid !== 0 || stat.mode & 0o022)
      throw new Error('Check backup override directory')
    return readdirSync(dir).map((name) => join(dir, name))
  },
  replaceUnit(path: string, previous: string, next: string) {
    const stat = lstatSync(path)
    managedDirectory(units)
    if (stat.nlink !== 1 || (stat.mode & 0o7777) !== 0o644 || protectedText(path, 0o644) !== previous)
      throw new Error('Refusing to overwrite an unexpected backup service')
    replace(path, next, 0o644)
  },
  checkPostgresTools() {
    try {
      for (const tool of ['psql', 'pg_dump', 'pg_restore']) run('/usr/bin/' + tool, ['--version'])
    } catch {
      throw new Error('Install compatible PostgreSQL client tools before backing up this site')
    }
  },
  checkCli() {
    const stat = lstatSync(cli)
    if (!stat.isFile() || stat.uid !== 0 || stat.mode & 0o022 || !(stat.mode & 0o100)) {
      throw new Error('Install a root-owned executable at ' + cli)
    }
    managedDirectory(dirname(cli))
  },
}

function scheduleUnits(id: string, days: number, postgres: boolean) {
  // Use an instance name so a site named backup-example cannot clash with the job.
  const name = 'instatic-backup@' + id
  const service = name + '.service'
  const timer = name + '.timer'
  return [
    [
      service,
      `[Unit]
Description=Back up Instatic site ${id}

[Service]
Type=oneshot
UMask=0077
PrivateTmp=yes
ProtectHome=yes
NoNewPrivileges=yes
RestrictAddressFamilies=AF_UNIX${postgres ? ' AF_INET AF_INET6' : ''}
ExecStart=${cli} backup scheduled ${id} ${days}
`,
    ],
    [
      timer,
      `[Unit]
Description=Daily backup of Instatic site ${id}

[Timer]
OnCalendar=*-*-* 03:00:00
RandomizedDelaySec=1h
Persistent=yes
Unit=${service}

[Install]
WantedBy=timers.target
`,
    ],
  ] as const
}

function planSchedule(host: typeof local, id: string, days: number, postgres: boolean) {
  host.checkCli()
  const files = scheduleUnits(id, days, postgres)
  const [[service], [timer]] = files
  const installed = host
    .systemctl('list-unit-files', '--no-legend', '--no-pager')
    .split('\n')
    .map((line) => line.trim().split(/\s+/)[0])
  // Check both paths before writing either one. createOnce also catches a racing writer.
  for (const [file, text] of files) {
    const path = join(units, file)
    const template = path.replace('@' + id, '@')
    if (host.dropIns(template).length) throw new Error('Unexpected backup template overrides')
    for (const extra of host.dropIns(path)) {
      if (
        file !== service ||
        extra !== path + '.d/instatic-s3.conf' ||
        !host.exists(path) ||
        host.protectedText(extra, 0o644) !== network
      )
        throw new Error('Unexpected backup overrides')
    }
    if (
      host.exists(path)
        ? host.protectedText(path, 0o644) !== text
        : installed.includes(file) || installed.includes(file.replace('@' + id, '@'))
    ) {
      throw new Error('Conflicting backup unit: ' + file)
    }
  }
  return () => {
    for (const [file, text] of files) host.createOnce(join(units, file), text, 0o644)
    host.systemctl('daemon-reload')
    host.systemctl('enable', '--now', timer)
    return { timer, keepDays: days }
  }
}

function readSchedule(host: typeof local, id: string, postgres: boolean) {
  paths(id)
  const name = 'instatic-backup@' + id
  const file = join(units, name + '.service')
  const timer = name + '.timer'
  if (!host.exists(file) || !host.exists(join(units, timer))) return { daily: false, keepDays: null }
  const prefix = 'ExecStart=' + cli + ' backup scheduled ' + id + ' '
  const days = host
    .protectedText(file, 0o644)
    .split('\n')
    .find((line) => line.startsWith(prefix))
    ?.slice(prefix.length)
  if (!days || !/^[1-9]\d{0,3}$/.test(days)) throw new Error('Unexpected backup service')
  // Validate both exact unit files without executing the installation closure.
  planSchedule(host, id, Number(days), postgres)
  for (const unit of [timer, name + '.service']) {
    const field = (property: string) => host.systemctl('show', '--property=' + property, '--value', unit)
    const dropIn = file + '.d/instatic-s3.conf'
    const extra = unit !== timer && host.exists(dropIn) ? dropIn : ''
    if (
      field('LoadState') !== 'loaded' ||
      field('FragmentPath') !== join(units, unit) ||
      field('DropInPaths') !== extra ||
      field('NeedDaemonReload') !== 'no'
    )
      throw new Error('Review backup units')
  }
  const state = (property: string) => host.systemctl('show', '--property=' + property, '--value', timer)
  return {
    daily: state('ActiveState') === 'active' && state('UnitFileState') === 'enabled',
    keepDays: Number(days),
  }
}

export function backupSchedule(id: string, postgres: boolean) {
  return readSchedule(local, id, postgres)
}

function schedule(host: typeof local, id: string, days: number, postgres: boolean, explicit: boolean) {
  const [[service, next], [timer]] = scheduleUnits(id, days, postgres)
  const file = join(units, service)
  if (host.exists(file) !== host.exists(join(units, timer)))
    throw new Error('Conflicting backup units. Check the service and timer together.')
  const current = readSchedule(host, id, postgres)
  if (current.keepDays === null || (!current.daily && current.keepDays === days))
    return planSchedule(host, id, days, postgres)()
  if (current.keepDays === days) return { timer, keepDays: days }
  if (!explicit) throw new Error('Conflicting backup unit. Supply the new retention explicitly.')
  const state = host.systemctl('show', '--property=ActiveState', '--value', service)
  if (!current.daily || !['inactive', 'failed'].includes(state))
    throw new Error('Expected an enabled daily timer and an idle backup service')
  // Only the retention in ExecStart may change. Leave the live timer and any
  // validated S3 opt-in alone. Starting a persistent timer can run missed jobs.
  const [[, previous]] = scheduleUnits(id, current.keepDays, postgres)
  function reload(expected: number) {
    host.systemctl('daemon-reload')
    const result = readSchedule(host, id, postgres)
    if (!result.daily || result.keepDays !== expected) throw new Error('Check loaded backup schedule')
  }
  host.replaceUnit(file, previous, next)
  try {
    reload(days)
  } catch (cause) {
    try {
      host.replaceUnit(file, next, previous)
      reload(current.keepDays)
    } catch (rollback) {
      throw new Error('Backup schedule rollback incomplete. Check the service and timer.', {
        cause: rollback,
      })
    }
    throw new Error('Backup schedule change failed. Previous retention restored.', { cause })
  }
  return { timer, keepDays: days }
}

const backup = Type.Literal('backup')
const capture = Type.Union([Type.Literal('create'), Type.Literal('schedule')])
const argumentsSchema = Type.Union([
  Type.Tuple([backup, capture, SiteId]),
  Type.Tuple([backup, capture, SiteId, Type.String({ pattern: '^[1-9]\\d{0,3}$' })]),
  Type.Tuple([
    backup,
    Type.Union([
      Type.Literal('init'),
      Type.Literal('list'),
      Type.Literal('verify'),
      Type.Literal('s3-enable'),
      Type.Literal('s3-copy'),
      Type.Literal('s3-list'),
    ]),
    SiteId,
  ]),
  Type.Tuple([
    backup,
    Type.Union([
      Type.Literal('stage'),
      Type.Literal('s3-stage'),
      Type.Literal('export'),
      Type.Literal('import'),
    ]),
    SiteId,
    Type.String({ pattern: '^[a-f0-9]{64}$' }),
  ]),
])

/** Call under exclusive(). The CLI selects site identities only, never arbitrary paths or binaries. */
export async function handleBackup(args: string[], host = local, mode: 'normal' | 'protect' = 'normal') {
  if (!Value.Check(argumentsSchema, args)) {
    throw new Error(
      'Expected backup create|schedule SITE [KEEP_DAYS], init|list|verify|s3-enable|s3-copy|s3-list SITE, stage|s3-stage|export SITE SNAPSHOT_ID or import SITE EXPORT_ID'
    )
  }
  const [, action, id, value] = args
  const site = paths(id)
  const protect = mode === 'protect'
  if (protect && action !== 'create') throw new Error('Expected backup creation')
  const options = localBackup(id)
  function checkS3Paths() {
    host.managedDirectory(s3Dir, 0o700)
    host.managedDirectory(dirname(options.passwordFile), 0o700)
  }
  const parent = '/var/lib/instatic/restores/' + id
  if (action === 'import') return host.importSnapshot(options, value)
  if (action === 's3-list' || action === 's3-stage') {
    checkS3Paths()
    if (action === 's3-stage') host.managedDirectory(parent, 0o700)
    return host.s3Backup(options, action, value, parent)
  }
  if (action !== 'init') {
    if (!host.exists(options.repository) || !host.exists(options.passwordFile))
      throw new Error('Set up local backups with instatic backup init ' + id)
    host.managedDirectory(options.repository, 0o700)
    host.managedDirectory(dirname(options.passwordFile), 0o700)
  }
  // Recovery must also work on a fresh machine with no installed site.
  if (action === 'list') return host.listBackups(options)
  if (action === 'export') return host.exportSnapshot(options, value)
  if (action === 'verify') {
    host.verifyBackups(options)
    return { verified: true }
  }
  if (action === 'stage') {
    host.managedDirectory(parent, 0o700)
    return host.stageRestore(options, value, parent)
  }

  if (action === 's3-copy') {
    checkS3Paths()
    return host.s3Backup(options, action)
  }

  const days = Number(value ?? 7)
  if (!host.exists(join(site.configDir, 'site.env'))) throw new Error('Missing installed site credentials')
  host.managedDirectory(site.configDir, 0o700)
  const env = host.protectedText(join(site.configDir, 'site.env'))
  const postgres = !!postgresUrl(id, env)
  if (
    host.protectedText(join(units, site.unit), 0o644) !== serviceUnit(id, postgres ? 'postgres' : 'sqlite')
  ) {
    throw new Error('Expected an installed Instatic site unit')
  }
  // Record a stop only for a running site. A retry in the same boot can
  // recover after SIGKILL without starting an intentionally inactive site.
  const intent = '/run/instatic.admin/backup-' + id + '.restart'
  if (protect && host.exists(intent)) throw new Error('Finish the interrupted backup first')
  async function restart() {
    host.systemctl('start', site.unit)
    await host.waitForSite(id)
    host.clearIntent(intent)
  }
  if (action !== 'schedule' && host.exists(intent)) {
    if (host.protectedText(intent) !== site.unit) throw new Error('Unexpected backup restart state')
    await restart()
  }
  if (postgres) {
    host.checkPostgresTools()
    host.managedDirectory(dumpParent, 0o700)
    if (host.exists(join(dumpParent, id))) throw new Error('Check for an interrupted PostgreSQL backup')
  }
  // A managed per-site drop-in is the opt-in. The base timer remains offline
  // for local SQLite sites and schedules retain their existing retention.
  const scheduled = join(units, 'instatic-backup@' + id + '.service')
  const dropIn = scheduled + '.d/instatic-s3.conf'
  const enabled = host.exists(dropIn)
  if (enabled && host.protectedText(dropIn, 0o644) !== network)
    throw new Error('Conflicting S3 backup configuration')
  if (action === 's3-enable') {
    if (!host.exists(scheduled) || !host.exists(scheduled.replace(/\.service$/, '.timer')))
      throw new Error('Enable a local backup schedule first')
    const retention = / ([1-9]\d{0,3})\n$/.exec(host.protectedText(scheduled, 0o644))?.[1]
    if (!retention) throw new Error('Unexpected backup service')
    planSchedule(host, id, Number(retention), postgres)
    host.managedDirectory(dirname(dropIn), 0o755)
    checkS3Paths()
    const result = host.s3Backup(options, enabled ? 's3-copy' : action)
    host.createOnce(dropIn, network, 0o644)
    host.systemctl('daemon-reload')
    return result
  }
  function copyToS3() {
    if (enabled) {
      checkS3Paths()
      host.s3Backup(options, 'scheduled')
    }
  }
  const enable = action === 'init' ? planSchedule(host, id, days, postgres) : undefined
  if (postgres && (action === 'create' || action === 'init'))
    await postgresIdentity(
      id,
      environmentValue(env, 'DATABASE_URL'),
      environmentValue(env, 'INSTATIC_POSTGRES_ID'),
      'verify'
    )
  if (action === 'init') {
    host.managedDirectory(dirname(options.repository))
    host.checkSpace(dirname(options.repository), 0)
    host.managedDirectory(dirname(options.passwordFile), 0o700)
    host.initRepository(options)
  }
  // Check credentials and repository availability before interrupting traffic.
  const snapshots = host
    .listBackups(options)
    .filter((snapshot) => snapshot.database === (postgres ? 'postgres' : 'sqlite'))
  if (action === 'schedule') return schedule(host, id, days, postgres, value !== undefined)
  host.checkSpace(options.repository, 0)
  if (enable && snapshots.length) {
    host.verifyBackups(options)
    copyToS3()
    const snapshot = snapshots.sort((a, b) => b.time.localeCompare(a.time))[0]
    return { ...enable(), snapshot, recoveryPasswordFile: options.passwordFile }
  }

  const state = () => host.systemctl('show', '--property=ActiveState', '--value', site.unit)
  const previous = state()
  if (protect && previous !== 'inactive') throw new Error('Stop the site before protecting its data')
  let capture
  if (previous === 'inactive') capture = host.captureBackup(options, protect ? 'preserve' : days)
  else if (previous === 'active') {
    host.createOnce(intent, site.unit)
    try {
      host.systemctl('stop', site.unit)
      if (state() !== 'inactive') throw new Error('Site did not stop cleanly')
      capture = host.captureBackup(options, days)
    } finally {
      await restart()
    }
  } else throw new Error('Site must be active or inactive before backup')
  const snapshot = capture.finish(copyToS3)
  if (protect) return host.exportSnapshot(options, snapshot.id)
  if (enable) return { ...enable(), snapshot, recoveryPasswordFile: options.passwordFile }
  return snapshot
}
