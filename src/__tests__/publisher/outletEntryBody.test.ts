/**
 * The content outlet is, by definition, the hole the current entry's body
 * flows into. That must hold for ANY `base.outlet` on an entry-route template —
 * including one a user drags onto a custom template by hand, which carries no
 * persisted `dynamicBindings` overlay. The publisher applies the entry-body
 * binding implicitly (see `effectiveNodeBindings`), so the body renders without
 * the node needing to remember a binding it never had a UI to set.
 */

import { describe, expect, it } from 'bun:test'
import { makeModule, makePage, makeRegistry, makeSite } from './helpers'
import { publishPage } from '@core/publisher'
import { effectiveNodeBindings, resolveDynamicProps } from '@core/templates/dynamicBindings'
import type { DynamicPropBinding } from '@core/page-tree'
import type { LoopItem } from '@core/loops/types'
import { markdownToProseMirrorDoc, proseMirrorDocToMarkdown } from '@core/markdown/markdownDocument'
import type { JSONMark, JSONNode } from '@core/markdown/proseMirrorJson'

const bodyModule = makeModule('base.body', {
  canHaveChildren: true,
  render: (_props, children) => ({ html: `<main>${children.join('')}</main>` }),
})

// Mirrors the real base.outlet render: a hidden richtext `html` prop (so
// `escapeProps` sanitises rather than HTML-escapes it) emitted inside the
// content-region marker.
const outletModule = makeModule('base.outlet', {
  schema: { html: { type: 'richtext', label: 'Content', hidden: true } },
  render: (props) => ({
    html: `<section data-instatic-content-region>${String((props as { html?: string }).html ?? '')}</section>`,
  }),
})

const registry = makeRegistry({ 'base.body': bodyModule, 'base.outlet': outletModule })

function entry(body: string): LoopItem {
  return { id: 'p1', fields: { id: 'p1', title: 'Untitled', body } }
}

describe('entry outlet body binding', () => {
  it('renders the current entry body into an outlet that carries no persisted binding', () => {
    // A hand-dropped outlet: NO dynamicBindings on the node.
    const page = makePage({
      root: { moduleId: 'base.body', children: ['outlet'] },
      outlet: { moduleId: 'base.outlet' },
    })

    const { html } = publishPage(page, makeSite(), registry, {
      templateContext: { entryStack: [entry('## Heading\n\nHello world')] },
    })

    expect(html).toContain('data-instatic-content-region')
    expect(html).toContain('<h2>Heading</h2>')
    expect(html).toContain('Hello world')
  })

  it('preserves safe body images through canvas resolution and publishing for every binding path', () => {
    const boundModule = makeModule('test.richtext', { ...outletModule, id: 'test.richtext' })
    const imageRegistry = makeRegistry({ 'base.body': bodyModule, 'base.outlet': outletModule, 'test.richtext': boundModule })
    const explicit: Record<string, DynamicPropBinding> = { html: { source: 'currentEntry', field: 'body', format: 'html' } }
    for (const body of [
      '## Heading\n\nBefore [link](https://example.com).\n\n![Alt text](/uploads/photo.jpg "Photo title")\n\nAfter.',
      '## Heading\n\nBefore [link](https://example.com).\n\n<img src="/uploads/photo.jpg" alt="Alt text" title="Photo title" loading="lazy" onerror="alert(1)"><img src="data:image/png;base64,AAAA"><img src="//evil.example/a">\n\nAfter.',
    ]) {
      for (const node of [
        { moduleId: 'base.outlet', props: { html: '' } },
        { moduleId: 'test.richtext', props: { html: '' }, dynamicBindings: explicit },
        { moduleId: 'test.richtext', props: { html: '{currentEntry.body}' } },
      ]) {
        const context = { entryStack: [entry(body)] }
        const resolved = resolveDynamicProps(node.props, effectiveNodeBindings(node), context)
        const page = makePage({ root: { moduleId: 'base.body', children: ['outlet'] }, outlet: node })
        const { html } = publishPage(page, makeSite(), imageRegistry, { templateContext: context })
        const content = html.match(/<section data-instatic-content-region>([\s\S]*?)<\/section>/)?.[1]
        expect(content).toBeDefined()
        for (const output of [String(resolved.html), content ?? '']) {
          expect(output).toContain('<img src="/uploads/photo.jpg"')
          expect(output).toContain('alt="Alt text"')
          expect(output).toContain('title="Photo title"')
          expect(output).toContain('loading="lazy"')
          expect(output).toContain('<h2>Heading</h2>')
          expect(output).toContain('href="https://example.com"')
          expect(output).toContain('After.')
          expect(output).not.toMatch(/onerror|data:image|evil\.example/)
        }
      }
    }
  })

  it('leaves the outlet empty on a non-entry render (no current entry in scope)', () => {
    const page = makePage({
      root: { moduleId: 'base.body', children: ['outlet'] },
      outlet: { moduleId: 'base.outlet' },
    })

    // No entryStack → currentEntry.body resolves to nothing; the outlet renders
    // its marker but no body (an `everywhere` layout previewing a page relies on
    // this so the implicit binding stays inert outside entry routes).
    const { html } = publishPage(page, makeSite(), registry, {
      templateContext: { entryStack: [] },
    })

    expect(html).toContain('data-instatic-content-region')
    expect(html).not.toContain('Hello world')
  })
})

/** The body exactly as the content editor saves it, published through an outlet. */
function publishedBody(markdown: string): string {
  const page = makePage({
    root: { moduleId: 'base.body', children: ['outlet'] },
    outlet: { moduleId: 'base.outlet' },
  })
  const { html } = publishPage(page, makeSite(), registry, {
    templateContext: { entryStack: [entry(markdown)] },
  })
  return html.match(/<section data-instatic-content-region>([\s\S]*?)<\/section>/)?.[1] ?? ''
}

function anchorFor(html: string, href: string): string {
  return html.match(new RegExp(`<a [^>]*href="${href.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"[^>]*>`))?.[0] ?? ''
}

function savedBody(...inline: JSONNode[]): string {
  return proseMirrorDocToMarkdown({ type: 'doc', content: [{ type: 'paragraph', content: inline }] })
}

function text(value: string, ...marks: JSONMark[]): JSONNode {
  return marks.length > 0 ? { type: 'text', text: value, marks } : { type: 'text', text: value }
}

describe('entry body links (#687, point G)', () => {
  const body = [
    '[Imprint](/legal/impressum)',
    '[Top](#top)',
    '[Mail](mailto:hi@example.com)',
    '[Call](tel:+420123456789)',
    '[Elsewhere](https://example.com/page)',
    '[Protocol relative](//cdn.example.com/file)',
  ].join('\n\n')

  it('opens only links to another site in a new tab', () => {
    const html = publishedBody(body)
    for (const href of ['/legal/impressum', '#top', 'mailto:hi@example.com', 'tel:+420123456789']) {
      const anchor = anchorFor(html, href)
      expect(anchor).not.toBe('')
      expect(anchor).not.toContain('target=')
    }
    for (const href of ['https://example.com/page', '//cdn.example.com/file']) {
      const anchor = anchorFor(html, href)
      expect(anchor).toContain('target="_blank"')
      expect(anchor).toContain('rel="noopener noreferrer"')
    }
  })

  it('shows the same link targets on the editor canvas as on the published page', () => {
    const resolved = resolveDynamicProps({ html: '' }, effectiveNodeBindings({ moduleId: 'base.outlet' }), {
      entryStack: [entry(body)],
    })
    expect(String(resolved.html)).toBe(publishedBody(body))
  })

  it('keeps a new tab the author asked for in raw HTML, and guards it', () => {
    const html = publishedBody('Read <a href="/terms" target="_blank">the terms</a> first.')
    const anchor = anchorFor(html, '/terms')
    expect(anchor).toContain('target="_blank"')
    expect(anchor).toContain('rel="noopener noreferrer"')
  })
})

describe('overlapping marks publish as the editor shows them (#687, point F)', () => {
  const bold: JSONMark = { type: 'bold' }
  const link: JSONMark = { type: 'link', attrs: { href: 'https://e.com' } }

  it('does not spread bold over the rest of a link that starts inside it', () => {
    // Editor: "fett halb" is bold, "halb link" is the link.
    const markdown = savedBody(text('fett ', bold), text('halb', bold, link), text(' link', link))
    const html = publishedBody(markdown)
    expect(html.replace(/<a [^>]*>/g, '<a>')).toBe('<p><strong>fett</strong> <a><strong>halb</strong> link</a></p>')
  })

  it('does not spread a link over bold text that continues after it', () => {
    const markdown = savedBody(text('a ', link), text('b', bold, link), text(' c', bold))
    const html = publishedBody(markdown)
    expect(html.replace(/<a [^>]*>/g, '<a>')).toBe('<p><a>a <strong>b</strong></a> <strong>c</strong></p>')
  })

  it('reloads overlapping marks into the editor unchanged', () => {
    const italic: JSONMark = { type: 'italic' }
    const inline = [text('one', italic), text('two', bold, italic), text('three', bold)]
    const reloaded = markdownToProseMirrorDoc(savedBody(...inline)).content?.[0]?.content
    expect(reloaded).toEqual(inline)
  })
})

describe('link titles (#687, point H)', () => {
  it('publishes the title of a markdown link', () => {
    const html = publishedBody('[Docs](https://e.com "Read the docs")')
    expect(anchorFor(html, 'https://e.com')).toContain('title="Read the docs"')
  })

  it('keeps the title when the body is opened and saved in the editor', () => {
    for (const markdown of ['[Docs](https://e.com "Read the docs")', '[Docs](</a b> "Say \\"hi\\"")']) {
      expect(proseMirrorDocToMarkdown(markdownToProseMirrorDoc(markdown))).toBe(markdown)
    }
  })
})

describe('canvas outlet body sanitisation (GHSA-7vxr)', () => {
  it('sanitises the resolved outlet body, since the canvas renders it via dangerouslySetInnerHTML', () => {
    // The editor canvas resolves the outlet body through resolveDynamicProps and
    // renders props.html directly, with no escapeProps pass of its own. A member
    // could publish a post whose body carries raw HTML with event handlers; when
    // an owner previews it in the Site editor the markup runs same-origin with
    // /admin. resolveDynamicProps must return a sanitised html prop.
    const bindings = effectiveNodeBindings({ moduleId: 'base.outlet' })
    const body = [
      '<p onclick="alert(1)">click</p>',
      '',
      '<a href="javascript:alert(2)">link</a>',
      '',
      '<script>alert(3)</script>',
    ].join('\n')

    const props = resolveDynamicProps({ html: '' }, bindings, { entryStack: [entry(body)] })
    const html = String(props.html)

    expect(html).not.toContain('onclick')
    expect(html).not.toContain('javascript:')
    expect(html).not.toContain('<script')
    // Legitimate text is preserved.
    expect(html).toContain('click')
    expect(html).toContain('link')
  })
})
