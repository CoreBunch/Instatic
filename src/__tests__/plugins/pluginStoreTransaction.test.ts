/**
 * `api.editor.store.transaction` takes the editor's own write path: site
 * changes go through the collab binding (the only route to persistence — a
 * raw store write is never saved and the next remote projection reverts it)
 * and undo as ONE step, however many edits the transaction makes.
 */
import { beforeEach, describe, expect, it } from 'bun:test'
import type { PluginManifest } from '@core/plugin-sdk'
import { createEditorPluginApi } from '@core/plugins/runtime'
import { useEditorStore } from '@site/store/store'

const manifest: PluginManifest = {
  id: 'acme.batch',
  name: 'Batch',
  version: '1.0.0',
  apiVersion: 1,
  description: 'Edits the page in one step.',
  permissions: ['editor.store.read', 'editor.store.write'],
  grantedPermissions: ['editor.store.read', 'editor.store.write'],
  entrypoints: { editor: 'editor/index.js' },
  resources: [],
  adminPages: [],
}

function rootLabel(): string | undefined {
  const page = useEditorStore.getState().site!.pages[0]!
  return page.nodes[page.rootNodeId]!.label
}

beforeEach(() => {
  useEditorStore.getState().clearSite()
})

describe('api.editor.store.transaction', () => {
  it('records the whole transaction as one undo step', () => {
    const site = useEditorStore.getState().createSite('Batch site')
    const pageId = site.pages[0]!.id
    const api = createEditorPluginApi(manifest, globalThis.fetch.bind(globalThis))
    expect(useEditorStore.getState().canUndo).toBe(false)

    api.editor.store.transaction((store) => {
      const page = store.site!.pages.find((p) => p.id === pageId)!
      page.nodes[page.rootNodeId]!.label = 'Renamed'
      page.title = 'Batched title'
    })

    expect(rootLabel()).toBe('Renamed')
    expect(useEditorStore.getState().site!.pages[0]!.title).toBe('Batched title')
    // Undo history lives in the collab binding's Y.UndoManagers: an undo step
    // exists only because the write reached the collab write path.
    expect(useEditorStore.getState().canUndo).toBe(true)

    useEditorStore.getState().undo()
    expect(rootLabel()).toBeUndefined()
    expect(useEditorStore.getState().site!.pages[0]!.title).toBe(site.pages[0]!.title)
  })

  it('applies editor-state changes live without an undo step', () => {
    useEditorStore.getState().createSite('Batch site')
    const api = createEditorPluginApi(manifest, globalThis.fetch.bind(globalThis))

    api.editor.store.transaction((store) => {
      store.hoveredNodeId = 'node-1'
    })

    expect(useEditorStore.getState().hoveredNodeId).toBe('node-1')
    expect(useEditorStore.getState().canUndo).toBe(false)
  })

  it('updates editor state when no site is loaded', () => {
    const api = createEditorPluginApi(manifest, globalThis.fetch.bind(globalThis))

    api.editor.store.transaction((store) => {
      store.hoveredNodeId = 'node-2'
    })

    expect(useEditorStore.getState().hoveredNodeId).toBe('node-2')
  })
})
