/**
 * An unread upload is read before the reply goes out, so the reply is not
 * lost over HTTP/3 behind a reverse proxy. How far depends on the caller.
 */
import { afterEach, describe, expect, it } from 'bun:test'
import { ANONYMOUS_UNREAD_UPLOAD_LIMIT, settleUnreadUpload } from '../../../server/unreadUpload'
import { createCapabilityTestHarness, type CapabilityTestHarness } from '../helpers/capabilityHarness'

const CHUNK = 8 * 1024 * 1024
const CHUNKS = 10 // 80 MiB, past the anonymous limit

/** An upload with no declared length, recording how far it was read. */
function largeUpload() {
  let sent = 0
  let finished = false
  let cancelled = false
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (sent === CHUNKS) {
        finished = true
        controller.close()
        return
      }
      sent += 1
      controller.enqueue(new Uint8Array(CHUNK))
    },
    cancel() { cancelled = true },
  })
  return { body, read: () => sent * CHUNK, finished: () => finished, cancelled: () => cancelled }
}

describe('settleUnreadUpload', () => {
  let harness: CapabilityTestHarness | null = null

  afterEach(async () => {
    await harness?.cleanup()
    harness = null
  })

  it("reads a signed-in caller's upload to its end", async () => {
    harness = await createCapabilityTestHarness()
    const cookie = await harness.setupOwner()
    const upload = largeUpload()
    const req = new Request('http://localhost/admin/api/cms/import/archive', { method: 'POST', body: upload.body })
    req.headers.set('cookie', cookie)
    await settleUnreadUpload(req, harness.db)
    expect(upload.finished()).toBe(true)
    expect(upload.cancelled()).toBe(false)
  })

  it('cuts an anonymous upload off at the anonymous limit', async () => {
    harness = await createCapabilityTestHarness()
    const upload = largeUpload()
    const req = new Request('http://localhost/admin/api/cms/import/archive', { method: 'POST', body: upload.body })
    await settleUnreadUpload(req, harness.db)
    expect(upload.cancelled()).toBe(true)
    expect(upload.finished()).toBe(false)
    expect(upload.read()).toBeLessThanOrEqual(ANONYMOUS_UNREAD_UPLOAD_LIMIT + 2 * CHUNK)
  })

  it('does not trust a cookie that is not a live session', async () => {
    harness = await createCapabilityTestHarness()
    const upload = largeUpload()
    const req = new Request('http://localhost/admin/api/cms/import/archive', { method: 'POST', body: upload.body })
    req.headers.set('cookie', 'instatic_session=not-a-session')
    await settleUnreadUpload(req, harness.db)
    expect(upload.cancelled()).toBe(true)
  })
})
