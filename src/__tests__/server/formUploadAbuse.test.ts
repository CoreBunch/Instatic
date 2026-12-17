import { afterEach, expect, test } from 'bun:test'
import { pageToCells } from '@core/data/pageFromRow'
import '@modules/base'
import { MAIN_SCOPE } from '../../../server/branches/scope'
import { issuePublicFormChallenge, resetPublicFormChallenges } from '../../../server/forms/challenge'
import { handlePublicFormRequest } from '../../../server/forms/handler'
import {
  publicFormPerFormRateLimit,
  publicFormPerIpRateLimit,
  publicFormUploadPerIpRateLimit,
} from '../../../server/forms/rateLimit'
import { publishDraftSite } from '../../../server/publish/publishSite'
import { createDataRow, createDataTable, listDataRows } from '../../../server/repositories/data'
import { totalAttachmentBytes } from '../../../server/repositories/rowAttachments'
import { saveDraftSite } from '../../../server/repositories/site'
import { makeNode, makePage, makeSite } from '../fixtures'
import { createCapabilityTestHarness } from '../helpers/capabilityHarness'

const pdf = new TextEncoder().encode('%PDF-1.7\nPrivate invoice\n%%EOF')
const STORAGE_ENV = 'INSTATIC_FORM_UPLOAD_STORAGE_MB'

afterEach(() => {
  delete process.env[STORAGE_ENV]
  publicFormPerIpRateLimit.reset('unknown')
  publicFormPerFormRateLimit.reset('unknown|files')
  publicFormUploadPerIpRateLimit.reset('unknown')
  resetPublicFormChallenges()
})

/** A published page with one CMS form that takes an optional file. */
async function formWithUpload() {
  const h = await createCapabilityTestHarness()
  await h.setupOwner()
  const table = await createDataTable(h.db, MAIN_SCOPE, {
    name: 'Submissions', slug: 'submissions', singularLabel: 'Submission', pluralLabel: 'Submissions',
    fields: [{ id: 'email', label: 'Email', type: 'email', required: true }],
  })
  const page = makePage({ id: 'file-form', slug: 'attachments', nodes: {
    root: makeNode({ id: 'root', moduleId: 'base.body', children: ['form'] }),
    form: makeNode({ id: 'form', moduleId: 'base.form', props: { mode: 'cms', formId: 'files', targetTableId: table.id, minSubmitSeconds: 0 }, children: ['email', 'upload'] }),
    email: makeNode({ id: 'email', moduleId: 'base.input', props: { inputType: 'email', fieldId: 'email', name: 'email', required: true } }),
    upload: makeNode({ id: 'upload', moduleId: 'base.input', props: { inputType: 'file', name: 'attachment' } }),
  } })
  await saveDraftSite(h.db, MAIN_SCOPE, makeSite())
  await createDataRow(h.db, MAIN_SCOPE, { id: page.id, tableId: 'pages', cells: pageToCells(page), slug: page.slug })
  await publishDraftSite(h.db, null)

  function payload() {
    const challenge = issuePublicFormChallenge({ pageId: page.id, formId: 'files' })
    return JSON.stringify({ pageId: page.id, formId: 'files', token: challenge.token, challenge: challenge.challenge, values: { email: 'visitor@example.test' } })
  }
  async function send(init: RequestInit): Promise<Response> {
    const req = new Request('http://localhost/_instatic/form/submit', { method: 'POST', ...init })
    req.headers.set('origin', 'http://localhost')
    return (await handlePublicFormRequest(req, h.db, new URL(req.url)))!
  }
  return {
    h,
    table,
    upload(file: File | null = new File([pdf], 'invoice.pdf')) {
      const body = new FormData()
      body.append('payload', payload())
      if (file) body.append('file.attachment', file)
      return send({ body })
    },
    plain() {
      return send({ headers: { 'content-type': 'application/json' }, body: payload() })
    },
  }
}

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
