import { execFileSync } from 'node:child_process'
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join } from 'node:path'
import { paths } from './service'
import type { BackupOptions } from './backup'

export const dumpParent = '/var/lib/instatic/backup-work'
export function dumpPath(id: string) {
  paths(id)
  return join(dumpParent, id, 'database.dump')
}

// Translate only a single native connection. Never pass user-supplied libpq
// options, URI strings or passwords to a process on its command line.
function connection(raw: string) {
  try {
    const url = new URL(raw)
    const host = url.hostname.replace(/^\[|\]$/g, '')
    const user = decodeURIComponent(url.username)
    const database = decodeURIComponent(url.pathname.slice(1))
    const password = decodeURIComponent(url.password)
    const local = ['127.0.0.1', 'localhost', '::1'].includes(host)
    const ssl = url.searchParams.get('sslmode') ?? (local ? 'prefer' : 'verify-full')
    if (
      !/^postgres(?:ql)?:\/\//.test(raw) ||
      !/^[a-zA-Z0-9.:-]+$/.test(host) ||
      !/^[a-zA-Z0-9_.@-]{1,63}$/.test(user) ||
      !/^[a-zA-Z0-9_.-]{1,63}$/.test(database) ||
      !password ||
      /[\r\n\0]/.test(password) ||
      !Number(url.port || 5432) ||
      raw.includes('#') ||
      /\s/.test(raw) ||
      [...url.searchParams.keys()].some((key) => key !== 'sslmode') ||
      url.searchParams.getAll('sslmode').length > 1 ||
      (ssl !== 'verify-full' &&
        (!local || !['verify-ca', 'require', 'disable', 'prefer', 'allow'].includes(ssl)))
    )
      throw new Error('Unsupported connection')
    // Keep credentials byte-for-byte, canonicalize only the TLS query.
    const normalized = local ? raw : raw.replace(/\?.*$/, '') + '?sslmode=verify-full'
    return {
      normalized,
      service: [
        '[instatic]',
        'host=' + host,
        'port=' + (url.port || '5432'),
        'user=' + user,
        'dbname=' + database,
        'connect_timeout=8',
        'sslmode=' + ssl,
        ...(ssl.startsWith('verify-') ? ['sslrootcert=/etc/ssl/certs/ca-certificates.crt'] : []),
        '',
      ].join('\n'),
      passfile: '*:*:*:*:' + password.replace(/[\\:]/g, '\\$&') + '\n',
    }
  } catch {
    throw new Error(
      'Unsupported PostgreSQL connection. Use a single database URL with user and password. Remote connections require sslmode=verify-full.'
    )
  }
}

export function normalizePostgresUrl(url: string): string {
  return connection(url).normalized
}

export function checkPostgresUrl(url: string) {
  connection(url)
}

function postgres(
  options: BackupOptions,
  command: 'pg_dump' | 'pg_restore' | 'psql',
  args: string[],
  auth?: string
) {
  const bin = options.postgresBin ?? '/usr/bin'
  if (!isAbsolute(bin)) throw new Error('Expected an absolute PostgreSQL client directory')
  try {
    return execFileSync(join(bin, command), args, {
      cwd: options.root ?? '/',
      env: {
        PATH: '/usr/bin:/bin',
        ...(auth
          ? {
              PGSERVICE: 'instatic',
              PGSERVICEFILE: join(auth, 'service'),
              PGPASSFILE: join(auth, 'passfile'),
              PGOPTIONS: '-c search_path=pg_catalog',
            }
          : {}),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      encoding: 'utf8',
    })
  } catch {
    throw new Error(command + ' failed. Check PostgreSQL client versions, access, TLS and available space.')
  }
}

function privateDirectory(path: string) {
  const stat = lstatSync(path)
  if (
    realpathSync(path) !== path ||
    !stat.isDirectory() ||
    stat.uid !== process.getuid?.() ||
    stat.mode & 0o077
  )
    throw new Error('Expected a private database work directory')
}

/** Read the entire custom archive without connecting to any database or executing SQL. */
export function checkDump(options: BackupOptions, dump: string) {
  const stat = lstatSync(dump)
  if (realpathSync(dump) !== dump || !stat.isFile() || !stat.size || stat.nlink !== 1 || stat.mode & 0o077)
    throw new Error('Expected a private PostgreSQL archive')
  postgres(options, 'pg_restore', [
    '--format=custom',
    '--no-owner',
    '--no-privileges',
    '--file=/dev/null',
    dump,
  ])
}

function withCredentials<T>(runtime: string, url: string, action: (auth: string) => T) {
  const settings = connection(url)
  privateDirectory(runtime)
  const auth = mkdtempSync(join(runtime, 'pg-'))
  try {
    writeFileSync(join(auth, 'service'), settings.service, { flag: 'wx', mode: 0o600 })
    writeFileSync(join(auth, 'passfile'), settings.passfile, { flag: 'wx', mode: 0o600 })
    return action(auth)
  } finally {
    rmSync(auth, { recursive: true, force: true })
  }
}

export function restorePostgresDump(options: BackupOptions, url: string, dump: string) {
  checkDump(options, dump)
  withCredentials(join(options.root ?? '/', 'run/instatic.admin'), url, (auth) => {
    postgres(
      options,
      'pg_restore',
      [
        '--dbname=service=instatic',
        '--no-password',
        '--format=custom',
        '--exit-on-error',
        '--single-transaction',
        '--no-owner',
        '--no-privileges',
        dump,
      ],
      auth
    )
  })
}

// The service is stopped through the restic capture. Keep the root-only dump
// outside the service account's data tree and the passfile in volatile storage.
export function withPostgresDump(options: BackupOptions, url: string, capture: (path: string) => string) {
  const { root = '/', id } = options
  const relative = dumpPath(id).slice(1)
  const file = join(root, relative)
  const work = dirname(file)
  const runtime = join(root, 'run/instatic.admin')
  privateDirectory(dirname(work))
  privateDirectory(runtime)
  if (lstatSync(work, { throwIfNoEntry: false }))
    throw new Error('Existing PostgreSQL work directory. Check for an interrupted backup.')
  mkdirSync(work, { mode: 0o700 })
  try {
    withCredentials(runtime, url, (auth) => {
      const external = postgres(
        options,
        'psql',
        [
          '-X',
          '--no-password',
          '--no-align',
          '--tuples-only',
          '--quiet',
          '--set=ON_ERROR_STOP=1',
          '--command',
          `SELECT EXISTS (SELECT 1 FROM public.media_assets
          WHERE storage_adapter_id <> '' OR externally_hosted OR EXISTS (
            SELECT 1 FROM pg_catalog.jsonb_array_elements(variants_json) AS variant
            WHERE variant->>'storageAdapterId' <> ''
          ))`,
        ],
        auth
      )
      if (external.trim() !== 'f') throw new Error('External media requires a separate recovery workflow')
      postgres(
        options,
        'pg_dump',
        ['--no-password', '--format=custom', '--no-owner', '--no-privileges', '--file', file],
        auth
      )
    })
    chmodSync(file, 0o600)
    checkDump(options, file)
    return capture(relative)
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}
