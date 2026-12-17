import { afterEach, describe, expect, it } from 'bun:test'
import { executeContentTool } from '@content/agent/contentBridge'
import {
  executeMcpBridgeRequest,
  runMcpWorkspaceBridgeConnection,
} from '@admin/ai/useMcpWorkspaceBridge'
import {
  setContentBridgeHandle,
  type ContentBridgeHandle,
} from '@content/agent/contentBridgeHandle'

function registerHandle(overrides: Partial<ContentBridgeHandle> = {}) {
  const calls: string[] = []
  const handle: ContentBridgeHandle = {
    buildSnapshot() {
      return {
        collections: [],
        activeTableId: null,
        activeDocument: null,
        currentUser: {
          id: 'user-1',
          displayName: 'AI',
          email: 'ai@example.test',
        },
      }
    },
    async selectDocument() {
      calls.push('selectDocument')
      return true
    },
    async selectCollection() {
      calls.push('selectCollection')
      return true
    },
    async createDocument() {
      calls.push('createDocument')
      return 'doc-1'
    },
    async deleteDocument() {
      calls.push('deleteDocument')
    },
    async setDocumentStatus() {
      calls.push('setDocumentStatus')
    },
    async setDocumentField() {
      calls.push('setDocumentField')
    },
    async setDocumentFields() {
      calls.push('setDocumentFields')
    },
    async setDocumentAuthor() {
      calls.push('setDocumentAuthor')
    },
    ...overrides,
  }
  setContentBridgeHandle(handle)
  return { calls }
}

afterEach(() => {
  setContentBridgeHandle(null)
})

describe('executeContentTool', () => {
  it('returns the new document id in canonical tool data', async () => {
    let createArgs: Parameters<ContentBridgeHandle['createDocument']>[0] | null = null
    let createCalls = 0
    registerHandle({
      async createDocument(args) {
        createCalls += 1
        createArgs = args
        return 'doc-1'
      },
    })

    const result = await executeContentTool('content_create_document', {
      tableId: 'posts',
      fields: { title: 'Hello' },
      // An unadvertised extra property must not smuggle publication through
      // the create-only capability gate.
      status: 'published',
    })

    expect(result.ok).toBe(true)
    expect(result.data).toEqual({ documentId: 'doc-1' })
    expect(createCalls).toBe(1)
    expect(createArgs).toEqual({
      tableId: 'posts',
      fields: { title: 'Hello' },
    })
  })

  it('returns a canonical tool error when scheduledAt is missing', async () => {
    const { calls } = registerHandle()

    const result = await executeContentTool('content_set_document_status', {
      documentId: 'doc-1',
      status: 'scheduled',
    })

    expect(result.ok).toBe(false)
    expect(result.error).toContain('scheduledAt is required')
    expect(calls).toEqual([])
  })

  it('forwards the scheduled publish time to the content handle', async () => {
    let statusArgs: Parameters<ContentBridgeHandle['setDocumentStatus']>[0] | null = null
    registerHandle({
      async setDocumentStatus(args) {
        statusArgs = args
      },
    })

    const result = await executeContentTool('content_set_document_status', {
      documentId: 'doc-1',
      status: 'scheduled',
      scheduledAt: '2030-01-02T12:00:00.000Z',
    })

    expect(result.ok).toBe(true)
    expect(statusArgs).toEqual({
      documentId: 'doc-1',
      status: 'scheduled',
      scheduledAt: '2030-01-02T12:00:00.000Z',
    })
  })

  it('forwards an explicit publish date with status published', async () => {
    let statusArgs: Parameters<ContentBridgeHandle['setDocumentStatus']>[0] | null = null
    registerHandle({
      async setDocumentStatus(args) {
        statusArgs = args
      },
    })

    const result = await executeContentTool('content_set_document_status', {
      documentId: 'doc-1',
      status: 'published',
      publishedAt: '2020-03-14T09:30:00.000Z',
    })

    expect(result.ok).toBe(true)
    expect(statusArgs).toEqual({
      documentId: 'doc-1',
      status: 'published',
      publishedAt: '2020-03-14T09:30:00.000Z',
    })
  })

  it('rejects publishedAt on any status other than published', async () => {
    const { calls } = registerHandle()

    const result = await executeContentTool('content_set_document_status', {
      documentId: 'doc-1',
      status: 'draft',
      publishedAt: '2020-03-14T09:30:00.000Z',
    })

    expect(result.ok).toBe(false)
    expect(result.error).toContain("publishedAt is only accepted with status='published'")
    expect(calls).toEqual([])
  })

  it('forwards active-document navigation to the live content workspace', async () => {
    let selectedDocumentId: string | null = null
    registerHandle({
      async selectDocument(documentId) {
        selectedDocumentId = documentId
        return true
      },
    })

    const result = await executeContentTool('content_set_active_document', {
      documentId: 'article-2',
    })

    expect(result.ok).toBe(true)
    expect(selectedDocumentId).toBe('article-2')
  })

  it('returns a canonical tool error for unknown content tools', async () => {
    registerHandle()

    const result = await executeContentTool('not_a_content_tool', {})

    expect(result.ok).toBe(false)
    expect(result.error).toContain('Unknown content tool')
  })
})

describe('executeMcpBridgeRequest', () => {
  it('turns a post-mutation save failure into a tool error', async () => {
    const result = await executeMcpBridgeRequest(
      async () => ({ ok: true, data: { changed: true } }),
      'site_apply_css',
      {},
      async () => {
        throw new Error('Draft save failed')
      },
    )

    expect(result).toEqual({ ok: false, error: 'Draft save failed' })
  })

  it('does not persist a failed tool result', async () => {
    let persisted = false
    const result = await executeMcpBridgeRequest(
      async () => ({ ok: false, error: 'Invalid CSS' }),
      'site_apply_css',
      {},
      async () => {
        persisted = true
      },
    )

    expect(result).toEqual({ ok: false, error: 'Invalid CSS' })
    expect(persisted).toBe(false)
  })
})

describe('runMcpWorkspaceBridgeConnection', () => {
  it('aborts a connection whose result POST fails and starts the next attempt fresh', async () => {
    const realFetch = globalThis.fetch
    const connectionSignals: AbortSignal[] = []
    let requestCount = 0
    globalThis.fetch = (async (_input, init) => {
      requestCount += 1
      if (requestCount === 1) {
        expect(init?.headers).toEqual({ Accept: 'text/event-stream' })
        const signal = init?.signal as AbortSignal
        expect(signal.aborted).toBe(false)
        connectionSignals.push(signal)
        return new Response([
          JSON.stringify({ type: 'bridgeReady', bridgeId: 'bridge-stale' }),
          JSON.stringify({
            type: 'toolRequest',
            requestId: 'request-stale',
            toolName: 'site_apply_css',
            input: {},
          }),
          '',
        ].join('\n'), { headers: { 'Content-Type': 'application/x-ndjson' } })
      }
      if (requestCount === 2) {
        return new Response(
          JSON.stringify({ error: 'The editor bridge no longer owns this request.' }),
          { status: 404, headers: { 'Content-Type': 'application/json' } },
        )
      }

      const signal = init?.signal as AbortSignal
      expect(init?.headers).toEqual({ Accept: 'text/event-stream' })
      expect(signal.aborted).toBe(false)
      connectionSignals.push(signal)
      return new Response(null, { status: 401 })
    }) as typeof fetch

    const lifecycleController = new AbortController()
    try {
      await expect(runMcpWorkspaceBridgeConnection(
        'site',
        async () => ({ ok: true }),
        undefined,
        lifecycleController.signal,
      )).rejects.toThrow('The editor bridge no longer owns this request.')

      expect(lifecycleController.signal.aborted).toBe(false)
      expect(connectionSignals[0]?.aborted).toBe(true)

      await expect(runMcpWorkspaceBridgeConnection(
        'site',
        async () => ({ ok: true }),
        undefined,
        lifecycleController.signal,
      )).resolves.toBe('auth')
      expect(connectionSignals[1]?.aborted).toBe(true)
      expect(requestCount).toBe(3)
    } finally {
      lifecycleController.abort()
      globalThis.fetch = realFetch
    }
  })
})
