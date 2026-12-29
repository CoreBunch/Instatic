import { describe, expect, it } from 'bun:test'
import { composeTemplateChain } from '../templateCompose'
import type { Page } from '@core/page-tree'

// Minimal tree builders -----------------------------------------------------
const body = (id: string, children: string[]) => ({ id, moduleId: 'base.body', props: {}, breakpointOverrides: {}, children })
const node = (id: string, moduleId: string, children: string[] = []) => ({ id, moduleId, props: {}, breakpointOverrides: {}, children })

// Layout: body > [header, outlet, footer]
const layout = (): Page => ({
  id: 'layout', slug: 'layout', title: 'Layout', rootNodeId: 'L_body',
  template: { enabled: true, target: { kind: 'everywhere' }, priority: 0 },
  nodes: {
    L_body: body('L_body', ['L_header', 'L_outlet', 'L_footer']),
    L_header: node('L_header', 'base.text'),
    L_outlet: node('L_outlet', 'base.outlet'),
    L_footer: node('L_footer', 'base.text'),
  },
} as unknown as Page)

// Page: body > [p_heading]
const aboutPage = (): Page => ({
  id: 'about', slug: 'about', title: 'About', rootNodeId: 'A_body',
  nodes: { A_body: body('A_body', ['A_heading']), A_heading: node('A_heading', 'base.text') },
} as unknown as Page)

describe('composeTemplateChain', () => {
  it('returns the page unchanged when the chain is empty', () => {
    const merged = composeTemplateChain([], { kind: 'page', page: aboutPage() })
    expect(merged.rootNodeId).toBe('A_body')
    expect(Object.keys(merged.nodes)).toEqual(['A_body', 'A_heading'])
  })

  it('inherits settings from an outlet-less template without modifying either source', () => {
    const outer = { ...aboutPage(), seo: { openGraph: { title: 'Template', siteName: 'Brand' }, robots: 'index', jsonLd: ['{}'] } }
    const page = { ...aboutPage(), seo: { openGraph: { title: 'Page' }, jsonLd: ['{"name":"Page"}'] } }
    expect(composeTemplateChain([outer], { kind: 'page', page }).seo).toEqual({
      openGraph: { title: 'Page', siteName: 'Brand' }, robots: 'index', jsonLd: ['{"name":"Page"}'],
    })
    expect(composeTemplateChain([outer], { kind: 'page', page: aboutPage() }).seo).toEqual(outer.seo)
    expect(outer.seo.openGraph.title).toBe('Template')
    expect(page.seo.openGraph).toEqual({ title: 'Page' })
  })

  it('splices a page into the everywhere layout outlet, dropping the page body wrapper', () => {
    const merged = composeTemplateChain([layout()], { kind: 'page', page: aboutPage() })
    expect(merged.rootNodeId).toBe('L_body')
    const root = merged.nodes[merged.rootNodeId]
    // outlet replaced by the page's heading (its base.body wrapper dropped)
    expect(root.children).toHaveLength(3)
    const middleId = root.children[1]
    expect(merged.nodes[middleId].moduleId).toBe('base.text') // the spliced heading
    expect(Object.values(merged.nodes).some((n) => n.moduleId === 'base.outlet')).toBe(false)
  })

  it('migrates a styled page body onto a container instead of dropping its props', () => {
    const styled = aboutPage()
    styled.nodes.A_body = { ...styled.nodes.A_body, props: { background: 'navy' } } as never
    const merged = composeTemplateChain([layout()], { kind: 'page', page: styled })
    const root = merged.nodes[merged.rootNodeId]
    const middle = merged.nodes[root.children[1]]
    // body props preserved on a wrapping container, NOT silently lost
    expect(middle.moduleId).toBe('base.container')
    expect(middle.props).toEqual({ background: 'navy' })
    expect(merged.nodes[middle.children[0]].moduleId).toBe('base.text') // original heading underneath
  })

  it('skips an outlet-less template (page renders unwrapped, no throw)', () => {
    const noOutlet = layout()
    noOutlet.nodes.L_body = body('L_body', ['L_header', 'L_footer'])
    delete (noOutlet.nodes as Record<string, unknown>).L_outlet
    // Unfinished template with no outlet → it simply doesn't apply.
    const merged = composeTemplateChain([noOutlet], { kind: 'page', page: aboutPage() })
    expect(merged.rootNodeId).toBe('A_body')
    expect(Object.keys(merged.nodes)).toEqual(['A_body', 'A_heading'])
  })

  it('uses the first outlet when a template has two (no throw)', () => {
    const twoOutlets = layout()
    twoOutlets.nodes.L_body = body('L_body', ['L_header', 'L_outlet', 'L_outlet2'])
    twoOutlets.nodes.L_outlet2 = node('L_outlet2', 'base.outlet')
    const merged = composeTemplateChain([twoOutlets], { kind: 'page', page: aboutPage() })
    const root = merged.nodes[merged.rootNodeId]
    // First outlet (index 1) replaced by the page heading; the second outlet
    // survives and will render empty.
    expect(merged.nodes[root.children[1]].moduleId).toBe('base.text')
    expect(Object.values(merged.nodes).filter((n) => n.moduleId === 'base.outlet')).toHaveLength(1)
  })

  it('keeps the innermost outlet for an entry terminal', () => {
    const merged = composeTemplateChain([layout()], { kind: 'entry' })
    // layout is BOTH outer and innermost here; its outlet stays to render the body
    expect(Object.values(merged.nodes).some((n) => n.moduleId === 'base.outlet')).toBe(true)
  })

  it('re-keys inner ids so two chained templates never collide', () => {
    const inner = layout()
    inner.id = 'inner'
    const merged = composeTemplateChain([layout(), inner], { kind: 'entry' })
    const ids = Object.keys(merged.nodes)
    expect(new Set(ids).size).toBe(ids.length) // all unique
  })

  describe('a styled outlet', () => {
    const styledLayout = (outlet: Record<string, unknown>): Page => {
      const l = layout()
      l.nodes.L_outlet = { ...l.nodes.L_outlet, props: { tag: 'section', customTag: '' }, ...outlet } as never
      return l
    }

    it('stays as its tag around the page when it has a class', () => {
      const merged = composeTemplateChain([styledLayout({ classIds: ['content'] })], { kind: 'page', page: aboutPage() })
      const root = merged.nodes[merged.rootNodeId]
      expect(root.children).toEqual(['L_header', 'L_outlet', 'L_footer'])
      const wrapper = merged.nodes.L_outlet
      expect(wrapper.moduleId).toBe('base.container')
      expect(wrapper.props).toEqual({ tag: 'section', customTag: '', htmlAttributes: {} })
      expect(wrapper.classIds).toEqual(['content'])
      expect(wrapper.children).toEqual(['c0_A_heading'])
      expect(merged.nodes.c0_A_heading.parentId).toBe('L_outlet')
    })

    it('stays when it has only an inline style or only an attribute', () => {
      const styled = composeTemplateChain([styledLayout({ inlineStyles: { maxWidth: '60rem' } })], { kind: 'page', page: aboutPage() })
      expect(styled.nodes.L_outlet.inlineStyles).toEqual({ maxWidth: '60rem' })
      const attributed = composeTemplateChain(
        [styledLayout({ props: { tag: 'main', customTag: '', htmlAttributes: { id: 'content' } } })],
        { kind: 'page', page: aboutPage() },
      )
      expect(attributed.nodes.L_outlet.props).toEqual({ tag: 'main', customTag: '', htmlAttributes: { id: 'content' } })
    })

    it('is still replaced when only its tag was changed', () => {
      const merged = composeTemplateChain([styledLayout({})], { kind: 'page', page: aboutPage() })
      expect(merged.nodes.L_outlet).toBeUndefined()
    })

    it('wraps an inner entry template too', () => {
      const inner = layout()
      inner.id = 'inner'
      inner.template = { enabled: true, target: { kind: 'postTypes', tableSlugs: ['posts'] }, priority: 0 }
      const merged = composeTemplateChain([styledLayout({ classIds: ['content'] }), inner], { kind: 'entry' })
      expect(merged.nodes.L_outlet.moduleId).toBe('base.container')
      expect(merged.nodes.L_outlet.children).toEqual(['t0_L_header', 't0_L_outlet', 't0_L_footer'])
      expect(merged.nodes.t0_L_outlet.moduleId).toBe('base.outlet')
    })
  })
})
