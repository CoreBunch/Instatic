import { describe, expect, it } from 'bun:test'
import { unzipSync, strFromU8 } from 'fflate'
import type { CoreCapability } from '@core/capabilities'
import type { DataRow, DataTable } from '@core/data/schemas'
import { createCapabilityTestHarness, readJson, type CapabilityTestHarness } from '../helpers/capabilityHarness'
import { createDataRow, createDataTable, getDataRow, getPublishedDataRowByRoute, listDataRows, saveDataRowDraft, upsertDataRowDraft } from '../../../server/repositories/data'
import { MAIN_SCOPE } from '../../../server/branches/scope'
import { forkBranch } from '../../../server/branches/fork'
import { publishDraftSite } from '../../../server/publish/publishSite'
import { pageToCells } from '@core/data/pageFromRow'
import { siteReadTools } from '../../../server/ai/tools/site/readTools'

const API = '/admin/api/cms'

async function withHarness(run: (harness: CapabilityTestHarness, ownerCookie: string) => Promise<void>): Promise<void> {
  const harness = await createCapabilityTestHarness()
  try {
    const ownerCookie = await harness.setupOwner()
    await createDataTable(harness.db, MAIN_SCOPE, {
      id: 'projects',
      name: 'Projects',
      slug: 'projects',
      kind: 'postType',
      routeBase: '/work',
      singularLabel: 'Project',
      pluralLabel: 'Projects',
    })
    await run(harness, ownerCookie)
  } finally {
    await harness.cleanup()
  }
}

async function userId(harness: CapabilityTestHarness, email: string): Promise<string> {
  const { rows } = await harness.db<{ id: string }>`select id from users where email = ${email}`
  if (!rows[0]) throw new Error(`no user ${email}`)
  return rows[0].id
}

async function exportedBundle(response: Response): Promise<{ tables: DataTable[]; rows: DataRow[] }> {
  const entries = unzipSync(new Uint8Array(await response.arrayBuffer()))
  const manifest = Object.entries(entries).find(([path]) => path.endsWith('site-bundle.json'))
  if (!manifest) throw new Error('export held no bundle manifest')
  return JSON.parse(strFromU8(manifest[1])) as { tables: DataTable[]; rows: DataRow[] }
}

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

const CUSTOM_ONLY: CoreCapability[] = ['content.create', 'content.edit.any', 'content.publish.any', 'data.custom.tables.read']

describe('a table family the caller cannot open stays closed on every path', () => {
  it('leaves system tables out of an export', async () => {
    await withHarness(async (harness, ownerCookie) => {
      await createDataRow(harness.db, MAIN_SCOPE, { id: 'secret-post', tableId: 'posts', cells: { title: 'Embargoed' }, slug: 'embargoed' }, null)
      await createDataRow(harness.db, MAIN_SCOPE, { id: 'project-1', tableId: 'projects', cells: { title: 'Project' }, slug: 'project' }, null)
      const exporter = await harness.createRoleUser({ name: 'Exporter', slug: 'exporter', capabilities: [...CUSTOM_ONLY, 'data.export'] })

      const limited = await harness.cms(`${API}/export`, { method: 'POST', cookie: exporter.cookie, json: { includeMedia: false, includeSite: false } })
      expect(limited.status).toBe(200)
      const bundle = await exportedBundle(limited)
      expect(bundle.tables.map((table) => table.id)).toEqual(['projects'])
      expect(bundle.rows.map((row) => row.id)).toEqual(['project-1'])

      const full = await harness.cms(`${API}/export`, { method: 'POST', cookie: ownerCookie, json: { includeMedia: false, includeSite: false } })
      expect((await exportedBundle(full)).rows.map((row) => row.id)).toContain('secret-post')
    })
  })

  it('refuses to create a row in a table the caller cannot open', async () => {
    await withHarness(async (harness) => {
      const author = await harness.createRoleUser({ name: 'Author', slug: 'author', capabilities: CUSTOM_ONLY })

      const refused = await harness.cms(`${API}/data/tables/posts/rows`, { method: 'POST', cookie: author.cookie, json: { cells: { title: 'Squat', slug: 'squat' } } })
      expect(refused.status).toBe(404)
      const { rows } = await harness.db<{ count: number }>`select count(*) as count from data_rows where table_id = 'posts'`
      expect(Number(rows[0]?.count)).toBe(0)

      const allowed = await harness.cms(`${API}/data/tables/projects/rows`, { method: 'POST', cookie: author.cookie, json: { cells: { title: 'Mine', slug: 'mine' } } })
      expect(allowed.status).toBe(201)
    })
  })

  it('refuses to move a row into a table the caller cannot open, and leaves it where it was', async () => {
    await withHarness(async (harness) => {
      const mover = await harness.createRoleUser({ name: 'Mover', slug: 'mover', capabilities: [...CUSTOM_ONLY, 'data.rows.move'] })
      const moverId = await userId(harness, mover.email)
      await createDataRow(harness.db, MAIN_SCOPE, { id: 'own-row', tableId: 'projects', cells: { title: 'Own' }, slug: 'own' }, moverId)
      const published = await harness.cms(`${API}/data/rows/own-row/publish`, { method: 'POST', cookie: mover.cookie, json: {} })
      expect(published.status).toBe(200)

      for (const tableId of ['posts', 'pages', 'no-such-table']) {
        const moved = await harness.cms(`${API}/data/rows/own-row/table`, { method: 'PATCH', cookie: mover.cookie, json: { tableId } })
        expect(moved.status).toBe(404)
        expect(await readJson<{ error: string }>(moved)).toEqual({ error: 'Table not found' })
      }
      const row = await getDataRow(harness.db, MAIN_SCOPE, 'own-row')
      expect(row?.tableId).toBe('projects')
      expect(row?.status).toBe('published')
      expect(await getPublishedDataRowByRoute(harness.db, '/blog', 'own')).toBeNull()

      await createDataTable(harness.db, MAIN_SCOPE, { id: 'notes', name: 'Notes', slug: 'notes', kind: 'postType', routeBase: '/notes', singularLabel: 'Note', pluralLabel: 'Notes' })
      const allowed = await harness.cms(`${API}/data/rows/own-row/table`, { method: 'PATCH', cookie: mover.cookie, json: { tableId: 'notes' } })
      expect(allowed.status).toBe(200)
    })
  })

  it('refuses to import or preview a bundle that holds a table the caller cannot open', async () => {
    await withHarness(async (harness, ownerCookie) => {
      await createDataRow(harness.db, MAIN_SCOPE, { id: 'post-1', tableId: 'posts', cells: { title: 'Original' }, slug: 'original' }, null)
      const full = await harness.cms(`${API}/export?format=json`, { method: 'POST', cookie: ownerCookie, json: { includeMedia: false, includeSite: false } })
      const bundle = await exportedBundle(full)
      const tampered = {
        ...bundle,
        rows: bundle.rows.map((row) => (row.id === 'post-1' ? { ...row, cells: { ...row.cells, title: 'Overwritten' } } : row)),
      }
      const importer = await harness.createRoleUser({ name: 'Importer', slug: 'importer', capabilities: [...CUSTOM_ONLY, 'data.import', 'data.export'] })

      const imported = await harness.cms(`${API}/import?strategy=merge-overwrite`, { method: 'POST', cookie: importer.cookie, json: tampered })
      expect(imported.status).toBe(403)
      expect((await getDataRow(harness.db, MAIN_SCOPE, 'post-1'))?.cells.title).toBe('Original')

      const preview = await harness.cms(`${API}/import/preview`, { method: 'POST', cookie: importer.cookie, json: tampered })
      expect(preview.status).toBe(403)

      // The check follows where rows land, not the bundle's own table list.
      const projects = bundle.tables.filter((table) => !table.system)
      const post = bundle.rows.find((row) => row.id === 'post-1')!
      const disguised = [
        // A row that names a system table the bundle does not carry.
        { ...tampered, publication: undefined, tables: projects, rows: [{ ...post, cells: { ...post.cells, title: 'Overwritten' } }] },
        // A row that takes a system row's id and moves it into a custom table.
        { ...tampered, publication: undefined, tables: projects, rows: [{ ...post, tableId: 'projects' }] },
        // A table that calls itself custom under a system table's id.
        { ...tampered, publication: undefined, tables: bundle.tables.map((table) => ({ ...table, system: false })), rows: [] },
      ]
      for (const body of disguised) {
        const refused = await harness.cms(`${API}/import?strategy=merge-overwrite`, { method: 'POST', cookie: importer.cookie, json: body })
        expect(refused.status).toBe(403)
        expect((await harness.cms(`${API}/import/preview`, { method: 'POST', cookie: importer.cookie, json: body })).status).toBe(403)
      }
      const postAfter = await getDataRow(harness.db, MAIN_SCOPE, 'post-1')
      expect(postAfter?.tableId).toBe('posts')
      expect(postAfter?.cells.title).toBe('Original')

      // An id holding the branch separator would address another branch's rows.
      for (const row of [{ ...post, id: 'feature:post-1', tableId: 'projects' }, { ...post, id: 'fresh', tableId: 'feature:posts' }]) {
        const crossed = await harness.cms(`${API}/import?strategy=merge-overwrite`, { method: 'POST', cookie: importer.cookie, json: { ...tampered, publication: undefined, tables: projects, rows: [row] } })
        expect(crossed.status).toBe(400)
      }

      // A trashed system row keeps its id, and the import would write over it.
      await harness.db`update data_rows set deleted_at = ${new Date().toISOString()} where id = 'post-1'`
      const overTrashed = await harness.cms(`${API}/import?strategy=merge-overwrite`, { method: 'POST', cookie: importer.cookie, json: disguised[1] })
      expect(overTrashed.status).toBe(403)
      const { rows: trashed } = await harness.db<{ table_id: string }>`select table_id from data_rows where id = 'post-1'`
      expect(trashed[0]?.table_id).toBe('posts')

      const customOnly = { ...tampered, publication: undefined, tables: bundle.tables.filter((table) => !table.system), rows: bundle.rows.filter((row) => row.tableId === 'projects') }
      const allowed = await harness.cms(`${API}/import?strategy=merge-overwrite`, { method: 'POST', cookie: importer.cookie, json: customOnly })
      expect(allowed.status).toBe(200)
    })
  })
  it('holds the archive endpoint and the replace strategy to the same table rule', async () => {
    await withHarness(async (harness, ownerCookie) => {
      await createDataRow(harness.db, MAIN_SCOPE, { id: 'post-1', tableId: 'posts', cells: { title: 'Original' }, slug: 'original' }, null)
      await createDataRow(harness.db, MAIN_SCOPE, { id: 'project-1', tableId: 'projects', cells: { title: 'Project' }, slug: 'project' }, null)
      const exported = await harness.cms(`${API}/export`, { method: 'POST', cookie: ownerCookie, json: { includeMedia: false, includeSite: false } })
      const archive = new Uint8Array(await exported.arrayBuffer())
      const importer = await harness.createRoleUser({
        name: 'Replacer', slug: 'replacer',
        capabilities: [...CUSTOM_ONLY, 'data.import', 'data.export', 'content.manage', 'data.custom.tables.manage'],
      })
      const cookie = await harness.stepUp(importer.cookie)

      // A zip that carries system tables is refused like the JSON bundle.
      const zipped = await harness.cms(`${API}/import/archive?strategy=merge-overwrite`, { method: 'POST', cookie, body: archive })
      expect(zipped.status).toBe(403)
      expect(await zipped.text()).toContain('tables you do not have permission to open')

      // `replace` deletes every row first, so it needs both table families
      // even for a bundle that holds custom tables alone.
      const own = await exportedBundle(await harness.cms(`${API}/export?format=json`, { method: 'POST', cookie, json: { includeMedia: false, includeSite: false } }))
      expect(own.tables.map((table) => table.id)).toEqual(['projects'])
      const replaced = await harness.cms(`${API}/import?strategy=replace`, { method: 'POST', cookie, json: own })
      expect(replaced.status).toBe(403)
      expect(await replaced.text()).toContain('tables you do not have permission to open')
      expect((await getDataRow(harness.db, MAIN_SCOPE, 'post-1'))?.cells.title).toBe('Original')
      expect(await getDataRow(harness.db, MAIN_SCOPE, 'project-1')).not.toBeNull()
    })
  })

  it('keeps the canvas loop preview to tables and rows the caller can open', async () => {
    await withHarness(async (harness, ownerCookie) => {
      await createDataRow(harness.db, MAIN_SCOPE, { id: 'live-post', tableId: 'posts', cells: { title: 'Live' }, slug: 'live' }, null)
      expect((await harness.cms(`${API}/data/rows/live-post/publish`, { method: 'POST', cookie: ownerCookie, json: {} })).status).toBe(200)
      await createDataTable(harness.db, MAIN_SCOPE, { id: 'people', name: 'People', slug: 'people', kind: 'data', singularLabel: 'Person', pluralLabel: 'People' })
      const preview = (tableId: string, cookie: string) => harness.cms(`${API}/data/tables/${tableId}/loop-preview`, { method: 'GET', cookie })

      const customOnly = await harness.createRoleUser({ name: 'Custom', slug: 'custom', capabilities: CUSTOM_ONLY })
      expect((await preview('posts', customOnly.cookie)).status).toBe(404)
      expect((await preview('people', customOnly.cookie)).status).toBe(200)

      // Raw rows of a data table go only to a caller who may see every row.
      const ownOnly = await harness.createRoleUser({ name: 'Own', slug: 'own', capabilities: ['content.edit.own', 'data.custom.tables.read', 'data.system.tables.read'] })
      expect((await preview('people', ownOnly.cookie)).status).toBe(404)
      expect((await preview('posts', ownOnly.cookie)).status).toBe(200)

      // On a branch the preview shows drafts, so it needs the same reach.
      await createDataRow(harness.db, MAIN_SCOPE, { id: 'draft-post', tableId: 'posts', cells: { title: 'Embargoed' }, slug: 'embargoed' }, null)
      await forkBranch(harness.db, { id: 'feature', name: 'Feature', fromBranchId: 'main', createdByUserId: null })
      const onBranch = (cookie: string) =>
        harness.cms(`${API}/data/tables/posts/loop-preview`, { method: 'GET', cookie, headers: { 'X-Instatic-Branch': 'feature' } })
      expect((await onBranch(ownOnly.cookie)).status).toBe(404)
      expect((await onBranch(ownerCookie)).status).toBe(200)

      const owner = await preview('posts', ownerCookie)
      expect((await readJson<{ items: Array<{ id: string }> }>(owner)).items.map((item) => item.id)).toEqual(['live-post'])
    })
  })

  it('asks for table management when an import creates or changes a table', async () => {
    await withHarness(async (harness, ownerCookie) => {
      const full = await harness.cms(`${API}/export?format=json`, { method: 'POST', cookie: ownerCookie, json: { includeMedia: false, includeSite: false } })
      const bundle = { ...(await exportedBundle(full)), publication: undefined, rows: [] }
      const reader = await harness.createRoleUser({
        name: 'Reader',
        slug: 'reader',
        capabilities: [...CUSTOM_ONLY, 'data.system.tables.read', 'data.import'],
      })
      const send = (body: unknown, strategy = 'merge-overwrite') =>
        harness.cms(`${API}/import?strategy=${strategy}`, { method: 'POST', cookie: reader.cookie, json: body })

      // The same tables as the local ones: nothing to manage.
      expect((await send(bundle)).status).toBe(200)

      const renamed = { ...bundle, tables: bundle.tables.map((table) => (table.id === 'posts' ? { ...table, routeBase: '/hijacked' } : table)) }
      expect((await send(renamed)).status).toBe(403)
      const added = { ...bundle, tables: [...bundle.tables, { ...bundle.tables.find((table) => table.id === 'projects')!, id: 'brand-new', slug: 'brand-new', routeBase: '/brand-new' }] }
      expect((await send(added)).status).toBe(403)
      expect((await send(added, 'merge-add')).status).toBe(403)

      // The same schema with its field keys in another order is still the same schema.
      const reordered = { ...bundle, tables: bundle.tables.map((table) => ({ ...table, fields: table.fields.map((field) => Object.fromEntries(Object.entries(field).reverse())) })) }
      expect((await send(reordered)).status).toBe(200)

      // A bundle calling a custom table "system" does not borrow the system family's rights.
      const systemManager = await harness.createRoleUser({
        name: 'System manager',
        slug: 'system-manager',
        capabilities: ['content.create', 'content.edit.any', 'data.custom.tables.read', 'data.system.tables.read', 'data.system.tables.manage', 'data.import'],
      })
      const steppedUp = await harness.stepUp(systemManager.cookie)
      const projectsTable = bundle.tables.find((table) => table.id === 'projects')!
      const smuggled = { ...bundle, tables: [{ ...projectsTable, id: 'smuggled', slug: 'smuggled', routeBase: '/smuggled', system: true }] }
      const closed = { ...bundle, tables: [{ ...projectsTable, system: true }], tableAccess: { projects: { level: 'members', onDeny: 'hide' } } }
      for (const body of [smuggled, closed]) {
        for (const strategy of ['merge-add', 'merge-overwrite']) {
          const refused = await harness.cms(`${API}/import?strategy=${strategy}`, { method: 'POST', cookie: steppedUp, json: body })
          expect(refused.status).toBe(403)
        }
      }
      const { rows: access } = await harness.db<{ count: number }>`select count(*) as count from data_tables where id = 'smuggled'`
      expect(Number(access[0]?.count)).toBe(0)

      const rekinded = { ...bundle, tables: bundle.tables.map((table) => (table.id === 'projects' ? { ...table, kind: 'data' as const } : table)) }
      expect((await send(rekinded)).status).toBe(403)

      const { rows } = await harness.db<{ id: string; route_base: string }>`select id, route_base from data_tables`
      expect(rows.find((table) => table.id === 'posts')?.route_base).not.toBe('/hijacked')
      expect(rows.some((table) => table.id === 'brand-new')).toBe(false)
    })
  })
  it('shows the site AI tools only the tables the caller may see the schema of', async () => {
    await withHarness(async (harness) => {
      const run = async (name: string, capabilities: CoreCapability[]) => {
        const tool = siteReadTools.find((candidate) => candidate.name === name)
        if (!tool?.handler) throw new Error(`${name} handler is missing`)
        return JSON.stringify(await tool.handler({}, {
          db: harness.db, userId: 'someone', capabilities, scope: 'site', branch: MAIN_SCOPE, conversationId: 'test', snapshot: null,
        }))
      }
      for (const name of ['site_list_post_types', 'site_list_loop_sources']) {
        expect(await run(name, ['site.read'])).not.toContain('projects')
        expect(await run(name, ['site.read', 'data.custom.tables.read'])).toContain('projects')
      }
    })
  })
  it('keeps a row preview on a branch to the drafts the caller may open', async () => {
    await withHarness(async (harness, ownerCookie) => {
      const node = (id: string, moduleId: string, props: Record<string, unknown>, children: string[] = []) =>
        ({ id, moduleId, props, breakpointOverrides: {}, children, classIds: [] })
      const template = {
        id: 'project-template', title: 'Project template', slug: 'project-template', rootNodeId: 'tpl_root',
        template: { enabled: true, target: { kind: 'postTypes' as const, tableSlugs: ['projects'] }, priority: 0 },
        nodes: {
          tpl_root: node('tpl_root', 'base.body', {}, ['tpl_outlet', 'lp']),
          tpl_outlet: node('tpl_outlet', 'base.outlet', {}),
          lp: node('lp', 'base.loop', { sourceId: 'data.rows', filters: { tableId: 'posts' } }, ['lpt']),
          lpt: { ...node('lpt', 'base.text', { text: 'post', tag: 'p' }), dynamicBindings: { text: { source: 'currentEntry', field: 'title' } } },
        },
      }
      await createDataRow(harness.db, MAIN_SCOPE, { id: 'project-template', tableId: 'pages', slug: 'project-template', cells: pageToCells(template) }, null)
      await createDataRow(harness.db, MAIN_SCOPE, { id: 'project-1', tableId: 'projects', slug: 'one', cells: { title: 'Project one' } }, null)
      await publishPostsTemplate(harness)
      await forkBranch(harness.db, { id: 'feature', name: 'Feature', fromBranchId: 'main', createdByUserId: null })
      await upsertDataRowDraft(harness.db, { branchId: 'feature' }, { id: 'branch-post', tableId: 'posts', cells: { title: 'EMBARGOED-BRANCH-DRAFT', slug: 'b' }, slug: 'b' })

      const preview = async (cookie: string) => {
        const res = await harness.cms(`${API}/data/rows/project-1/preview`, {
          method: 'POST', cookie, json: {}, headers: { 'X-Instatic-Branch': 'feature' },
        })
        expect(res.status).toBe(200)
        return res.text()
      }
      const editor = await harness.createRoleUser({ name: 'Custom only', slug: 'custom-only', capabilities: CUSTOM_ONLY })
      expect(await preview(editor.cookie)).not.toContain('EMBARGOED')
      expect(await preview(ownerCookie)).toContain('EMBARGOED-BRANCH-DRAFT')

      // A published post is public by its own address, so the loop shows it to anyone.
      await createDataRow(harness.db, MAIN_SCOPE, { id: 'live-post', tableId: 'posts', cells: { title: 'PUBLISHED-POST' }, slug: 'live' }, null)
      expect((await harness.cms(`${API}/data/rows/live-post/publish`, { method: 'POST', cookie: ownerCookie, json: {} })).status).toBe(200)
      const onMain = async (cookie: string) => {
        const res = await harness.cms(`${API}/data/rows/project-1/preview`, { method: 'POST', cookie, json: {} })
        expect(res.status).toBe(200)
        return res.text()
      }
      expect(await onMain(editor.cookie)).toContain('PUBLISHED-POST')
      expect(await preview(editor.cookie)).toContain('PUBLISHED-POST')
      expect(await preview(editor.cookie)).not.toContain('EMBARGOED')
      expect(await onMain(ownerCookie)).toContain('PUBLISHED-POST')
    })
  })

  it('keeps a branch review to what the reader may open', async () => {
    await withHarness(async (harness, ownerCookie) => {
      await createDataRow(harness.db, MAIN_SCOPE, { id: 'draft-post', tableId: 'posts', cells: { title: 'EMBARGOED-MAIN-DRAFT' }, slug: 'embargoed' }, null)
      const [home] = await listDataRows(harness.db, MAIN_SCOPE, 'pages')
      if (!home) throw new Error('no home page')
      const tree = structuredClone(home.cells.body) as { rootNodeId: string; nodes: Record<string, { children: string[] } & Record<string, unknown>> }
      const node = (id: string, moduleId: string, props: Record<string, unknown>, children: string[] = []) =>
        ({ id, moduleId, props, breakpointOverrides: {}, children, classIds: [] })
      tree.nodes[tree.rootNodeId]!.children.push('lp')
      tree.nodes.lp = node('lp', 'base.loop', { sourceId: 'data.rows', filters: { tableId: 'posts' } }, ['lpt'])
      tree.nodes.lpt = { ...node('lpt', 'base.text', { text: 'post', tag: 'p' }), dynamicBindings: { text: { source: 'currentEntry', field: 'title' } } }
      await saveDataRowDraft(harness.db, MAIN_SCOPE, home.id, { cells: { ...home.cells, body: tree }, slug: home.slug })
      await forkBranch(harness.db, { id: 'feature', name: 'Feature', fromBranchId: 'main', createdByUserId: null })
      await upsertDataRowDraft(harness.db, { branchId: 'feature' }, { id: 'branch-post', tableId: 'posts', cells: { title: 'EMBARGOED-BRANCH-DRAFT', slug: 'b' }, slug: 'b' })
      await createDataTable(harness.db, { branchId: 'feature' }, {
        id: 'payroll', name: 'SECRET-PAYROLL-TABLE', slug: 'payroll', kind: 'data', singularLabel: 'Pay', pluralLabel: 'Pays',
        fields: [{ id: 'salary', label: 'SECRET-SALARY-FIELD', type: 'number' }],
      })
      const reader = await harness.createRoleUser({ name: 'Site reader', slug: 'site-reader', capabilities: ['site.read'] })
      const render = async (cookie: string, side: string) =>
        (await harness.cms(`${API}/branches/feature/review/render?row=${encodeURIComponent(home.id)}&side=${side}`, { method: 'GET', cookie })).text()

      // The page renders for a site reader, without the draft rows its loop binds.
      for (const side of ['main', 'branch']) {
        const html = await render(reader.cookie, side)
        expect(html).toContain('<')
        expect(html).not.toContain('EMBARGOED')
      }
      // A published post is public by its own address: every reader gets it, and never a draft.
      await publishPostsTemplate(harness)
      await createDataRow(harness.db, MAIN_SCOPE, { id: 'live-post', tableId: 'posts', cells: { title: 'PUBLISHED-POST' }, slug: 'live' }, null)
      expect((await harness.cms(`${API}/data/rows/live-post/publish`, { method: 'POST', cookie: ownerCookie, json: {} })).status).toBe(200)
      for (const side of ['main', 'branch']) {
        const html = await render(reader.cookie, side)
        expect(html).toContain('PUBLISHED-POST')
        expect(html).not.toContain('EMBARGOED')
      }
      const postsReader = await harness.createRoleUser({ name: 'Posts reader', slug: 'posts-reader', capabilities: ['site.read', 'data.system.tables.read'] })
      // Opening a table opens its rows, drafts included, unless the reader is held to its own rows.
      expect(await render(postsReader.cookie, 'main')).toContain('EMBARGOED-MAIN-DRAFT')
      const author = await harness.createRoleUser({ name: 'Author', slug: 'author', capabilities: ['site.read', 'content.edit.own', 'data.system.tables.read'] })
      const forAuthor = await render(author.cookie, 'main')
      expect(forAuthor).toContain('PUBLISHED-POST')
      expect(forAuthor).not.toContain('EMBARGOED')

      expect(await render(ownerCookie, 'main')).toContain('EMBARGOED-MAIN-DRAFT')
      expect(await render(ownerCookie, 'branch')).toContain('EMBARGOED-BRANCH-DRAFT')

      // The merge plan withholds a table the reader may not see the schema of.
      const plan = await (await harness.cms(`${API}/branches/feature/merge`, { method: 'GET', cookie: reader.cookie })).text()
      expect(plan).not.toContain('SECRET-PAYROLL-TABLE')
      expect(plan).not.toContain('SECRET-SALARY-FIELD')
      expect(plan).not.toContain('EMBARGOED')
      expect(plan).not.toContain('"tableName":"Posts"')
      expect(await (await harness.cms(`${API}/branches/feature/merge`, { method: 'GET', cookie: ownerCookie })).text()).toContain('SECRET-SALARY-FIELD')
    })
  })
})
