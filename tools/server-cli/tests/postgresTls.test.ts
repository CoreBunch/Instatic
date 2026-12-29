import { expect, test } from 'bun:test'
import { randomBytes } from 'node:crypto'
import { chmodSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { normalizePostgresUrl } from '../src/postgresBackup'

// A new process per probe keeps trust roots and connection pools separate.
// Never pass a password or URL via argv, or relay a driver diagnostic.
const probe = `
import { SQL } from 'bun'
const url = await Bun.stdin.text()
const db = process.env.INSTALLER
  ? new SQL(url, { max: 1, connectionTimeout: 5 })
  : new SQL(url)
try {
  const rows = await db.unsafe('select ssl from pg_catalog.pg_stat_ssl where pid = pg_backend_pid()')
  process.exitCode = rows.length === 1 && rows[0].ssl === true ? 0 : 2
} catch (error) {
  process.exitCode = 17
  process.stdout.write(String(error.code || 'NO_CODE').replace(/[^A-Z_0-9]/g, '').slice(0, 60))
} finally {
  await db.close()
}
`

const bin = process.env.INSTATIC_TEST_PG_BIN
test.skipIf(!bin)(
  'verify-full authenticates PostgreSQL over loopback for the installer, CMS and libpq',
  () => {
    if (!bin) throw new Error('Provide a local PostgreSQL bin directory')
    const openssl = Bun.which('openssl')
    if (!openssl) throw new Error('Install OpenSSL to exercise the TLS fixture')
    const listener = Bun.listen({ hostname: '127.0.0.1', port: 0, socket: { data() {} } })
    const port = String(listener.port)
    listener.stop()
    const root = mkdtempSync(join(realpathSync(tmpdir()), 'pg-tls-'))
    const env = { HOME: root, PATH: '/usr/bin:/bin', LC_ALL: 'C' }
    const ca = join(root, 'ca.crt')
    const other = join(root, 'other.crt')
    const data = join(root, 'data')
    const log = join(root, 'pg.log')
    const password = randomBytes(32).toString('hex')
    const url = normalizePostgresUrl(
      `postgres://fixture:${password}@127.0.0.1:${port}/postgres?sslmode=verify-full`
    )
    function run(tool: string, ...args: string[]) {
      const path = tool === 'openssl' ? openssl! : join(bin!, tool)
      const result = Bun.spawnSync([path, ...args], { cwd: root, env, stdin: 'ignore' })
      if (!result.success) throw new Error('Temporary TLS fixture failed at ' + tool)
    }
    function check(trusted: boolean, accepted: boolean) {
      const psql = Bun.spawnSync([join(bin!, 'psql'), '-XqAtw', '-c', 'select 1'], {
        cwd: root,
        env: {
          ...env,
          PGUSER: 'fixture',
          PGDATABASE: 'postgres',
          PGPORT: port,
          PGHOST: '127.0.0.1',
          PGPASSFILE: join(root, 'pgpass'),
          PGSSLMODE: 'verify-full',
          PGCONNECT_TIMEOUT: '5',
          PGSSLROOTCERT: trusted ? ca : other,
        },
      })
      expect(psql.success).toBe(accepted)
      for (const installer of [false, true]) {
        const result = Bun.spawnSync([process.execPath, '-e', probe], {
          cwd: root,
          timeout: 10000,
          stdin: Buffer.from(url),
          env: {
            ...env,
            NODE_EXTRA_CA_CERTS: trusted ? ca : other,
            ...(installer ? { INSTALLER: '1' } : {}),
          },
        })
        if (!accepted)
          expect(result.stdout.toString()).toMatch(
            trusted
              ? /^ERR_TLS_CERT_ALTNAME_INVALID$/
              : /VERIFY_LEAF_SIGNATURE|UNABLE_TO_GET_ISSUER_CERT|SELF_SIGNED/
          )
        expect(result.exitCode, result.stdout.toString()).toBe(accepted ? 0 : 17)
      }
    }
    let started = false
    function start(alt: string) {
      writeFileSync(join(root, 'cert.conf'), 'subjectAltName=' + alt + '\nextendedKeyUsage=serverAuth\n')
      const sign = ['x509', '-req', '-in', 'server.csr', '-CA', ca, '-CAkey', 'ca.key', '-CAcreateserial']
      const extensions = ['-days', '1', '-extfile', 'cert.conf']
      run('openssl', ...sign, ...extensions, '-out', join(data, 'server.crt'))
      const flags = `-h 127.0.0.1 -p ${port} -c unix_socket_directories='' -c ssl=on`
      run('pg_ctl', '-D', data, '-l', log, '-o', flags, '-w', 'start')
      started = true
    }
    function stop() {
      run('pg_ctl', '-D', data, '-m', 'fast', '-w', 'stop')
      started = false
    }
    try {
      writeFileSync(join(root, 'pw'), password + '\n', { mode: 0o600 })
      writeFileSync(join(root, 'pgpass'), '*:*:*:*:' + password + '\n', { mode: 0o600 })
      const auth = ['--auth=scram-sha-256', '--pwfile=' + join(root, 'pw'), '--username=fixture']
      run('initdb', '-D', data, '--no-sync', ...auth)
      const req = ['req', '-new', '-newkey', 'rsa:2048', '-nodes']
      const rootOptions = ['-x509', '-days', '1', '-addext', 'basicConstraints=critical,CA:TRUE']
      for (const [name, file] of [
        ['ca', ca],
        ['other', other],
      ] as const) {
        const subject = ['-subj', '/CN=Disposable PG test ' + name]
        run('openssl', ...req, ...rootOptions, ...subject, '-keyout', name + '.key', '-out', file)
      }
      const server = ['-subj', '/CN=Postgres fixture', '-keyout', join(data, 'server.key')]
      run('openssl', ...req, ...server, '-out', 'server.csr')
      chmodSync(join(data, 'server.key'), 0o600)
      start('IP:127.0.0.1')
      check(true, true)
      check(false, false)
      stop()
      start('DNS:other.example.test')
      check(true, false)
    } finally {
      if (started) stop()
      rmSync(root, { recursive: true, force: true })
    }
  },
  60000
)
