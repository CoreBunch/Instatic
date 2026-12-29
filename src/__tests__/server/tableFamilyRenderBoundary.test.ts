/**
 * Renders and co-editing paths that feed rows of whatever tables a page binds:
 * each one follows what its signed-in reader may open.
 */
import { describe, expect, it } from 'bun:test'
import * as Y from 'yjs'
import type { CoreCapability } from '@core/capabilities'
import { LOCAL_ORIGIN, MAIN_SITE_DOC_ID, rostersMap, treeMap } from '@core/collab'
import { createCollabRelay } from '../../../server/collab/relay'
import { createCapabilityTestHarness, readJson, type CapabilityTestHarness } from '../helpers/capabilityHarness'
import { createDataRow, createDataTable, getDataRow, listDataRows, saveDataRowDraft, upsertDataRowDraft } from '../../../server/repositories/data'
import { MAIN_SCOPE } from '../../../server/branches/scope'
import { forkBranch } from '../../../server/branches/fork'
import { publishDraftSite } from '../../../server/publish/publishSite'
import { pageToCells } from '@core/data/pageFromRow'
import { contextMcpTools } from '../../../server/ai/mcp/tools/contextTool'
import { parseCollabDocId } from '@core/collab'

const API = '/admin/api/cms'
const SITE_ONLY: CoreCapability[] = ['site.read', 'site.branches.create']

/** Give the published site an entry template for posts, which is what makes a published post public. */
async function publishPostsTemplate(harness: CapabilityTestHarness): Promise<void> {
  const part = (id: string, moduleId: string, children: string[] = []) =>
    ({ id, moduleId, props: {}, breakpointOverrides: {}, children, classIds: [] })
  await createDataRow(harness.db, MAIN_SCOPE, {
    id: 'post-template', tableId: 'pages', slug: 'post-template',
    cells: pageToCells({
      id: 'post-template', title: 'Post template', slug: 'post-template', rootNodeId: 'pt_root',
      template: { enabled: true, target: { kind: 'postTypes', tableSlugs: ['posts'] }, priority: 0 },
      nodes: { pt_root: part('pt_root', 'base.body', ['pt_outlet']), pt_outlet: part('pt_outlet', 'base.outlet') },
    }),
  }, null)
  const { rows } = await harness.db<{ id: string }>`select id from users where role_id = 'owner'`
  await publishDraftSite(harness.db, rows[0]!.id)
}

const node = (id: string, moduleId: string, props: Record<string, unknown>, children: string[] = []) =>
  ({ id, moduleId, props, breakpointOverrides: {}, children, classIds: [] })
const titleText = (id: string) =>
  ({ ...node(id, 'base.text', { text: 'x', tag: 'p' }), dynamicBindings: { text: { source: 'currentEntry', field: 'title' } } })
const rowsLoop = (id: string, tableId: string, childId: string) =>
  node(id, 'base.loop', { sourceId: 'data.rows', filters: { tableId } }, [childId])

async function withHarness(run: (harness: CapabilityTestHarness, ownerCookie: string) => Promise<void>): Promise<void> {
  const harness = await createCapabilityTestHarness()
  try {
    const ownerCookie = await harness.setupOwner()
    await createDataTable(harness.db, MAIN_SCOPE, {
      id: 'payroll', name: 'Payroll', slug: 'payroll', kind: 'data', singularLabel: 'Pay', pluralLabel: 'Pays',
    })
    await createDataRow(harness.db, MAIN_SCOPE, { id: 'pay-1', tableId: 'payroll', cells: { title: 'SECRET-SALARY-ROW' }, slug: 'pay-1' }, null)
    await createDataRow(harness.db, MAIN_SCOPE, { id: 'draft-post', tableId: 'posts', cells: { title: 'EMBARGOED-MAIN-DRAFT' }, slug: 'embargoed' }, null)
    await run(harness, ownerCookie)
  } finally {
    await harness.cleanup()
  }
}

describe('a render follows what its reader may open', () => {
  it('feeds the runtime preview only rows the caller can open', async () => {
    await withHarness(async (harness, ownerCookie) => {
      await forkBranch(harness.db, { id: 'feature', name: 'Feature', fromBranchId: 'main', createdByUserId: null })
      await upsertDataRowDraft(harness.db, { branchId: 'feature' }, { id: 'branch-post', tableId: 'posts', cells: { title: 'EMBARGOED-BRANCH-DRAFT', slug: 'b' }, slug: 'b' })
      const reader = await harness.createRoleUser({ name: 'Site reader', slug: 'site-reader', capabilities: ['site.read'] })
      const { site } = await readJson<{ site: Record<string, unknown> }>(await harness.cms(`${API}/site`, { method: 'GET', cookie: reader.cookie }))
      // The page is the caller's own, so its loop can name any table.
      const preview = async (cookie: string, tableId: string, branch?: string) => {
        const page = {
          id: 'probe', title: 'Probe', slug: 'probe', rootNodeId: 'r',
          nodes: { r: node('r', 'base.body', {}, ['lp']), lp: rowsLoop('lp', tableId, 't'), t: titleText('t') },
        }
        const res = await harness.cms(`${API}/runtime/preview`, {
          method: 'POST', cookie, json: { pageId: 'probe', site: { ...site, pages: [page], visualComponents: [] } },
          headers: branch ? { 'X-Instatic-Branch': branch } : {},
        })
        expect(res.status).toBe(200)
        return res.text()
      }

      expect(await preview(reader.cookie, 'payroll')).not.toContain('SECRET-SALARY-ROW')
      expect(await preview(reader.cookie, 'posts', 'feature')).not.toContain('EMBARGOED')
      // Naming another branch's table by its stored id gets nothing, for anyone.
      expect(await preview(reader.cookie, 'feature:payroll')).not.toContain('SECRET-SALARY-ROW')
      expect(await preview(ownerCookie, 'feature:payroll')).not.toContain('SECRET-SALARY-ROW')

      // Someone who sees every row of one family reads the branch's drafts of
      // that family, and nothing of the other.
      const postsEditor = await harness.createRoleUser({
        name: 'Posts editor', slug: 'posts-editor', capabilities: ['site.read', 'content.edit.any', 'data.system.tables.read'],
      })
      expect(await preview(postsEditor.cookie, 'posts', 'feature')).toContain('EMBARGOED-BRANCH-DRAFT')
      expect(await preview(postsEditor.cookie, 'payroll', 'feature')).not.toContain('SECRET-SALARY-ROW')
      expect(await preview(postsEditor.cookie, 'payroll')).not.toContain('SECRET-SALARY-ROW')

      // A table the branch dropped still exists on main, where this reader's rows come from.
      await harness.db`update data_tables set deleted_at = ${new Date().toISOString()} where id = 'feature:payroll'`
      expect(await preview(reader.cookie, 'payroll', 'feature')).not.toContain('SECRET-SALARY-ROW')

      // A reader held to its own rows still gets what is published, on main and on a branch.
      await createDataRow(harness.db, MAIN_SCOPE, { id: 'live-post', tableId: 'posts', cells: { title: 'PUBLISHED-POST' }, slug: 'live' }, null)
      expect((await harness.cms(`${API}/data/rows/live-post/publish`, { method: 'POST', cookie: ownerCookie, json: {} })).status).toBe(200)
      const designer = await harness.createRoleUser({
        name: 'Designer', slug: 'designer', capabilities: ['site.read', 'data.system.tables.read', 'data.custom.tables.read'],
      })
      const author = await harness.createRoleUser({
        name: 'Author', slug: 'author', capabilities: ['site.read', 'content.edit.own', 'data.system.tables.read', 'data.custom.tables.read'],
      })
      // A published post nobody can reach on the site is not public yet.
      expect(await preview(reader.cookie, 'posts')).not.toContain('PUBLISHED-POST')
      // With an entry template published it has its own address, so a reader
      // with no table access gets it too, and still no draft and no data table.
      await publishPostsTemplate(harness)
      for (const cookie of [author.cookie, reader.cookie]) {
        for (const branch of [undefined, 'feature']) {
          const html = await preview(cookie, 'posts', branch)
          expect(html).toContain('PUBLISHED-POST')
          expect(html).not.toContain('EMBARGOED')
        }
      }
      expect(await preview(reader.cookie, 'payroll')).not.toContain('SECRET-SALARY-ROW')
      expect(await preview(author.cookie, 'payroll')).not.toContain('SECRET-SALARY-ROW')
      // Opening a table opens its rows: the branch's drafts on a branch, what is published on main.
      expect(await preview(designer.cookie, 'posts', 'feature')).toContain('EMBARGOED-BRANCH-DRAFT')
      expect(await preview(designer.cookie, 'posts')).toContain('PUBLISHED-POST')
      expect(await preview(designer.cookie, 'posts')).not.toContain('EMBARGOED')
      expect(await preview(designer.cookie, 'payroll')).toContain('SECRET-SALARY-ROW')

      expect(await preview(ownerCookie, 'payroll')).toContain('SECRET-SALARY-ROW')
      expect(await preview(ownerCookie, 'posts', 'feature')).toContain('EMBARGOED-BRANCH-DRAFT')

      // A table the site limits to members is not public: only table access opens it.
      const limited = await harness.cms(`${API}/data/tables/posts/access`, {
        method: 'PUT', cookie: await harness.stepUp(ownerCookie), json: { access: { level: 'members', onDeny: 'login' } },
      })
      expect(limited.status).toBe(200)
      expect(await preview(reader.cookie, 'posts')).not.toContain('PUBLISHED-POST')
      expect(await preview(designer.cookie, 'posts')).toContain('PUBLISHED-POST')
    })
  })

  it('renders a branch for its visitor frame without rows the caller cannot open', async () => {
    await withHarness(async (harness, ownerCookie) => {
      const [home] = await listDataRows(harness.db, MAIN_SCOPE, 'pages')
      if (!home) throw new Error('no home page')
      const tree = structuredClone(home.cells.body) as { rootNodeId: string; nodes: Record<string, { children: string[] } & Record<string, unknown>> }
      tree.nodes[tree.rootNodeId]!.children.push('lp', 'lq')
      tree.nodes.lp = rowsLoop('lp', 'posts', 'lpt')
      tree.nodes.lpt = titleText('lpt')
      tree.nodes.lq = rowsLoop('lq', 'payroll', 'lqt')
      tree.nodes.lqt = titleText('lqt')
      await saveDataRowDraft(harness.db, MAIN_SCOPE, home.id, { cells: { ...home.cells, body: tree }, slug: home.slug })

      const reader = await harness.createRoleUser({ name: 'Branch author', slug: 'branch-author', capabilities: SITE_ONLY })
      expect((await harness.cms(`${API}/branches`, { method: 'POST', cookie: reader.cookie, json: { name: 'Mine' } })).status).toBe(201)
      const visit = async (cookie: string) =>
        (await harness.cms(`${API}/canvas/visitor?path=${encodeURIComponent('/')}`, {
          method: 'GET', cookie, headers: { 'X-Instatic-Branch': 'mine' },
        })).text()

      const forReader = await visit(reader.cookie)
      expect(forReader).toContain('<')
      expect(forReader).not.toContain('EMBARGOED')
      expect(forReader).not.toContain('SECRET-SALARY-ROW')
      const forOwner = await visit(ownerCookie)
      expect(forOwner).toContain('EMBARGOED-MAIN-DRAFT')
      expect(forOwner).toContain('SECRET-SALARY-ROW')
    })
  })

  it('answers a branch update with a plan withheld like the one it showed', async () => {
    await withHarness(async (harness) => {
      const author = await harness.createRoleUser({ name: 'Branch author', slug: 'branch-author', capabilities: SITE_ONLY })
      expect((await harness.cms(`${API}/branches`, { method: 'POST', cookie: author.cookie, json: { name: 'Mine' } })).status).toBe(201)
      const post = await getDataRow(harness.db, MAIN_SCOPE, 'draft-post')
      if (!post) throw new Error('no post')
      await saveDataRowDraft(harness.db, MAIN_SCOPE, 'draft-post', { cells: { ...post.cells, title: 'EMBARGOED-NEW-TITLE' }, slug: post.slug })

      const planned = await harness.cms(`${API}/branches/mine/update`, { method: 'GET', cookie: author.cookie })
      expect(planned.status).toBe(200)
      expect(await planned.text()).not.toContain('EMBARGOED')
      const applied = await harness.cms(`${API}/branches/mine/update`, {
        method: 'POST', cookie: await harness.stepUp(author.cookie), json: {},
      })
      expect(applied.status).toBe(200)
      expect(await applied.text()).not.toContain('EMBARGOED')
    })
  })
  for (const mode of ['a table only the branch has', 'a table trashed on main after the fork'] as const) {
    it(`refuses the visitor frame an entry of ${mode} when the caller cannot open it`, async () => {
      const harness = await createCapabilityTestHarness()
      try {
        const ownerCookie = await harness.setupOwner()
        const reader = await harness.createRoleUser({
          name: 'Posts editor', slug: 'posts-editor',
          capabilities: ['site.read', 'site.branches.create', 'content.edit.any', 'data.system.tables.read'],
        })
        const createSecrets = (scope: { branchId: string }) => createDataTable(harness.db, scope, {
          id: 'secrets', name: 'Secrets', slug: 'secrets', kind: 'postType', singularLabel: 'Secret', pluralLabel: 'Secrets', routeBase: '/secrets',
        })
        if (mode !== 'a table only the branch has') await createSecrets(MAIN_SCOPE)
        expect((await harness.cms(`${API}/branches`, { method: 'POST', cookie: reader.cookie, json: { name: 'Mine' } })).status).toBe(201)
        const branch = { branchId: 'mine' }
        if (mode === 'a table only the branch has') await createSecrets(branch)
        else await harness.db`update data_tables set deleted_at = ${new Date().toISOString()} where id = 'secrets'`
        await createDataRow(harness.db, branch, { id: 's1', tableId: 'secrets', cells: { title: 'SECRET-CUSTOM-DRAFT' }, slug: 's1' }, null)
        const [home] = await listDataRows(harness.db, branch, 'pages')
        if (!home) throw new Error('no home page')
        await upsertDataRowDraft(harness.db, branch, {
          id: 'tpl', tableId: 'pages', slug: 'tpl',
          cells: {
            ...home.cells, title: 'Template', slug: 'tpl',
            body: { rootNodeId: 'r', nodes: { r: node('r', 'base.body', {}, ['t']), t: titleText('t') } },
            templateEnabled: true, templateTarget: { kind: 'postTypes', tableSlugs: ['secrets'] },
          },
        })
        const visit = (cookie: string) => harness.cms(`${API}/canvas/visitor?path=${encodeURIComponent('/secrets/s1')}`, {
          method: 'GET', cookie, headers: { 'X-Instatic-Branch': 'mine' },
        })

        expect(await (await visit(reader.cookie)).text()).not.toContain('SECRET-CUSTOM-DRAFT')
        const forOwner = await visit(ownerCookie)
        expect(forOwner.status).toBe(200)
        expect(await forOwner.text()).toContain('SECRET-CUSTOM-DRAFT')
      } finally {
        await harness.cleanup()
      }
    })
  }

  it('withholds row changes of a merge plan from a reader who may not read every row', async () => {
    await withHarness(async (harness, ownerCookie) => {
      await forkBranch(harness.db, { id: 'feature', name: 'Feature', fromBranchId: 'main', createdByUserId: null })
      await upsertDataRowDraft(harness.db, { branchId: 'feature' }, { id: 'pay-1', tableId: 'payroll', cells: { title: 'SECRET-SALARY-CELL' }, slug: 'pay-1' })
      await upsertDataRowDraft(harness.db, { branchId: 'feature' }, { id: 'pay-2', tableId: 'payroll', cells: { title: 'SECRET-NEW-ROW' }, slug: 'pay-2' })
      const plan = async (cookie: string) => {
        const res = await harness.cms(`${API}/branches/feature/merge`, { method: 'GET', cookie })
        expect(res.status).toBe(200)
        return res.text()
      }
      // Neither another family's reader nor one held to its own rows gets them.
      for (const capabilities of [
        ['site.read', 'site.content.edit', 'media.read', 'data.system.tables.read'],
        ['site.read', 'content.edit.own', 'data.custom.tables.read'],
      ] satisfies CoreCapability[][]) {
        const reader = await harness.createRoleUser({ name: capabilities.join(' '), slug: `r-${capabilities.length}-${capabilities[1]!.replaceAll('.', '-')}`, capabilities })
        expect(await plan(reader.cookie)).not.toContain('SECRET')
      }
      const tableReader = await harness.createRoleUser({ name: 'Table reader', slug: 'table-reader', capabilities: ['site.read', 'data.custom.tables.read'] })
      expect(await plan(tableReader.cookie)).toContain('SECRET-SALARY-CELL')
      expect(await plan(ownerCookie)).toContain('SECRET-SALARY-CELL')
    })
  })
})

describe('a co-editing doc belongs to the table its kind names', () => {
  it('never writes a page doc over a row of another table', async () => {
    const harness = await createCapabilityTestHarness()
    const relay = createCollabRelay(harness.db, { persistDebounceMs: 10 })
    try {
      await harness.setupOwner()
      await createDataRow(harness.db, MAIN_SCOPE, { id: 'victim-post', tableId: 'posts', cells: { title: 'Original post' }, slug: 'victim' }, null)
      const { doc: siteDoc } = await relay.openDoc(MAIN_SITE_DOC_ID)
      const writePage = async (rowId: string, title: string) => {
        const { doc } = await relay.openDoc(`page:main:${rowId}`)
        doc.transact(() => {
          const tree = treeMap(doc)
          const root = new Y.Map<unknown>()
          root.set('id', 'root'); root.set('moduleId', 'base.body'); root.set('props', new Y.Map())
          root.set('breakpointOverrides', new Y.Map()); root.set('children', new Y.Array())
          const nodes = new Y.Map<unknown>()
          nodes.set('root', root)
          tree.set('nodes', nodes)
          tree.set('rootNodeId', 'root')
          const meta = doc.getMap('meta')
          meta.set('title', title); meta.set('slug', rowId)
        }, LOCAL_ORIGIN)
        siteDoc.transact(() => { (rostersMap(siteDoc).get('pages') as Y.Map<unknown>).set(rowId, true) }, LOCAL_ORIGIN)
        await relay.flushAll()
      }

      await writePage('victim-post', 'DEFACED')
      const row = await getDataRow(harness.db, MAIN_SCOPE, 'victim-post')
      expect(row?.tableId).toBe('posts')
      expect(row?.cells.title).toBe('Original post')
      expect(row?.slug).toBe('victim')

      // The trash keeps the id too: the doc must not bring the row back as its own.
      await harness.db`update data_rows set deleted_at = ${new Date().toISOString()} where id = 'victim-post'`
      await writePage('victim-post', 'DEFACED AGAIN')
      const { rows: trashed } = await harness.db<{ table_id: string; deleted_at: string | null; slug: string }>`
        select table_id, deleted_at, slug from data_rows where id = 'victim-post'
      `
      expect(trashed[0]?.table_id).toBe('posts')
      expect(trashed[0]?.deleted_at).not.toBeNull()
      expect(trashed[0]?.slug).toBe('victim')

      // A page doc for a new row still persists as a page.
      await writePage('new-page', 'New page')
      expect((await getDataRow(harness.db, MAIN_SCOPE, 'new-page'))?.tableId).toBe('pages')
    } finally {
      await relay.destroy()
      await harness.cleanup()
    }
  })
})

describe('a co-editing doc id', () => {
  it('names one row of its own branch, never a stored id of another', () => {
    expect(parseCollabDocId('page:main:home')).toEqual({ kind: 'page', branchId: 'main', rowId: 'home' })
    expect(parseCollabDocId('page:main:feature:home')).toBeNull()
  })
})

describe('the MCP context tool', () => {
  it('names pages and templates only to a caller who may see pages', async () => {
    const harness = await createCapabilityTestHarness()
    try {
      await harness.setupOwner()
      await createDataRow(harness.db, MAIN_SCOPE, { id: 'secret-page', tableId: 'pages', cells: { title: 'SECRET-LAUNCH-PAGE', slug: 'x' }, slug: 'x' }, null)
      await createDataRow(harness.db, MAIN_SCOPE, {
        id: 'secret-tpl', tableId: 'pages', slug: 't',
        cells: { title: 'SECRET-TEMPLATE', slug: 't', templateEnabled: true, templateTarget: { kind: 'postTypes', tableSlugs: ['posts'] } },
      }, null)
      const context = async (capabilities: CoreCapability[]) => JSON.stringify(await contextMcpTools[0]!.handler!({ entryId: 'secret-page' }, {
        db: harness.db, userId: 'u', capabilities, scope: 'site', branch: MAIN_SCOPE, conversationId: 't', snapshot: null,
        signal: new AbortController().signal,
      } as never))

      expect(await context(['ai.chat', 'data.custom.tables.read'])).not.toContain('SECRET')
      expect(await context(['ai.chat', 'site.read'])).toContain('SECRET-TEMPLATE')
      expect(await context(['ai.chat', 'data.system.tables.read'])).toContain('SECRET-LAUNCH-PAGE')
    } finally {
      await harness.cleanup()
    }
  })
})
