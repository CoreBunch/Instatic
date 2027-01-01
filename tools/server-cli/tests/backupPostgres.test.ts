import { expect, test } from 'bun:test'
import { randomBytes } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir, userInfo } from 'node:os'
import { dirname, join } from 'node:path'
import { testSite } from './testSite'
import { captureBackup, initRepository, listBackups, stageRestore } from '../src/backup'
import {
  checkPostgresUrl,
  workParent,
  normalizePostgresUrl,
  restorePostgresDump,
  dumpPostgres,
} from '../src/postgresBackup'
import { paths, siteEnvironment } from '../src/service'

test('rejects unsupported database options, non-TLS remote and unsafe libpq input without echoing credentials', () => {
  for (const url of [
    'postgres://cms:secret@example.org/site?sslmode=disable',
    'postgres://cms:secret@example.org/site?sslmode=verify-ca',
    'postgres://cms:secret@example.org/site?sslmode=require',
    'postgres://cms:secret@example.org/site?sslmode=prefer',
    'postgres://cms:secret@example.org/site?sslmode=allow',
    'postgres://cms:secret@example.org/site#',
    'postgres://cms:secret@example.org/site?sslmode=require&sslmode=prefer',
    'postgres://cms:secret@example.org/site?service=other',
    'postgres://cms:secret%0anext@example.org/site',
    'postgres://cms%0apassword:x@example.org/site',
    'postgres://cms:secret@example.org/db%3dother',
    'postgres://cms:secret@example.org/a/b',
    'postgres://a/other',
    'sqlite:/tmp/another',
  ]) {
    expect(() => checkPostgresUrl(url)).toThrow(/^Unsupported PostgreSQL connection\./)
  }
  expect(() => checkPostgresUrl('postgres://cms:secret@example.org/site?sslmode=verify-full')).not.toThrow()
})

test('remote URLs always carry an explicit hostname check into Bun SQL without rewriting credentials', () => {
  const raw = 'postgresql://cms:p%3F%23%40%2B%3A%25@db.example.test:5432/fixture'
  const expected = raw + '?sslmode=verify-full'
  for (const suffix of ['', '?', '?sslmode=verify-full', '?%73slmode=verify%2Dfull'])
    expect(normalizePostgresUrl(raw + suffix)).toBe(expected)
  expect(normalizePostgresUrl('postgres://cms:secret@[2001:db8::1]/db')).toEndWith('?sslmode=verify-full')
  for (const host of ['127.0.0.1', 'localhost', '[::1]']) {
    for (const suffix of [
      '',
      '?sslmode=disable',
      '?sslmode=prefer',
      '?sslmode=require',
      '?sslmode=verify-ca',
    ]) {
      const url = 'postgres://cms:fixture@' + host + '/db' + suffix
      expect(normalizePostgresUrl(url)).toBe(url)
    }
  }
})

const bin = process.env.INSTATIC_TEST_PG_BIN
const restic = process.env.RESTIC_BIN ?? '/usr/bin/restic'
test.skipIf(!bin || !existsSync(restic))(
  'real PostgreSQL dump, encrypted capture and restore into a second empty database',
  () => {
    if (!bin) throw new Error('Provide a PostgreSQL bin directory')
    const probe = Bun.listen({ hostname: '127.0.0.1', port: 0, socket: { data() {} } })
    const port = String(probe.port)
    probe.stop()
    const root = mkdtempSync(join(realpathSync(tmpdir()), 'pg-backup-'))
    const cluster = join(root, 'cluster')
    const env = {
      PATH: '/usr/bin:/bin',
      LC_ALL: 'C',
      PGUSER: userInfo().username,
      PGPORT: port,
      PGHOST: '127.0.0.1',
      PGDATABASE: 'postgres',
      PGPASSFILE: join(root, 'passfile'),
    }
    function tool(name: string, ...args: string[]) {
      const child = Bun.spawnSync([join(bin!, name), ...args], { cwd: root, env })
      if (!child.success) throw new Error('Disposable fixture failed at ' + name)
      return child.stdout.toString().trim()
    }
    function sql(query: string, db = 'postgres') {
      return tool('psql', '-XqAt', '--no-password', '-v', 'ON_ERROR_STOP=1', '-d', db, '-c', query)
    }
    let started = false
    try {
      const secret = randomBytes(32).toString('base64url') + ':a\\b'
      writeFileSync(join(root, 'pw'), secret + '\n', { mode: 0o600 })
      writeFileSync(env.PGPASSFILE, '*:*:*:*:' + secret.replace(/[\\:]/g, '\\$&') + '\n', { mode: 0o600 })
      tool('initdb', '-D', cluster, '--no-sync', '--auth=scram-sha-256', '--pwfile=' + join(root, 'pw'))
      tool(
        'pg_ctl',
        '-D',
        cluster,
        '-l',
        join(root, 'test.log'),
        '-o',
        `-h 127.0.0.1 -p ${port} -c unix_socket_directories=''`,
        '-w',
        'start'
      )
      started = true
      sql('CREATE DATABASE isolated')
      sql(`CREATE TABLE media_assets(storage_adapter_id text, externally_hosted boolean, variants_json jsonb);
      INSERT INTO media_assets VALUES ('',false,'[{"storageAdapterId":"remote"}]');
      CREATE TABLE fixture(id integer primary key, title text); INSERT INTO fixture VALUES (7,'before')`)
      const id = 'alpha'
      const site = paths(id)
      const data = join(root, site.dataDir)
      const runtime = join(root, 'run/instatic.admin')
      const staging = join(root, 'staging')
      const options = {
        root,
        id,
        restic,
        postgresBin: bin,
        repository: join(root, 'repo'),
        passwordFile: join(root, 'key'),
        live: testSite(root, restic),
      }
      for (const path of [
        runtime,
        staging,
        join(root, workParent),
        dirname(join(root, site.release)),
        join(root, site.configDir),
        join(data, 'uploads'),
      ])
        mkdirSync(path, { mode: 0o700, recursive: true })
      symlinkSync('/opt/instatic/releases/1.0.0', join(root, site.release))
      const databaseUrl =
        'postgresql://' + env.PGUSER + ':' + encodeURIComponent(secret) + '@127.0.0.1:' + port + '/postgres'
      const config = siteEnvironment({
        id,
        databaseUrl,
        secretKey: randomBytes(32).toString('base64'),
        managerToken: crypto.randomUUID(),
      })
      writeFileSync(join(root, site.configDir, 'site.env'), config, { mode: 0o600 })
      writeFileSync(join(data, 'uploads', 'image.png'), 'original')
      initRepository(options)
      expect(() => captureBackup(options)).toThrow('External media')
      expect(readdirSync(runtime)).toEqual([])
      expect(readdirSync(join(root, workParent))).toEqual([])
      sql("UPDATE media_assets SET variants_json='[]'")
      const pending = captureBackup(options)
      expect(readdirSync(runtime)).toEqual([])
      expect(readdirSync(join(root, workParent))).toEqual([])
      sql("UPDATE fixture SET title='after'")
      const snapshot = pending.finish()
      expect(snapshot.database).toBe('postgres')
      expect(listBackups(options)).toEqual([snapshot])
      // Block source access during staging to prove this is an offline operation.
      tool('pg_ctl', '-D', cluster, '-m', 'fast', '-w', 'stop')
      started = false
      const staged = stageRestore(options, snapshot.id, staging)
      if (!('databaseDump' in staged)) throw new Error('Missing PostgreSQL dump')
      expect(readFileSync(join(staged.directory, site.configDir, 'site.env'), 'utf8')).toBe(config)
      expect(readFileSync(join(staged.directory, site.dataDir, 'uploads', 'image.png'), 'utf8')).toBe(
        'original'
      )
      expect(JSON.stringify(staged)).not.toContain(secret)
      tool(
        'pg_ctl',
        '-D',
        cluster,
        '-l',
        join(root, 'test.log'),
        '-o',
        `-h 127.0.0.1 -p ${port} -c unix_socket_directories=''`,
        '-w',
        'start'
      )
      started = true
      restorePostgresDump(options, databaseUrl.replace(/postgres$/, 'isolated'), staged.databaseDump)
      expect(sql('SELECT title FROM fixture', 'isolated')).toBe('before')
      expect(sql('SELECT title FROM fixture')).toBe('after')
    } finally {
      if (started) tool('pg_ctl', '-D', cluster, '-m', 'fast', '-w', 'stop')
      rmSync(root, { recursive: true, force: true })
    }
  },
  90000
)

test('client arguments, environment and failure messages never expose PostgreSQL credentials', () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'pg-args-'))
  const runtime = join(root, 'run/instatic.admin')
  const work = join(root, workParent)
  try {
    mkdirSync(runtime, { mode: 0o700, recursive: true })
    mkdirSync(work, { mode: 0o700, recursive: true })
    writeFileSync(
      join(root, 'psql'),
      `#!/bin/sh
printf '%s\\n' "$@" > arguments
env >> arguments
grep '^ssl' "$PGSERVICEFILE" > tls
cat "$PGSERVICEFILE" "$PGPASSFILE" >&2
exit 1
`,
      { mode: 0o700 }
    )
    const options = {
      root,
      id: 'alpha',
      postgresBin: root,
      repository: join(root, 'repo'),
      passwordFile: join(root, 'key'),
    }
    const raw = 'postgres://private_user:private_password@private.example.org/private_database'
    expect(() => dumpPostgres(options, raw, join(work, 'database.dump'))).toThrow(
      /^psql failed\. Check PostgreSQL client versions, access, TLS and available space\.$/
    )
    expect(readFileSync(join(root, 'arguments'), 'utf8')).not.toContain('private_')
    expect(readFileSync(join(root, 'tls'), 'utf8')).toBe(
      'sslmode=verify-full\nsslrootcert=/etc/ssl/certs/ca-certificates.crt\n'
    )
    expect(readdirSync(runtime)).toEqual([])
    expect(readdirSync(work)).toEqual([])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
