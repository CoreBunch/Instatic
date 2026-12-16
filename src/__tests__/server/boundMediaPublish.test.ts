/**
 * A media field bound to an image, from the stored row to the published tag.
 *
 * Two shapes reach the publisher:
 *   - a `data_rows` entry, whose media cells are projected to public paths
 *     when the entry item is built (`publishedDataRowToEntryItem`);
 *   - a loop item that carries the bare asset id, which is what a plugin loop
 *     source returns because it has no way to resolve an id itself.
 */

import { describe, expect, it } from 'bun:test'
import { createTestDb } from '../helpers/createTestDb'
import { makePage, makeRegistry, makeSite, makeModule } from '../publisher/helpers'
import { publishPage } from '@core/publisher'
import { ImageModule } from '@modules/base/image'
import type { LoopItem } from '@core/loops/types'
import { prefetchMediaAssets } from '../../../server/publish/mediaPrefetch'
import { publishedDataRowToEntryItem } from '../../../server/publish/loopPrefetch'

type TestDb = Awaited<ReturnType<typeof createTestDb>>['db']

async function insertMediaAsset(db: TestDb, id: string, publicPath: string): Promise<void> {
  await db`
    insert into media_assets
      (id, filename, mime_type, size_bytes, storage_path, public_path,
       storage_adapter_id, externally_hosted, alt_text)
    values
      (${id}, ${id + '.png'}, 'image/png', 100, ${id + '.png'}, ${publicPath}, '', 0, 'Hero alt')
  `
}

const registry = makeRegistry({
  'base.body': makeModule('base.body', {
    canHaveChildren: true,
    render: (_props, children) => ({ html: children.join('') }),
  }),
  'base.image': ImageModule,
})

const page = makePage({
  root: { moduleId: 'base.body', props: {}, children: ['img'] },
  img: {
    moduleId: 'base.image',
    props: { src: '' },
    dynamicBindings: { src: { source: 'currentEntry', field: 'hero', format: 'media' } },
  },
})

async function publishWithEntry(db: TestDb, entry: LoopItem): Promise<string> {
  const templateContext = { entryStack: [entry] }
  const mediaAssets = await prefetchMediaAssets(page, makeSite(), registry, db, { templateContext })
  return publishPage(page, makeSite(), registry, { templateContext, mediaAssets }).html
}

describe('media field bound to an image', () => {
  it('publishes the asset URL for a data-row entry with a custom media cell', async () => {
    const { db, cleanup } = await createTestDb()
    try {
      await insertMediaAsset(db, 'assetHero1', '/uploads/hero.png')
      const entry = await publishedDataRowToEntryItem(db, {
        id: 'version_1',
        rowId: 'row_1',
        tableId: 'projects',
        tableSlug: 'projects',
        tableKind: 'postType',
        tableRouteBase: '/projects',
        versionNumber: 1,
        cells: { title: 'Project', slug: 'project', hero: 'assetHero1' },
        slug: 'project',
        featuredMediaId: null,
        featuredMediaPath: null,
        authorUserId: null,
        authorName: null,
        authorRoleSlug: null,
        authorRoleName: null,
        publishedByUserId: null,
        publishedByName: null,
        publishedByRoleSlug: null,
        publishedByRoleName: null,
        publishedAt: '2026-05-01T10:02:00.000Z',
        createdAt: '2026-05-01T10:02:00.000Z',
      }, [{ id: 'hero', label: 'Hero', type: 'media', mediaKind: 'image' }])

      const html = await publishWithEntry(db, entry)

      expect(html).toContain('src="/uploads/hero.png"')
      expect(html).toContain('alt="Hero alt"')
      expect(html).not.toContain('assetHero1')
    } finally {
      await cleanup()
    }
  })

  it('publishes the asset URL for an item that carries the bare asset id', async () => {
    const { db, cleanup } = await createTestDb()
    try {
      await insertMediaAsset(db, 'assetHero1', '/uploads/hero.png')

      const html = await publishWithEntry(db, { id: 'item_1', fields: { hero: 'assetHero1' } })

      expect(html).toContain('src="/uploads/hero.png"')
      expect(html).toContain('alt="Hero alt"')
      expect(html).not.toContain('assetHero1')
    } finally {
      await cleanup()
    }
  })

  it('publishes no src when the bound asset id no longer exists', async () => {
    const { db, cleanup } = await createTestDb()
    try {
      const html = await publishWithEntry(db, { id: 'item_1', fields: { hero: 'assetGone1' } })

      expect(html).not.toContain('assetGone1')
    } finally {
      await cleanup()
    }
  })
})
