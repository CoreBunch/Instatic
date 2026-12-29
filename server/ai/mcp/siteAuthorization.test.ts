import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { createNode } from '@core/page-tree'
import type { CoreCapability } from '@core/capabilities'
import { createCapabilityTestHarness, type CapabilityTestHarness } from '../../../src/__tests__/helpers/capabilityHarness'
import { MAIN_SCOPE } from '../../branches/scope'
import { createDataRow } from '../../repositories/data'
import { getDraftSite, saveDraftSite } from '../../repositories/site'
import { visualComponentToCells } from '@core/data/componentFromRow'
import { makeVC } from '../../../src/__tests__/fixtures'
import { siteTools } from '../tools/site'
import { authorizeMcpSiteTool } from './siteAuthorization'

const STRUCTURE = ['site.read', 'site.structure.edit'] as const

describe('MCP site tool authorization', () => {
  let harness: CapabilityTestHarness

  beforeEach(async () => {
    harness = await createCapabilityTestHarness()
    await harness.setupOwner()
    const { rows } = await harness.db<{ id: string }>`select id from users`
    const shell = await getDraftSite(harness.db, MAIN_SCOPE)
    if (!shell) throw new Error('no site')
    await saveDraftSite(harness.db, MAIN_SCOPE, {
      ...shell,
      packageJson: { ...shell.packageJson, dependencies: { 'left-pad': '1.0.0' } },
      files: [...shell.files, { id: 'f1', path: 'src/scripts/menu.js', type: 'script', content: 'old', createdAt: 1, updatedAt: 1 }],
      styleRules: {
        ...shell.styleRules,
        hero: { id: 'hero', name: 'hero', kind: 'class', selector: '.hero', order: 1, styles: {}, contextStyles: {}, createdAt: 1, updatedAt: 1 },
      },
    }, rows[0]!.id)
    const root = { ...createNode('base.body', {}), id: 'root', children: ['copy'] }
    const copy = { ...createNode('base.text', { text: 'Hello' }), id: 'copy' }
    await createDataRow(harness.db, MAIN_SCOPE, {
      id: 'page-1',
      tableId: 'pages',
      slug: 'one',
      cells: { title: 'One', slug: 'one', body: { rootNodeId: 'root', nodes: { root, copy } } },
    }, rows[0]!.id)
  })

  it('treats a node inside a component as structural work', async () => {
    const { rows } = await harness.db<{ id: string }>`select id from users`
    const inner = { ...createNode('base.text', { text: 'Card' }), id: 'inner' }
    await createDataRow(harness.db, MAIN_SCOPE, {
      id: 'card', tableId: 'components', slug: 'card',
      cells: visualComponentToCells(makeVC({ id: 'card', name: 'Card', tree: { rootNodeId: 'inner', nodes: { inner } } })),
    }, rows[0]!.id)
    for (const tool of ['site_assign_class', 'site_remove_class']) {
      await run(tool, { nodeId: 'copy', classId: 'hero' }, ['site.style.edit'])
      await needs('site.structure.edit', tool, { nodeId: 'inner', classId: 'hero' }, ['site.style.edit'])
    }
    await needs('site.structure.edit', 'site_update_node_props', { nodeId: 'inner', patch: { text: 'Hi' } }, ['site.content.edit'])
  })

  afterEach(async () => { await harness.cleanup() })

  const run = (tool: string, input: unknown, capabilities: readonly CoreCapability[]) =>
    authorizeMcpSiteTool(harness.db, capabilities, tool, input, MAIN_SCOPE)

  /** Refused with `held`, allowed once `missing` is added. */
  async function needs(missing: CoreCapability, tool: string, input: unknown, held: readonly CoreCapability[]) {
    await expect(run(tool, input, held)).rejects.toThrow(missing)
    await run(tool, input, [...held, missing])
  }

  it('asks for the style right when inserted HTML adds style rules', async () => {
    for (const html of ['<style>.x{color:red}</style><p>a</p>', '<style>body{color:red}</style>', '<p class="new">a</p>', '<div><P CLASS=new>a</P></div>']) {
      await needs('site.style.edit', 'site_insert_html', { parentId: 'root', html }, STRUCTURE)
      await needs('site.style.edit', 'site_replace_node_html', { nodeId: 'root', html }, STRUCTURE)
    }
  })

  it('lets a structure connection insert plain nodes and reuse classes the site has', async () => {
    await run('site_insert_html', { parentId: 'root', html: '<p class="hero">a</p>' }, STRUCTURE)
    await run('site_replace_node_html', { nodeId: 'root', html: '<p>a</p>' }, STRUCTURE)
  })

  it('holds each node prop to its own category', async () => {
    await run('site_update_node_props', { nodeId: 'copy', patch: { text: 'Hi' } }, ['site.content.edit'])
    await needs('site.content.edit', 'site_update_node_props', { nodeId: 'copy', patch: { text: 'Hi' } }, STRUCTURE)
    await needs('site.structure.edit', 'site_update_node_props', { nodeId: 'copy', patch: { htmlAttributes: { id: 'x' } } }, ['site.content.edit'])
    await needs('site.style.edit', 'site_update_node_props', { nodeId: 'copy', breakpointId: 'mobile', patch: { text: 'Hi' } }, ['site.content.edit'])
    await needs('site.structure.edit', 'site_update_node_props', { nodeId: 'elsewhere', patch: { text: 'Hi' } }, ['site.content.edit'])
  })

  it('separates new code files, changed ones and packages', async () => {
    const asset = { path: 'src/scripts/new.js', type: 'script', content: 'x' }
    await run('site_write_code_asset', asset, STRUCTURE)
    await run('site_write_code_asset', { ...asset, dependencies: { 'left-pad': '1.0.0' } }, STRUCTURE)
    await needs('runtime.dependencies', 'site_write_code_asset', { ...asset, dependencies: { 'left-pad': '2.0.0' } }, STRUCTURE)
    await needs('runtime.dependencies', 'site_write_code_asset', { ...asset, dependencies: { other: '1.0.0' } }, STRUCTURE)
    await needs('site.style.edit', 'site_write_code_asset', { ...asset, path: './src/scripts/menu.js' }, STRUCTURE)
  })

  it('has an entry for every relayed site tool, and refuses one without', async () => {
    const full: CoreCapability[] = ['site.read', 'site.structure.edit', 'site.content.edit', 'site.style.edit', 'runtime.dependencies']
    const inputs: Record<string, unknown> = {
      site_insert_html: { parentId: 'root', html: '<p>a</p>' },
      site_replace_node_html: { nodeId: 'root', html: '<p>a</p>' },
      site_update_node_props: { nodeId: 'copy', patch: { text: 'a' } },
      site_assign_class: { nodeId: 'copy', classId: 'hero' },
      site_remove_class: { nodeId: 'copy', classId: 'hero' },
      site_write_code_asset: { path: 'a.js', type: 'script', content: '' },
    }
    const relayed = siteTools.filter((tool) => tool.execution === 'browser')
    expect(relayed.length).toBeGreaterThan(20)
    for (const tool of relayed) {
      expect(tool.requiredCapabilities?.length, tool.name).toBeGreaterThan(0)
      await run(tool.name, inputs[tool.name] ?? {}, full)
    }
    await expect(run('site_some_future_tool', {}, full)).rejects.toThrow('no relay authorization rule')
  })
})
