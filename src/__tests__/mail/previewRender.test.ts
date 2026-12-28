import { describe, expect, it } from 'bun:test'
import '../../../server/richtextSanitizer'
import { renderPreview } from '@admin/pages/email/editor/previewRender'
import { EMPTY_MAIL_CONTENT, mailStarters, type MailContent } from '@core/mail'

let count = 0
const design = mailStarters('broadcast', '', () => `n${(count += 1)}`)[0].design
const options = { variables: [], values: { 'site.name': 'Northlight', 'site.url': 'https://site.test' }, marketing: false }

describe('the preview of an email', () => {
  for (const content of [
    { ...EMPTY_MAIL_CONTENT, format: 'text', body: 'Hello there.' },
    { ...EMPTY_MAIL_CONTENT, format: 'design', design },
  ] satisfies MailContent[]) {
    it(`keeps its HTML while the envelope of a ${content.format} email changes`, () => {
      const before = renderPreview({ ...content, subject: 'One', preheader: 'First' }, options)
      const after = renderPreview({ ...content, subject: 'Two', preheader: 'Second', fromName: 'Ada', fromAddress: 'ada@site.test', replyTo: 'hi@site.test' }, options)
      expect(after.html).toBe(before.html)
      expect([after.subject, after.preheader]).toEqual(['Two', 'Second'])
    })
  }

  it('still changes with the email itself', () => {
    const text = (body: string) => renderPreview({ ...EMPTY_MAIL_CONTENT, body }, options).html
    expect(text('One')).not.toBe(text('Two'))
  })
})
