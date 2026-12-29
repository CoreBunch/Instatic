/**
 * A row's slug is stored twice: the `slug` column the router and the unique
 * index read, and the `slug` cell the admin shows. Every save through the
 * data API must leave the two holding the same value (issue #427).
 */
import { afterEach, describe, expect, it } from 'bun:test'
import { MAIN_SCOPE } from '../../../server/branches/scope'
import { applySiteBundle } from '../../../server/handlers/cms/importApply'
import { createDataRow, getDataRow, listDataRows } from '../../../server/repositories/data'
import { listDataTables } from '../../../server/repositories/data/tables'
import {
  createCapabilityTestHarness,
  readJson,
  type CapabilityTestHarness,
} from '../helpers/capabilityHarness'

const ROWS = '/admin/api/cms/data/rows'
const TABLES = '/admin/api/cms/data/tables'

interface RowReply {
  row: { id: string; slug: string; cells: Record<string, unknown> }
}

describe('data row slug: one stored value', () => {
  let harness: CapabilityTestHarness | null = null

  afterEach(async () => {
    await harness?.cleanup()
    harness = null
  })

  async function stored(rowId: string): Promise<{ slug: string; cell: unknown }> {
    const row = await getDataRow(harness!.db, MAIN_SCOPE, rowId)
    return { slug: row!.slug, cell: row!.cells.slug }
  }

  it('saves the normalised slug in both the column and the cell of a page row', async () => {
    harness = await createCapabilityTestHarness()
    const owner = await harness.setupOwner()
    const [home] = await listDataRows(harness.db, MAIN_SCOPE, 'pages')

    const res = await harness.cms(`${ROWS}/${home!.id}`, {
      method: 'PATCH',
      cookie: owner,
      json: { cells: { ...home!.cells, slug: 'Bad Slug!!' } },
    })
    expect(res.status).toBe(200)
    const { row } = await readJson<RowReply>(res)
    expect(row.slug).toBe('bad-slug')
    expect(row.cells.slug).toBe('bad-slug')
    expect(await stored(home!.id)).toEqual({ slug: 'bad-slug', cell: 'bad-slug' })
  })

  it('keeps a nested page address when another cell of the row is saved', async () => {
    harness = await createCapabilityTestHarness()
    const owner = await harness.setupOwner()
    const [home] = await listDataRows(harness.db, MAIN_SCOPE, 'pages')

    const nested = await harness.cms(`${ROWS}/${home!.id}`, {
      method: 'PATCH',
      cookie: owner,
      json: { cells: { ...home!.cells, slug: ' Docs / Getting Started ' } },
    })
    expect(nested.status).toBe(200)
    expect(await stored(home!.id)).toEqual({ slug: 'docs/getting-started', cell: 'docs/getting-started' })

    const retitled = await harness.cms(`${ROWS}/${home!.id}`, {
      method: 'PATCH',
      cookie: owner,
      json: { cells: { ...home!.cells, slug: 'docs/getting-started', title: 'Start here' } },
    })
    expect(retitled.status).toBe(200)
    expect(await stored(home!.id)).toEqual({ slug: 'docs/getting-started', cell: 'docs/getting-started' })
  })

  it('refuses a page slug that cannot be a page address, next to the field', async () => {
    harness = await createCapabilityTestHarness()
    const owner = await harness.setupOwner()
    const [home] = await listDataRows(harness.db, MAIN_SCOPE, 'pages')

    for (const slug of ['admin', '!!!']) {
      const res = await harness.cms(`${ROWS}/${home!.id}`, {
        method: 'PATCH',
        cookie: owner,
        json: { cells: { ...home!.cells, slug } },
      })
      expect(res.status).toBe(400)
      expect((await readJson<{ error: string }>(res)).error).toContain('slug')
    }
    expect(await stored(home!.id)).toEqual({ slug: home!.slug, cell: home!.slug })
  })

  it('saves the normalised slug in both places for a post, on create and on update', async () => {
    harness = await createCapabilityTestHarness()
    const owner = await harness.setupOwner()

    const created = await harness.cms(`${TABLES}/posts/rows`, {
      method: 'POST',
      cookie: owner,
      json: { cells: { title: 'Hello', slug: 'Hello World!!' } },
    })
    expect(created.status).toBe(201)
    const { row } = await readJson<RowReply>(created)
    expect(row.slug).toBe('hello-world')
    expect(row.cells.slug).toBe('hello-world')
    expect(await stored(row.id)).toEqual({ slug: 'hello-world', cell: 'hello-world' })

    const updated = await harness.cms(`${ROWS}/${row.id}`, {
      method: 'PATCH',
      cookie: owner,
      json: { cells: { title: 'Hello', slug: "Don't Panic / Part 2" } },
    })
    expect(updated.status).toBe(200)
    expect(await stored(row.id)).toEqual({ slug: 'dont-panic-part-2', cell: 'dont-panic-part-2' })
  })

  it('imports a row whose archive disagrees with itself under the slug it is served at', async () => {
    harness = await createCapabilityTestHarness()
    await harness.setupOwner()
    // A row saved before the two were kept in step.
    await createDataRow(harness.db, MAIN_SCOPE, {
      id: 'post_old', tableId: 'posts', cells: { title: 'Old', slug: 'Bad Slug!!' }, slug: 'bad-slug',
    })
    const tables = await listDataTables(harness.db, MAIN_SCOPE)
    const rows = (await Promise.all(tables.map((table) => listDataRows(harness!.db, MAIN_SCOPE, table.id)))).flat()

    for (const strategy of ['merge-overwrite', 'replace'] as const) {
      await applySiteBundle(harness.db, MAIN_SCOPE, {
        bundle: { schemaVersion: 1, exportedAt: new Date(0).toISOString(), tables, rows },
        strategy,
        carriesMedia: false,
        mayChangePageStructure: true,
      })
      expect(await stored('post_old')).toEqual({ slug: 'bad-slug', cell: 'bad-slug' })
    }
  })
})
