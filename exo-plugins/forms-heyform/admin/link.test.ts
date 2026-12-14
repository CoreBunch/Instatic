import { describe, expect, it } from 'bun:test'
import { buttonSnippet, trackedLink } from './link'

describe('trackedLink', () => {
  it('builds site links with the lp:<page>:<where> entry', () => {
    expect(trackedLink({ origin: 'https://apply.exoent.co/', formId: 'abc', placement: 'site', page: 'Steel', where: 'Hero CTA' })).toBe(
      'https://apply.exoent.co/form/abc?entry=lp%3Asteel%3Ahero-cta&utm_source=exoent&utm_medium=website',
    )
  })

  it('builds campaign links and keeps email merge tags unencoded', () => {
    expect(
      trackedLink({
        origin: 'https://apply.exoent.co',
        formId: 'abc',
        placement: 'email',
        source: 'Newsletter',
        campaign: 'Q1 Guide',
        content: 'footer',
        prefillEmail: '{{email}}',
      }),
    ).toBe(
      'https://apply.exoent.co/form/abc?entry=newsletter%3Aq1-guide&utm_source=newsletter&utm_medium=email&utm_campaign=q1-guide&utm_content=footer&email={{email}}',
    )
    expect(trackedLink({ origin: 'https://a.co', formId: 'f', placement: 'ad', source: 'meta' })).toBe(
      'https://a.co/form/f?entry=meta%3Ageneral&utm_source=meta&utm_medium=paid',
    )
  })
})

describe('buttonSnippet', () => {
  it('escapes the label and the URL quote', () => {
    expect(buttonSnippet('https://a.co/?x="1"', 'Apply <now>')).toContain('href="https://a.co/?x=&quot;1&quot;"')
    expect(buttonSnippet('https://a.co', 'Apply <now>')).toContain('>Apply now</a>')
  })
})
