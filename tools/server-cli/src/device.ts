import { createHash } from 'node:crypto'
import { Type, type Static } from '@sinclair/typebox'
import { Value } from '@sinclair/typebox/value'
import { SiteId } from './contract'
import { DomainHostname } from './domains'

export const DeviceId = Type.String({ pattern: '^[a-f0-9]{24}$' })
const Identity = Type.String({ pattern: '^[a-f0-9]{64}$' })
const Key = Type.String({ pattern: '^ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAI[A-Za-z0-9+/]{43}$' })
export const deviceFields = {
  apiVersion: Type.Literal(1),
  device: DeviceId,
  host: Identity,
  site: SiteId,
  identity: Identity,
}
const strict = { additionalProperties: false }
export const Grant = Type.Object(
  {
    ...deviceFields,
    key: Key,
    uid: Type.Integer({ minimum: 1 }),
    tunnel: Type.Optional(Type.Literal(true)),
    preview: Type.Optional(Type.Literal(true)),
    domains: Type.Optional(Type.Literal(true)),
    edits: Type.Optional(Type.Literal(true)),
    monitor: Type.Optional(Type.Literal(true)),
    issued: Type.Integer({ minimum: 1 }),
  },
  strict
)
export type Grant = Static<typeof Grant>
const Request = Type.Union([
  Type.Object({ ...deviceFields, action: Type.Literal('diagnostics') }, strict),
  Type.Object({ ...deviceFields, action: Type.Literal('edit-target') }, strict),
  Type.Object({ ...deviceFields, action: Type.Literal('domain-status') }, strict),
  Type.Object(
    {
      ...deviceFields,
      action: Type.Literal('domain-prepare'),
      hostname: DomainHostname,
    },
    strict
  ),
  Type.Object(
    {
      ...deviceFields,
      action: Type.Union([Type.Literal('domain-check'), Type.Literal('domain-attach')]),
      hostname: DomainHostname,
      value: Type.String({ minLength: 1, maxLength: 120 }),
    },
    strict
  ),
  Type.Object(
    {
      ...deviceFields,
      action: Type.Union([Type.Literal('confirm'), Type.Literal('health'), Type.Literal('backups')]),
    },
    strict
  ),
  Type.Object({ ...deviceFields, action: Type.Literal('tunnel') }, strict),
])
export const pairingLifetime = 5 * 60 * 1000

export function publicKey(raw: string) {
  const key = raw.trim()
  if (!Value.Check(Key, key)) throw new Error('Supply one Ed25519 public key without a comment')
  const bytes = Buffer.from(key.slice(12), 'base64')
  if (
    bytes.length !== 51 ||
    bytes.toString('base64') !== key.slice(12) ||
    bytes.readUInt32BE(0) !== 11 ||
    bytes.subarray(4, 15).toString() !== 'ssh-ed25519' ||
    bytes.readUInt32BE(15) !== 32
  )
    throw new Error('Invalid Ed25519 public key')
  const fingerprint = 'SHA256:' + createHash('sha256').update(bytes).digest('base64').replace(/=+$/, '')
  return { key, fingerprint }
}

export function deviceTarget(grant: Grant) {
  const { apiVersion, device, host, site, identity } = grant
  return { apiVersion, device, host, site, identity }
}

export function checkDeviceIdentity(
  grant: Grant,
  request: ReturnType<typeof deviceTarget>,
  state: { uid: number; host: string; identity: string }
) {
  if (
    state.uid !== grant.uid ||
    state.host !== grant.host ||
    state.identity !== grant.identity ||
    request.host !== grant.host ||
    request.identity !== grant.identity ||
    request.device !== grant.device ||
    request.site !== grant.site
  )
    throw new Error('Denied')
}

// Run inside the host lock using fresh records. SSH authenticates the key.
// Approval is valid only for the already-pinned host and one incarnation of the site.
export function authorize(
  grant: Grant,
  request: unknown,
  state: {
    uid: number
    host: string
    identity: string
    active: boolean
    revoked: boolean
    now: number
  }
) {
  if (!Value.Check(Request, request) || state.revoked) throw new Error('Denied')
  checkDeviceIdentity(grant, request, state)
  if (request.action === 'confirm') {
    if (state.active || state.now < grant.issued || state.now >= grant.issued + pairingLifetime)
      throw new Error('Denied')
  } else if (!state.active) throw new Error('Denied')
  if (request.action === 'tunnel' && !grant.tunnel) throw new Error('Denied')
  if (request.action === 'edit-target' && !grant.edits) throw new Error('Denied')
  if (request.action === 'diagnostics' && !grant.monitor) throw new Error('Denied')
  if (request.action.startsWith('domain-') && !grant.domains) throw new Error('Denied')
  return request
}
