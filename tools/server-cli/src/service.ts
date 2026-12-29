import { randomBytes } from 'node:crypto'
import { lstatSync } from 'node:fs'
import { Type, type Static } from '@sinclair/typebox'
import { Value } from '@sinclair/typebox/value'
import { SiteId } from './contract'
import { sitesRoot } from './inspect'

export function environmentValue(env: string, key: string) {
  const matches = env.split('\n').filter((line) => line.startsWith(key + '='))
  if (matches.length > 1) throw new Error('Duplicate configuration field ' + key)
  const match = matches[0]
  if (!match) throw new Error('Missing configuration field ' + key)
  return match.slice(key.length + 1)
}

export function paths(id: string) {
  if (!Value.Check(SiteId, id)) throw new Error('Invalid site ID')
  return {
    user: `inst-${id}`,
    configDir: `${sitesRoot}/${id}`,
    dataDir: `/var/lib/instatic/sites/${id}`,
    unit: `instatic-${id}.service`,
    release: `/opt/instatic/sites/${id}/current`,
  }
}

export function requireIdle(id: string) {
  const { configDir } = paths(id)
  if (lstatSync(configDir + '/removed.json', { throwIfNoEntry: false }))
    throw new Error('Site removed from service. Inspect it with instatic sites inspect ' + id)
  if (lstatSync(configDir + '/domain-change.json', { throwIfNoEntry: false }))
    throw new Error('Review the interrupted domain change and run instatic domain resume ' + id)
  for (const name of ['restore.json', 'restore-hold']) {
    if (lstatSync(configDir + '/' + name, { throwIfNoEntry: false }))
      throw new Error('Review the interrupted restore and run instatic restore-resume ' + id)
  }
  for (const name of ['update.json', 'update-hold']) {
    if (lstatSync(configDir + '/' + name, { throwIfNoEntry: false }))
      throw new Error('Review the interrupted update and run instatic update-resume ' + id)
  }
}

// systemd owns the per-site writable directories. Keep the executable, current
// symlink and mandatory EnvironmentFile under root control outside both.
export function serviceUnit(id: string, database: 'sqlite' | 'postgres'): string {
  const { user, configDir, dataDir, release } = paths(id)
  // Only the first private boot may initialize SQLite. These two systemd
  // trigger conditions are alternatives, evaluated even on unattended reboot.
  const guard =
    database === 'sqlite'
      ? `ConditionPathExists=|!${configDir}/install-complete
ConditionFileNotEmpty=|${dataDir}/site.db
`
      : ''
  const preflight =
    database === 'postgres' ? `ExecStartPre=/usr/local/bin/instatic postgres-guard ${id}\n` : ''
  return `[Unit]
Description=Instatic site ${id}
ConditionPathExists=!${configDir}/update-hold
ConditionPathExists=!${configDir}/restore-hold
ConditionPathExists=!${configDir}/removed.json
${guard}After=network.target
StartLimitIntervalSec=60
StartLimitBurst=5

[Service]
Type=exec
User=${user}
Group=${user}
UMask=0077
StateDirectory=instatic/sites/${id} instatic/tmp/${id}
StateDirectoryMode=0700
RuntimeDirectory=instatic-${id}
RuntimeDirectoryMode=0700
WorkingDirectory=${dataDir}
EnvironmentFile=${configDir}/site.env
${preflight}ExecStart=${release}/instatic-server
Restart=on-failure
RestartSec=3s
TimeoutStopSec=60s
NoNewPrivileges=yes
CapabilityBoundingSet=
ProtectSystem=strict
ProtectHome=yes
PrivateDevices=yes
PrivateTmp=yes
ProtectProc=invisible
ProtectControlGroups=yes
ProtectKernelModules=yes
ProtectKernelTunables=yes
ProtectKernelLogs=yes
RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6 AF_NETLINK
SocketBindDeny=any
RestrictNamespaces=yes
RestrictSUIDSGID=yes
RestrictRealtime=yes
LockPersonality=yes
LimitCORE=0
TasksMax=256
CPUQuota=100%
MemoryHigh=768M
MemoryMax=1G

[Install]
WantedBy=multi-user.target
`
}

const EnvironmentInput = Type.Object(
  {
    id: SiteId,
    postgresId: Type.Optional(Type.String({ pattern: '^[a-f0-9]{64}$' })),
    databaseUrl: Type.Optional(Type.String({ maxLength: 8192 })),
    secretKey: Type.String({ pattern: '^[A-Za-z0-9+/]{43}=$' }),
    managerToken: Type.String({ pattern: '^[A-Za-z0-9_-]{32,256}$' }),
    publicOrigin: Type.Optional(Type.String({ maxLength: 512 })),
  },
  { additionalProperties: false }
)

function externalDatabase(value: string): string {
  // Only accept one unquoted EnvironmentFile value. Require percent encoding
  // for whitespace, quotes and escapes. Never include a database URL in errors.
  const url = URL.parse(value)
  if (
    !url?.hostname ||
    !/^postgres(?:ql)?:\/\//.test(value) ||
    /[^!-~]|['"\\#]/.test(value) ||
    !url.pathname.slice(1) ||
    // The CMS accepts bare SQLite paths ending in .db before checking schemes.
    value.endsWith('.db')
  )
    throw new Error('Invalid external PostgreSQL URL')
  return value
}

function httpsOrigin(value: string): string {
  const url = URL.parse(value)
  if (
    !url ||
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.pathname !== '/' ||
    /[?#,\s\\]/.test(value) ||
    !/^https:\/\/[^/]+\/?$/.test(value)
  ) {
    throw new Error('Expected one HTTPS origin')
  }
  return url.origin
}

/** Root-only site.env. The Manager and SQLite files must stay outside public uploads. */
export function siteEnvironment(input: Static<typeof EnvironmentInput>): string {
  if (
    !Value.Check(EnvironmentInput, input) ||
    (input.databaseUrl === undefined && input.postgresId !== undefined) ||
    Buffer.from(input.secretKey, 'base64').toString('base64') !== input.secretKey
  ) {
    throw new Error('Invalid site configuration')
  }
  const { id, secretKey, managerToken, databaseUrl, publicOrigin } = input
  const { dataDir, release } = paths(id)
  const database = databaseUrl === undefined ? `sqlite:${dataDir}/site.db` : externalDatabase(databaseUrl)
  return (
    [
      'NODE_ENV=production',
      'INSTATIC_SITE_TUNNEL=1',
      `INSTATIC_SOCKET=/run/instatic-${id}/cms.sock`,
      `DATABASE_URL=${database}`,
      ...(databaseUrl
        ? [`INSTATIC_POSTGRES_ID=${input.postgresId ?? randomBytes(32).toString('hex')}`]
        : []),
      `STATIC_DIR=${release}/dist`,
      `UPLOADS_DIR=${dataDir}/uploads`,
      `RUNTIME_CACHE_DIR=${dataDir}/runtime-cache`,
      `INSTATIC_MANAGER_DIR=${dataDir}/manager`,
      `INSTATIC_MANAGER_TOKEN=${managerToken}`,
      `INSTATIC_SECRET_KEY=${secretKey}`,
      // esbuild runs from TMPDIR. Keep its private cache off noexec /tmp and /run.
      `TMPDIR=/var/lib/instatic/tmp/${id}`,
      `PUBLIC_ORIGIN=${publicOrigin === undefined ? '' : httpsOrigin(publicOrigin)}`,
    ].join('\n') + '\n'
  )
}
