import { randomBytes } from 'node:crypto'
import { Type, type Static } from '@sinclair/typebox'
import { Value } from '@sinclair/typebox/value'
import { SiteId } from './contract'

// A dot cannot occur in a site ID. Only the proxy and root may enter this directory.
export const proxyAdmin = 'unix//run/instatic.proxy/admin.sock'
const txtPrefix = '_instatic.'
const challengeLifetime = 15 * 60 * 1000
export const DomainHostname = Type.String({ minLength: 1, maxLength: 253 - txtPrefix.length })
const Domain = Type.Object(
  { id: SiteId, hostname: DomainHostname },
  { additionalProperties: false }
)
type Domain = Static<typeof Domain>
export const Challenge = Type.Object(
  {
    ...Domain.properties,
    name: Type.String({ maxLength: 253 }),
    value: Type.String({ pattern: '^instatic-verification=[a-z][a-z0-9-]{0,22}:[a-zA-Z0-9_-]{43}$' }),
    expiresAt: Type.Integer(),
  },
  { additionalProperties: false }
)
const TxtRecords = Type.Array(Type.Array(Type.String()))

export function domainName(hostname: string): string {
  // Accept DNS names in ASCII wire spelling only. Reserve room for the TXT label.
  if (!Value.Check(Domain.properties.hostname, hostname) || /[^a-zA-Z0-9.-]/.test(hostname))
    throw new Error('Invalid hostname')
  const host = hostname.toLowerCase()
  if (
    !/\.(?:[a-z]{2,63}|xn--[a-z0-9-]+)$/.test(host) ||
    !host.split('.').every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) ||
    /\.(localhost|local|internal|home\.arpa)$/.test(host) ||
    URL.parse('https://' + host)?.hostname !== host
  )
    throw new Error('Invalid hostname')
  return host
}

export function createDomainChallenge(id: string, hostname: string): Static<typeof Challenge> {
  if (!Value.Check(SiteId, id)) throw new Error('Invalid site ID')
  const host = domainName(hostname)
  return {
    id,
    hostname: host,
    name: txtPrefix + host,
    value: 'instatic-verification=' + id + ':' + randomBytes(32).toString('base64url'),
    expiresAt: Date.now() + challengeLifetime,
  }
}

class DnsPending extends Error {}

// A probe reads the same proof as activation. It never consumes it or changes a route.
export async function domainTxtVisible(
  id: string, raw: unknown, expected: { hostname: string; value: string },
  resolve: (name: string) => Promise<string[][]>
) {
  if (!Value.Check(Challenge, raw) || raw.id !== id) throw new Error('Domain challenge belongs to a different site')
  try {
    await verifyDomainChallenge(raw, resolve, 3000, expected)
    return true
  } catch (error) {
    if (error instanceof DnsPending) return false
    throw error
  }
}

// Read the pending challenge from root-controlled state, never from a claimant.
// The caller consumes that record while holding the domain inventory lock.
export async function verifyDomainChallenge(
  challenge: unknown,
  resolveTxt: (name: string) => Promise<string[][]>,
  timeoutMs = 5000,
  expected?: { hostname: string; value: string }
): Promise<Domain> {
  if (!Value.Check(Challenge, challenge)) throw new Error('Invalid domain challenge')
  const { id, hostname, name, value, expiresAt } = challenge
  if (expected && (expected.hostname !== hostname || expected.value !== value))
    throw new Error('Domain challenge changed')
  if (
    domainName(hostname) !== hostname ||
    name !== txtPrefix + hostname ||
    !value.startsWith('instatic-verification=' + id + ':') ||
    expiresAt > Date.now() + challengeLifetime
  )
    throw new Error('Invalid domain challenge')
  if (expiresAt <= Date.now()) throw new Error('Domain challenge expired')
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 30_000)
    throw new Error('Invalid DNS timeout')

  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new DnsPending('DNS TXT lookup timed out')), timeoutMs)
    })
    const lookup = Promise.resolve()
      .then(() => resolveTxt(name))
      .catch(() => {
        throw new DnsPending('DNS TXT lookup failed')
      })
    const records = await Promise.race([lookup, timeout])
    if (expiresAt <= Date.now()) throw new Error('Domain challenge expired')
    // A single TXT record can consist of multiple character strings.
    if (!Value.Check(TxtRecords, records) || !records.some((chunks) => chunks.join('') === value))
      throw new DnsPending('DNS TXT record does not match the pending challenge')
    return { id, hostname }
  } finally {
    clearTimeout(timer)
  }
}

export function caddyfile(sites: readonly Domain[], pending?: string): string {
  if (!Value.Check(Type.Array(Domain), sites)) throw new Error('Invalid domain inventory')
  const ids = new Set<string>()
  const hosts = new Set<string>()
  const blocks = sites.map(({ id, hostname }) => {
    const host = domainName(hostname)
    if (ids.has(id) || hosts.has(host)) throw new Error('Duplicate site or hostname')
    ids.add(id)
    hosts.add(host)
    // Sign-in reads setup/status. Owner creation and all Manager operations
    // are available exclusively through the private CMS socket.
    return `
http://${host} {
	redir https://${host}{uri} 308
}

https://${host} {
	@private {
		path /_instatic/manager /_instatic/manager/* /_instatic/shutdown /_instatic/shutdown/* /admin/api/cms/setup /admin/api/cms/setup/*
		not path /admin/api/cms/setup/status
	}
	respond @private 404
	encode zstd gzip
	reverse_proxy unix//run/instatic-${id}/cms.sock {
		header_up Host ${host}
		header_up X-Forwarded-For {remote_host}
		header_up -Forwarded
		header_up -X-Real-IP
	}
}
`
  })
  if (pending) {
    const name = domainName(pending)
    if (hosts.has(name)) throw new Error('Duplicate hostname')
    blocks.push(`\nhttps://${name} {\n\trespond 503\n}\n`)
  }
  return (
    `{
	admin ${proxyAdmin} {
		origins localhost
	}
	auto_https disable_redirects
	servers {
		strict_sni_host on
	}
}

http:// {
	respond 421
}

https:// {
	respond 421
}
` + blocks.sort().join('')
  )
}
