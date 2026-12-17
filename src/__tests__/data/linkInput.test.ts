/**
 * A link typed into the body editor without a scheme used to be stored as
 * typed, so `www.example.com` published as a relative path under the post
 * and led nowhere (#687, point H).
 */

import { describe, expect, it } from 'bun:test'
import { normalizeLinkInput } from '@content/utils/linkInput'
import { proseMirrorDocToMarkdown } from '@core/markdown/markdownDocument'
import { renderMarkdownToHtml } from '@core/markdown/renderMarkdown'

describe('normalizeLinkInput', () => {
  it('puts https:// in front of a bare web address', () => {
    expect(normalizeLinkInput('www.example.com')).toBe('https://www.example.com')
    expect(normalizeLinkInput('  example.com/pricing?plan=pro#faq ')).toBe('https://example.com/pricing?plan=pro#faq')
    expect(normalizeLinkInput('shop.example.co.uk')).toBe('https://shop.example.co.uk')
    expect(normalizeLinkInput('example.com:8080/admin')).toBe('https://example.com:8080/admin')
  })

  it('leaves a URL that already says what it is', () => {
    for (const value of [
      'https://example.com',
      'http://example.com/a b.pdf',
      'mailto:hi@example.com',
      'tel:+420123456789',
      '/legal/impressum',
      './report.pdf',
      '../up',
      '#top',
      '?page=2',
      '//cdn.example.com/file',
      '{currentEntry.website}',
      'pricing',
      '',
    ]) {
      expect(normalizeLinkInput(value)).toBe(value)
    }
  })

  it('makes a typed web address publish as a link to that site', () => {
    const markdown = proseMirrorDocToMarkdown({
      type: 'doc',
      content: [{
        type: 'paragraph',
        content: [{ type: 'text', text: 'Site', marks: [{ type: 'link', attrs: { href: normalizeLinkInput('www.example.com') } }] }],
      }],
    })
    expect(renderMarkdownToHtml(markdown)).toBe('<p><a href="https://www.example.com">Site</a></p>')
  })
})
