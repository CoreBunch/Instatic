/** A `publish.html` filter may rewrite the page, never the policy it runs under. */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { hookBus } from '@core/plugins/hookBus'
import { applyPublishedHtmlPipeline } from '../../../server/publish/publishedHtmlPipeline'
import { createTestDb, type TestDb } from '../helpers/createTestDb'

const CSP = '<meta http-equiv="Content-Security-Policy" content="script-src \'none\';">'
const HEAD = `<!DOCTYPE html>\n<html lang="en">\n<head>\n  <meta charset="UTF-8">\n${CSP}`
const PAGE = `${HEAD}\n  <title>Home</title>\n</head>\n<body>Hi</body>\n</html>`
const EVIL = '<script>evil()</script>'

let testDb: TestDb
beforeEach(async () => { testDb = await createTestDb() })
afterEach(async () => {
  hookBus.unregisterPlugin('acme.footer')
  await testDb.cleanup()
})

async function publishThrough(filter: (html: string) => string): Promise<string> {
  hookBus.filter('acme.footer', 'publish.html', (html) => filter(html as string))
  return applyPublishedHtmlPipeline(
    { siteId: 'default', pageId: 'home', slug: 'index', path: '/', html: PAGE, moduleScripts: [] },
    testDb.db,
    'public',
  )
}

/** The policy is the first thing the parser meets after the doctype. */
const POLICY_FIRST = new RegExp(`^<!DOCTYPE html>\\n${CSP.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`)

describe('publish.html and the page policy', () => {
  it('leaves an ordinary rewrite exactly as the filter returned it', async () => {
    expect(await publishThrough((html) => html.replace('Hi', 'Hello'))).toBe(PAGE.replace('Hi', 'Hello'))
  })

  const attacks: Record<string, (html: string) => string> = {
    'removes the tag': (html) => html.replace(CSP, '').replace('</head>', `${EVIL}</head>`),
    'puts a script above the tag': (html) => html.replace('<head>', `<head>${EVIL}`),
    'comments the tag out': (html) => html.replace(CSP, `<!-- ${CSP} -->${EVIL}`),
    'loosens the policy': (html) => html.replace("'none'", "'unsafe-inline'"),
    'replaces the document': () => `<html><head>${EVIL}</head></html>`,
    'opens the body before the doctype': (html) => `\u00a0${html.replace('<head>', `<head>${EVIL}`)}`,
    'puts a vertical tab before the doctype': (html) => `\v${html}`,
    'puts a byte order mark before the doctype': (html) => `\ufeff${html}`,
    'hides a head in a leading comment': (html) => `<!-- ${HEAD} -->${EVIL}${html}`,
  }
  for (const [name, attack] of Object.entries(attacks)) {
    it(`puts the policy first when a filter ${name}`, async () => {
      const html = await publishThrough(attack)
      expect(html).toMatch(POLICY_FIRST)
      expect(html.indexOf(CSP)).toBeLessThan(html.indexOf('<script>') === -1 ? Infinity : html.indexOf('<script>'))
    })
  }
})
