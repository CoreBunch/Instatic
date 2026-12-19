/**
 * Reading a table's rows comes with the right to open the table. An "own"
 * content right without an any-row one narrows that to the caller's own rows.
 */
import { expect, test } from 'bun:test'
import type { CoreCapability } from '@core/capabilities'
import { createCapabilityTestHarness, readJson, type CapabilityTestHarness } from '../helpers/capabilityHarness'
import { createDataRow, createDataTable, getDataRow, listDataRows, listDataTables } from '../../../server/repositories/data'
import { MAIN_SCOPE } from '../../../server/branches/scope'
import { createAccount, resolveServiceActor } from '../../../server/serviceAccounts/store'
import { hashOpaqueToken } from '../../../server/oauth/secrets'
import { delegatedCapabilities } from '../../../server/auth/dataAccess'

const API = '/admin/api/cms'
// The seeded Client role.
const CLIENT: CoreCapability[] = ['dashboard.read', 'site.read', 'site.content.edit', 'media.read', 'data.custom.tables.read']

async function withHarness(run: (harness: CapabilityTestHarness, ownerId: string) => Promise<void>): Promise<void> {
  const harness = await createCapabilityTestHarness()
  try {
    const ownerCookie = await harness.setupOwner()
    const { user } = await readJson<{ user: { id: string } }>(await harness.cms(`${API}/me`, { cookie: ownerCookie }))
    await createDataTable(harness.db, MAIN_SCOPE, { id: 'team', name: 'Team', slug: 'team', kind: 'data', singularLabel: 'Person', pluralLabel: 'People' })
    await createDataRow(harness.db, MAIN_SCOPE, { id: 'person-1', tableId: 'team', cells: { title: 'TEAM-MEMBER' }, slug: 'person-1' }, user.id)
    await createDataRow(harness.db, MAIN_SCOPE, { id: 'post-1', tableId: 'posts', cells: { title: 'A-POST' }, slug: 'post-1' }, user.id)
    await run(harness, user.id)
  } finally {
    await harness.cleanup()
  }
}

test('a table reader reads the rows of the tables it can open, and edits none', async () => {
  await withHarness(async (harness) => {
    const client = await harness.createRoleUser({ name: 'Client', slug: 'client-like', capabilities: CLIENT })
    const get = (path: string) => harness.cms(`${API}${path}`, { cookie: client.cookie })

    const list = await get('/data/tables/team/rows')
    expect(list.status).toBe(200)
    expect((await readJson<{ rows: { id: string }[] }>(list)).rows.map((row) => row.id)).toEqual(['person-1'])
    expect((await get('/data/rows/person-1')).status).toBe(200)
    expect(await (await get('/data/search?query=person')).text()).toContain('person-1')
    expect(await (await get('/data/tables/team/loop-preview')).text()).toContain('TEAM-MEMBER')

    // The other table family stays shut: rows, search and field metadata.
    expect((await get('/data/tables/posts/rows')).status).toBe(404)
    expect((await get('/data/rows/post-1')).status).toBe(404)
    expect(await (await get('/data/search?query=post')).text()).not.toContain('post-1')
    const meta = await readJson<{ meta: { tables: { id: string }[] } }>(await get('/data/_meta'))
    expect(meta.meta.tables.map((table) => table.id)).toEqual(['team'])

    // Reading is all it gives.
    const write = (method: string, path: string, json: unknown) => harness.cms(`${API}${path}`, { method, cookie: client.cookie, json })
    expect((await write('PATCH', '/data/rows/person-1', { cells: { title: 'changed' } })).status).toBe(403)
    expect((await write('POST', '/data/tables/team/rows', { cells: { title: 'new' } })).status).toBe(403)
    expect((await write('DELETE', '/data/rows/person-1', {})).status).toBe(403)
    expect((await write('POST', '/data/rows/person-1/publish', {})).status).toBe(403)
  })
})

test('a role held to its own rows keeps reading only those', async () => {
  await withHarness(async (harness) => {
    const author = await harness.createRoleUser({ name: 'Author', slug: 'author', capabilities: ['content.create', 'content.edit.own', 'data.custom.tables.read'] })
    const { user } = await readJson<{ user: { id: string } }>(await harness.cms(`${API}/me`, { cookie: author.cookie }))
    await createDataRow(harness.db, MAIN_SCOPE, { id: 'mine', tableId: 'team', cells: { title: 'MINE' }, slug: 'mine' }, user.id)

    const list = await harness.cms(`${API}/data/tables/team/rows`, { cookie: author.cookie })
    expect((await readJson<{ rows: { id: string }[] }>(list)).rows.map((row) => row.id)).toEqual(['mine'])
    expect((await harness.cms(`${API}/data/rows/person-1`, { cookie: author.cookie })).status).toBe(403)
    expect((await harness.cms(`${API}/data/tables/team/loop-preview`, { cookie: author.cookie })).status).toBe(404)
  })
})

test('an importer held to its own rows cannot replace, or learn of, another author\'s row', async () => {
  await withHarness(async (harness) => {
    const capabilities: CoreCapability[] = ['content.create', 'content.edit.own', 'data.custom.tables.read', 'data.export', 'data.import']
    const author = await harness.createRoleUser({ name: 'Importing author', slug: 'importing-author', capabilities })
    const { user } = await readJson<{ user: { id: string } }>(await harness.cms(`${API}/me`, { cookie: author.cookie }))
    await createDataRow(harness.db, MAIN_SCOPE, { id: 'mine', tableId: 'team', cells: { title: 'MINE' }, slug: 'mine' }, user.id)

    const tables = (await listDataTables(harness.db, MAIN_SCOPE)).filter((table) => table.id === 'team')
    const rows = await listDataRows(harness.db, MAIN_SCOPE, 'team')
    const bundleOf = (ids: string[]) => ({
      schemaVersion: 1,
      exportedAt: new Date(0).toISOString(),
      tables,
      rows: rows.filter((row) => ids.includes(row.id)).map((row) => ({ ...row, cells: { ...row.cells, title: 'OVERWRITTEN' } })),
    })
    const post = (path: string, json: unknown) => harness.cms(`${API}${path}`, { method: 'POST', cookie: author.cookie, json })

    // The owner's row: refused by the preview and by the import, and untouched.
    expect((await post('/import/preview', bundleOf(['person-1']))).status).toBe(403)
    expect((await post('/import?strategy=merge-overwrite', bundleOf(['person-1']))).status).toBe(403)
    expect((await getDataRow(harness.db, MAIN_SCOPE, 'person-1'))?.cells.title).toBe('TEAM-MEMBER')

    // Its own row: the preview answers and does not name the owner's row.
    const preview = await post('/import/preview', bundleOf(['mine']))
    expect(preview.status).toBe(200)
    expect(await preview.text()).not.toContain('person-1')
    expect((await post('/import?strategy=merge-overwrite', bundleOf(['mine']))).status).toBe(200)
    expect((await getDataRow(harness.db, MAIN_SCOPE, 'mine'))?.cells.title).toBe('OVERWRITTEN')
  })
})

test('no table capability, no rows', async () => {
  await withHarness(async (harness) => {
    const designer = await harness.createRoleUser({ name: 'Site only', slug: 'site-only', capabilities: ['site.read', 'site.content.edit'] })
    expect((await harness.cms(`${API}/data/tables/team/rows`, { cookie: designer.cookie })).status).toBe(403)
    expect((await harness.cms(`${API}/data/rows/person-1`, { cookie: designer.cookie })).status).toBe(403)
  })
})

test('a token of an own-only user never reads more than its owner', async () => {
  await withHarness(async (harness) => {
    const owned: CoreCapability[] = ['ai.providers.manage', 'content.create', 'content.edit.own', 'data.custom.tables.read']
    const author = await harness.createRoleUser({ name: 'Token author', slug: 'token-author', capabilities: owned })
    const { user } = await readJson<{ user: { id: string } }>(await harness.cms(`${API}/me`, { cookie: author.cookie }))
    expect((await harness.cms(`${API}/data/rows/person-1`, { cookie: author.cookie })).status).toBe(403)

    // A grant that leaves the own right out would lift the limit: it gets no table access instead.
    const actor = async (capabilities: CoreCapability[]) => {
      const id = await createAccount(harness.db, user.id, { label: capabilities.join(' '), ttlHours: 1, capabilities })
      await harness.db`update service_accounts set token_hash = ${await hashOpaqueToken(id)} where id = ${id}`
      return (await resolveServiceActor(harness.db, id))!.user
    }
    expect((await actor(['data.custom.tables.read'])).capabilities).toEqual([])
    expect((await actor(['data.custom.tables.read', 'content.edit.own'])).capabilities.toSorted())
      .toEqual(['content.edit.own', 'data.custom.tables.read'])

    // An owner who reads every row hands table read on as granted.
    expect(delegatedCapabilities(['data.custom.tables.read'], { capabilities: ['data.custom.tables.read', 'content.edit.any', 'content.edit.own'] }))
      .toEqual(['data.custom.tables.read'])
    expect(delegatedCapabilities(['data.custom.tables.read', 'site.read'], { capabilities: ['data.custom.tables.read', 'site.read', 'content.publish.own'] }))
      .toEqual(['site.read'])
  })
})
