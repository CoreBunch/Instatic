import { boundedBytes } from './privateInput'
import { Type, type Static, type TSchema } from '@sinclair/typebox'
import { Value } from '@sinclair/typebox/value'

export const manifestLimit = 64 * 1024 * 1024
const chunkLimit = 8 * 1024 * 1024
const headerLimit = 8192
const tight = { additionalProperties: false }
const operation = Type.String({ pattern: '^[a-f0-9]{32}$' })
const hash = Type.String({ pattern: '^[a-f0-9]{64}$' })
const fingerprint = Type.String({ pattern: '^[a-f0-9]{16}$' })
const size = Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER })
const path = Type.String({ minLength: 1, maxLength: 1024 })
const id = Type.String({ pattern: '^tr_[a-f0-9]{24}$' })
const version = Type.String({ minLength: 1, maxLength: 64 })
const expiresAt = Type.String({ pattern: '^\\d{4}-\\d\\d-\\d\\dT\\d\\d:\\d\\d:\\d\\d\\.\\d{3}Z$' })
const files = { maxItems: 200000 }
const manifest = Type.Object(
  {
    source: Type.Object(
      {
        version,
        secretKeyFingerprint: fingerprint,
        migrations: Type.Array(Type.String({ minLength: 1, maxLength: 200 }), { maxItems: 10000 }),
      },
      tight
    ),
    database: Type.Object(
      { sizeBytes: Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }), sha256: hash },
      tight
    ),
    files: Type.Array(Type.Object({ path, sizeBytes: size, sha256: hash }, tight), files),
    allowSecretKeyMismatch: Type.Optional(Type.Literal(false)),
  },
  tight
)

const envelope = { host: hash, identity: hash }
const Request = Type.Union([
  Type.Object({ ...envelope, verb: Type.Literal('info'), body: Type.Null() }, tight),
  Type.Object({ ...envelope, verb: Type.Literal('open'), body: manifest }, tight),
  Type.Object(
    {
      ...envelope,
      verb: Type.Literal('chunk'),
      body: Type.Object({ id, path: Type.Union([Type.Null(), path]), offset: size }, tight),
    },
    tight
  ),
  Type.Object(
    {
      ...envelope,
      verb: Type.Union([Type.Literal('commit'), Type.Literal('abort')]),
      body: Type.Object({ id }, tight),
    },
    tight
  ),
])

const transfer = { id, committed: Type.Boolean(), expiresAt, firstCopyOperation: operation }
export const Info = Type.Object({
  apiVersion: Type.Literal(1),
  version,
  secretKeyFingerprint: fingerprint,
  needsSetup: Type.Boolean(),
  empty: Type.Boolean(),
  pendingRestore: Type.Boolean(),
  restoreError: Type.Null(),
  database: Type.Object(
    { kind: Type.Union([Type.Literal('sqlite'), Type.Literal('postgres')]), sizeBytes: size },
    tight
  ),
  uploads: Type.Object({ fileCount: size, sizeBytes: size }, tight),
  transfer: Type.Union([Type.Null(), Type.Object(transfer, tight)]),
  firstCopy: Type.Union([Type.Null(), Type.Object({ operation, id }, tight)]),
})
export const Opened = Type.Object(
  {
    ...transfer,
    committed: Type.Literal(false),
    chunkBytes: Type.Integer({ minimum: 1, maximum: chunkLimit }),
    missing: Type.Array(path, files),
  },
  tight
)
export const Received = Type.Object({ receivedBytes: size })
export const Committed = Type.Object({ staged: Type.Literal(true), restarting: Type.Literal(false) })

export function check<T extends TSchema>(schema: T, value: unknown): Static<T> {
  if (!Value.Check(schema, value)) throw new Error('Invalid first-copy message')
  return value
}

// File names are never routes. Encode each validated component exactly once.
export function filePath(value: string) {
  const parts = value.split('/')
  if (value.includes('\\') || value.includes('\0') || parts.some((p) => !p || p === '.' || p === '..'))
    throw new Error('Invalid upload path')
  return parts.map(encodeURIComponent).join('/')
}

export async function readCopyRequest(verb: string, stream: ReadableStream<Uint8Array>) {
  if (!['info', 'open', 'chunk', 'commit', 'abort'].includes(verb))
    throw new Error('Invalid first-copy action')
  const header = verb === 'open' ? manifestLimit : headerLimit
  const bytes = await boundedBytes(stream, header + 1 + (verb === 'chunk' ? chunkLimit : 0))
  const end = bytes.indexOf(10)
  const raw = bytes.subarray(end + 1)
  if (
    end < 1 ||
    end > header ||
    bytes.subarray(0, end).includes(13) ||
    (verb === 'chunk' ? !raw.length || raw.length > chunkLimit : raw.length !== 0)
  )
    throw new Error('Invalid first-copy frame')
  const value: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, end)))
  if (!Value.Check(Type.Object({ ...envelope, body: Type.Unknown() }, tight), value))
    throw new Error('Invalid first-copy envelope')
  const request = check(Request, { ...value, verb })
  if (request.verb === 'open') {
    for (const file of request.body.files) filePath(file.path)
  } else if (request.verb === 'chunk' && request.body.path !== null) filePath(request.body.path)
  return { request, raw }
}
