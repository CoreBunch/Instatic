import { afterEach, describe, expect, it } from 'bun:test'
import { fetchProvider } from '../../../server/ai/drivers/http/providerFetch'

/** Says nothing about what the address resolved to. */
const REFUSED = /^The provider address cannot be reached or is not allowed$/

describe('fetchProvider', () => {
  const realFetch = globalThis.fetch
  afterEach(() => { globalThis.fetch = realFetch })

  function stub(respond: (url: string) => Response): string[] {
    const called: string[] = []
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = input instanceof Request ? input.url : String(input)
      called.push(url)
      return respond(url)
    }) as typeof fetch
    return called
  }
  const other = (baseUrl: string) => ({ baseUrl, internalAddressAllowed: false })

  it('refuses an internal address for a credential that is not the owner\'s', async () => {
    const called = stub(() => new Response('secret'))
    for (const baseUrl of ['http://127.0.0.1:11434', 'http://169.254.169.254', 'http://localhost:11434']) {
      await expect(fetchProvider(other(baseUrl), `${baseUrl}/v1/models`, { headers: {} })).rejects.toThrow(REFUSED)
    }
    expect(called).toEqual([])
  })

  it('does not follow a public host that redirects inside', async () => {
    const called = stub(() => new Response(null, { status: 302, headers: { location: 'http://169.254.169.254/latest/meta-data' } }))
    await expect(fetchProvider(other('http://93.184.216.34'), 'http://93.184.216.34/v1/models', { headers: {} }))
      .rejects.toThrow(REFUSED)
    expect(called).toHaveLength(1)
  })

  it('the owner still reaches a local model', async () => {
    const called = stub(() => new Response('ok'))
    const url = 'http://localhost:11434/api/tags'
    const res = await fetchProvider({ baseUrl: 'http://localhost:11434', internalAddressAllowed: true }, url, { headers: {} })
    expect(await res.text()).toBe('ok')
    expect(called).toEqual([url])
  })
})
