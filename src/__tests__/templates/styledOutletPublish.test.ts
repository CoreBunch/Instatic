/**
 * A site-wide layout's outlet is replaced by each page's content. Once the
 * author gives it a class, a style or an attribute it is published as its tag
 * around that content instead, so what they styled reaches the page; an
 * untouched outlet still disappears, leaving existing sites' HTML as it was.
 */
import { describe, expect, it } from 'bun:test'
import type { Page, PageNode } from '@core/page-tree'
import { composeTemplateChain } from '@core/templates'
import { publishPage } from '@core/publisher'
import { registry } from '@core/module-engine'
import '@modules/base'
import { makeSite } from '../fixtures'

function n(id: string, moduleId: string, props: Record<string, unknown>, children: string[] = [], extra: Partial<PageNode> = {}): PageNode {
  return { id, moduleId, props, breakpointOverrides: {}, classIds: [], children, ...extra } as PageNode
}

function layout(outlet: Partial<PageNode>, outletProps: Record<string, unknown> = {}): Page {
  return {
    id: 'layout', slug: 'layout', title: 'Layout', rootNodeId: 'body',
    template: { enabled: true, target: { kind: 'everywhere' }, priority: 0 },
    nodes: {
      body: n('body', 'base.body', {}, ['outlet']),
      outlet: n('outlet', 'base.outlet', { tag: 'section', customTag: '', html: '', htmlAttributes: {}, ...outletProps }, [], outlet),
    },
  } as Page
}

const page: Page = {
  id: 'about', slug: 'about', title: 'About', rootNodeId: 'pbody',
  nodes: {
    pbody: n('pbody', 'base.body', {}, ['heading']),
    heading: n('heading', 'base.text', { text: 'About us', tag: 'h1', htmlAttributes: {} }),
  },
} as Page

function publishedBody(template: Page): string {
  const merged = composeTemplateChain([template], { kind: 'page', page })
  const html = publishPage(merged, makeSite({ pages: [template, page] }), registry).html
  return html.slice(html.indexOf('<body'), html.indexOf('</body>'))
}

describe('styled outlet on a page route', () => {
  it('publishes its tag and attributes around the page content', () => {
    const body = publishedBody(layout({}, { htmlAttributes: { id: 'content' } }))
    expect(body).toMatch(/<section[^>]*id="content"[^>]*>\s*<h1[^>]*>About us<\/h1>\s*<\/section>/)
    expect(body).not.toContain('data-instatic-content-region')
  })

  it('publishes its inline style', () => {
    const body = publishedBody(layout({ inlineStyles: { 'max-width': '60rem' } }))
    expect(body).toMatch(/<section[^>]*style="[^"]*max-width:\s*60rem[^"]*"[^>]*>\s*<h1/)
  })

  it('keeps a custom tag on the published element', () => {
    const body = publishedBody(layout({}, { tag: 'custom', customTag: 'site-content', htmlAttributes: { id: 'content' } }))
    expect(body).toMatch(/<site-content[^>]*id="content"[^>]*>\s*<h1[^>]*>About us<\/h1>\s*<\/site-content>/)
  })

  it('leaves no element behind when untouched', () => {
    const body = publishedBody(layout({}))
    expect(body).not.toContain('<section')
    expect(body).toContain('About us')
  })
})
