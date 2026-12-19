/**
 * The content field tools refuse a field id the collection does not have.
 *
 * Cells are stored by key, so an unknown field id used to be saved as a cell
 * nothing reads and the tool answered `ok` (the content-side twin of the
 * unknown node prop in issue #466). These tests mount the real bridge hook
 * and mock only `fetch`: a refused write must send no row request.
 */
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { renderHook, cleanup } from '@testing-library/react'
import type { DataRow, DataTable } from '@core/data/schemas'
import { useContentToolBridge } from '@admin/pages/content/agent/useContentToolBridge'
import { getContentBridgeHandle } from '@admin/pages/content/agent/contentBridgeHandle'

const originalFetch = globalThis.fetch
const now = '2026-06-10T10:00:00.000Z'

function postsTable(extraFields: DataTable['fields'] = []): DataTable {
  return {
    id: 'posts',
    name: 'Posts',
    slug: 'posts',
    kind: 'postType',
    routeBase: '/posts',
    singularLabel: 'Post',
    pluralLabel: 'Posts',
    primaryFieldId: 'title',
    fields: [
      { type: 'text', id: 'title', label: 'Title', required: true, builtIn: true },
      { type: 'text', id: 'slug', label: 'Slug', required: true, builtIn: true },
      { type: 'text', id: 'subtitle', label: 'Subtitle', required: false },
      ...extraFields,
    ],
    system: true,
    createdByUserId: null,
    updatedByUserId: null,
    createdAt: now,
    updatedAt: now,
  }
}

function postRow(cells: DataRow['cells']): DataRow {
  return {
    id: 'doc-1',
    tableId: 'posts',
    cells,
    slug: 'hello',
    status: 'draft',
    authorUserId: null,
    createdByUserId: null,
    updatedByUserId: null,
    publishedByUserId: null,
    author: null,
    createdBy: null,
    updatedBy: null,
    publishedBy: null,
    createdAt: now,
    updatedAt: now,
    publishedAt: null,
    scheduledPublishAt: null,
    deletedAt: null,
  }
}

interface RowRequest {
  method: string
  url: string
  cells: Record<string, unknown>
}

let rowRequests: RowRequest[] = []

beforeEach(() => {
  rowRequests = []
  globalThis.fetch = mock(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    const method = init?.method ?? 'GET'
    // The hook also keeps the MCP relay connected; only row writes matter here.
    if (!url.includes('/admin/api/cms/data/')) return new Response(null, { status: 404 })
    const body = JSON.parse(String(init?.body ?? '{}')) as { cells?: Record<string, unknown> }
    rowRequests.push({ method, url, cells: body.cells ?? {} })
    return new Response(JSON.stringify({ row: postRow(body.cells ?? {}) }), {
      status: method === 'POST' ? 201 : 200,
      headers: { 'content-type': 'application/json' },
    })
  }) as typeof fetch
})

afterEach(() => {
  cleanup()
  globalThis.fetch = originalFetch
})

/** A workspace with `doc-1` open; `refreshed` is the roster a refresh returns. */
function mountBridge(refreshed: DataTable[] = [postsTable()]) {
  const row = postRow({ title: 'Hello', slug: 'hello', subtitle: 'Old' })
  let collections = [postsTable()]
  const refreshCollections = mock(async () => {
    collections = refreshed
    return collections
  })
  const customCells: Record<string, unknown> = {}
  renderHook(() =>
    useContentToolBridge({
      workspace: {
        get collections() { return collections },
        refreshCollections,
        entries: [row],
        selectedEntry: row,
        selectedCollectionId: 'posts',
        selectCollection: () => {},
        openEntry: () => true,
        deleteEntry: async () => null,
        updateEntryStatus: async (entry: DataRow) => entry,
        updateEntryAuthor: async (entry: DataRow) => entry,
        updateSelectedEntry: () => {},
        applyEntryUpdate: () => {},
      },
      draft: {
        setTitle: () => {}, setSlug: () => {}, setSeoTitle: () => {}, setSeoDescription: () => {},
        setFeaturedMediaId: () => {}, setBody: () => {},
        setCustomCell: (fieldId, value) => { customCells[fieldId] = value },
        applySelectedEntry: () => {},
      },
      currentUser: { id: 'u1', displayName: 'Tester', email: 't@example.invalid' },
    }),
  )
  const handle = getContentBridgeHandle()
  if (!handle) throw new Error('content bridge handle not registered')
  return { handle, refreshCollections, customCells }
}

describe('content bridge field validation', () => {
  it('refuses an unknown field id, names it, lists the valid ids, and writes nothing', async () => {
    const { handle, customCells } = mountBridge()

    const write = handle.setDocumentField({ documentId: 'doc-1', fieldId: 'excerpt', value: 'Short' })

    await expect(write).rejects.toThrow(/has no field\(s\): excerpt/)
    await expect(write).rejects.toThrow(/Its fields are: title, slug, subtitle/)
    expect(rowRequests).toEqual([])
    expect(customCells).toEqual({})
  })

  it('refuses the whole batch when one field id is unknown', async () => {
    const { handle, customCells } = mountBridge()

    await expect(
      handle.setDocumentFields({ documentId: 'doc-1', fields: { subtitle: 'New', excerpt: 'Short' } }),
    ).rejects.toThrow(/excerpt/)
    expect(rowRequests).toEqual([])
    expect(customCells).toEqual({})
  })

  it('refuses to create a document with an unknown field id', async () => {
    const { handle } = mountBridge()

    await expect(
      handle.createDocument({ tableId: 'posts', fields: { title: 'New', excerpt: 'Short' } }),
    ).rejects.toThrow(/has no field\(s\): excerpt/)
    expect(rowRequests).toEqual([])
  })

  it('writes the collection fields and the post-type built-ins', async () => {
    const { handle, refreshCollections } = mountBridge()

    await handle.setDocumentFields({
      documentId: 'doc-1',
      fields: { title: 'New title', subtitle: 'New', seoTitle: 'SEO', featuredMedia: null },
    })

    expect(rowRequests).toHaveLength(1)
    expect(rowRequests[0].method).toBe('PATCH')
    expect(rowRequests[0].cells).toEqual({
      title: 'New title', slug: 'hello', subtitle: 'New', seoTitle: 'SEO', featuredMedia: null,
    })
    expect(refreshCollections).not.toHaveBeenCalled()
  })

  it('accepts a field added after the workspace mounted', async () => {
    const { handle, refreshCollections } = mountBridge([
      postsTable([{ type: 'text', id: 'excerpt', label: 'Excerpt', required: false }]),
    ])

    await handle.setDocumentField({ documentId: 'doc-1', fieldId: 'excerpt', value: 'Short' })

    expect(refreshCollections).toHaveBeenCalledTimes(1)
    expect(rowRequests).toHaveLength(1)
    expect(rowRequests[0].cells.excerpt).toBe('Short')
  })
})
