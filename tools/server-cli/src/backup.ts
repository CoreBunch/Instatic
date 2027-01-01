import { Database } from 'bun:sqlite'
import { Type, type TSchema } from '@sinclair/typebox'
import { Value } from '@sinclair/typebox/value'
import { execFileSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { basename, dirname, isAbsolute, join, normalize } from 'node:path'
import { createOnce } from './host'
import { liveSite, SiteChanged, withWorkspace, type LiveSite } from './liveSite'
import { checkDump, checkPostgresUrl, dumpPath, dumpPostgres } from './postgresBackup'
import { releaseName } from './release'
import { checkSpace } from './storage'
import { environmentValue, paths, siteEnvironment } from './service'

// Paths and the optional test root/binary are supplied by the local operator,
// never by a remote request. The caller holds the host lock.
export interface BackupOptions {
  id: string
  repository: string
  passwordFile: string
  root?: string
  restic?: string
  postgresBin?: string
  live?: LiveSite
}

export function localBackup(id: string): BackupOptions {
  paths(id)
  return { id, repository: '/var/backups/instatic/' + id, passwordFile: '/etc/instatic/backup-keys/' + id }
}

const verifiedTags = {
  sqlite: 'instatic-sqlite-v1-verified',
  postgres: 'instatic-postgres-v1-verified',
}
type DatabaseKind = keyof typeof verifiedTags
const hash = Type.String({ pattern: '^[a-f0-9]{64}$' })
const Snapshot = Type.Object({
  id: hash,
  time: Type.String(),
  hostname: Type.String(),
  tree: hash,
  tags: Type.Array(Type.String()),
})

function decode<T extends TSchema>(text: string, schema: T) {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    throw new Error('Invalid restic output')
  }
  if (!Value.Check(schema, raw)) throw new Error('Unexpected restic output')
  return raw
}

export function privatePath(path: string, directory: boolean) {
  const stat = lstatSync(path)
  if (
    realpathSync(path) !== path ||
    stat.uid !== process.getuid?.() ||
    stat.mode & 0o077 ||
    (directory ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1 || !stat.size)
  ) {
    throw new Error('Expected a private owner-only local path without links')
  }
}

function checkLocations(options: BackupOptions, staging?: string) {
  const { id, repository, passwordFile, root = '/' } = options
  const { configDir, dataDir } = paths(id)
  if (!isAbsolute(repository) || !isAbsolute(passwordFile) || realpathSync(root) !== root) {
    throw new Error('Use absolute local backup paths')
  }
  const locations = [repository, passwordFile, join(root, dataDir), join(root, configDir)]
  if (staging !== undefined) locations.push(staging)
  for (const [i, path] of locations.entries()) {
    if (
      normalize(path) !== path ||
      path.endsWith('/') ||
      locations.some((other, j) => i !== j && (path + '/').startsWith(other + '/'))
    ) {
      throw new Error('Backup, key, staging and site paths must be separate')
    }
  }
}

function checkPaths(options: BackupOptions, staging?: string) {
  checkLocations(options, staging)
  privatePath(options.repository, true)
  privatePath(options.passwordFile, false)
  if (staging !== undefined) privatePath(staging, true)
}

export type Repository = BackupOptions & { s3?: { credentialsFile: string; region: string } }

function resticArguments(options: Repository, command: string, ...args: string[]) {
  return [
    '--no-cache',
    '--repo',
    options.repository,
    '--password-file',
    options.passwordFile,
    ...(options.s3 ? ['-o', 's3.region=' + options.s3.region, '-o', 's3.bucket-lookup=path'] : []),
    command,
    ...args,
  ]
}

export function restic(options: Repository, command: string, ...args: string[]) {
  const binary = options.restic ?? '/usr/bin/restic'
  if (!isAbsolute(binary)) throw new Error('Expected an absolute restic executable')
  try {
    return execFileSync(
      binary,
      resticArguments(options, command, ...args),
      {
        cwd: options.root ?? '/',
        encoding: 'utf8',
        env: {
          PATH: '/usr/bin:/bin',
          ...(options.s3
            ? {
                AWS_SHARED_CREDENTIALS_FILE: options.s3.credentialsFile,
                AWS_EC2_METADATA_DISABLED: 'true',
              }
            : {}),
        },
        stdio: ['ignore', 'pipe', 'pipe'],
        // One line of about 450 bytes for every file of the site.
        maxBuffer: 512 * 1024 ** 2,
      }
    )
  } catch (error) {
    throw resticError(error, command)
  }
}

// Never propagate raw restic output, filenames or environment details.
function resticError(error: unknown, command: string) {
  if (error instanceof Error && 'code' in error && error.code === 'ENOENT')
    return new Error('Install restic first')
  return new Error(
    `restic ${command} failed. Check the repository, password file, lock and available space.`
  )
}

const Setup = Type.Object(
  {
    id: Type.String(),
    nonce: Type.String({ pattern: '^[a-f0-9]{32}$' }),
    config: hash,
  },
  { additionalProperties: false }
)
const present = (path: string) => !!lstatSync(path, { throwIfNoEntry: false })

function repositoryFingerprint(path: string) {
  privatePath(path, true)
  const config = join(path, 'config')
  const stat = lstatSync(config)
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > 65536) throw new Error('Invalid restic configuration')
  return createHash('sha256').update(readFileSync(config)).digest('hex')
}

/**
 * Caller holds the host lock and has checked both root-managed parents.
 * Stage each resource on its own filesystem. Journal the prepared pair before
 * either rename so an interrupted setup can finish without replacing a key.
 */
export function initRepository(options: BackupOptions) {
  checkLocations(options)
  const { id, repository, passwordFile } = options
  const keys = dirname(passwordFile)
  const stores = dirname(repository)
  privatePath(keys, true)
  const parent = lstatSync(stores)
  if (
    realpathSync(stores) !== stores ||
    !parent.isDirectory() ||
    parent.uid !== process.getuid?.() ||
    parent.mode & 0o022
  )
    throw new Error('Expected a trusted backup repository parent')
  const marker = join(keys, '.' + id + '.setup')
  const temporary = (nonce: string) => ({
    ...options,
    repository: join(stores, '.repository-' + nonce),
    passwordFile: join(keys, '.key-' + nonce),
  })
  if (!present(marker)) {
    if (present(repository) || present(passwordFile))
      throw new Error('Refusing to replace an existing repository or key. Use the manual backup commands.')
    const nonce = randomBytes(16).toString('hex')
    const staged = temporary(nonce)
    mkdirSync(staged.repository, { mode: 0o700 })
    let keyCreated = false
    try {
      writeFileSync(staged.passwordFile, randomBytes(32).toString('base64url') + '\n', {
        flag: 'wx',
        mode: 0o600,
        flush: true,
      })
      keyCreated = true
      restic(staged, 'init')
      createOnce(marker, JSON.stringify({ id, nonce, config: repositoryFingerprint(staged.repository) }))
    } catch (error) {
      if (!present(marker)) {
        rmSync(staged.repository, { recursive: true, force: true })
        if (keyCreated) rmSync(staged.passwordFile, { force: true })
      }
      throw error
    }
  }
  privatePath(marker, false)
  const setup = decode(readFileSync(marker, 'utf8'), Setup)
  if (setup.id !== id) throw new Error('Unexpected backup site')
  const staged = temporary(setup.nonce)
  const pending = (source: string, target: string) => {
    if (present(source) === present(target))
      throw new Error('Missing or conflicting backup paths. Check the original repository and key.')
    return present(source)
  }
  const moveKey = pending(staged.passwordFile, passwordFile)
  const moveRepo = pending(staged.repository, repository)
  privatePath(moveKey ? staged.passwordFile : passwordFile, false)
  if (repositoryFingerprint(moveRepo ? staged.repository : repository) !== setup.config)
    throw new Error('Repository differs from the original backup setup')
  if (moveKey) renameSync(staged.passwordFile, passwordFile)
  if (moveRepo) renameSync(staged.repository, repository)
}

export function checkTree(dir: string): number {
  let bytes = 4096
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    const entry = lstatSync(path)
    if (entry.isDirectory()) bytes += checkTree(path)
    else if (!entry.isFile() || entry.nlink !== 1) throw new Error('Links and special files are unsupported')
    else bytes += entry.size + 4096
  }
  return bytes
}

export function postgresUrl(id: string, text: string) {
  const url = environmentValue(text, 'DATABASE_URL')
  if (url === 'sqlite:' + paths(id).dataDir + '/site.db') return undefined
  checkPostgresUrl(url)
  return url
}

export function requireNoTransfer(data: string) {
  if (
    ['pending.json', 'transfer/state.json', 'restore-error.txt'].some((name) =>
      existsSync(join(data, 'manager', name))
    )
  ) {
    throw new Error('Resolve the pending Manager operation before backup or restore')
  }
}

/** Validate the site's own files. The database is checked separately, from a copy that cannot change. */
function checkSite(root: string, id: string) {
  const { configDir, dataDir } = paths(id)
  const env = join(root, configDir, 'site.env')
  privatePath(env, false)
  const text = readFileSync(env, 'utf8')
  const databaseUrl = postgresUrl(id, text)
  if (
    siteEnvironment({
      id,
      databaseUrl,
      postgresId: databaseUrl ? environmentValue(text, 'INSTATIC_POSTGRES_ID') : undefined,
      secretKey: environmentValue(text, 'INSTATIC_SECRET_KEY'),
      managerToken: environmentValue(text, 'INSTATIC_MANAGER_TOKEN'),
      publicOrigin: environmentValue(text, 'PUBLIC_ORIGIN') || undefined,
    }) !== text
  )
    throw new Error('Unsupported site environment')
  const data = join(root, dataDir)
  if (realpathSync(data) !== data || !lstatSync(data).isDirectory())
    throw new Error('Invalid site data directory')
  const bytes = checkTree(data)
  requireNoTransfer(data)
  if (databaseUrl && existsSync(join(data, 'site.db')))
    throw new Error('Unexpected SQLite file in PostgreSQL site')
  return { url: databaseUrl, bytes }
}

function checkDatabase(file: string) {
  const db = new Database(file, { readonly: true })
  try {
    db.exec('PRAGMA trusted_schema = OFF')
    if (!db.query("SELECT 1 FROM pragma_quick_check WHERE quick_check = 'ok'").get()) {
      throw new Error('SQLite integrity check failed')
    }
    if (
      db
        .query(
          `SELECT 1 FROM media_assets
      WHERE storage_adapter_id <> '' OR externally_hosted <> 0 OR EXISTS (
        SELECT 1 FROM json_each(variants_json) WHERE json_extract(value, '$.storageAdapterId') <> ''
      ) LIMIT 1`
        )
        .get()
    )
      throw new Error('External media requires a separate recovery workflow')
  } finally {
    db.close()
  }
}

export function verifyBackups(options: BackupOptions) {
  checkPaths(options)
  clearDeadLocks(options)
  restic(options, 'check', '--read-data')
}

/**
 * A backup cut off by a power loss leaves its lock behind, and restic would
 * refuse every later one. It removes only locks whose process is gone.
 */
export function clearDeadLocks(options: Repository) {
  const locks = join(options.repository, 'locks')
  if (existsSync(locks) && readdirSync(locks).length) restic(options, 'unlock')
}

export function listBackups(options: BackupOptions) {
  checkPaths(options)
  return verifiedInventory(options).map(({ snapshot }) => snapshot)
}

// The tree hash and timestamp identify the same content after restic re-encrypts
// a copied snapshot under a different key and assigns it a new ID.
export function verifiedInventory(options: Repository) {
  const host = 'instatic-' + options.id
  const output = restic(
    options,
    'snapshots',
    '--json',
    '--host',
    host,
    '--tag',
    verifiedTags.sqlite,
    '--tag',
    verifiedTags.postgres
  )
  return decode(output, Type.Array(Snapshot)).map(({ id, time, hostname, tags, tree }) => {
    const version = tags.find((tag) => tag.startsWith('cms:'))?.slice(4)
    const database: DatabaseKind = tags.includes(verifiedTags.postgres) ? 'postgres' : 'sqlite'
    if (
      hostname !== host ||
      !version ||
      tags.includes(verifiedTags.sqlite) === tags.includes(verifiedTags.postgres)
    )
      throw new Error('Unexpected backup metadata')
    releaseName(version, process.arch)
    return { tree, snapshot: { id, time, version, database } }
  })
}

// Published pages live in two slots. A publish during the capture can switch
// between them and leave the saved slot half old, half new.
function publishedSlot(data: string) {
  const pointer = lstatSync(join(data, 'uploads/published/current'), { throwIfNoEntry: false })
  return pointer ? pointer.ino + ':' + pointer.mtimeMs : ''
}

// A temporary file can disappear between listing a folder and looking at it.
const vanished = (error: unknown, data: string) =>
  error instanceof Error &&
  'code' in error &&
  error.code === 'ENOENT' &&
  'path' in error &&
  String(error.path).startsWith(data + '/')

/**
 * Save the site while it keeps serving visitors. Its database is copied in one
 * consistent step and archived in place of the live file. Uploads are only
 * ever added or replaced whole, so they are read directly, after the database:
 * everything it mentions is already on disk.
 */
export function captureBackup(options: BackupOptions, keepDays: number | 'preserve' = 7) {
  if (keepDays !== 'preserve' && (!Number.isSafeInteger(keepDays) || keepDays < 1))
    throw new Error('Invalid backup retention')
  checkPaths(options)
  const { id, root = '/' } = options
  const { dataDir, release } = paths(id)
  const target = readlinkSync(join(root, release))
  const version = basename(target)
  releaseName(version, process.arch)
  if (target !== '/opt/instatic/releases/' + version) throw new Error('Invalid release pin')
  const host = 'instatic-' + id
  for (let attempt = 1; ; attempt++) {
    const run = 'run:' + crypto.randomUUID()
    try {
      const { snapshotId, database } = captureOnce(options, ['--host', host, '--tag', 'cms:' + version, '--tag', run])
      return {
        finish: (beforeRetention?: () => void) =>
          finishBackup(options, keepDays, host, run, version, snapshotId, database, beforeRetention),
      }
    } catch (error) {
      if (!(error instanceof SiteChanged) && !vanished(error, join(root, dataDir))) throw error
      if (attempt === 4) throw new SiteChanged()
    }
  }
}

function captureOnce(options: BackupOptions, labels: string[]) {
  const { id, root = '/', repository, passwordFile, live = liveSite } = options
  const { configDir, dataDir } = paths(id)
  const data = join(root, dataDir)
  const { url, bytes } = checkSite(root, id)
  checkSpace(repository, bytes)
  const work = dirname(join(root, dumpPath(id)))
  return withWorkspace(work, () => {
    // Before the database: a publish between the two counts as a change too.
    const slot = publishedSlot(data)
    const database = url ? join(root, dumpPath(id)) : join(work, 'site.db')
    if (url) dumpPostgres(options, url, database)
    else {
      checkSpace(work, 2 * lstatSync(join(data, 'site.db')).size)
      live.copyDatabase(id, database)
      checkDatabase(database)
    }
    checkSpace(repository, bytes + lstatSync(database).size)
    const { exitCode, output } = live.archive(
      {
        id,
        repository,
        passwordFile,
        database,
        args: resticArguments(
          options,
          'backup',
          '--json',
          ...labels,
          ...['wal', 'shm', 'journal'].map((name) => '--exclude=' + dataDir + '/site.db-' + name),
          configDir.slice(1) + '/site.env',
          dataDir.slice(1),
          ...(url ? [dumpPath(id).slice(1)] : [])
        ),
      },
      work
    )
    // Restic reports 3 when a file disappeared before it could be read.
    if (exitCode !== 0 && exitCode !== 3) throw resticError(undefined, 'backup')
    const summary = decode(
      output.trim().split('\n').at(-1) ?? '',
      Type.Object({
        message_type: Type.Literal('summary'),
        snapshot_id: Type.String({ pattern: '^[a-f0-9]{8,64}$' }),
      })
    )
    if (exitCode === 3 || publishedSlot(data) !== slot) {
      restic(options, 'forget', summary.snapshot_id)
      throw new SiteChanged()
    }
    requireNoTransfer(data)
    const kind: DatabaseKind = url ? 'postgres' : 'sqlite'
    return { snapshotId: summary.snapshot_id, database: kind }
  })
}

function finishBackup(
  options: BackupOptions,
  keepDays: number | 'preserve',
  host: string,
  run: string,
  version: string,
  snapshotId: string,
  database: DatabaseKind,
  beforeRetention?: () => void
) {
  const verified = verifiedTags[database]
  const captured = () => {
    const result = decode(
      restic(options, 'snapshots', '--json', '--host', host, '--tag', run),
      Type.Array(Snapshot)
    )
    const snapshot = result[0]
    if (
      result.length !== 1 ||
      snapshot?.hostname !== host ||
      !snapshot.tags.includes(run) ||
      !snapshot.tags.includes('cms:' + version)
    )
      throw new Error('Could not confirm backup')
    return snapshot
  }
  verifyBackups(options)
  // The site was running while it was read. Only what a restore accepts may
  // count as a backup, and push an older one out.
  const { id } = captured()
  if (!id.startsWith(snapshotId)) throw new Error('Could not confirm backup')
  checkCatalog(options, id, database)
  // Tagging replaces the snapshot ID. Only a verified, complete run is eligible for retention.
  restic(options, 'tag', '--add', verified, id)
  const snapshot = captured()
  if (!snapshot.tags.includes(verified)) throw new Error('Could not confirm backup')
  beforeRetention?.()
  if (keepDays !== 'preserve')
    restic(
      options,
      'forget',
      '--host',
      host,
      '--tag',
      verified,
      '--group-by',
      'host',
      '--keep-within',
      keepDays + 'd',
      '--keep-last',
      '2',
      '--prune'
    )
  return { id: snapshot.id, time: snapshot.time, version, database }
}

// Validate the encrypted catalog before allowing a privileged restore. Only the
// site's state tree, environment, database dump and their ancestors may appear.
export function checkCatalog(options: BackupOptions, snapshot: string, database: DatabaseKind) {
  const { configDir, dataDir } = paths(options.id)
  const allowed = [configDir + '/site.env']
  if (database === 'postgres') allowed.push(dumpPath(options.id))
  const node = Type.Object({
    type: Type.String(),
    path: Type.String(),
    size: Type.Optional(Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER })),
  })
  let bytes = 0
  const [header, ...entries] = restic(options, 'ls', '--json', snapshot).trim().split('\n')
  decode(header ?? '', Type.Object({ id: Type.Literal(snapshot) }))
  for (const line of entries) {
    const { type, path, size } = decode(line, node)
    bytes += 4096 + (size ?? 0)
    const ancestor =
      type === 'dir' &&
      (allowed.some((file) => file.startsWith(path + '/')) || (dataDir + '/').startsWith(path + '/'))
    const file = type === 'file' && allowed.includes(path)
    const data = (type === 'file' || type === 'dir') && path.startsWith(dataDir + '/')
    if (normalize(path) !== path || path.includes('\0') || !(ancestor || file || data)) {
      throw new Error('Unsafe path or file type in snapshot')
    }
  }
  return bytes
}

/** Stage privately on a fresh machine. Never merge into a live tree or start the restored CMS. */
export function stageRestore(options: BackupOptions, snapshotId: string, stagingParent: string) {
  checkPaths(options, stagingParent)
  return stageVerified(options, snapshotId, stagingParent)
}

export function stageVerified(options: Repository, snapshotId: string, stagingParent: string) {
  privatePath(stagingParent, true)
  const snapshot = verifiedInventory(options).find((item) => item.snapshot.id === snapshotId)?.snapshot
  if (!snapshot) throw new Error('Expected a verified snapshot for this site')
  checkSpace(stagingParent, checkCatalog(options, snapshot.id, snapshot.database))
  const directory = mkdtempSync(join(stagingParent, 'restore-'))
  try {
    restic(options, 'restore', snapshot.id, '--verify', '--target', directory)
    const { url } = checkSite(directory, options.id)
    if (snapshot.database !== (url ? 'postgres' : 'sqlite'))
      throw new Error('Unexpected database type in snapshot')
    if (url) {
      const databaseDump = join(directory, dumpPath(options.id))
      checkDump(options, databaseDump)
      return { directory, databaseDump, ...snapshot }
    }
    checkDatabase(join(directory, paths(options.id).dataDir, 'site.db'))
    return { directory, ...snapshot }
  } catch (error) {
    rmSync(directory, { recursive: true, force: true })
    throw error
  }
}
