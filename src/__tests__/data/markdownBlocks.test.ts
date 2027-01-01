import { describe, expect, it } from 'bun:test'
import { getSchema } from '@tiptap/core'
import { markdownToProseMirrorDoc, proseMirrorDocToMarkdown } from '@core/markdown/markdownDocument'
import type { JSONMark, JSONNode } from '@core/markdown/proseMirrorJson'
import { renderMarkdownToHtml } from '@core/markdown/renderMarkdown'
import { RICHTEXT_CONTENT_CONFIG, sanitizeRichtext } from '@core/sanitize'
import { bodyDocumentExtensions } from '@admin/pages/content/bodyDocumentExtensions'

const schema = getSchema(bodyDocumentExtensions())

const block = (type: string, content?: JSONNode[], attrs?: JSONNode['attrs']): JSONNode => ({
  type,
  ...(attrs && { attrs }),
  ...(content && { content }),
})
const text = (value: string, ...marks: JSONMark[]): JSONNode => ({ type: 'text', text: value, ...(marks.length && { marks }) })
const p = (value?: string): JSONNode => block('paragraph', value ? [text(value)] : undefined)
const li = (...content: JSONNode[]): JSONNode => block('listItem', content)
const image = (src: string, alt: string): JSONNode => block('media', undefined, { mediaType: 'image', src, alt })
const doc = (...content: JSONNode[]): JSONNode => ({ type: 'doc', content })

/** Save, reload and save again; the reloaded document must fit the editor. */
function reload(source: JSONNode): { markdown: string; reloaded: JSONNode } {
  const markdown = proseMirrorDocToMarkdown(source)
  const reloaded = markdownToProseMirrorDoc(markdown)
  schema.nodeFromJSON(reloaded).check()
  expect(proseMirrorDocToMarkdown(reloaded)).toBe(markdown)
  return { markdown, reloaded }
}

describe('blocks inside a table cell survive save and reload', () => {
  const table = (...cell: JSONNode[]): JSONNode => doc(block('table', [
    block('tableRow', [block('tableHeader', cell), block('tableHeader', [p('next')])]),
    block('tableRow', [block('tableCell', cell), block('tableCell', [p('next')])]),
  ]))

  const cases: [string, JSONNode[], string][] = [
    ['a list', [block('bulletList', [li(p('one')), li(p('two'))])], '<ul><li>one</li><li>two</li></ul>'],
    ['a numbered list', [block('orderedList', [li(p('one'))], { start: 3 })], '<ol start="3"><li>one</li></ol>'],
    [
      'text and a nested list',
      [p('Options'), block('bulletList', [li(p('a'), block('orderedList', [li(p('b'))])), li(p())])],
      'Options<ul><li>a<ol><li>b</li></ol></li><li></li></ul>',
    ],
    ['an image', [image('/uploads/a.png', 'A cat')], '![A cat](/uploads/a.png)'],
    [
      'an image between text',
      [p('before'), image('/a.png', ''), p('after')],
      'before![](/a.png)<p>after</p>',
    ],
    ['an image in a list', [block('bulletList', [li(p(), image('/a.png', 'x'))])], '<ul><li>![x](/a.png)</li></ul>'],
    ['two paragraphs', [p('one'), p('two')], '<p>one</p><p>two</p>'],
    ['a web address in a list', [block('bulletList', [li(p('- a | b *c*'))])], '<ul><li>- a \\| b \\*c\\*</li></ul>'],
    ['a heading', [block('heading', [text('Big')], { level: 3 })], '<h3>Big</h3>'],
    ['a quote', [block('blockquote', [p('one'), p('two')])], '<blockquote><p>one</p><p>two</p></blockquote>'],
    ['a divider', [p('a'), block('horizontalRule'), p('b')], 'a<hr><p>b</p>'],
  ]
  it.each(cases)('keeps %s', (_what, cell, written) => {
    const { markdown, reloaded } = reload(table(...cell))
    expect(markdown).toBe(`| ${written} | next |\n| --- | --- |\n| ${written} | next |`)
    expect(reloaded).toEqual(table(...cell))
  })

  it('keeps code with line breaks, pipes, tags and markdown in it', () => {
    const code = '  if (a || b) {\n\t`*x*` <li> &amp; https://a.co [y](z)\n\n}'
    const source = table(block('codeBlock', [text(code)], { language: 'ts' }))
    const { markdown, reloaded } = reload(source)
    expect(reloaded).toEqual(source)
    const page = document.createElement('div')
    page.innerHTML = renderMarkdownToHtml(markdown)
    expect(page.querySelector('td pre code')?.textContent).toBe(code)
  })

  it('keeps a video and a table', () => {
    const inner = block('table', [block('tableRow', [block('tableCell', [block('bulletList', [li(p('x'))])])])])
    const source = table(block('media', undefined, { mediaType: 'video', src: '/a.mp4?x=1&y="2"', alt: '' }), inner)
    expect(reload(source).reloaded).toEqual(source)
  })

  it('publishes lists and images in the cell', () => {
    const source = table(block('bulletList', [li(block('paragraph', [text('one', { type: 'bold' })]))]), image('/a.png', 'A cat'))
    const html = sanitizeRichtext(renderMarkdownToHtml(proseMirrorDocToMarkdown(source)), RICHTEXT_CONTENT_CONFIG)
    expect(html).toContain('<td><ul><li><strong>one</strong></li></ul><img src="/a.png" alt="A cat" loading="lazy"></td>')
  })

  it.each([
    '<ul>', '<ul>x</ul>', '<li>x</li>', '<ul class="a"><li>x</li></ul>', '<ul><li>x</ul>', '<td>x</td>', '<code>x</code>', '</ul>',
  ])('leaves HTML it did not write as source text: %s', (html) => {
    const markdown = `| ${html} |\n| --- |\n| ${html} |`
    const { reloaded } = reload(markdownToProseMirrorDoc(markdown))
    expect(proseMirrorDocToMarkdown(reloaded)).toBe(markdown)
  })

  it('reads deeply nested tags that do not match up without slowing down', () => {
    const html = `${'<ul><li>'.repeat(200)}x`
    expect(proseMirrorDocToMarkdown(markdownToProseMirrorDoc(`| a |\n| --- |\n| ${html} |`))).toContain(html)
  })
})

describe('an image next to formatted text stays an image', () => {
  it.each([
    ['in a paragraph', '**Bold** ![A cat](/a.png)', [block('paragraph', [text('Bold', { type: 'bold' }), text(' ')]), image('/a.png', 'A cat')]],
    ['in a list item', '- text ![A cat](/a.png)', [block('bulletList', [li(p('text '), image('/a.png', 'A cat'))])]],
    ['alone in a list item', '- ![A cat](/a.png)', [block('bulletList', [li(p(), image('/a.png', 'A cat'))])]],
  ])('%s', (_where, markdown, content) => {
    const parsed = markdownToProseMirrorDoc(markdown)
    expect(parsed).toEqual(doc(...content) as typeof parsed)
    schema.nodeFromJSON(parsed).check()
    expect(proseMirrorDocToMarkdown(markdownToProseMirrorDoc(proseMirrorDocToMarkdown(parsed)))).toContain('![A cat](/a.png)')
  })
})

it('keeps a link right after an exclamation mark a link', () => {
  const source = doc(block('paragraph', [text('Look!'), text('here', { type: 'link', attrs: { href: 'https://example.com' } })]))
  const { markdown, reloaded } = reload(source)
  expect(markdown).toBe('Look\\![here](https://example.com)')
  expect(reloaded).toEqual(source)
})

describe('text that looks like a block marker stays text', () => {
  const lines = [
    '- not a list', '+ not a list', '* not a list', '-', '1. not a list', '12) not a list', '# not a heading', '###### x', '#',
    '> not a quote', '---', '- - -', '***', '___', '===', '```js', '~~~', ':---', '[a]: /b', '| a | b |', '@[video](/a.mp4)',
  ]
  it.each(lines)('%s', (line) => {
    const source = doc(
      p(line),
      p(`first\n${line}`),
      block('bulletList', [li(p(line), p(line))]),
      block('blockquote', [p(line)]),
    )
    expect(reload(source).reloaded).toEqual(source)
    const page = document.createElement('div')
    page.innerHTML = renderMarkdownToHtml(proseMirrorDocToMarkdown(doc(p(line))))
    expect(page.innerHTML).toStartWith('<p>')
    expect(page.textContent).toBe(line)
  })

  it('keeps a table written as text', () => {
    const source = doc(p('a | b\n--- | ---\n1 | 2'))
    expect(reload(source).reloaded).toEqual(source)
  })

  it('leaves the closing bracket of a tag written over several lines alone', () => {
    const markdown = 'Text <span\n      class="a"\n    >b</span>'
    expect(proseMirrorDocToMarkdown(markdownToProseMirrorDoc(markdown))).toBe(markdown)
  })

  it('does not turn indented text into code', () => {
    expect(reload(doc(p('    text'))).reloaded).toEqual(doc(p('text')))
  })

  it('keeps a # at the end of a heading', () => {
    const source = doc(block('heading', [text('Sharp #')], { level: 2 }), block('heading', [text('C#')], { level: 2 }))
    const { markdown, reloaded } = reload(source)
    expect(reloaded).toEqual(source)
    expect(markdown).toBe('## Sharp \\#\n\n## C#')
  })

  it.each(['2026 was good', '1.5 million', '-5 degrees', '#hashtag', 'a - b', '1.', '+1'])('writes %s without a needless backslash', (line) => {
    const { markdown } = reload(doc(p(line)))
    if (line !== '1.') expect(markdown).toBe(line)
  })
})
