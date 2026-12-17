/**
 * A tool input key the tool's schema has no place for is refused at
 * `executeAiTool`, the one entry both the in-app agent and the MCP server
 * dispatch through (issue #466).
 *
 * Validation cleans a value before checking it, so such a key used to be
 * removed without a word and the tool answered `ok` for input it never
 * applied. These tests run the real tool definitions against a recording
 * bridge: a refused call must never reach the browser.
 */
import { describe, expect, it } from 'bun:test'
import { CORE_CAPABILITIES } from '@core/capabilities'
import { MAIN_SCOPE } from '../../../server/branches/scope'
import { executeAiTool } from '../../../server/ai/drivers/http/execTool'
import { selectToolsForScope } from '../../../server/ai/tools'
import type { AiBrowserBridge, AiTool, AiToolOutput, ToolScope } from '../../../server/ai/runtime/types'

function realTool(scope: ToolScope, name: string): AiTool {
  const tool = selectToolsForScope(scope, CORE_CAPABILITIES).find((candidate) => candidate.name === name)
  if (!tool) throw new Error(`Tool ${name} is not registered for ${scope}`)
  return tool
}

async function call(
  scope: ToolScope,
  name: string,
  input: unknown,
  serverInput?: Record<string, unknown>,
): Promise<{ output: AiToolOutput; forwarded: unknown[] }> {
  const forwarded: unknown[] = []
  const bridge: AiBrowserBridge = {
    callBrowser: async (_toolName, browserInput) => {
      forwarded.push(browserInput)
      return { ok: true }
    },
  }
  const output = await executeAiTool(
    realTool(scope, name),
    input,
    bridge,
    new AbortController().signal,
    {
      branch: MAIN_SCOPE,
      db: {} as never,
      userId: 'u1',
      capabilities: CORE_CAPABILITIES,
      scope,
      conversationId: 'c1',
      snapshot: undefined,
    },
    serverInput,
  )
  return { output, forwarded }
}

describe('executeAiTool refuses input keys the tool does not have', () => {
  it('refuses a misspelt argument on site_update_node_props and names the valid ones', async () => {
    const { output, forwarded } = await call('site', 'site_update_node_props', {
      nodeId: 'n1',
      patch: { text: 'Hello' },
      breakpoint: 'mobile',
    })

    expect(output.ok).toBe(false)
    expect(output.error).toContain('site_update_node_props')
    expect(output.error).toContain('breakpoint')
    expect(output.error).toContain('nodeId, breakpointId, patch')
    expect(forwarded).toEqual([])
  })

  it('refuses unknown head-setting keys on site_set_page_seo, at any depth', async () => {
    const { output, forwarded } = await call('site', 'site_set_page_seo', {
      pageId: 'p1',
      seo: { title: 'Home', ogImage: '/a.png', openGraph: { titel: 'Home' } },
    })

    expect(output.ok).toBe(false)
    expect(output.error).toContain('seo.ogImage')
    expect(output.error).toContain('seo.openGraph.titel')
    // The valid keys of each object that held an unknown one.
    expect(output.error).toContain('`seo` accepts: title, description, canonical')
    expect(output.error).toContain('`seo.openGraph` accepts:')
    expect(forwarded).toEqual([])
  })

  it('refuses an unknown key inside a token list entry', async () => {
    const { output, forwarded } = await call('site', 'site_set_color_tokens', {
      tokens: [
        { slug: 'brand', lightValue: '#f00' },
        { slug: 'ink', lightValue: '#111', dark: '#eee' },
      ],
    })

    expect(output.ok).toBe(false)
    expect(output.error).toContain('tokens[1].dark')
    expect(output.error).toContain('darkValue')
    expect(forwarded).toEqual([])
  })

  it('refuses unknown keys on a scale tool instead of creating a default scale', async () => {
    const { output, forwarded } = await call('site', 'site_set_type_scale', {
      stepz: 'xs,s,m',
      min: { fontsize: 14 },
    })

    expect(output.ok).toBe(false)
    expect(output.error).toContain('stepz')
    expect(output.error).toContain('min.fontsize')
    expect(forwarded).toEqual([])
  })

  it('refuses an unknown key on a content write tool', async () => {
    const { output, forwarded } = await call('content', 'content_create_document', {
      tableId: 'posts',
      fields: { title: 'Hello' },
      status: 'published',
    })

    expect(output.ok).toBe(false)
    expect(output.error).toContain('status')
    expect(forwarded).toEqual([])
  })
})

describe('executeAiTool keeps valid input working', () => {
  it('forwards every key of an open record: node props are judged by the module, not the schema', async () => {
    const input = {
      nodeId: 'n1',
      breakpointId: 'mobile',
      patch: { text: 'Hello', htmlAttributes: { 'data-x': '1' }, anything: true },
    }
    const { output, forwarded } = await call('site', 'site_update_node_props', input)

    expect(output.ok).toBe(true)
    expect(forwarded).toEqual([input])
  })

  it('forwards content fields by id, whatever the ids are', async () => {
    const input = { documentId: 'd1', fields: { title: 'T', myCustomField: { id: 'm1' } } }
    const { output, forwarded } = await call('content', 'content_set_document_fields', input)

    expect(output.ok).toBe(true)
    expect(forwarded).toEqual([input])
  })

  it('accepts complete and cleared head settings', async () => {
    const seo = {
      title: 'Home',
      openGraph: { title: 'Home' },
      meta: [{ attribute: 'name', name: 'author', content: 'Ada' }],
    }
    const set = await call('site', 'site_set_page_seo', { pageId: 'p1', seo })
    const cleared = await call('site', 'site_set_page_seo', { pageId: 'p1', seo: null })

    expect(set.output.ok).toBe(true)
    expect(set.forwarded).toEqual([{ pageId: 'p1', seo }])
    expect(cleared.output.ok).toBe(true)
    expect(cleared.forwarded).toEqual([{ pageId: 'p1', seo: null }])
  })

  it('accepts each site_apply_css operation shape', async () => {
    const merge = await call('site', 'site_apply_css', { operation: 'merge', css: '.a{color:red}' })
    const remove = await call('site', 'site_apply_css', {
      operation: 'remove-properties',
      selectors: ['.a'],
      properties: ['color'],
    })

    expect(merge.output.ok).toBe(true)
    expect(remove.output.ok).toBe(true)
  })

  it('adds server-set input after validation, and refuses the same key from the caller', async () => {
    const fromServer = await call('site', 'site_render_snapshot', { breakpointId: 'mobile' }, {
      captureScreenshot: false,
    })
    const fromCaller = await call('site', 'site_render_snapshot', {
      breakpointId: 'mobile',
      captureScreenshot: true,
    })

    expect(fromServer.output.ok).toBe(true)
    expect(fromServer.forwarded).toEqual([{ breakpointId: 'mobile', captureScreenshot: false }])
    expect(fromCaller.output.ok).toBe(false)
    expect(fromCaller.output.error).toContain('captureScreenshot')
    expect(fromCaller.forwarded).toEqual([])
  })
})
