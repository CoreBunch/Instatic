import { type TSchema, type Static } from '@sinclair/typebox'
import { safeParseValue } from '@core/utils/typeboxHelpers'

// Keep JSON requests at Bun's former transport cap while archive uploads
// use the larger streaming transport limit.
const DEFAULT_MAX_JSON_BODY_BYTES = 128 * 1024 * 1024

interface ReadValidatedBodyOptions {
  maxBytes?: number
  /**
   * Allows a standard browser form POST to carry a JSON payload in one field.
   * Used for native attachment downloads where `fetch().blob()` would force the
   * browser to materialize the whole response in JS memory/blob storage.
   */
  formJsonField?: string
}

export class RequestBodyTooLargeError extends Error {
  readonly maxBytes: number

  constructor(maxBytes: number) {
    super(`Request body exceeds ${maxBytes} bytes`)
    this.name = 'RequestBodyTooLargeError'
    this.maxBytes = maxBytes
  }
}

export function jsonResponse(body: unknown, init: ResponseInit = {}): Response {
  const res = new Response(JSON.stringify(body), init)
  res.headers.set('content-type', 'application/json')
  return res
}

export function methodNotAllowed(): Response {
  return jsonResponse({ error: 'Method not allowed' }, { status: 405 })
}

export function badRequest(message: string): Response {
  return jsonResponse({ error: message }, { status: 400 })
}

/** The actor is signed in but this action is outside their capabilities. */
export function forbidden(): Response {
  return jsonResponse({ error: 'Forbidden' }, { status: 403 })
}

export function payloadTooLarge(message: string): Response {
  return jsonResponse({ error: message }, { status: 413 })
}

/**
 * Parse and validate a request body against a TypeBox schema. Returns the
 * validated value on success, or null on JSON parse failure or schema mismatch.
 * Callers return `badRequest(msg)` on null.
 */
export async function readValidatedBody<T extends TSchema>(
  req: Request,
  schema: T,
  options: ReadValidatedBodyOptions = {},
): Promise<Static<T> | null> {
  let raw: unknown
  try {
    const formJsonField = options.formJsonField
    if (shouldReadFormJsonField(req, formJsonField) && formJsonField) {
      raw = await readFormJsonField(req, formJsonField)
    } else {
      raw = await readJsonWithLimit(req, options.maxBytes ?? DEFAULT_MAX_JSON_BODY_BYTES)
    }
  } catch (err) {
    if (err instanceof RequestBodyTooLargeError) throw err
    return null
  }
  const parsed = safeParseValue(schema, raw)
  return parsed.ok ? (parsed.value as Static<T>) : null
}

/** Read a JSON request body's bytes, within the default JSON body limit. */
export async function readJsonBodyBytes(req: Request): Promise<Uint8Array<ArrayBuffer>> {
  return readBytesWithLimit(req, DEFAULT_MAX_JSON_BODY_BYTES)
}

/**
 * Parse and validate JSON bytes already read with `readJsonBodyBytes`, for a
 * handler that needs to look at the raw body first. Null when the bytes are
 * not JSON or do not match the schema, as `readValidatedBody` answers.
 */
export function validatedJsonBytes<T extends TSchema>(bytes: Uint8Array, schema: T): Static<T> | null {
  let raw: unknown
  try {
    raw = JSON.parse(new TextDecoder().decode(bytes))
  } catch (_err) {
    // Not JSON: the caller answers 400, as for a schema mismatch.
    return null
  }
  const parsed = safeParseValue(schema, raw)
  return parsed.ok ? (parsed.value as Static<T>) : null
}

function shouldReadFormJsonField(req: Request, fieldName: string | undefined): boolean {
  if (!fieldName) return false
  const contentType = req.headers.get('content-type')?.toLowerCase() ?? ''
  return (
    contentType.startsWith('application/x-www-form-urlencoded') ||
    contentType.startsWith('multipart/form-data')
  )
}

async function readFormJsonField(req: Request, fieldName: string): Promise<unknown> {
  const form = await req.formData()
  const value = form.get(fieldName)
  if (typeof value !== 'string') return null
  return JSON.parse(value)
}

async function readJsonWithLimit(req: Request, maxBytes: number): Promise<unknown> {
  return JSON.parse(await readTextBodyWithLimit(req, maxBytes))
}

/** Read a UTF-8 request body with a hard streaming byte limit. */
export async function readBytesWithLimit(req: Request, maxBytes: number): Promise<Uint8Array<ArrayBuffer>> {
  if (maxBytes < 1) throw new Error('readBytesWithLimit: maxBytes must be >= 1')
  const contentLength = req.headers.get('content-length')
  if (contentLength) {
    const parsed = Number(contentLength)
    if (Number.isFinite(parsed) && parsed > maxBytes) {
      throw new RequestBodyTooLargeError(maxBytes)
    }
  }

  const reader = req.body?.getReader()
  if (!reader) return new Uint8Array(0)

  // The declared length is only a hint: count what actually arrives, so a
  // body sent without one (or with a false one) cannot exceed the limit.
  const chunks: Uint8Array[] = []
  let received = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    received += value.byteLength
    if (received > maxBytes) {
      // Hand the stream back unread instead of cancelling it: the 413 goes
      // out once `discardRequestBody` has let the rest of the upload arrive.
      reader.releaseLock()
      throw new RequestBodyTooLargeError(maxBytes)
    }
    chunks.push(value)
  }

  const bytes = new Uint8Array(received)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return bytes
}

/**
 * Read and throw away whatever is left of a request body, so the reply goes
 * out after the upload has arrived. Every reply the server sends passes
 * through here (`settleUnreadUpload`, called from `server/index.ts`).
 *
 * A reply sent while the browser is still uploading never reaches it over
 * HTTP/3 behind a reverse proxy: Bun closes a connection whose large body it
 * did not read, the proxy stops reading, and the browser keeps the request
 * open with no response. That is any refusal of an upload decided before the
 * body was read: not signed in, step-up required, missing capability, too
 * large. Over HTTP/1.1 and HTTP/2 the early reply arrives, so the fault only
 * shows on installs served over HTTP/3.
 *
 * Nothing is kept, so memory stays flat. Past `maxBytes`, or when no data
 * arrives for `stallMs`, the stream is cancelled and the reply goes out as it
 * did before. A handler that took the
 * stream itself and stops early must release its lock
 * (`reader.releaseLock()`) for the rest to be read here. Never throws.
 */
export async function discardRequestBody(
  req: Request,
  maxBytes: number,
  stallMs: number = UNREAD_UPLOAD_STALL_MS,
): Promise<void> {
  if (req.bodyUsed || !req.body || req.body.locked) return
  const reader = req.body.getReader()
  let received = 0
  try {
    while (true) {
      const next = await readOrStall(reader, stallMs)
      if (next === 'stalled') break
      if (next.done) return
      received += next.value.byteLength
      if (received > maxBytes) break
    }
    await reader.cancel()
  } catch (_err) {
    // The client went away mid-upload: nothing left to wait for.
  }
}

/**
 * Longest the server waits for the next piece of an unread upload. A client
 * that stops sending, or sends a trickle, does not hold the reply open.
 */
const UNREAD_UPLOAD_STALL_MS = 30_000

async function readOrStall(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  stallMs: number,
): Promise<Awaited<ReturnType<typeof reader.read>> | 'stalled'> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const stalled = new Promise<'stalled'>((resolve) => {
    timer = setTimeout(() => resolve('stalled'), stallMs)
  })
  try {
    return await Promise.race([reader.read(), stalled])
  } finally {
    clearTimeout(timer)
  }
}

export async function readTextBodyWithLimit(req: Request, maxBytes: number): Promise<string> {
  return new TextDecoder().decode(await readBytesWithLimit(req, maxBytes))
}

export function setCookieHeader(res: Response, value: string): Response {
  res.headers.append('set-cookie', value)
  return res
}
