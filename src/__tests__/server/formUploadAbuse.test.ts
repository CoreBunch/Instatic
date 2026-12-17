import { afterEach, expect, test } from 'bun:test'
import { MAIN_SCOPE } from '../../../server/branches/scope'
import { resetPublicFormChallenges } from '../../../server/forms/challenge'
import { handlePublicFormRequest } from '../../../server/forms/handler'
import {
  publicFormPerFormRateLimit,
  publicFormPerIpRateLimit,
  publicFormUploadPerIpRateLimit,
} from '../../../server/forms/rateLimit'
import { listDataRows } from '../../../server/repositories/data'
import { totalAttachmentBytes } from '../../../server/repositories/rowAttachments'
import { formWithUpload, UPLOAD_FIXTURE_PDF as pdf } from '../helpers/formWithUpload'

const STORAGE_ENV = 'INSTATIC_FORM_UPLOAD_STORAGE_MB'

afterEach(() => {
  delete process.env[STORAGE_ENV]
  publicFormPerIpRateLimit.reset('unknown')
  publicFormPerFormRateLimit.reset('unknown|files')
  publicFormUploadPerIpRateLimit.reset('unknown')
  resetPublicFormChallenges()
})

test('one address gets a small allowance of uploads, while submissions without files keep working', async () => {
  const form = await formWithUpload()
  try {
    for (let i = 0; i < 5; i += 1) expect((await form.upload()).status).toBe(200)

    const refused = await form.upload()
    expect(refused.status).toBe(429)
    expect(Number(refused.headers.get('retry-after'))).toBeGreaterThan(0)
    expect(await listDataRows(form.h.db, MAIN_SCOPE, form.table.id)).toHaveLength(5)

    expect((await form.plain()).status).toBe(200)
  } finally {
    await form.h.cleanup()
  }
})

test('the allowance is spent before the body is read, so a refused upload is never buffered', async () => {
  const form = await formWithUpload()
  try {
    for (let i = 0; i < 5; i += 1) await form.upload()
    const req = new Request('http://localhost/_instatic/form/submit', {
      method: 'POST',
      headers: { 'content-type': 'multipart/form-data; boundary=x' },
      body: new ReadableStream({ pull() { throw new Error('the body must not be read') } }),
      duplex: 'half',
    } as RequestInit)
    req.headers.set('origin', 'http://localhost')
    const res = await handlePublicFormRequest(req, form.h.db, new URL(req.url))
    expect(res?.status).toBe(429)
  } finally {
    await form.h.cleanup()
  }
})

test('a full upload store refuses new files, stores nothing, and still takes submissions without files', async () => {
  const form = await formWithUpload()
  try {
    // Room for one copy of the file, not two.
    process.env[STORAGE_ENV] = String((pdf.length * 1.5) / (1024 * 1024))
    expect((await form.upload()).status).toBe(200)
    expect(await totalAttachmentBytes(form.h.db)).toBe(pdf.length)

    const full = await form.upload()
    expect(full.status).toBe(507)
    expect(await totalAttachmentBytes(form.h.db)).toBe(pdf.length)
    expect(await listDataRows(form.h.db, MAIN_SCOPE, form.table.id)).toHaveLength(1)

    expect((await form.upload(null)).status).toBe(200)
    expect((await form.plain()).status).toBe(200)
  } finally {
    await form.h.cleanup()
  }
})

test('a storage limit of zero turns form uploads off', async () => {
  const form = await formWithUpload()
  try {
    process.env[STORAGE_ENV] = '0'
    expect((await form.upload()).status).toBe(507)
    expect(await totalAttachmentBytes(form.h.db)).toBe(0)
  } finally {
    await form.h.cleanup()
  }
})
