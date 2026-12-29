import { describe, expect, test } from 'bun:test'
import { paths, serviceUnit, siteEnvironment } from '../src/service'

const config = {
  id: 'my-site',
  secretKey: Buffer.alloc(32, 255).toString('base64'),
  managerToken: Buffer.alloc(32, 250).toString('base64url'),
}

describe('site services', () => {
  test('only an incomplete SQLite installation may initialize without the database', () => {
    const unit = serviceUnit(config.id, 'sqlite')
    expect(unit).toContain('ConditionPathExists=|!/etc/instatic/sites/my-site/install-complete')
    expect(unit).toContain('ConditionFileNotEmpty=|/var/lib/instatic/sites/my-site/site.db')
    expect(unit).not.toContain('postgres-guard')
    const pg = serviceUnit(config.id, 'postgres')
    expect(pg).not.toContain('site.db')
    expect(pg).toContain('ExecStartPre=/usr/local/bin/instatic postgres-guard my-site\nExecStart=')
    expect(pg).not.toContain('DATABASE_URL')
    expect(pg).not.toContain('INSTATIC_POSTGRES_ID')
  })

  test('the CLI and unit use the same release, identity and site-specific state', () => {
    const site = paths(config.id)
    expect(site).toEqual({
      user: 'inst-my-site',
      unit: 'instatic-my-site.service',
      dataDir: '/var/lib/instatic/sites/my-site',
      configDir: '/etc/instatic/sites/my-site',
      release: '/opt/instatic/sites/my-site/current',
    })
    const lines = serviceUnit(config.id, 'sqlite').split('\n')
    for (const setting of [
      `User=${site.user}`,
      `Group=${site.user}`,
      `WorkingDirectory=${site.dataDir}`,
      `EnvironmentFile=${site.configDir}/site.env`,
      `ExecStart=${site.release}/instatic-server`,
      'StateDirectory=instatic/sites/my-site instatic/tmp/my-site',
      'StateDirectoryMode=0700',
      'RuntimeDirectory=instatic-my-site',
      'RuntimeDirectoryMode=0700',
      'SocketBindDeny=any',
      'UMask=0077',
      'NoNewPrivileges=yes',
      'CapabilityBoundingSet=',
      'ProtectSystem=strict',
      'ProtectHome=yes',
      'PrivateTmp=yes',
      'ProtectProc=invisible',
      'Restart=on-failure',
      'TasksMax=256',
      'MemoryMax=1G',
      'CPUQuota=100%',
    ])
      expect(lines).toContain(setting)
    // The CMS uses exit 75 to request a restart after a Manager restore.
    expect(lines).not.toContain('SuccessExitStatus=75')
    expect(serviceUnit(config.id, 'sqlite')).not.toContain(config.secretKey)
    expect(serviceUnit('second', 'sqlite')).not.toContain(config.id)
  })

  test('before DNS the CMS uses a private Unix socket with isolated, non-public data', () => {
    const env = siteEnvironment(config)
    const { dataDir, release } = paths(config.id)
    expect(env.split('\n')).toEqual([
      'NODE_ENV=production',
      'INSTATIC_SITE_TUNNEL=1',
      'INSTATIC_SOCKET=/run/instatic-my-site/cms.sock',
      `DATABASE_URL=sqlite:${dataDir}/site.db`,
      `STATIC_DIR=${release}/dist`,
      `UPLOADS_DIR=${dataDir}/uploads`,
      `RUNTIME_CACHE_DIR=${dataDir}/runtime-cache`,
      `INSTATIC_MANAGER_DIR=${dataDir}/manager`,
      `INSTATIC_MANAGER_TOKEN=${config.managerToken}`,
      `INSTATIC_SECRET_KEY=${config.secretKey}`,
      'TMPDIR=/var/lib/instatic/tmp/my-site',
      'PUBLIC_ORIGIN=',
      '',
    ])
    const second = siteEnvironment({ ...config, id: 'second' })
    expect(second).not.toContain(config.id)
    expect(second).toContain('INSTATIC_SOCKET=/run/instatic-second/cms.sock\n')
  })

  test('supports HTTPS and external PostgreSQL with encoded passwords', () => {
    for (const scheme of ['postgres', 'postgresql']) {
      const databaseUrl = `${scheme}://user:p%40ss%23%24@db.example.org:5432/my-site?sslmode=verify-full`
      const env = siteEnvironment({ ...config, databaseUrl, publicOrigin: 'https://Example.org/' })
      expect(env).toContain(`DATABASE_URL=${databaseUrl}\n`)
      expect(env).toContain('PUBLIC_ORIGIN=https://example.org\n')
      expect(env).not.toContain('TRUSTED_PROXY_CIDRS=')
    }
  })

  test('rejects invalid IDs, TCP overrides, invalid secrets and environment injection', () => {
    for (const id of ['../second', 'site\nUser=root', 'x'.repeat(24), '', '%i', 'invalid\n']) {
      expect(() => paths(id)).toThrow()
      expect(() => serviceUnit(id, 'sqlite')).toThrow()
      expect(() => siteEnvironment({ ...config, id })).toThrow()
    }
    const tcp = { ...config, port: 3001 }
    expect(() => siteEnvironment(tcp)).toThrow()
    for (const secretKey of [
      Buffer.alloc(31).toString('base64'),
      'A'.repeat(43) + 'x',
      'B'.repeat(43) + '=',
    ]) {
      expect(() => siteEnvironment({ ...config, secretKey })).toThrow('Invalid site configuration')
    }
    for (const managerToken of ['x'.repeat(31), config.managerToken + '\nHOST=0.0.0.0']) {
      expect(() => siteEnvironment({ ...config, managerToken })).toThrow('Invalid site configuration')
    }
  })

  test('external database and origin cannot override private paths or add environment lines', () => {
    for (const databaseUrl of [
      'sqlite:/tmp/file',
      'file:/tmp/file',
      'postgres://host/second.db',
      'postgres://host',
      'postgresql:///data',
      'postgres://host/data\\',
      'postgres://host/data\nHOST=0.0.0.0',
      'postgres://user:secret@host/db\0',
      'postgres://host/db#fragment',
    ])
      expect(() => siteEnvironment({ ...config, databaseUrl })).toThrow('Invalid external PostgreSQL URL')
    for (const publicOrigin of [
      'https://first.example,https://second.example',
      'http://example.org',
      'https://user@example.org',
      'https://example.org/path',
      'https://example.org/../',
      'https://example.org/?query',
      'https://example.org/#',
      'https://example.org\r\nHOST=0.0.0.0',
    ])
      expect(() => siteEnvironment({ ...config, publicOrigin })).toThrow('Expected one HTTPS origin')
  })
})
