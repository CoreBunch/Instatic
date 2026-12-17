import { describe, expect, it } from 'bun:test'
import { Type } from '@sinclair/typebox'
import { discardRequestBody, readValidatedBody, RequestBodyTooLargeError } from '../../../server/http'

const schema = Type.Object({ value: Type.String() })
const oversized = 129 * 1024 * 1024

/** An upload that arrives in `chunks` pieces, recording how far it was read. */
function streamedUpload(chunks: number, chunkBytes: number) {
  let sent = 0
  let finished = false
  let cancelled = false
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (sent === chunks) {
        finished = true
        controller.close()
        return
      }
      sent += 1
      controller.enqueue(new Uint8Array(chunkBytes))
    },
    cancel() { cancelled = true },
  })
  return { body, finished: () => finished, cancelled: () => cancelled }
}

describe('default JSON request body limit', () => {
  it('rejects an oversized declared body before parsing JSON', async () => {
    const req = new Request('http://localhost/admin/api/cms/login', {
      method: 'POST', body: '{"value":"ok"}',
    })
    req.headers.set('content-length', String(oversized))
    await expect(readValidatedBody(req, schema)).rejects.toBeInstanceOf(RequestBodyTooLargeError)
  })

  it('enforces the same limit on a stream without Content-Length, and leaves the rest readable', async () => {
    const upload = streamedUpload(3, oversized / 2)
    const req = new Request('http://localhost/admin/api/cms/login', { method: 'POST', body: upload.body })
    await expect(readValidatedBody(req, schema)).rejects.toBeInstanceOf(RequestBodyTooLargeError)
    // Not cancelled and not locked: the 413 waits for the upload to arrive.
    expect(upload.cancelled()).toBe(false)
    expect(req.body?.locked).toBe(false)
    await discardRequestBody(req, Number.POSITIVE_INFINITY)
    expect(upload.finished()).toBe(true)
  })

  it('keeps explicit smaller limits and normal schema validation', async () => {
    const request = () => new Request('http://localhost/', { method: 'POST', body: '{"value":"ok"}' })
    expect(await readValidatedBody(request(), schema)).toEqual({ value: 'ok' })
    await expect(readValidatedBody(request(), schema, { maxBytes: 4 })).rejects.toBeInstanceOf(RequestBodyTooLargeError)
  })
})

// A reply sent while the browser is still uploading never reaches it over
// HTTP/3 behind a reverse proxy, so the server reads an upload to its end
// before any reply goes out.
describe('discardRequestBody', () => {
  it('reads an upload the handler never touched through to its end', async () => {
    const upload = streamedUpload(8, 64 * 1024)
    const req = new Request('http://localhost/admin/api/cms/plugins/install', { method: 'POST', body: upload.body })
    await discardRequestBody(req, Number.POSITIVE_INFINITY)
    expect(upload.finished()).toBe(true)
    expect(upload.cancelled()).toBe(false)
  })

  it('leaves alone a body the handler read, is still reading, or never had', async () => {
    const read = new Request('http://localhost/', { method: 'POST', body: '{"value":"ok"}' })
    await read.text()
    await discardRequestBody(read, 1024)

    const upload = streamedUpload(2, 1024)
    const held = new Request('http://localhost/', { method: 'POST', body: upload.body })
    const reader = held.body!.getReader()
    await discardRequestBody(held, 1024)
    expect(upload.finished()).toBe(false)
    reader.releaseLock()

    await discardRequestBody(new Request('http://localhost/'), 1024)
  })

  it('stops reading past its limit', async () => {
    const upload = streamedUpload(8, 64 * 1024)
    const req = new Request('http://localhost/', { method: 'POST', body: upload.body })
    await discardRequestBody(req, 100 * 1024)
    expect(upload.cancelled()).toBe(true)
    expect(upload.finished()).toBe(false)
  })

  it('stops waiting for a client that stops sending', async () => {
    let cancelled = false
    const body = new ReadableStream<Uint8Array>({
      start(controller) { controller.enqueue(new Uint8Array(1024)) },
      // Never closes and never sends more.
      cancel() { cancelled = true },
    })
    const req = new Request('http://localhost/', { method: 'POST', body })
    await discardRequestBody(req, Number.POSITIVE_INFINITY, 50)
    expect(cancelled).toBe(true)
  })

  it('does not throw when the client goes away mid-upload', async () => {
    const body = new ReadableStream<Uint8Array>({
      pull(controller) { controller.error(new Error('connection reset')) },
    })
    const req = new Request('http://localhost/', { method: 'POST', body })
    await discardRequestBody(req, Number.POSITIVE_INFINITY)
  })
})
