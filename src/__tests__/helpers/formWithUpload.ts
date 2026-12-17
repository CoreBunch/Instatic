/**
 * A published page with one CMS form that takes an optional file, and the
 * calls a visitor's browser would make to submit it.
 */
import { pageToCells } from '@core/data/pageFromRow'
import '@modules/base'
import { MAIN_SCOPE } from '../../../server/branches/scope'
import { issuePublicFormChallenge } from '../../../server/forms/challenge'
import { handlePublicFormRequest } from '../../../server/forms/handler'
import { publishDraftSite } from '../../../server/publish/publishSite'
import { createDataRow, createDataTable } from '../../../server/repositories/data'
import { saveDraftSite } from '../../../server/repositories/site'
import { makeNode, makePage, makeSite } from '../fixtures'
import { createCapabilityTestHarness } from './capabilityHarness'

export const UPLOAD_FIXTURE_PDF = new TextEncoder().encode('%PDF-1.7\nPrivate invoice\n%%EOF')
const pdf = UPLOAD_FIXTURE_PDF

export async function formWithUpload() {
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
