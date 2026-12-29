import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  chmodSync,
  mkdtempSync,
  openSync,
  renameSync,
  readdirSync,
  readFileSync,
  readSync,
  readlinkSync,
  rmSync,
  symlinkSync,
} from 'node:fs'
import { dirname, join } from 'node:path'
import { randomBytes, createHash } from 'node:crypto'
import { Type } from '@sinclair/typebox'
import { Value } from '@sinclair/typebox/value'
import { environmentValue, paths, serviceUnit, siteEnvironment } from './service'
import { releaseName, verifiedArchive } from './release'
import { normalizePostgresUrl } from './postgresBackup'
import { assertEmptyDatabase, postgresIdentity } from './postgresIdentity'
import { assertPostgresProvision } from './postgresProvision'
import { checkOperation, hostIdentity, receipt, projectFingerprint } from './installationReceipt'
import { assertAvailableId } from './siteLabel'
import { checkSpace } from './storage'
import { createOnce, managedDirectory, protectedText, run, syncDirectory } from './host'

const releases = '/opt/instatic/releases'
const exists = (path: string) => !!lstatSync(path, { throwIfNoEntry: false })

// Check every component before reading the manifest or changing permissions.
// In particular, a regular dist/index.html may be reached through a linked dist.
function releaseDigest(root: string, prepare: boolean) {
  const hash = createHash('sha256')
  const buffer = Buffer.allocUnsafe(256 * 1024)
  function visit(path: string, relative: string) {
    const stat = lstatSync(path)
    // Linux symlinks report mode 0777. Reject links before inspecting access bits.
    if (!stat.isDirectory() && (!stat.isFile() || stat.nlink !== 1))
      throw new Error('Links and special files are not allowed in releases')
    if (stat.uid !== process.getuid?.() || stat.mode & 0o7022)
      throw new Error('Unsafe release ownership or permissions')
    if (relative === '.tree' || relative === '.archive') {
      if (prepare || !stat.isFile() || (stat.mode & 0o077) !== 0 || stat.size !== 64)
        throw new Error('Unexpected release marker')
      return
    }
    const mode = stat.isDirectory() || relative === 'instatic-server' ? 0o755 : 0o644
    if (prepare) chmodSync(path, mode)
    else if ((stat.mode & 0o777) !== mode) throw new Error('Unexpected release permissions')
    // Bind entry names, types and byte boundaries, including empty directories.
    hash.update(JSON.stringify([relative, stat.isDirectory() ? null : stat.size]) + '\n')
    if (stat.isDirectory()) {
      for (const name of readdirSync(path).sort()) visit(join(path, name), join(relative, name))
      return
    }
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW)
    try {
      let length = 0
      for (;;) {
        const n = readSync(fd, buffer, 0, buffer.length, null)
        if (!n) break
        length += n
        hash.update(buffer.subarray(0, n))
      }
      if (length !== stat.size) throw new Error('Incomplete release file')
    } finally {
      closeSync(fd)
    }
  }
  visit(root, '')
  return hash.digest('hex')
}

export function validateRelease(root: string, version: string, arch: string, prepare = false) {
  const digest = releaseDigest(root, prepare)
  if (!prepare && readFileSync(join(root, '.tree'), 'utf8') !== digest)
    throw new Error('Installed release content changed')
  const manifest: unknown = JSON.parse(readFileSync(join(root, 'manifest.json'), 'utf8'))
  if (
    !Value.Check(
      Type.Object({
        name: Type.Literal('instatic-server'),
        version: Type.Literal(version),
        platform: Type.Literal('linux-' + arch),
        unixSocket: Type.Literal(true),
      }),
      manifest
    )
  ) {
    throw new Error(
      'Release does not match the selected version, architecture or private socket requirements.'
    )
  }
  if (
    !lstatSync(join(root, 'instatic-server')).isFile() ||
    !lstatSync(join(root, 'dist/index.html')).isFile()
  ) {
    throw new Error('Missing CMS executable or admin assets.')
  }
  if (prepare) createOnce(join(root, '.tree'), digest)
}

export function stageRelease(version: string, dir: string) {
  const trusted = protectedText('/etc/instatic/release.pub', 0o644)
  const { name, bytes } = verifiedArchive(dir, version, process.arch, trusted)
  const destination = join(releases, version)
  const digest = createHash('sha256').update(bytes).digest('hex')
  managedDirectory(releases, 0o755, true)
  if (exists(destination)) {
    managedDirectory(destination, 0o755, true)
    if (protectedText(join(destination, '.archive')) !== digest)
      throw new Error('Release already exists with different bytes')
    validateRelease(destination, version, process.arch)
    return destination
  }
  checkSpace(releases, bytes.length * 4)
  const tmp = mkdtempSync(join(releases, '.unpack-'))
  try {
    run(
      '/usr/bin/tar',
      ['--extract', '--gzip', '--no-same-owner', '--no-same-permissions', '--directory', tmp],
      bytes
    )
    const root = join(tmp, name)
    validateRelease(root, version, process.arch, true)
    createOnce(join(root, '.archive'), digest)
    renameSync(root, destination)
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
  return destination
}

function identity(user: string, table: 'passwd' | 'group' = 'passwd') {
  const query = Bun.spawnSync(['/usr/bin/getent', table, user])
  if (query.exitCode === 2) return null
  if (!query.success) throw new Error('Unable to verify service identity')
  return query.stdout.toString().trim().split(':')
}

export function siteIdentity(id: string) {
  const { user, dataDir } = paths(id)
  const account = identity(user)
  if (!account) return null
  if (
    account[0] !== user ||
    !/^[1-9]\d*$/.test(account[2] ?? '') ||
    !/^[1-9]\d*$/.test(account[3] ?? '') ||
    account[4] !== 'Instatic site ' + id ||
    account[5] !== dataDir ||
    account[6] !== '/usr/sbin/nologin' ||
    run('/usr/bin/id', ['-Gn', user]) !== user
  ) {
    throw new Error('Existing OS user does not match site identity')
  }
  return Number(account[2])
}

function provisionUser(id: string) {
  const { user, dataDir } = paths(id)
  const marker = 'Instatic site ' + id
  if (!identity(user))
    run('/usr/sbin/useradd', [
      '--system',
      '--user-group',
      '--no-create-home',
      '--home-dir',
      dataDir,
      '--shell',
      '/usr/sbin/nologin',
      '--comment',
      marker,
      user,
    ])
  if (siteIdentity(id) === null) throw new Error('Unable to verify service identity')
}

export function managerConnection(id: string) {
  const { configDir } = paths(id)
  const runtime = '/run/instatic-' + id
  const socket = join(runtime, 'cms.sock')
  const uid = siteIdentity(id)
  const dir = lstatSync(runtime)
  if (!dir.isDirectory() || dir.uid !== uid || dir.mode & 0o067)
    throw new Error('Unsafe site runtime directory')
  const listener = lstatSync(socket)
  if (!listener.isSocket() || listener.uid !== uid) throw new Error('Unexpected site listener')
  const token = environmentValue(protectedText(join(configDir, 'site.env')), 'INSTATIC_MANAGER_TOKEN')
  return { unix: socket, token }
}

export async function managerInfo(id: string): Promise<unknown> {
  const { unix, token } = managerConnection(id)
  const res = await fetch('http://localhost/_instatic/manager/v1/info', {
    unix,
    redirect: 'error',
    signal: AbortSignal.timeout(2000),
    headers: { authorization: 'Bearer ' + token },
  })
  if (!res.ok) throw new Error('Manager rejected health check')
  return res.json()
}

export async function siteState(id: string) {
  const info = await managerInfo(id)
  if (
    !Value.Check(
      Type.Object({
        apiVersion: Type.Literal(1),
        needsSetup: Type.Boolean(),
        empty: Type.Optional(Type.Boolean()),
        version: Type.String(),
      }),
      info
    )
  ) {
    throw new Error('Unexpected Manager API response')
  }
  return { version: info.version, needsSetup: info.needsSetup, empty: info.empty === true }
}

export async function probeSite(id: string) {
  const { version, needsSetup } = await siteState(id)
  return { version, needsSetup }
}

export async function waitForSite(id: string) {
  const deadline = Date.now() + 30000
  while (true) {
    try {
      return await probeSite(id)
    } catch (cause) {
      if (Date.now() > deadline)
        throw new Error('Site did not become ready. Check ' + paths(id).unit + ' in the system journal.', {
          cause,
        })
      await Bun.sleep(300)
    }
  }
}

export { assertEmptyDatabase }

// Configuration is installed atomically, followed by the account, release
// pointer, unit and finally systemd-managed data. A retry may resume a prefix
// of that sequence. Never recreate an identity or database for a live site.
export function checkInstallProgress(state: {
  configured: boolean
  account: boolean
  linked: boolean
  unit: boolean
  stateDirectory: boolean
  initialized: boolean
  completed: boolean
}) {
  if (
    (state.account && !state.configured) ||
    (state.linked && !state.account) ||
    (state.unit && !state.linked) ||
    (state.stateDirectory && !state.unit) ||
    (state.initialized && !state.stateDirectory) ||
    (state.completed && (!state.initialized || !state.unit))
  ) {
    throw new Error(
      'Unexpected existing site or missing installation state. Check configuration and backups.'
    )
  }
}

export function installEnvironment(
  id: string,
  databaseUrl: string | undefined,
  previous?: string,
  projectKey?: string
) {
  if (databaseUrl !== undefined) databaseUrl = normalizePostgresUrl(databaseUrl)
  if (previous === undefined) {
    return siteEnvironment({
      id,
      databaseUrl,
      secretKey: projectKey ?? randomBytes(32).toString('base64'),
      managerToken: randomBytes(32).toString('base64url'),
    })
  }
  // An attached domain is part of the existing site. Preserve it together
  // with both secrets and reject any other drift, including extra env fields.
  if (databaseUrl && environmentValue(previous, 'DATABASE_URL') !== databaseUrl)
    throw new Error('Existing site configuration or database differs')
  const expected = siteEnvironment({
    postgresId: databaseUrl ? environmentValue(previous, 'INSTATIC_POSTGRES_ID') : undefined,
    id,
    databaseUrl,
    secretKey: projectKey ?? environmentValue(previous, 'INSTATIC_SECRET_KEY'),
    managerToken: environmentValue(previous, 'INSTATIC_MANAGER_TOKEN'),
    publicOrigin: environmentValue(previous, 'PUBLIC_ORIGIN') || undefined,
  })
  // A stored installation without private access must still support ordinary
  // lifecycle operations. Do not silently enable a new listener on retry.
  if (previous !== expected && previous !== expected.replace('INSTATIC_SITE_TUNNEL=1\n', ''))
    throw new Error('Existing site configuration or database differs')
  return previous
}

export function databaseFromFile(path: string) {
  try {
    // The operator may have put this file in a shared temporary directory.
    const fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW)
    try {
      const stat = fstatSync(fd)
      if (!stat.isFile() || stat.uid !== 0 || stat.nlink !== 1 || stat.mode & 0o077 || stat.size > 8194)
        throw new Error('Invalid credentials file')
      return readFileSync(fd, 'utf8').trim()
    } finally {
      closeSync(fd)
    }
  } catch {
    // A caller may have supplied the connection string in place of its path.
    throw new Error('Supply the PostgreSQL URL in a private root-owned file')
  }
}

function publishConfig(id: string, version: string, env: string, operation?: string, projectKey?: string) {
  const { configDir } = paths(id)
  // Stage outside /etc/instatic/sites so inspection never sees a partial site.
  const staging = mkdtempSync('/etc/instatic/.install-')
  try {
    createOnce(join(staging, 'install-version'), version)
    createOnce(join(staging, 'site.env'), env)
    if (projectKey) createOnce(join(staging, 'bootstrap-project'), projectFingerprint(projectKey))
    if (operation)
      createOnce(
        join(staging, 'bootstrap.json'),
        JSON.stringify(receipt(id, version, operation, env, hostIdentity(true)))
      )
    syncDirectory(staging)
    renameSync(staging, configDir)
    syncDirectory(dirname(configDir))
  } finally {
    rmSync(staging, { recursive: true, force: true })
  }
}

export function checkData(id: string, uid: number | null, sqlite: boolean) {
  const site = paths(id)
  const temp = '/var/lib/instatic/tmp/' + id
  const runtime = '/run/instatic-' + id
  let stateDirectory = false
  for (const path of [site.dataDir, temp, runtime]) {
    const stat = lstatSync(path, { throwIfNoEntry: false })
    if (!stat) continue
    stateDirectory = true
    // An attached proxy has traverse permission on the runtime directory.
    if (!stat.isDirectory() || stat.uid !== uid || stat.mode & (path === runtime ? 0o067 : 0o077))
      throw new Error('Unsafe existing site directory')
  }
  let initialized = exists(site.dataDir)
  if (sqlite && initialized) {
    const db = lstatSync(join(site.dataDir, 'site.db'), { throwIfNoEntry: false })
    if (db && (!db.isFile() || db.uid !== uid || db.nlink !== 1))
      throw new Error('Unsafe existing SQLite database')
    initialized = !!db?.size
  }
  return { stateDirectory, initialized }
}

// Check both views. The files on disk may differ from the loaded service
// before daemon-reload, and systemd can inherit overrides from other paths.
export async function checkInstallService(
  id: string,
  phase: 'partial' | 'installed' | 'reloaded',
  published: boolean,
  entries: string[],
  readOverride: (path: string) => string,
  field: (name: string) => string
) {
  const file = '/etc/systemd/system/' + paths(id).unit
  const name = 'instatic-proxy.conf'
  const access = file + '.d/' + name
  if (entries.length !== (published ? 1 : 0)) throw new Error('Unexpected site service overrides')
  if (published) {
    const { proxyAccess } = await import('./proxy')
    if (phase === 'partial' || entries[0] !== name || readOverride(access) !== proxyAccess(id))
      throw new Error('Unexpected site service overrides')
  }

  const state = field('LoadState')
  // A crash between publishing the unit and daemon-reload can leave the
  // manager unaware of it. Never start without rechecking the loaded unit.
  if (state === 'not-found' && phase === 'partial' && !field('FragmentPath') && !field('DropInPaths')) return
  if (
    state !== 'loaded' ||
    field('FragmentPath') !== file ||
    field('NeedDaemonReload') !== 'no' ||
    field('DropInPaths') !== (published ? access : '')
  )
    throw new Error('Check the loaded site service and overrides before installing')
}

export async function installSite(
  id: string,
  version: string,
  dir: string,
  databaseFile?: string,
  operation?: string,
  projectKey?: string
) {
  const site = paths(id)
  releaseName(version, process.arch)
  const unit = '/etc/systemd/system/' + site.unit
  const destination = join(releases, version)
  const temp = '/var/lib/instatic/tmp/' + id
  const runtime = '/run/instatic-' + id
  const complete = join(site.configDir, 'install-complete')
  const databaseUrl =
    databaseFile === undefined ? undefined : normalizePostgresUrl(databaseFromFile(databaseFile))
  managedDirectory(dirname(unit))
  managedDirectory(dirname(site.configDir), 0o700)
  for (const path of [site.dataDir, temp, runtime, dirname(site.release)])
    managedDirectory(dirname(path), 0o755, true)

  const configured = exists(site.configDir)
  if (!configured) assertAvailableId(id)
  checkOperation(id, operation, configured, projectKey)
  if (configured) {
    managedDirectory(site.configDir, 0o700)
    if (protectedText(join(site.configDir, 'install-version')) !== version)
      throw new Error('Use an explicit update to change the installed release')
  }
  const env = installEnvironment(
    id,
    databaseUrl,
    configured ? protectedText(join(site.configDir, 'site.env')) : undefined,
    projectKey
  )
  const uid = siteIdentity(id)
  if (uid === null && identity(site.user, 'group')) throw new Error('Conflicting site group')
  const definition = serviceUnit(id, databaseUrl ? 'postgres' : 'sqlite')
  const hasUnit = exists(unit)
  const completed = exists(complete)
  const published = !!environmentValue(env, 'PUBLIC_ORIGIN')
  if (published && !completed) throw new Error('Unexpected public origin on an incomplete installation')
  const overrides = unit + '.d'
  const checkService = (phase: 'partial' | 'installed' | 'reloaded') => {
    if (protectedText(unit, 0o644) !== definition) throw new Error('Conflicting site service')
    if (exists(overrides)) managedDirectory(overrides)
    return checkInstallService(
      id,
      phase,
      published,
      exists(overrides) ? readdirSync(overrides) : [],
      (path) => {
        if (lstatSync(path).nlink !== 1) throw new Error('Unexpected shared service override')
        return protectedText(path, 0o644)
      },
      (name) => run('/usr/bin/systemctl', ['show', '--property=' + name, '--value', site.unit])
    )
  }
  if (hasUnit) {
    await checkService(completed ? 'installed' : 'partial')
  } else if (
    exists(overrides) ||
    run('/usr/bin/systemctl', ['show', '--property=LoadState', '--value', site.unit]) !== 'not-found'
  ) {
    throw new Error('Existing systemd service or overrides')
  }
  const releaseDir = dirname(site.release)
  if (exists(releaseDir)) {
    managedDirectory(releaseDir)
    if (!configured || readdirSync(releaseDir).some((name) => name !== 'current'))
      throw new Error('Unexpected site release directory')
  }
  const linked = exists(site.release)
  if (linked && readlinkSync(site.release) !== destination) throw new Error('Installed release differs')
  const { stateDirectory, initialized } = checkData(id, uid, !databaseUrl)
  if (completed && protectedText(complete) !== version) throw new Error('Installed version differs')
  checkInstallProgress({
    configured,
    account: uid !== null,
    linked,
    unit: hasUnit,
    stateDirectory,
    initialized,
    completed,
  })

  stageRelease(version, dir)
  if (databaseUrl) {
    // The database check runs unprivileged from the unit, including on reboot.
    const guard = '/usr/local/bin/instatic'
    const cli = lstatSync(guard, { throwIfNoEntry: false })
    if (!cli?.isFile() || cli.uid !== 0 || cli.mode & 0o6022 || !(cli.mode & 0o001))
      throw new Error('Install the verified, root-owned CLI at ' + guard + ' with mode 0755.')
    managedDirectory(dirname(guard), 0o755, true)
    await assertPostgresProvision(id, databaseUrl)
    if (!configured) await assertEmptyDatabase(databaseUrl)
  }
  if (!configured) publishConfig(id, version, env, operation, projectKey)
  const postgresId = databaseUrl ? environmentValue(env, 'INSTATIC_POSTGRES_ID') : ''
  if (databaseUrl) await postgresIdentity(id, databaseUrl, postgresId, hasUnit ? 'verify' : 'reserve')
  if (uid === null) provisionUser(id)
  managedDirectory(releaseDir, 0o755, true)
  if (!linked) symlinkSync(destination, site.release)
  createOnce(unit, definition, 0o644)
  run('/usr/bin/systemctl', ['daemon-reload'])
  await checkService('reloaded')
  run('/usr/bin/systemctl', ['enable', '--now', site.unit])
  const result = await waitForSite(id)
  if (result.version !== version) throw new Error('Running version differs from the requested release')
  if (databaseUrl) await postgresIdentity(id, databaseUrl, postgresId, 'complete')
  createOnce(complete, version)
  return { id, ...result }
}
