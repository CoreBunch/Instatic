import { expect, test } from 'bun:test'
import { randomBytes } from 'node:crypto'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assertEmptyDatabase, postgresIdentity } from '../src/postgresIdentity'
import { provisionScope, verifyPostgresAccess } from '../src/postgresProvision'

test('reserves site roles and database names by endpoint without returning connection secrets', () => {
  const candidate = 'postgresql://alpha:private@localhost/site_a'
  for (const other of [
    'postgres://alpha:other@127.0.0.1:5432/site_b',
    'postgres://beta:other@[::1]/site_a',
    'postgres://%61lpha:other@LOCALHOST./site_b',
    'postgres://beta:other@localhost/%73ite_a?sslmode=disable',
  ])
    expect(() => provisionScope(candidate, [other])).toThrow('distinct PostgreSQL')
  expect(
    provisionScope(candidate, [
      'postgres://beta:other@127.0.0.1/site_b',
      'postgres://alpha:other@localhost:55432/site_a',
      'postgres://alpha:other@remote.test/site_a',
    ])
  ).toEqual({ role: 'alpha', database: 'site_a', peers: [{ role: 'beta', database: 'site_b' }] })
  expect(() => provisionScope(candidate, ['postgres://a:secret@remote.test/db?options=x'])).toThrow(
    /^Unsupported PostgreSQL connection\./
  )
})

// Use only a newly initialized temporary cluster bound to loopback. No existing
// database, user configuration, credentials or administrator URL are consumed.
const bin = process.env.INSTATIC_TEST_PG_BIN
test.skipIf(!bin)(
  'real PostgreSQL permissions, role inheritance and two-way sibling denial',
  async () => {
    if (!bin) throw new Error('Supply the local PostgreSQL bin directory')
    const listener = Bun.listen({ hostname: '127.0.0.1', port: 0, socket: { data() {} } })
    const port = String(listener.port)
    listener.stop()
    const root = mkdtempSync(join(realpathSync(tmpdir()), 'pg-provision-'))
    const cluster = join(root, 'data')
    const env = {
      PATH: '/usr/bin:/bin',
      LC_ALL: 'C',
      PGUSER: 'fixture_admin',
      PGDATABASE: 'postgres',
      PGPORT: port,
      PGHOST: '127.0.0.1',
      PGPASSFILE: join(root, 'passfile'),
    }
    function tool(name: string, args: string[], stdin?: string) {
      const result = Bun.spawnSync([join(bin!, name), ...args], {
        cwd: root,
        env,
        stdin: stdin ? Buffer.from(stdin) : 'ignore',
      })
      if (!result.success) throw new Error('Provisioning fixture failed at ' + name)
    }
    const sql = (text: string, database = 'postgres') =>
      tool('psql', ['-XqAt', '-w', '-v', 'ON_ERROR_STOP=1', '-d', database], text)
    let started = false
    try {
      const password = () => randomBytes(32).toString('hex')
      const admin = password(),
        first = password(),
        second = password()
      writeFileSync(join(root, 'pw'), admin + '\n', { mode: 0o600 })
      writeFileSync(env.PGPASSFILE, '*:*:*:*:' + admin + '\n', { mode: 0o600 })
      tool('initdb', [
        '-D',
        cluster,
        '--no-sync',
        '--auth=scram-sha-256',
        '--pwfile=' + join(root, 'pw'),
        '--username=fixture_admin',
      ])
      tool('pg_ctl', [
        '-D',
        cluster,
        '-l',
        join(root, 'server.log'),
        '-o',
        `-h 127.0.0.1 -p ${port} -c unix_socket_directories=''`,
        '-w',
        'start',
      ])
      started = true
      sql(`CREATE ROLE alpha LOGIN PASSWORD '${first}';
      CREATE ROLE beta LOGIN PASSWORD '${second}';
      CREATE DATABASE a OWNER alpha;
      CREATE DATABASE b;
      REVOKE CONNECT ON DATABASE a FROM PUBLIC;
      GRANT CONNECT ON DATABASE a TO alpha;`)
      const url = (role: string, pw: string, db: string) =>
        `postgresql://${role}:${pw}@127.0.0.1:${port}/${db}`
      const a = url('alpha', first, 'a')
      const b = url('beta', second, 'b')
      const rejected = async (target: string, others: string[] = []) => {
        await expect(verifyPostgresAccess(target, others)).rejects.toThrow(/^Check PostgreSQL access\./)
      }
      await verifyPostgresAccess(a, [])
      await rejected(url('fixture_admin', admin, 'a'))
      await rejected(url('alpha', second, 'a'))
      sql('REVOKE CREATE ON SCHEMA public FROM PUBLIC;', 'b')
      await rejected(b)
      sql('GRANT USAGE, CREATE ON SCHEMA public TO beta;', 'b')
      await rejected(b, [a])
      sql('REVOKE CONNECT ON DATABASE b FROM PUBLIC; GRANT CONNECT ON DATABASE b TO beta;')
      await verifyPostgresAccess(a, [b])
      await verifyPostgresAccess(b, [a])
      sql('GRANT CONNECT ON DATABASE a TO beta;')
      await rejected(a, [b])
      await rejected(b, [a])
      sql(
        'REVOKE CONNECT ON DATABASE a FROM beta; CREATE ROLE shared; ALTER ROLE beta NOINHERIT; GRANT shared TO beta; GRANT CONNECT ON DATABASE a TO shared;'
      )
      await rejected(a, [b])
      await rejected(b, [a])
      sql('REVOKE CONNECT ON DATABASE a FROM shared; ALTER ROLE beta SET search_path = pg_catalog;')
      await rejected(b)
      sql('ALTER ROLE beta RESET search_path;')
      await verifyPostgresAccess(b, [a])
      sql('ALTER ROLE beta CREATEDB;')
      await rejected(b)
      sql('ALTER ROLE beta NOCREATEDB; GRANT pg_read_all_data TO shared;')
      await rejected(b)
      sql('REVOKE shared FROM beta; GRANT alpha TO beta;')
      await rejected(b)
      sql('REVOKE alpha FROM beta;')

      // An interrupted install can resume only against its reserved database.
      const identity = randomBytes(32).toString('hex')
      await assertEmptyDatabase(a)
      await postgresIdentity('one', a, identity, 'reserve')
      await postgresIdentity('one', a, identity, 'reserve')
      await postgresIdentity('one', a, identity, 'verify')
      await expect(assertEmptyDatabase(a)).rejects.toThrow('empty PostgreSQL')
      await expect(postgresIdentity('one', b, identity, 'verify')).rejects.toThrow('Cannot verify')
      await assertEmptyDatabase(b)
      sql('CREATE SCHEMA other; CREATE TABLE other.guard(n int);', 'b')
      await expect(postgresIdentity('one', b, identity, 'reserve')).rejects.toThrow('Cannot verify')
      await expect(postgresIdentity('two', a, identity, 'verify')).rejects.toThrow('Cannot verify')
      await expect(postgresIdentity('one', a, '0'.repeat(64), 'verify')).rejects.toThrow('Cannot verify')
      await expect(postgresIdentity('one', a, identity, 'complete')).rejects.toThrow('Cannot verify')
      sql('SET ROLE alpha; CREATE TABLE schema_migrations(id text);', 'a')
      await postgresIdentity('one', a, identity, 'verify')
      sql('SET ROLE alpha; CREATE TABLE site(id text); CREATE TABLE users(id text);', 'a')
      await postgresIdentity('one', a, identity, 'complete')
      await postgresIdentity('one', a, identity, 'verify')
      sql('ALTER TABLE users RENAME TO missing_users;', 'a')
      await expect(postgresIdentity('one', a, identity, 'verify')).rejects.toThrow('Cannot verify')
    } finally {
      if (started) tool('pg_ctl', ['-D', cluster, '-m', 'fast', '-w', 'stop'])
      rmSync(root, { recursive: true, force: true })
    }
  },
  30000
)
