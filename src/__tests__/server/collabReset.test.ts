import { expect, it } from 'bun:test'
import { MAIN_SITE_DOC_ID, metaMap, projectPageDoc, shellMap } from '@core/collab'
import { createCollabRelay } from '../../../server/collab/relay'
import { parseResetArgs, resetCollabDocuments } from '../../../server/collab/reset'
import {
  getCollabDocumentState,
  putCollabDocumentState,
} from '../../../server/repositories/collabDocuments'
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
