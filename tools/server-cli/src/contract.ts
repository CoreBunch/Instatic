import { Type, type Static } from '@sinclair/typebox'
import { Value } from '@sinclair/typebox/value'

export const SiteId = Type.String({ pattern: '^[a-z][a-z0-9-]{0,22}$' })
const Inspection = Type.Object(
  {
    os: Type.String(),
    release: Type.String(),
    arch: Type.String(),
    systemd: Type.Boolean(),
    privileged: Type.Boolean(),
    availableBytes: Type.Union([Type.Integer({ minimum: 0 }), Type.Null()]),
    occupiedPorts: Type.Union([Type.Array(Type.Integer({ minimum: 1, maximum: 65535 })), Type.Null()]),
    sites: Type.Union([Type.Array(SiteId), Type.Null()]),
  },
  { additionalProperties: false }
)
export type Inspection = Static<typeof Inspection>
export const RequestSchema = Type.Object(
  {
    apiVersion: Type.Literal(1),
    command: Type.Union([Type.Literal('inspect'), Type.Literal('status'), Type.Literal('doctor')]),
  },
  { additionalProperties: false }
)
export type Request = Static<typeof RequestSchema>
export const ErrorCode = Type.Union([
  Type.Literal('denied'),
  Type.Literal('offline'),
  Type.Literal('busy'),
  Type.Literal('unsupported'),
])
export const ResponseSchema = Type.Union([
  Type.Object(
    {
      apiVersion: Type.Literal(1),
      ok: Type.Literal(true),
      host: Inspection,
      blockers: Type.Array(Type.String()),
      warnings: Type.Array(Type.String()),
    },
    { additionalProperties: false }
  ),
  Type.Object(
    { apiVersion: Type.Literal(1), ok: Type.Literal(false), error: ErrorCode },
    { additionalProperties: false }
  ),
])
export type Response = Static<typeof ResponseSchema>

export function checkResponse(raw: unknown): Response {
  if (!Value.Check(ResponseSchema, raw)) throw new Error('Invalid host response')
  return raw
}

const supported = ['ubuntu 24.04', 'ubuntu 26.04', 'debian 13']

export function inspectRequest(raw: unknown, scope: 'host' | 'site', probe: () => Inspection): Response {
  if (scope !== 'host') return { apiVersion: 1, ok: false, error: 'denied' }
  if (!Value.Check(RequestSchema, raw)) return { apiVersion: 1, ok: false, error: 'unsupported' }
  const host = probe()
  const blockers: string[] = []
  const warnings: string[] = []
  if (!supported.includes(host.os + ' ' + host.release))
    blockers.push('Use Ubuntu 24.04 LTS, Ubuntu 26.04 LTS or Debian 13.')
  if (!['x64', 'arm64'].includes(host.arch)) blockers.push('Use Linux x64 or ARM64.')
  if (!host.systemd) blockers.push('Boot the machine with systemd before installing.')
  if (!host.privileged) warnings.push('Installation needs administrator rights.')
  if (host.sites === null)
    blockers.push('Cannot read site inventory. Check permissions and directory contents.')
  if (host.availableBytes === null) blockers.push('Unable to verify free space under /var.')
  else if (host.availableBytes < 1024 ** 3)
    warnings.push('Less than 1 GiB free under /var. Check release and recovery space.')
  if (!host.occupiedPorts) warnings.push('Unable to verify web ports. Do not configure the proxy yet.')
  else if (host.occupiedPorts.length)
    warnings.push('Web ports already in use. Inspect the existing proxy before configuring HTTPS.')
  return checkResponse({ apiVersion: 1, ok: true, host, blockers, warnings })
}
