import { Database } from 'bun:sqlite'
import { afterEach, beforeEach, expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import {
  chmodSync,
  lstatSync,
  renameSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import {
  captureBackup,
  clearDeadLocks,
  initRepository,
  listBackups,
  stageRestore,
  verifyBackups,
  type BackupOptions,
} from '../src/backup'
import { paths, siteEnvironment } from '../src/service'
import { workParent } from '../src/postgresBackup'
import { testSite } from './testSite'
import { s3Backup, s3Config, s3Dir } from '../src/backupS3'

const id = 'alpha'
const site = paths(id)
const restic = process.env.RESTIC_BIN ?? '/usr/bin/restic'
const config = {
  id,
  managerToken: crypto.randomUUID(),
  secretKey: Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64'),
}
let options: BackupOptions
let root: string
let staging: string
let env: string
let data: string

beforeEach(() => {
  root = mkdtempSync(join(realpathSync(tmpdir()), 'instatic-backup-'))
  options = { id, root, restic, repository: join(root, 'repo'), passwordFile: join(root, 'password'), live: testSite(root, restic) }
  staging = join(root, 'staging')
  data = join(root, site.dataDir)
  env = join(root, site.configDir, 'site.env')
  for (const dir of [
    options.repository,
    staging,
    dirname(env),
    dirname(join(root, site.release)),
    join(data, 'uploads'),
    join(root, workParent),
  ]) {
    mkdirSync(dir, { recursive: true, mode: 0o700 })
  }
  writeFileSync(options.passwordFile, crypto.randomUUID(), { mode: 0o600 })
  writeFileSync(env, siteEnvironment(config), { mode: 0o600 })
  symlinkSync('/opt/instatic/releases/1.0.0', join(root, site.release))
  const db = new Database(join(data, 'site.db'))
  db.exec('CREATE TABLE media_assets(storage_adapter_id TEXT, externally_hosted INTEGER, variants_json TEXT)')
  db.exec("INSERT INTO media_assets VALUES ('',0,'[]')")
  db.close()
  writeFileSync(join(data, 'uploads', 'image.png'), 'original')
})

afterEach(() => rmSync(root, { recursive: true, force: true }))

test('requires separate private local repository and key paths and positive retention', () => {
  expect(() => captureBackup(options, 0)).toThrow('retention')
  expect(() => listBackups({ ...options, repository: 's3:bucket' })).toThrow('absolute local')
  expect(() => listBackups({ ...options, id: '../alpha' })).toThrow('Invalid site ID')
  expect(() => listBackups({ ...options, passwordFile: env })).toThrow('separate')
  expect(() => stageRestore(options, 'latest', data)).toThrow('separate')
  chmodSync(options.passwordFile, 0o644)
  expect(() => verifyBackups(options)).toThrow('private')
})

test('refuses mixed database layouts, modified environments and external media before snapshot creation', () => {
  writeFileSync(
    env,
    siteEnvironment({ ...config, databaseUrl: 'postgresql://user:secret@example.org/database' })
  )
  expect(() => captureBackup(options)).toThrow('Unexpected SQLite file')
  writeFileSync(env, siteEnvironment(config) + 'HOST=0.0.0.0\n')
  expect(() => captureBackup(options)).toThrow('Unsupported site environment')
  writeFileSync(env, siteEnvironment(config))
  const db = new Database(join(data, 'site.db'))
  db.exec("UPDATE media_assets SET storage_adapter_id='external'")
  db.close()
  expect(() => captureBackup(options)).toThrow('External media')
  expect(readdirSync(options.repository)).toEqual([])
})

test('refuses symlinks to external files and unsupported version targets', () => {
  symlinkSync(options.passwordFile, join(data, 'uploads', 'link'))
  expect(() => captureBackup(options)).toThrow('Links and special files')
  rmSync(join(root, site.release))
  symlinkSync('/elsewhere/1.0.0', join(root, site.release))
  expect(() => captureBackup(options)).toThrow('release pin')
})

test('a site that changes while it is read is saved again, and never half', () => {
  const pointer = join(data, 'uploads/published/current')
  mkdirSync(dirname(pointer))
  writeFileSync(pointer, 'a')
  const calls: string[] = []
  const output = JSON.stringify({ message_type: 'summary', snapshot_id: 'a'.repeat(64) })
  // Only the incomplete snapshot is forgotten.
  const recorder = join(root, 'recorder')
  writeFileSync(recorder, '#!/bin/sh\nwhile [ "$1" != forget ]; do shift; done\necho "$@" >> forgotten\n', { mode: 0o700 })
  const run = (attempt: (count: number) => number) =>
    captureBackup({
      ...options,
      restic: recorder,
      live: {
        ...testSite(root, restic),
        archive: ({ database }) => {
          expect(new Database(database, { readonly: true }).query('SELECT count(*) AS n FROM media_assets').get()).toEqual({ n: 1 })
          calls.push('archive')
          return { exitCode: attempt(calls.length), output }
        },
      },
    })
  run((count) => {
    if (count === 1) return 3
    if (count === 2) {
      rmSync(pointer)
      writeFileSync(pointer, 'b' + count)
    }
    return 0
  })
  expect(calls).toHaveLength(3)
  expect(readFileSync(join(root, 'forgotten'), 'utf8').trim().split('\n')).toHaveLength(2)
  calls.length = 0
  expect(() => run(() => 3)).toThrow('kept changing')
  expect(calls).toHaveLength(4)
  calls.length = 0
  expect(() => run(() => 1)).toThrow('restic backup failed')
  expect(calls).toHaveLength(1)
  expect(readdirSync(join(root, workParent))).toEqual([])
})

test('a leftover work directory from an interrupted backup does not block the next one', () => {
  mkdirSync(join(root, workParent, id), { mode: 0o700 })
  writeFileSync(join(root, workParent, id, 'site.db'), 'partial')
  expect(() =>
    captureBackup({ ...options, live: { ...testSite(root, restic), archive: () => ({ exitCode: 1, output: '' }) } })
  ).toThrow('restic backup failed')
})

test('never saves a pending Manager restore or transfer', () => {
  mkdirSync(join(data, 'manager'))
  writeFileSync(join(data, 'manager/pending.json'), '{}')
  expect(() => captureBackup(options)).toThrow('pending Manager')
})

test.skipIf(!existsSync(restic))(
  'encrypted SQLite restore is isolated, pinned, verified and never replaces live data',
  () => {
    function run(...args: string[]) {
      execFileSync(
        restic,
        ['--no-cache', '-r', options.repository, '--password-file', options.passwordFile, ...args],
        { cwd: root }
      )
    }
    run('init')
    const snapshot = captureBackup(options).finish()
    expect(snapshot.version).toBe('1.0.0')
    expect(listBackups(options)).toEqual([snapshot])
    writeFileSync(join(data, 'uploads', 'image.png'), 'newer')
    expect(() => stageRestore({ ...options, id: 'beta' }, snapshot.id, staging)).toThrow('for this site')
    expect(readdirSync(staging)).toEqual([])
    const result = stageRestore(options, snapshot.id, staging)
    expect(result.directory.startsWith(staging + '/restore-')).toBe(true)
    expect(result.version).toBe('1.0.0')
    expect(readFileSync(join(result.directory, site.configDir, 'site.env'), 'utf8')).toBe(
      siteEnvironment(config)
    )
    expect(readFileSync(join(result.directory, site.dataDir, 'uploads/image.png'), 'utf8')).toBe('original')
    expect(readFileSync(join(data, 'uploads/image.png'), 'utf8')).toBe('newer')
    expect(existsSync(join(result.directory, 'password'))).toBe(false)
    const wrongKey = join(root, 'wrong-key')
    writeFileSync(wrongKey, crypto.randomUUID(), { mode: 0o600 })
    expect(() => verifyBackups({ ...options, passwordFile: wrongKey })).toThrow('restic check failed')
    // An unrelated entry with the same tag still must not expand the restore scope.
    run(
      'backup',
      '--host',
      'instatic-alpha',
      '--tag',
      'instatic-sqlite-v1-verified',
      '--tag',
      'cms:1.0.0',
      'wrong-key'
    )
    const other = listBackups(options).find((item) => item.id !== snapshot.id)!
    expect(() => stageRestore(options, other.id, staging)).toThrow('Unsafe path')
    expect(readdirSync(staging)).toHaveLength(1)
    expect(listBackups(options)).toContainEqual(snapshot)
  },
  90_000
)

test.skipIf(!existsSync(restic))(
  'a backup killed half way does not block the next one',
  async () => {
    const base = ['--no-cache', '-r', options.repository, '--password-file', options.passwordFile]
    execFileSync(restic, [...base, 'init'])
    const locks = () => readdirSync(join(options.repository, 'locks'))
    const cut = Bun.spawn([restic, ...base, 'backup', '--stdin'], { stdin: 'pipe', stdout: 'ignore' })
    while (!locks().length) await Bun.sleep(20)
    clearDeadLocks(options)
    expect(locks()).toHaveLength(1)
    cut.kill('SIGKILL')
    await cut.exited
    clearDeadLocks(options)
    expect(locks()).toHaveLength(0)
  },
  30_000
)

test.skipIf(!existsSync(restic))(
  'retention keeps a second copy, and a damaged repository blocks expiration',
  () => {
    const run = (...args: string[]) =>
      execFileSync(
        restic,
        ['--no-cache', '-r', options.repository, '--password-file', options.passwordFile, ...args],
        { cwd: root }
      )
    run('init')
    for (const year of [2000, 2001]) {
      run(
        'backup',
        '--time',
        year + '-06-01 00:00:00',
        '--host',
        'instatic-alpha',
        '--tag',
        'instatic-sqlite-v1-verified',
        '--tag',
        'cms:1.0.0',
        'etc/instatic/sites/alpha/site.env',
        'var/lib/instatic/sites/alpha'
      )
    }
    const first = listBackups(options)
    expect(first).toHaveLength(2)
    const latest = captureBackup(options).finish()
    const retained = listBackups(options)
    expect(retained).toHaveLength(2)
    expect(retained).toContainEqual(latest)
    expect(retained).toContainEqual(first.find((snapshot) => snapshot.time.startsWith('2001'))!)
    const packs = join(options.repository, 'data')
    const pack = readdirSync(packs, { recursive: true, encoding: 'utf8' }).find((name) =>
      /[a-f0-9]{64}$/.test(name)
    )!
    chmodSync(join(packs, pack), 0o600)
    writeFileSync(join(packs, pack), 'damaged')
    expect(() => verifyBackups(options)).toThrow('restic check failed')
    expect(() => captureBackup(options).finish()).toThrow('restic')
    expect(listBackups(options)).toEqual(retained)
  },
  // restic retries a damaged file for most of a minute, twice here.
  480_000
)

test('init refuses unmarked resources, symlinks, overlapping paths and failed restic setup', () => {
  const prior = readFileSync(options.passwordFile, 'utf8')
  expect(() => initRepository(options)).toThrow('Refusing to replace')
  expect(readFileSync(options.passwordFile, 'utf8')).toBe(prior)
  rmSync(options.passwordFile)
  expect(() => initRepository(options)).toThrow('Refusing to replace')
  expect(readdirSync(options.repository)).toEqual([])
  rmSync(options.repository, { recursive: true })
  symlinkSync(join(root, 'absent'), options.repository)
  expect(() => initRepository(options)).toThrow('Refusing to replace')
  rmSync(options.repository)
  expect(() => initRepository({ ...options, passwordFile: env })).toThrow('separate')
  expect(() => initRepository({ ...options, restic: join(root, 'no-restic') })).toThrow('restic')
  expect(existsSync(options.repository)).toBe(false)
  expect(existsSync(options.passwordFile)).toBe(false)
  expect(readdirSync(root).filter((entry) => entry.startsWith('.'))).toEqual([])
})

test.skipIf(!existsSync(restic))(
  'init generates an independent key and resumes either publication step without overwrites',
  () => {
    rmSync(options.passwordFile)
    rmSync(options.repository, { recursive: true })
    initRepository(options)
    const key = readFileSync(options.passwordFile, 'utf8')
    expect(key).toMatch(/^[a-zA-Z0-9_-]{43}\n$/)
    expect(lstatSync(options.passwordFile).mode & 0o777).toBe(0o600)
    expect(lstatSync(options.repository).mode & 0o777).toBe(0o700)
    expect(readFileSync(env, 'utf8')).not.toContain(key.trim())
    expect(listBackups(options)).toEqual([])
    const marker = readFileSync(join(root, '.alpha.setup'), 'utf8')
    expect(marker).not.toContain(key.trim())
    const nonce = /"nonce":"([a-f0-9]{32})"/.exec(marker)?.[1]
    expect(nonce).toBeDefined()
    // Simulate process death directly before each of the two atomic renames.
    renameSync(options.repository, join(root, '.repository-' + nonce))
    renameSync(options.passwordFile, join(root, '.key-' + nonce))
    initRepository(options)
    renameSync(options.repository, join(root, '.repository-' + nonce))
    initRepository(options)
    const snapshot = captureBackup(options).finish()
    initRepository(options)
    expect(readFileSync(options.passwordFile, 'utf8')).toBe(key)
    expect(listBackups(options)).toEqual([snapshot])
    renameSync(options.repository, join(root, 'offline'))
    expect(() => initRepository(options)).toThrow('Missing or conflicting')
    expect(existsSync(options.repository)).toBe(false)
    mkdirSync(options.repository, { mode: 0o700 })
    writeFileSync(join(options.repository, 'config'), 'another repository')
    expect(() => initRepository(options)).toThrow('differs')
    expect(readFileSync(join(options.repository, 'config'), 'utf8')).toBe('another repository')
    expect(readFileSync(options.passwordFile, 'utf8')).toBe(key)
  },
  90_000
)

const settings = {
  endpoint: 'https://s3.example.org',
  bucket: 'site-archive',
  region: 'us-east-1',
  accessKeyId: 'fixtureAccess',
  secretAccessKey: 'fixtureSecretValue',
}

test('S3 settings reject ambiguous URLs, credentials in URLs and unsafe credential-file content', () => {
  expect(s3Config(JSON.stringify(settings))).toEqual(settings)
  for (const invalid of [
    { endpoint: 'http://example.org' },
    { endpoint: 'https://user:secret@example.org' },
    { endpoint: 'https://example.org/path' },
    { endpoint: 'https://example.org?signed=query' },
    { endpoint: 'https://127.0.0.1' },
    { bucket: '../another' },
    { region: '--no-lock' + '\n' },
    { secretAccessKey: settings.secretAccessKey + '\nprofile=test' },
    { backend: 'local:/tmp/another' },
  ]) {
    expect(() => s3Config(JSON.stringify({ ...settings, ...invalid }))).toThrow(/^Invalid S3 settings\./)
  }
  expect(() => s3Config('{"secretAccessKey":"fixtureSecretValue')).toThrow(/^Invalid S3 settings\./)
})

test.skipIf(!existsSync(restic))(
  'off-site copy uses independent encryption, verifies content and stages without the original host',
  () => {
    const configDir = join(root, s3Dir)
    const runtime = join(root, 'run/instatic.admin')
    for (const path of [runtime, configDir]) mkdirSync(path, { mode: 0o700, recursive: true })
    const file = join(configDir, 'alpha.json')
    writeFileSync(file, JSON.stringify(settings), { mode: 0o600 })
    const destination = join(root, 'offsite')
    const s3Key = options.passwordFile + '.s3'
    // Convert the one approved synthetic endpoint to a disposable local repository.
    // Every unrecognized argument layout fails before launching the real binary.
    const adapter = join(root, 'adapter')
    symlinkSync(restic, join(root, 'restic'))
    writeFileSync(
      adapter,
      `#!/bin/sh
set -eu
[ "$1" = --no-cache ] && [ "$2" = --repo ] || exit 1
case "$3" in
  "$PWD/repo") exec ./restic "$@" ;;
  s3:https://s3.example.org/site-archive/instatic/alpha) ;;
  *) exit 2 ;;
esac
[ "$4" = --password-file ] && [ "$5" = "$PWD/password.s3" ] || exit 3
[ "$6" = -o ] && [ "$7" = s3.region=us-east-1 ] || exit 4
[ "$8" = -o ] && [ "$9" = s3.bucket-lookup=path ] || exit 5
grep -qx 'aws_access_key_id=fixtureAccess' "$AWS_SHARED_CREDENTIALS_FILE" || exit 6
grep -qx 'aws_secret_access_key=fixtureSecretValue' "$AWS_SHARED_CREDENTIALS_FILE" || exit 7
if (env; printf '%s\\n' "$@") | grep -Eq 'fixtureAccess|fixtureSecretValue'; then exit 8; fi
shift 9
case "$1" in
  init|unlock|copy|check|snapshots|ls|restore) ;;
  *) exit 9 ;;
esac
echo "$1" >> operations
if [ "$1" = check ]; then echo "$2" >> checks; fi
if [ -f unavailable ]; then echo fixtureSecretValue >&2; exit 10; fi
exec ./restic --no-cache --repo "$PWD/offsite" --password-file "$PWD/password.s3" "$@"
`,
      { mode: 0o700 }
    )
    execFileSync(
      restic,
      ['--no-cache', '-r', options.repository, '--password-file', options.passwordFile, 'init'],
      { cwd: root }
    )
    const local = captureBackup(options).finish()
    // Unverified snapshots must remain local.
    execFileSync(
      restic,
      [
        '--no-cache',
        '-r',
        options.repository,
        '--password-file',
        options.passwordFile,
        'backup',
        '--host',
        'instatic-alpha',
        'password',
      ],
      { cwd: root }
    )
    const wrapped = { ...options, restic: adapter }
    expect(s3Backup(wrapped, 's3-enable')).toEqual({ verified: 1, recoveryPasswordFile: s3Key })
    const key = readFileSync(s3Key, 'utf8')
    expect(key).not.toBe(readFileSync(options.passwordFile, 'utf8'))
    expect(lstatSync(s3Key).mode & 0o777).toBe(0o600)
    const all = JSON.parse(
      execFileSync(
        restic,
        ['--no-cache', '-r', destination, '--password-file', s3Key, 'snapshots', '--json'],
        { cwd: root, encoding: 'utf8' }
      )
    )
    expect(all).toHaveLength(1)
    expect(s3Backup(wrapped, 's3-copy')).toHaveProperty('verified', 1)
    expect(s3Backup(wrapped, 'scheduled')).toHaveProperty('verified', 1)
    expect(readFileSync(join(root, 'checks'), 'utf8').trim().split('\n')).toEqual([
      '--read-data',
      '--read-data',
      '--read-data-subset=64M',
    ])
    writeFileSync(join(root, 'unavailable'), '')
    expect(() => s3Backup(wrapped, 'scheduled')).toThrow(/^restic unlock failed\./)
    expect(listBackups(options)).toEqual([local])
    rmSync(join(root, 'unavailable'))
    writeFileSync(file, JSON.stringify({ ...settings, bucket: 'different-bucket' }))
    expect(() => s3Backup(wrapped, 'scheduled')).toThrow('destination differs')
    writeFileSync(file, JSON.stringify(settings))
    renameSync(options.repository, join(root, 'offline'))
    renameSync(options.passwordFile, join(root, 'offline-key'))
    renameSync(join(root, '.alpha.s3-target'), join(root, 'offline-pin'))
    const copies = s3Backup(wrapped, 's3-list')
    if (!Array.isArray(copies) || copies.length !== 1 || !copies[0])
      throw new Error('Expected exactly one off-site copy')
    const staged = s3Backup(wrapped, 's3-stage', copies[0].id, staging)
    if (!('directory' in staged)) throw new Error('Expected isolated staging')
    expect(readFileSync(join(staged.directory, site.dataDir, 'uploads', 'image.png'), 'utf8')).toBe(
      'original'
    )
    expect(readdirSync(runtime)).toEqual([])
    expect(readFileSync(join(root, 'operations'), 'utf8')).not.toContain('forget')
  },
  240_000
)
