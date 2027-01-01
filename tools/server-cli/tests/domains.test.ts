import { describe, expect, test } from 'bun:test'
import { join } from 'node:path'
import { eagerProxyAccess } from '../src/proxy'
import {
  caddyfile,
  impatientCaddyfile,
  createDomainChallenge,
  domainName,
  otherSpelling,
  domainTxtVisible,
  proxyAdmin,
  verifyDomainChallenge,
} from '../src/domains'

const shop = { id: 'my-shop', hostname: 'Shop.Example.org' }
const blog = { id: 'blog', hostname: 'blog.example.org' }

describe('domain planning', () => {
  test('normalizes ASCII and accepts valid IDNA labels and hyphens', () => {
    expect(domainName(shop.hostname)).toBe('shop.example.org')
    expect(domainName('xn--bcher-kva.example.org')).toBe('xn--bcher-kva.example.org')
    expect(domainName('a-b.12.example.org')).toBe('a-b.12.example.org')
  })

  test('rejects invalid labels, local hosts, IPs, URLs, wildcard and directive injection', () => {
    for (const hostname of [
      '',
      'localhost',
      'shop.localhost',
      'shop.internal',
      'shop.home.arpa',
      '127.0.0.1',
      '0x7f.1',
      '[::1]',
      '::1',
      'example.com.',
      'example..com',
      '-a.example.org',
      'a-.example.org',
      'example.org:443',
      '*.example.org',
      'https://example.org',
      ' a.org',
      'a.org/path',
      'a.org#comment',
      'example.org\n',
      '{$DOMAIN}.example.org',
      'one.org, two.org',
      'bad.org {\n file_server\n}\nexample.com',
      'bücher.example.org',
      'x'.repeat(64) + '.org',
      ('x'.repeat(60) + '.').repeat(4) + 'org',
    ]) {
      expect(() => createDomainChallenge('shop', hostname)).toThrow('Invalid hostname')
      expect(() => caddyfile([{ id: 'shop', hostname }])).toThrow('Invalid')
    }
    for (const id of ['../foo', 'site\n}', 'site/other', 'x'.repeat(24)]) {
      expect(() => createDomainChallenge(id, shop.hostname)).toThrow()
      expect(() => caddyfile([{ id, hostname: shop.hostname }])).toThrow()
    }
  })

  test('uses fresh per-request TXT values and joins chunks only within one record', async () => {
    const challenge = createDomainChallenge(shop.id, shop.hostname)
    const replacement = createDomainChallenge(shop.id, shop.hostname)
    expect(challenge.name).toBe('_instatic.shop.example.org')
    expect(challenge.value).not.toBe(replacement.value)
    let authorizedQueries = 0
    const lookup = async () => {
      authorizedQueries++
      return [[replacement.value]]
    }
    for (const previous of [challenge, { ...replacement, hostname: 'different.example.test' }]) {
      await expect(verifyDomainChallenge(replacement, lookup, 5000, previous)).rejects.toThrow('changed')
    }
    expect(authorizedQueries).toBe(0)
    expect((await verifyDomainChallenge(replacement, lookup, 5000, replacement)).hostname).toBe(
      replacement.hostname
    )
    expect(authorizedQueries).toBe(1)
    const first = challenge.value.slice(0, 20)
    const last = challenge.value.slice(20)
    const queries: string[] = []
    const domain = await verifyDomainChallenge(challenge, async (name) => {
      queries.push(name)
      return [['unrelated'], [first, last]]
    })
    expect(queries).toEqual([challenge.name])
    expect(domain).toEqual({ id: shop.id, hostname: 'shop.example.org' })
    for (const answer of [[], [[first], [last]], [[challenge.value + ' ']], [[replacement.value]]]) {
      await expect(verifyDomainChallenge(challenge, async () => answer)).rejects.toThrow('does not match')
    }
  })

  test('rejects tampered, malformed and expired requests before DNS resolution', async () => {
    const challenge = createDomainChallenge(shop.id, shop.hostname)
    let calls = 0
    const lookup = async () => {
      calls++
      return [[challenge.value]]
    }
    for (const invalid of [
      null,
      {},
      { ...challenge, name: '_instatic.another.org' },
      { ...challenge, id: blog.id },
      { ...challenge, hostname: blog.hostname },
      { ...challenge, value: 'public' },
      { ...challenge, expiresAt: Date.now() - 1 },
      { ...challenge, expiresAt: Date.now() + 7_200_000 },
    ])
      await expect(verifyDomainChallenge(invalid, lookup)).rejects.toThrow()
    await expect(verifyDomainChallenge(challenge, lookup, 0)).rejects.toThrow('Invalid DNS timeout')
    expect(calls).toBe(0)
  })

  test('bounds DNS waiting time, redacts resolver errors and rechecks expiry', async () => {
    const challenge = createDomainChallenge(shop.id, shop.hostname)
    await expect(verifyDomainChallenge(challenge, () => new Promise(() => {}), 5)).rejects.toThrow(
      'timed out'
    )
    await expect(
      verifyDomainChallenge(challenge, async () => {
        throw new Error(challenge.value)
      })
    ).rejects.toThrow(/^DNS TXT lookup failed$/)
    await expect(
      verifyDomainChallenge({ ...challenge, expiresAt: Date.now() + 5 }, async () => {
        await Bun.sleep(10)
        return [[challenge.value]]
      })
    ).rejects.toThrow('expired')
  })
})

describe('Caddy inventory', () => {
  test('a pending certificate exposes no content and never steals an existing domain', () => {
    const pending = caddyfile([shop], blog.hostname)
    expect(pending).toContain('https://blog.example.org {\n\trespond 503\n}')
    expect(pending.match(/reverse_proxy unix\S+cms\.sock /g)).toHaveLength(1)
    expect(pending).toContain('unix//run/instatic-my-shop/cms.sock')
    expect(() => caddyfile([shop], shop.hostname)).toThrow('Duplicate')
    expect(() => caddyfile([], 'invalid host')).toThrow('Invalid hostname')
  })
  test('rejects duplicate assignments and case-insensitive collisions', () => {
    expect(() => caddyfile([shop, { ...blog, id: shop.id }])).toThrow('Duplicate')
    expect(() => caddyfile([shop, { ...blog, hostname: shop.hostname.toLowerCase() }])).toThrow('Duplicate')
  })

  test('routes each explicit host to exactly one site and refuses unexpected hosts', () => {
    const config = caddyfile([shop, blog])
    expect(config).toBe(caddyfile([blog, shop]))
    expect(config).toContain('admin unix//run/instatic.proxy/admin.sock')
    expect(config).toContain('origins localhost')
    expect(proxyAdmin).toBe('unix//run/instatic.proxy/admin.sock')
    expect(config).toContain('strict_sni_host on')
    expect(config).toContain('auto_https disable_redirects')
    expect(config).toContain('http:// {\n\trespond 421\n}')
    expect(config).toContain('https:// {\n\trespond 421\n}')
    expect(config.match(/reverse_proxy unix\S+cms\.sock /g)).toHaveLength(2)
    for (const { id, hostname } of [blog, shop]) {
      const host = hostname.toLowerCase()
      expect(config).toContain('redir https://' + host + '{uri} 308')
      const block = config.split('https://' + host + ' {')[1]?.split('\n}')[0]
      expect(block).toContain('reverse_proxy unix//run/instatic-' + id + '/cms.sock')
      expect(block).toContain('header_up Host ' + host)
      expect(block).toContain('header_up X-Forwarded-For {remote_host}')
      expect(block).toContain(
        'path /_instatic/manager /_instatic/manager/* /_instatic/shutdown /_instatic/shutdown/*'
      )
      expect(block).toContain('/admin/api/cms/setup /admin/api/cms/setup/*')
      expect(block).toContain('not path /admin/api/cms/setup/status')
      expect(block).toContain('respond @private 404')
      expect(block).not.toContain('site-socket')
      // A restarting site keeps its visitors waiting instead of failing them.
      expect(block).toContain('lb_try_duration 45s')
      expect(block).toContain('keepalive off')
      // A page that crashed the site must not crash it again and again.
      expect(block).toMatch(/cms\.sock \{[^]*lb_retry_match \{\n\t\t\tmethod GET\n\t\t\tnot method GET\n\t\t\}\n\t\}$/)
      // Caddy cannot repeat a body, so those requests wait before sending it.
      expect(block).toMatch(/@sending not method GET HEAD\n\treverse_proxy @sending \S+\/gate\.sock \{/)
      expect(block?.indexOf('/gate.sock')).toBeLessThan(block?.indexOf('/cms.sock') ?? 0)
    }
    expect(caddyfile([blog])).not.toContain('shop')
    expect(caddyfile([])).not.toContain('reverse_proxy')
  })
})

test('an address answers with and without www, unless somebody owns the other name', () => {
  expect(otherSpelling('example.org')).toBe('www.example.org')
  expect(otherSpelling('www.example.org')).toBe('example.org')
  expect(otherSpelling('www.org')).toBeNull()
  expect(otherSpelling(('x'.repeat(59) + '.').repeat(4) + 'org')).toBeNull()

  const bare = { id: 'bare', hostname: 'example.org' }
  const www = { id: 'www', hostname: 'www.example.org' }
  const leads = (config: string, from: string, to: string) =>
    config.includes(`https://${from} {\n\ttls {\n\t\ton_demand\n\t}\n\tredir https://${to}{uri} 307\n}`) &&
    config.includes(`http://${from} {\n\tredir https://${to}{uri} 307\n}`)
  expect(leads(caddyfile([bare]), 'www.example.org', 'example.org')).toBe(true)
  expect(leads(caddyfile([www]), 'example.org', 'www.example.org')).toBe(true)

  // Two sites may own one spelling each. Neither is redirected then.
  expect(caddyfile([bare, www])).not.toContain('on_demand')
  // A site moving to its other spelling gets a certificate for it first.
  const moving = caddyfile([bare], www.hostname)
  expect(moving).toContain('https://www.example.org {\n\trespond 503\n}')
  expect(moving).not.toContain('on_demand')
})

// An upgrade replaces only files that match byte for byte. These fixtures are
// what release 1.1.0 wrote, so a change to the current text cannot move them.
test('files written by release 1.1.0 are recognised exactly', async () => {
  const fixture = (name: string) => Bun.file(join(import.meta.dir, 'fixtures/v1.1.0', name)).text()
  const one = { id: 'shop', hostname: 'shop.example.org' }
  const others = [
    { id: 'blog', hostname: 'www.example.org' },
    { id: 'team-site', hostname: 'example.net' },
  ]
  expect(impatientCaddyfile([])).toBe(await fixture('Caddyfile.none'))
  expect(impatientCaddyfile([one])).toBe(await fixture('Caddyfile.one'))
  expect(impatientCaddyfile([one, ...others])).toBe(await fixture('Caddyfile.several'))
  expect(eagerProxyAccess('shop')).toBe(await fixture('instatic-proxy.conf'))
})

test('DNS checks are repeatable, scoped to one pending proof and never authorize activation', async () => {
  const record = createDomainChallenge(shop.id, shop.hostname)
  const check = (records: string[][]) => domainTxtVisible(shop.id, record, record, async name => {
    expect(name).toBe(record.name)
    return records
  })
  expect(await check([])).toBe(false)
  expect(await check([['other']])).toBe(false)
  expect(await check([[record.value.slice(0, 9), record.value.slice(9)]])).toBe(true)
  expect(await check([])).toBe(false)
  const unused = async () => { throw new Error('unexpected lookup') }
  await expect(domainTxtVisible(blog.id, record, record, unused)).rejects.toThrow('different site')
  await expect(domainTxtVisible(shop.id, record, { ...record, value: 'old' }, unused)).rejects.toThrow('changed')
  await expect(domainTxtVisible(shop.id, { ...record, expiresAt: 1 }, record, unused)).rejects.toThrow('expired')
})
