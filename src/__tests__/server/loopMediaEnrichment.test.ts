/**
 * Later pages of an infinite list (`/_instatic/loop/<id>?page=N`) read the
 * media library the same way the first, baked page does: alt text and
 * intrinsic size come from the asset record, for an image bound to the loop
 * item and for one bound to the entry the route is rendering.
 */
import '@modules/base'
import { afterEach, beforeEach, expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { SiteShell } from '@core/page-tree'
import { loopSourceRegistry } from '@core/loops/registry'
import type { LoopEntitySource, SourceFetchContext } from '@core/loops/types'
import { normalizeSiteRuntimeConfig } from '@core/site-runtime'
import { pageToCells } from '@core/data/pageFromRow'
import { createTestDb, type TestDb } from '../helpers/createTestDb'
import { saveDraftSite } from '../../../server/repositories/site'
import { createDataRow } from '../../../server/repositories/data'
import { MAIN_SCOPE } from '../../../server/branches/scope'
import { publishDraftSite } from '../../../server/publish/publishSite'
import { publishDataRow } from '../../../server/publish/publishRow'
import { readArtefact } from '../../../server/publish/staticArtefact'
import { handleLoopRequest } from '../../../server/handlers/cms/loop'
import { resetPublishStateForTests } from '../../../server/publish/publishState'

const SOURCE = 'test.loopmedia.items'

/** Two items; each carries the public path of its own library image. */
const source: LoopEntitySource = {
  id: SOURCE,
  label: SOURCE,
  filterSchema: {},
  orderByOptions: [],
  fields: [{ id: 'image', label: 'Image' }],
  fetch: async (ctx: SourceFetchContext) => {
    const items = ['one', 'two'].map((id) => ({ id, fields: { image: `/uploads/${id}.png` } }))
    return { items: items.slice(ctx.offset, ctx.offset + ctx.limit), totalItems: items.length }
  },
  preview: () => [],
}

function makeShell(): SiteShell {
  return {
    id: 'project_1',
    name: 'Loop media',
    files: [],
    visualComponents: [],
    breakpoints: [{ id: 'desktop', label: 'Desktop', width: 1440, icon: 'monitor' }],
    settings: { shortcuts: {} },
    styleRules: {},
    packageJson: { dependencies: {}, devDependencies: {} },
    runtime: normalizeSiteRuntimeConfig(undefined),
    createdAt: 1000,
    updatedAt: 2000,
  }
}

function imageBoundTo(id: string, sourceFrame: 'currentEntry' | 'parentEntry', field: string) {
  return {
    id, moduleId: 'base.image', props: { src: '' }, breakpointOverrides: {}, children: [], classIds: [],
    dynamicBindings: { src: { source: sourceFrame, field, format: 'media' as const } },
  }
}

let t: TestDb
let dir: string

beforeEach(async () => {
  resetPublishStateForTests()
  loopSourceRegistry.registerOrReplace(source)
  t = await createTestDb()
  dir = await mkdtemp(join(tmpdir(), 'loop-media-'))
  const { db } = t
  await db`insert into users (id,email,email_normalized,display_name,password_hash,role_id)
    values ('owner','owner@example.test','owner@example.test','Owner','x','owner')`
  await db`
    insert into media_assets
      (id, filename, mime_type, size_bytes, storage_path, public_path,
       storage_adapter_id, externally_hosted, alt_text, width, height)
    values
      ('assetHero1', 'hero.png', 'image/png', 100, 'hero.png', '/uploads/hero.png', '', 0, 'Hero alt', 800, 600),
      ('assetOne1', 'one.png', 'image/png', 100, 'one.png', '/uploads/one.png', '', 0, 'One alt', 400, 300),
      ('assetTwo1', 'two.png', 'image/png', 100, 'two.png', '/uploads/two.png', '', 0, 'Two alt', 640, 480)
  `
  await saveDraftSite(db, MAIN_SCOPE, makeShell())

  const home = {
    id: 'home', title: 'Home', slug: 'index', rootNodeId: 'root',
    nodes: {
      root: { id: 'root', moduleId: 'base.body', props: {}, breakpointOverrides: {}, children: [], classIds: [] },
    },
  }
  const template = {
    id: 'post-template', title: 'Post template', slug: 'post-template', rootNodeId: 'tpl_root',
    template: { enabled: true, target: { kind: 'postTypes' as const, tableSlugs: ['posts'] }, priority: 0 },
    nodes: {
      tpl_root: { id: 'tpl_root', moduleId: 'base.body', props: {}, breakpointOverrides: {}, children: ['tpl_list', 'tpl_outlet'], classIds: [] },
      tpl_list: {
        id: 'tpl_list', moduleId: 'base.loop',
        props: {
          sourceId: SOURCE, filters: {}, orderBy: '', limit: 10, offset: 0,
          pagination: 'infinite', pageSize: 1, tag: 'div', customTag: '',
        },
        breakpointOverrides: {}, children: ['tpl_card'], classIds: [],
      },
      tpl_card: { id: 'tpl_card', moduleId: 'base.container', props: {}, breakpointOverrides: {}, children: ['tpl_item_img', 'tpl_entry_img'], classIds: [] },
      tpl_item_img: imageBoundTo('tpl_item_img', 'currentEntry', 'image'),
      tpl_entry_img: imageBoundTo('tpl_entry_img', 'parentEntry', 'featuredMedia'),
      tpl_outlet: { id: 'tpl_outlet', moduleId: 'base.outlet', props: {}, breakpointOverrides: {}, children: [], classIds: [] },
    },
  }
  await createDataRow(db, MAIN_SCOPE, { id: 'home', tableId: 'pages', slug: 'index', cells: pageToCells(home) })
  await createDataRow(db, MAIN_SCOPE, { id: 'post-template', tableId: 'pages', slug: 'post-template', cells: pageToCells(template) })
  await createDataRow(db, MAIN_SCOPE, {
    id: 'post', tableId: 'posts', slug: 'test',
    cells: { title: 'Post', body: 'Hello', featuredMedia: 'assetHero1' },
  })
  await publishDraftSite(db, 'owner', dir)
  await publishDataRow(db, 'post', 'owner', dir)
  await publishDraftSite(db, 'owner', dir)
})

afterEach(async () => {
  loopSourceRegistry.unregister(SOURCE)
  await t.cleanup()
  await rm(dir, { recursive: true, force: true })
})

/** The second page of the list on the post's route, as the loop runtime asks for it. */
async function secondPage(): Promise<string> {
  const baked = await readArtefact(dir, '/posts/test')
  const loopId = baked!.match(/data-instatic-loop="([^"]+)"/)?.[1]
  expect(loopId).toBeDefined()
  // The first page is baked with the same enrichment the later pages must keep.
  expect(baked).toContain('alt="One alt"')
  expect(baked).toContain('alt="Hero alt"')

  const url = new URL(
    `http://localhost/_instatic/loop/${encodeURIComponent(loopId!)}?page=2&pagePath=${encodeURIComponent('/posts/test')}`,
  )
  const res = await handleLoopRequest(new Request(url), url, { db: t.db })
  expect(res.status).toBe(200)
  const { html } = (await res.json()) as { html: string }
  return html
}

test('an image bound to the loop item keeps its library alt text on a later page', async () => {
  const html = await secondPage()

  expect(html).toContain('src="/uploads/two.png"')
  expect(html).toContain('alt="Two alt"')
  expect(html).toContain('width="640"')
})

test('an image bound to the route entry keeps its library alt text on a later page', async () => {
  const html = await secondPage()

  expect(html).toContain('src="/uploads/hero.png"')
  expect(html).toContain('alt="Hero alt"')
  expect(html).toContain('width="800"')
})
