import { describe, expect, it } from 'bun:test'
import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { MAIN_SITE_DOC_ID, metaMap, projectPageDoc, shellMap } from '@core/collab'
import { createCollabRelay } from '../../../server/collab/relay'
import { parseResetArgs, resetCollabDocuments } from '../../../server/collab/reset'
import {
  getCollabDocumentState,
  putCollabDocumentState,
} from '../../../server/repositories/collabDocuments'
import { createDbClient } from '../../../server/db'
import { runMigrations } from '../../../server/db/runMigrations'
import { createCapabilityTestHarness } from '../helpers/capabilityHarness'

it('deduplicates exact IDs including logical IDs with colons', () => {
  const ids = ['site:main', 'component:main:a:b', 'layout:main:c']
  expect(parseResetArgs([...ids, ...ids])).toEqual(ids)
})

it('reseeds offline SQL edits with new generations only for the selected documents', async () => {
  const harness = await createCapabilityTestHarness()
  const { db } = harness
  const reset = (...args: string[]) => resetCollabDocuments(db, parseResetArgs(args))
  try {
    await harness.setupOwner()
    const { rows: [home] } = await db<{ id: string; cells_json: Record<string, unknown> }>`
      select id, cells_json from data_rows where table_id = ${'pages'}
    `
    const pageId = `page:main:${home.id}`
    const other = 'site:preview'
    await putCollabDocumentState(db, other, new Uint8Array([1]), 'preview-generation')
    const preview = await getCollabDocumentState(db, other)

    async function openAndClose(edit = false) {
      const relay = createCollabRelay(db)
      try {
        const site = await relay.openDoc(MAIN_SITE_DOC_ID)
        const page = await relay.openDoc(pageId)
        const snapshot = {
          name: shellMap(site.doc).get('name'),
          slug: projectPageDoc(page.doc, home.id).slug,
          siteGeneration: site.generation,
          pageGeneration: page.generation,
        }
        if (edit) {
          metaMap(page.doc).set('title', 'Edited after reset')
          await relay.flushAll()
        }
        return snapshot
      } finally {
        await relay.destroy()
      }
    }

    const original = await openAndClose()
    expect(original.name).toBe('Capability Matrix')
    expect(original.slug).toBe('index')
    await db`update site set name = ${'Imported'} where branch_id = ${'main'}`
    await db`update data_rows set slug = ${'imported'},
      cells_json = ${{ ...home.cells_json, slug: 'imported' }} where id = ${home.id}`

    for (const args of [[], ['--unknown'], ['--all', pageId], [pageId, '--all'],
      [MAIN_SITE_DOC_ID, 'page:main:'], [pageId, 'site:main:extra']]) {
      expect(() => reset(...args)).toThrow()
    }
    // A restart alone still loads the old blobs.
    expect(await openAndClose()).toEqual(original)
    await reset(MAIN_SITE_DOC_ID, pageId, pageId)
    await reset(MAIN_SITE_DOC_ID, pageId)
    expect(await getCollabDocumentState(db, other)).toEqual(preview)

    const fresh = await openAndClose(true)
    expect(fresh.name).toBe('Imported')
    expect(fresh.slug).toBe('imported')
    expect(fresh.siteGeneration).not.toBe(original.siteGeneration)
    expect(fresh.pageGeneration).not.toBe(original.pageGeneration)
    const { rows: [saved] } = await db<{ slug: string; cells_json: Record<string, unknown> }>`
      select slug, cells_json from data_rows where id = ${home.id}
    `
    expect(saved.slug).toBe('imported')
    expect(saved.cells_json).toMatchObject({ slug: 'imported', title: 'Edited after reset' })
    expect((await db`select name from site where branch_id = ${'main'}`).rows).toEqual([{ name: 'Imported' }])

    async function content() {
      return [
        (await db`select * from site`).rows,
        (await db`select * from data_rows order by id`).rows,
        (await db`select * from data_row_versions order by id`).rows,
        (await db`select * from published_runtime_assets`).rows,
      ]
    }
    const before = await content()
    await reset('--all')
    expect((await db`select doc_id from collab_documents`).rows).toEqual([])
    expect(await content()).toEqual(before)
  } finally {
    await harness.cleanup()
  }
})

it('reports which requested documents were stored', async () => {
  const harness = await createCapabilityTestHarness()
  const { db } = harness
  try {
    await putCollabDocumentState(db, 'site:main', new Uint8Array([1]), 'g1')
    await putCollabDocumentState(db, 'page:main:a', new Uint8Array([1]), 'g2')
    expect(await resetCollabDocuments(db, ['site:main', 'page:main:typo'])).toEqual({
      removed: ['site:main'],
      notStored: ['page:main:typo'],
    })
    expect(await resetCollabDocuments(db, 'all')).toEqual({ removed: ['page:main:a'], notStored: [] })
  } finally {
    await harness.cleanup()
  }
})

describe('collab:reset command', () => {
  const entry = join(import.meta.dir, '../../../server/collab/reset.ts')

  async function run(args: string[], databaseUrl: string | undefined) {
    const env: Record<string, string | undefined> = { ...process.env, DATABASE_URL: databaseUrl }
    if (databaseUrl === undefined) delete env['DATABASE_URL']
    const proc = Bun.spawn(['bun', 'run', entry, ...args], { env, cwd: dirname(entry), stderr: 'pipe', stdout: 'pipe' })
    const stderr = await new Response(proc.stderr).text()
    return { code: await proc.exited, stderr }
  }

  it('removes only the named documents from the database it is pointed at', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'collab-reset-'))
    const file = join(dir, 'site.db')
    try {
      const { db, migrations } = createDbClient(`sqlite:${file}`)
      await runMigrations(db, migrations)
      await putCollabDocumentState(db, 'site:main', new Uint8Array([1]), 'g1')
      await putCollabDocumentState(db, 'page:main:a', new Uint8Array([1]), 'g2')
      await db.close()

      const result = await run(['page:main:a', 'page:main:typo'], `sqlite:${file}`)
      expect(result.code).toBe(0)
      expect(result.stderr).toContain('removed 1 stored document(s)')
      expect(result.stderr).toContain('no stored document for page:main:typo')

      const reopened = createDbClient(`sqlite:${file}`).db
      expect((await reopened`select doc_id from collab_documents`).rows).toEqual([{ doc_id: 'site:main' }])
      await reopened.close()
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('refuses to run without a target, without a database, or against a missing SQLite file', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'collab-reset-'))
    const missing = join(dir, 'typo.db')
    try {
      expect((await run([], `sqlite:${missing}`)).code).toBe(1)
      expect((await run(['--all'], undefined)).code).toBe(1)
      const result = await run(['--all'], `sqlite:${missing}`)
      expect(result.code).toBe(1)
      expect(result.stderr).toContain('No SQLite database')
      expect(existsSync(missing)).toBe(false)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
