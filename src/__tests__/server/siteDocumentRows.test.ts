/**
 * Pages, components and layouts live in the generic rows table, but they are
 * the site: the row routes hold them to the site's own capabilities on top of
 * the content ones. Custom fields on them stay content.
 */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import type { CoreCapability } from '@core/capabilities'
import { MAIN_SCOPE } from '../../../server/branches/scope'
import { createDataRow, createDataTable, getDataRow } from '../../../server/repositories/data'
import {
  createCapabilityTestHarness,
  expectForbidden,
  expectPastAuth,
  expectStepUpRequired,
  type CapabilityTestHarness,
} from '../helpers/capabilityHarness'

const ROWS = '/admin/api/cms/data/rows'
const CONTENT: CoreCapability[] = [
  'content.create', 'content.edit.any', 'content.publish.any', 'content.manage', 'data.system.tables.read', 'data.rows.move',
]
const body = {
  rootNodeId: 'root',
  nodes: { root: { id: 'root', moduleId: 'base.body', props: {}, breakpointOverrides: {}, children: [], classIds: [] } },
}

describe('row routes on site documents', () => {
  let h: CapabilityTestHarness
  let ownerCookie: string
  let editor: string

  beforeEach(async () => {
    h = await createCapabilityTestHarness()
    ownerCookie = await h.setupOwner()
    await createDataRow(h.db, MAIN_SCOPE, { id: 'page_a', tableId: 'pages', cells: { title: 'A', slug: 'a', body }, slug: 'a' }, null)
    await createDataRow(h.db, MAIN_SCOPE, { id: 'comp_a', tableId: 'components', cells: { name: 'Card' }, slug: 'card' }, null)
    await createDataRow(h.db, MAIN_SCOPE, { id: 'post_a', tableId: 'posts', cells: { title: 'Post' }, slug: 'post' }, null)
    editor = (await h.createRoleUser({ name: 'Editor', slug: 'editor', capabilities: CONTENT })).cookie
  })
  afterEach(() => h.cleanup())

  const post = (path: string, cookie: string, json: unknown = {}) => h.cms(path, { method: 'POST', cookie, json })
  const patch = (path: string, cookie: string, json: unknown) => h.cms(path, { method: 'PATCH', cookie, json })
  const cells = async (id: string) => (await getDataRow(h.db, MAIN_SCOPE, id))!.cells

  it('content publishing rights alone do not publish, schedule or retract them', async () => {
    const cookie = await h.stepUp(editor)
    const at = new Date(Date.now() + 60_000).toISOString()
    for (const id of ['page_a', 'comp_a']) {
      await expectForbidden(await post(`${ROWS}/${id}/publish`, cookie))
      await expectForbidden(await post(`${ROWS}/${id}/schedule`, cookie, { at }))
      await expectForbidden(await h.cms(`${ROWS}/${id}/schedule`, { method: 'DELETE', cookie }))
      await expectForbidden(await patch(`${ROWS}/${id}/status`, cookie, { status: 'unpublished' }))
      expect((await getDataRow(h.db, MAIN_SCOPE, id))?.status).toBe('draft')
    }
    expectPastAuth(await post(`${ROWS}/post_a/publish`, cookie))
  })

  it('a page publisher needs a fresh password for a page, not for a post', async () => {
    const publisher = await h.createRoleUser({ name: 'Publisher', slug: 'publisher', capabilities: [...CONTENT, 'pages.publish'] })
    await expectStepUpRequired(await post(`${ROWS}/page_a/publish`, publisher.cookie))
    await expectStepUpRequired(await post(`${ROWS}/page_a/schedule`, publisher.cookie, { at: new Date(Date.now() + 60_000).toISOString() }))
    expect((await post(`${ROWS}/post_a/publish`, publisher.cookie)).status).toBe(200)
    expectPastAuth(await post(`${ROWS}/page_a/publish`, await h.stepUp(publisher.cookie)))
  })

  it('content editing rights alone do not create, delete, move or rewrite them', async () => {
    await expectForbidden(await post('/admin/api/cms/data/tables/components/rows', editor, { cells: { name: 'New' } }))
    for (const id of ['page_a', 'comp_a']) {
      await expectForbidden(await h.cms(`${ROWS}/${id}`, { method: 'DELETE', cookie: editor }))
      await expectForbidden(await patch(`${ROWS}/${id}/table`, editor, { tableId: 'posts' }))
      expect(await getDataRow(h.db, MAIN_SCOPE, id)).not.toBeNull()
    }
    await expectForbidden(await patch(`${ROWS}/post_a/table`, editor, { tableId: 'pages' }))
    for (const [id, change] of [['page_a', { title: 'Changed' }], ['page_a', { templateEnabled: true }], ['comp_a', { name: 'Changed' }]] as const) {
      const before = await cells(id)
      const res = await patch(`${ROWS}/${id}`, editor, { cells: { ...before, ...change } })
      expect(res.status).toBe(403)
      expect((await res.json() as { error: string }).error).toContain(`"${Object.keys(change)[0]}"`)
      expect(await cells(id)).toEqual(before)
    }
  })

  it('custom fields on a page stay editable, and the rest keeps its stored value', async () => {
    const fields = [...await pageFields(), { id: 'teaser', type: 'text', label: 'Teaser' }]
    const added = await h.cms('/admin/api/cms/data/tables/pages', {
      method: 'PATCH', cookie: await h.stepUp(ownerCookie),
      json: { fields },
    })
    expect(added.status).toBe(200)
    const before = await cells('page_a')
    expect((await patch(`${ROWS}/page_a`, editor, { cells: { teaser: 'One' } })).status).toBe(200)
    expect(await cells('page_a')).toEqual({ ...before, teaser: 'One' })
    expect((await patch(`${ROWS}/page_a`, editor, { cells: { ...before, teaser: 'Two' } })).status).toBe(200)
    expect(await cells('page_a')).toEqual({ ...before, teaser: 'Two' })
  })

  it('moving a public row into the site needs publishing rights too', async () => {
    const structural: CoreCapability[] = [...CONTENT, 'site.structure.edit']
    const builder = await h.createRoleUser({ name: 'Builder', slug: 'builder', capabilities: structural })
    const publisher = await h.createRoleUser({ name: 'Publisher', slug: 'publisher', capabilities: [...structural, 'pages.publish'] })
    expect((await post(`${ROWS}/post_a/publish`, builder.cookie)).status).toBe(200)
    await expectForbidden(await patch(`${ROWS}/post_a/table`, builder.cookie, { tableId: 'pages' }))
    await expectStepUpRequired(await patch(`${ROWS}/post_a/table`, publisher.cookie, { tableId: 'pages' }))
    expect((await getDataRow(h.db, MAIN_SCOPE, 'post_a'))?.tableId).toBe('posts')
    expectPastAuth(await patch(`${ROWS}/post_a/table`, await h.stepUp(publisher.cookie), { tableId: 'pages' }))
  })

  it('moving a public entry publishes it at its new address, so it needs publishing rights', async () => {
    const caps: CoreCapability[] = ['content.edit.any', 'data.rows.move', 'data.system.tables.read', 'data.custom.tables.read']
    await createDataTable(h.db, MAIN_SCOPE, { id: 'club', name: 'Club', slug: 'club', kind: 'postType', routeBase: '/club', singularLabel: 'Note', pluralLabel: 'Notes' })
    await createDataRow(h.db, MAIN_SCOPE, { id: 'note', tableId: 'club', cells: { title: 'Note' }, slug: 'note' }, null)
    const mover = await h.createRoleUser({ name: 'Mover', slug: 'mover', capabilities: caps })
    const publisher = await h.createRoleUser({ name: 'Publisher', slug: 'publisher', capabilities: [...caps, 'content.publish.any'] })
    expect((await patch(`${ROWS}/note/table`, mover.cookie, { tableId: 'posts' })).status).toBe(200)
    expect((await patch(`${ROWS}/note/table`, mover.cookie, { tableId: 'club' })).status).toBe(200)
    expect((await post(`${ROWS}/note/publish`, publisher.cookie)).status).toBe(200)
    await expectForbidden(await patch(`${ROWS}/note/table`, mover.cookie, { tableId: 'posts' }))
    expect((await getDataRow(h.db, MAIN_SCOPE, 'note'))?.tableId).toBe('club')
    expect((await patch(`${ROWS}/note/table`, publisher.cookie, { tableId: 'posts' })).status).toBe(200)
  })

  it('structure rights allow all of it', async () => {
    const builder = await h.createRoleUser({ name: 'Builder', slug: 'builder', capabilities: [...CONTENT, 'site.structure.edit'] })
    const renamed = await patch(`${ROWS}/page_a`, builder.cookie, { cells: { ...await cells('page_a'), title: 'Renamed' } })
    expect(renamed.status).toBe(200)
    expect((await cells('page_a')).title).toBe('Renamed')
    expect((await h.cms(`${ROWS}/page_a`, { method: 'DELETE', cookie: builder.cookie })).status).toBe(200)
  })

  async function pageFields(): Promise<unknown[]> {
    const res = await h.cms('/admin/api/cms/data/tables/pages', { cookie: ownerCookie })
    return (await res.json() as { table: { fields: unknown[] } }).table.fields
  }
})
