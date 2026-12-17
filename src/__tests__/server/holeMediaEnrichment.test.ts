/**
 * Images inside a lazily fetched fragment read the media library the same way
 * the baked page does: alt text and intrinsic size come from the asset record,
 * for an image with an authored path and for one bound to the entry.
 */
import '@modules/base'
import { expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { SiteShell } from '@core/page-tree'
import { normalizeSiteRuntimeConfig } from '@core/site-runtime'
import { pageToCells } from '@core/data/pageFromRow'
import { createTestDb } from '../helpers/createTestDb'
import { saveDraftSite } from '../../../server/repositories/site'
import { createDataRow } from '../../../server/repositories/data'
import { MAIN_SCOPE } from '../../../server/branches/scope'
import { publishDraftSite } from '../../../server/publish/publishSite'
import { publishDataRow } from '../../../server/publish/publishRow'
import { readArtefact } from '../../../server/publish/staticArtefact'
import { handleHoleRequest } from '../../../server/handlers/cms/hole'
import { resetPublishStateForTests } from '../../../server/publish/publishState'

type TestDb = Awaited<ReturnType<typeof createTestDb>>['db']

function makeShell(): SiteShell {
  return {
    id: 'project_1',
    name: 'Fragment media',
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

async function seed(db: TestDb): Promise<void> {
  await db`insert into users (id,email,email_normalized,display_name,password_hash,role_id)
    values ('owner','owner@example.test','owner@example.test','Owner','x','owner')`
  await db`
    insert into media_assets
      (id, filename, mime_type, size_bytes, storage_path, public_path,
       storage_adapter_id, externally_hosted, alt_text, width, height)
    values
      ('assetHero1', 'hero.png', 'image/png', 100, 'hero.png', '/uploads/hero.png', '', 0, 'Hero alt', 800, 600)
  `
  await saveDraftSite(db, MAIN_SCOPE, makeShell())
}

/** A wrapper that depends on the request, so it is published as a fragment. */
function requestDependentWrapper(id: string, children: string[]) {
  return {
    id,
    moduleId: 'base.container',
    props: { htmlAttributes: { 'data-q': '{route.query.q}' } },
    breakpointOverrides: {},
    children,
    classIds: [],
  }
}

async function fragmentFor(db: TestDb, baked: string, path: string, nodeId: string): Promise<string> {
  const version = baked.match(/data-instatic-version="([^"]+)"/)![1]
  const url = new URL(`http://localhost/_instatic/hole/${nodeId}?v=${version}&u=${encodeURIComponent(path)}`)
  const res = await handleHoleRequest(new Request(url), url, { db })
  expect(res.status).toBe(200)
  return res.text()
}

test('an image with an authored path keeps its library alt text inside a fragment', async () => {
  resetPublishStateForTests()
  const { db, cleanup } = await createTestDb()
  const dir = await mkdtemp(join(tmpdir(), 'hole-media-'))
  try {
    await seed(db)
    const home = {
      id: 'home', title: 'Home', slug: 'index', rootNodeId: 'root',
      nodes: {
        root: { id: 'root', moduleId: 'base.body', props: {}, breakpointOverrides: {}, children: ['wrap'], classIds: [] },
        wrap: requestDependentWrapper('wrap', ['img']),
        img: { id: 'img', moduleId: 'base.image', props: { src: '/uploads/hero.png' }, breakpointOverrides: {}, children: [], classIds: [] },
      },
    }
    await createDataRow(db, MAIN_SCOPE, { id: 'home', tableId: 'pages', slug: 'index', cells: pageToCells(home) })
    await publishDraftSite(db, 'owner', dir)
    const baked = await readArtefact(dir, '/')
    expect(baked).toContain('instatic-hole')

    const fragment = await fragmentFor(db, baked!, '/?q=1', 'wrap')

    expect(fragment).toContain('src="/uploads/hero.png"')
    expect(fragment).toContain('alt="Hero alt"')
    expect(fragment).toContain('width="800"')
  } finally {
    await cleanup()
    await rm(dir, { recursive: true, force: true })
  }
})

test('an image bound to the entry keeps its library alt text inside a fragment', async () => {
  resetPublishStateForTests()
  const { db, cleanup } = await createTestDb()
  const dir = await mkdtemp(join(tmpdir(), 'hole-media-'))
  try {
    await seed(db)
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
        tpl_root: { id: 'tpl_root', moduleId: 'base.body', props: {}, breakpointOverrides: {}, children: ['tpl_wrap', 'tpl_outlet'], classIds: [] },
        tpl_wrap: requestDependentWrapper('tpl_wrap', ['tpl_img']),
        tpl_img: {
          id: 'tpl_img', moduleId: 'base.image', props: { src: '' }, breakpointOverrides: {}, children: [], classIds: [],
          dynamicBindings: { src: { source: 'currentEntry' as const, field: 'featuredMedia', format: 'media' as const } },
        },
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
    const baked = await readArtefact(dir, '/posts/test')
    const holeId = baked!.match(/<instatic-hole[^>]*data-instatic-hole="([^"]+)"/)?.[1]
    expect(holeId).toBeDefined()

    const fragment = await fragmentFor(db, baked!, '/posts/test?q=1', holeId!)

    expect(fragment).toContain('src="/uploads/hero.png"')
    expect(fragment).toContain('alt="Hero alt"')
  } finally {
    await cleanup()
    await rm(dir, { recursive: true, force: true })
  }
})
