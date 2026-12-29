import assert from 'node:assert/strict'
import { metaMap, SITE_SOCKET_PATH } from '@core/collab'
import { pageToCells } from '@core/data/pageFromRow'
import { DataTableSchema } from '@core/data/schemas'
import { assertOk, readEnvelope } from '@core/http'
import { createNode, insertNode, type Page } from '@core/page-tree'
import { Type } from '@core/utils/typeboxHelpers'
import { createCollabProvider, type CollabSocketLike } from '@site/collab/collabProvider'

function page(id: string): Page {
  const root = createNode('base.body')
  return { id, title: id, slug: id, rootNodeId: root.id, nodes: { [root.id]: root } }
}

function pages(tableId: string): Page[] {
  const signup = page('newsletter')
  const form = createNode('base.form', {
    mode: 'cms', formId: 'subscribe', targetTableId: tableId, minSubmitSeconds: 0,
  })
  insertNode(signup, form, signup.rootNodeId)
  insertNode(signup, createNode('base.input', {
    fieldId: 'email', name: 'email', inputType: 'email', required: true,
  }), form.id)
  const members = page('members')
  members.access = { level: 'members', onDeny: 'hide' }
  insertNode(members, createNode('base.text', { text: 'Members only' }), members.rootNodeId)
  return [signup, members]
}

type RequestSite = (path: string, data?: unknown, cookie?: string, method?: string) => Promise<Response>

// Use the same page import path as the member E2E suite. The artifact owns
// its database and has no access to the checkout or a seeded developer site.
export async function publishFixture(request: RequestSite, owner: string) {
  const { table } = await readEnvelope(await request('/admin/api/cms/data/tables', {
    name: 'Subscribers', primaryFieldId: 'email',
    fields: [{ id: 'email', label: 'Email', type: 'email', required: true }],
  }, owner), Type.Object({ table: DataTableSchema }), 'Missing submission table')
  const { tables } = await readEnvelope(await request('/admin/api/cms/data/tables', undefined, owner),
    Type.Object({ tables: Type.Array(DataTableSchema) }), 'Missing page table')
  const now = new Date().toISOString()
  await assertOk(await request('/admin/api/cms/import?strategy=merge-add', {
    schemaVersion: 1, exportedAt: now, tables: tables.filter(t => t.id === 'pages'),
    rows: pages(table.id).map(p => ({
      id: p.id, slug: p.slug, cells: pageToCells(p), tableId: 'pages', status: 'draft',
      authorUserId: null, createdByUserId: null, updatedByUserId: null, publishedByUserId: null,
      author: null, createdBy: null, updatedBy: null, publishedBy: null,
      createdAt: now, updatedAt: now, publishedAt: null, scheduledPublishAt: null, deletedAt: null,
    })),
  }, owner), 'Page import failed')
  await assertOk(await request('/admin/api/cms/publish', {}, owner), 'Publish failed')
  await assertOk(await request('/admin/api/cms/members/settings', {
    signupMode: 'open', profileFields: [], pages: { verify: 'newsletter' },
  }, owner, 'PUT'), 'Member settings failed')
  return table.id
}

export async function checkForm(request: RequestSite, owner: string, table: string) {
  const page = await request('/newsletter')
  await assertOk(page, 'Missing newsletter page')
  const pageToken = (await page.text()).match(/data-instatic-page-token="([^"]+)"/)?.[1]
  assert(pageToken, 'Missing published form token')
  const form = { pageId: 'newsletter', formId: 'subscribe' }
  const { challenge, token } = await readEnvelope(await request('/_instatic/form/challenge', { ...form, pageToken }),
    Type.Object({ challenge: Type.String(), token: Type.String() }), 'Form challenge failed')
  const email = 'reader@example.test'
  const submit = () => request('/_instatic/form/submit', { ...form, challenge, token, values: { email } })
  await assertOk(await submit(), 'Form submission failed')
  assert.equal((await submit()).status, 400, 'A form challenge must only work once')
  await readEnvelope(await request(`/admin/api/cms/data/tables/${table}/rows`, undefined, owner),
    Type.Object({ rows: Type.Tuple([Type.Object({ cells: Type.Object({ email: Type.Literal(email) }) })]) }),
    'Missing subscriber row')
}

export async function checkMembers(request: RequestSite, owner: string) {
  assert.equal((await request('/members')).status, 404)
  const email = 'member@example.test'
  const credentials = { email, password: crypto.randomUUID() }
  const signup = await request('/_instatic/members/signup', credentials)
  await assertOk(signup, 'Member signup failed')
  // With no connector the development server records the message locally.
  // Read only the token. Never follow a link out of the disposable site.
  const entry = Type.Object({ to: Type.Literal(email), status: Type.Literal('captured'), body: Type.String() })
  let token: string | undefined
  for (let i = 0; i < 50 && !token; i++) {
    const mail = await request('/admin/api/cms/mail/activity?period=24h&q=' + encodeURIComponent(email), undefined, owner)
    const { entries } = await readEnvelope(mail, Type.Object({ entries: Type.Array(entry) }), 'Missing activity')
    token = entries[0]?.body.match(/token=([\w-]+)/)?.[1]
    if (!token) await Bun.sleep(100)
  }
  assert(token, 'No member verification link captured')
  const verified = await request('/_instatic/members/verify', { token }, signup.headers.get('set-cookie')?.split(';')[0])
  await assertOk(verified, 'Member verification failed')
  const cookie = verified.headers.get('set-cookie')?.split(';')[0]
  assert(cookie, 'Missing member session')
  const allowed = await request('/members', undefined, cookie)
  await assertOk(allowed, 'Member access failed')
  assert.equal(allowed.headers.get('cache-control'), 'private, no-store')
  assert((await allowed.text()).includes('Members only'))
  await assertOk(await request('/_instatic/members/logout', {}, cookie), 'Member logout failed')
  assert.equal((await request('/members', undefined, cookie)).status, 404)
  await assertOk(await request('/_instatic/members/login', credentials), 'Member password login failed')
}

export async function checkCollaboration(origin: string, cookie: string) {
  // The DOM constructor type omits Bun's authenticated client handshake.
  const Socket = WebSocket as unknown as new (url: string, options: Bun.WebSocketOptions) => CollabSocketLike
  const connect = () => createCollabProvider({
    createSocket: () => new Socket(origin.replace('http:', 'ws:') + SITE_SOCKET_PATH, { headers: { origin, cookie } }),
  })
  const writer = connect()
  const reader = connect()
  try {
    const first = writer.bind('page:main:newsletter')
    const second = reader.bind('page:main:newsletter')
    const deadline = Date.now() + 10_000
    while (!first.synced || !second.synced) {
      if (Date.now() >= deadline) throw new Error('Collaboration sockets did not sync')
      await Bun.sleep(25)
    }
    assert.equal(metaMap(second.doc).get('title'), 'newsletter')
    metaMap(first.doc).set('title', 'Edited newsletter')
    while (metaMap(second.doc).get('title') !== 'Edited newsletter') {
      if (Date.now() >= deadline) throw new Error('Second editor did not receive the edit')
      await Bun.sleep(25)
    }
  } finally {
    writer.destroy()
    reader.destroy()
  }
}
