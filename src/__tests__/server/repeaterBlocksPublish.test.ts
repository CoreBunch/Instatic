/**
 * A case study whose `blocks` repeater holds a layout and a set of images per
 * block, published from the stored row: an outer loop over the blocks, an
 * inner loop over each block's images.
 */
import '@modules/base'
import { describe, expect, it } from 'bun:test'
import { registry } from '@core/module-engine'
import { publishPage } from '@core/publisher'
import type { DataField } from '@core/data/schemas'
import { createTestDb } from '../helpers/createTestDb'
import { makePage, makeSite } from '../publisher/helpers'
import { prefetchMediaAssets } from '../../../server/publish/mediaPrefetch'
import { publishedDataRowToEntryItem } from '../../../server/publish/loopPrefetch'

type TestDb = Awaited<ReturnType<typeof createTestDb>>['db']

async function insertImage(db: TestDb, id: string): Promise<void> {
  await db`
    insert into media_assets
      (id, filename, mime_type, size_bytes, storage_path, public_path,
       storage_adapter_id, externally_hosted, alt_text)
    values
      (${id}, ${id + '.png'}, 'image/png', 100, ${id + '.png'}, ${'/uploads/' + id + '.png'}, '', 0, ${'Alt ' + id})
  `
}

const FIELDS: DataField[] = [
  { id: 'gallery', label: 'Gallery', type: 'media', mediaKind: 'image', allowMultiple: true },
  {
    id: 'blocks',
    label: 'Blocks',
    type: 'repeater',
    fields: [
      { id: 'layout', label: 'Layout', type: 'text' },
      { id: 'images', label: 'Images', type: 'media', mediaKind: 'image', allowMultiple: true },
    ],
  },
  {
    id: 'stats',
    label: 'Stats',
    type: 'repeater',
    fields: [
      { id: 'label', label: 'Label', type: 'text' },
      { id: 'value', label: 'Value', type: 'text' },
    ],
  },
]

async function publishCaseStudy(db: TestDb, nodes: Parameters<typeof makePage>[0]): Promise<string> {
  for (const id of ['mHero', 'mLeft', 'mRight', 'mGallery']) await insertImage(db, id)
  const entry = await publishedDataRowToEntryItem(db, {
    id: 'version_1',
    rowId: 'row_1',
    tableId: 'cases',
    tableSlug: 'cases',
    tableKind: 'postType',
    tableRouteBase: '/cases',
    versionNumber: 1,
    cells: {
      title: 'Case',
      slug: 'case',
      gallery: ['mGallery'],
      blocks: [
        { id: 'b1', cells: { layout: 'full', images: ['mHero'] } },
        { id: 'b2', cells: { layout: 'two-col', images: ['mLeft', 'mRight'] } },
      ],
      stats: [{ id: 's1', cells: { label: 'Clients', value: '120' } }],
    },
    slug: 'case',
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
  }, FIELDS)
  const page = makePage(nodes)
  const templateContext = { entryStack: [entry] }
  const mediaAssets = await prefetchMediaAssets(page, makeSite(), registry, db, { templateContext })
  const { html } = publishPage(page, makeSite(), registry, { templateContext, mediaAssets })
  return html.slice(html.indexOf('<body'))
}

const boundImage = {
  moduleId: 'base.image',
  props: { src: '' },
  dynamicBindings: { src: { source: 'currentEntry' as const, field: 'src', format: 'media' as const } },
}

describe('repeater blocks on an entry route', () => {
  it('publishes a top-level multi-media loop with asset URLs', async () => {
    const { db, cleanup } = await createTestDb()
    try {
      const body = await publishCaseStudy(db, {
        root: { moduleId: 'base.body', props: {}, children: ['gallery'] },
        gallery: {
          moduleId: 'base.loop',
          children: ['img'],
          props: { sourceId: 'entry.field', filters: { fieldId: 'gallery' }, limit: 10 },
        },
        img: boundImage,
      })

      expect(body).toContain('src="/uploads/mGallery.png"')
      expect(body).toContain('alt="Alt mGallery"')
      expect(body).not.toContain('src="mGallery"')
    } finally {
      await cleanup()
    }
  })

  it('reads a block sub-field and lists only that block\'s images', async () => {
    const { db, cleanup } = await createTestDb()
    try {
      const body = await publishCaseStudy(db, {
        root: { moduleId: 'base.body', props: {}, children: ['blocks'] },
        blocks: {
          moduleId: 'base.loop',
          children: ['section'],
          props: { sourceId: 'entry.field', filters: { fieldId: 'blocks' }, limit: 10 },
        },
        section: {
          moduleId: 'base.container',
          props: { htmlAttributes: { 'data-layout': '{currentEntry.layout}' } },
          children: ['images'],
        },
        images: {
          moduleId: 'base.loop',
          children: ['img'],
          props: { sourceId: 'entry.field', filters: { fieldId: 'images' }, limit: 10 },
        },
        img: boundImage,
      })

      const [, first = '', second = ''] = body.split('data-layout=')
      expect(first.startsWith('"full"')).toBe(true)
      expect(first).toContain('src="/uploads/mHero.png"')
      expect(first).toContain('alt="Alt mHero"')
      expect(first).not.toContain('mLeft')
      expect(second.startsWith('"two-col"')).toBe(true)
      expect(second).toContain('src="/uploads/mLeft.png"')
      expect(second).toContain('src="/uploads/mRight.png"')
      expect(second).not.toContain('mHero')
    } finally {
      await cleanup()
    }
  })

  it('reads a sub-field named value, and a token written against cells', async () => {
    const { db, cleanup } = await createTestDb()
    try {
      const body = await publishCaseStudy(db, {
        root: { moduleId: 'base.body', props: {}, children: ['stats'] },
        stats: {
          moduleId: 'base.loop',
          children: ['stat'],
          props: { sourceId: 'entry.field', filters: { fieldId: 'stats' }, limit: 10 },
        },
        stat: {
          moduleId: 'base.text',
          props: { text: '{currentEntry.label}: {currentEntry.value} ({currentEntry.cells.label})', tag: 'p' },
        },
      })

      expect(body).toContain('Clients: 120 (Clients)')
    } finally {
      await cleanup()
    }
  })
})
