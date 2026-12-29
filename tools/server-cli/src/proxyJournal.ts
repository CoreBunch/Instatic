import { createHash } from 'node:crypto'
import { Type, type Static } from '@sinclair/typebox'
import { Value } from '@sinclair/typebox/value'
import { SiteId } from './contract'
import { caddyfile, domainName, DomainHostname } from './domains'
import { environmentValue } from './service'

const Address = Type.Union([Type.Null(), DomainHostname])
const Change = Type.Object(
  {
    id: SiteId,
    version: Type.String({ minLength: 1, maxLength: 64 }),
    previous: Address,
    next: Address,
    hadConfig: Type.Boolean(),
    phase: Type.Union([Type.Literal('routes'), Type.Literal('site')]),
    digest: Type.String({ pattern: '^[a-f0-9]{64}$' }),
  },
  { additionalProperties: false }
)
type Change = Static<typeof Change>
type Hosts = Parameters<typeof caddyfile>[0]

function origin(hostname: string | null) {
  return hostname === null ? '' : 'https://' + hostname
}

function withOrigin(env: string, hostname: string | null) {
  const result = env.replace(/^PUBLIC_ORIGIN=.*$/m, 'PUBLIC_ORIGIN=' + origin(hostname))
  if (environmentValue(result, 'PUBLIC_ORIGIN') !== origin(hostname)) throw new Error('Invalid public origin')
  return result
}

// Store no credentials or arbitrary configuration. Bind the operation to the
// exact original environment, routes, release and names across process exits.
function digest(change: Omit<Change, 'digest'>, env: string, config: string | null) {
  const { id, version, previous, next, phase } = change
  return createHash('sha256')
    .update(JSON.stringify([id, version, previous, next, phase, env, config]))
    .digest('hex')
}

function plans(id: string, hosts: Hosts, previous: string | null, next: string | null) {
  const others = hosts.filter((site) => site.id !== id)
  const routes = (name: string | null) => (name ? [...others, { id, hostname: name }] : others)
  const original = routes(previous)
  const final = caddyfile(routes(next))
  const isolated = caddyfile(others)
  return {
    original: caddyfile(original),
    isolated,
    candidate: next ? caddyfile(original, next) : isolated,
    final,
  }
}

export function domainChange(
  id: string,
  version: string,
  hosts: Hosts,
  next: string | null,
  env: string,
  config: string | null
) {
  const previous = hosts.find((site) => site.id === id)?.hostname ?? null
  if (previous === next || environmentValue(env, 'PUBLIC_ORIGIN') !== origin(previous))
    throw new Error('Invalid domain transition')
  const routes = plans(id, hosts, previous, next)
  if (config === null ? hosts.length > 0 : config !== routes.original)
    throw new Error('Proxy configuration differs from managed routes')
  function journal(phase: Change['phase']) {
    const change = { id, version, previous, next, hadConfig: config !== null, phase }
    return JSON.stringify({ ...change, digest: digest(change, env, config) })
  }
  return { ...routes, previous, env: withOrigin(env, next), journal }
}

export function rollbackPlan(
  raw: string,
  id: string,
  version: string,
  hosts: Hosts,
  env: string,
  config: string | null,
  access: boolean
) {
  let change: unknown
  try {
    change = JSON.parse(raw)
  } catch {
    throw new Error('Unreadable domain change')
  }
  if (
    !Value.Check(Change, change) ||
    change.id !== id ||
    change.version !== version ||
    change.previous === change.next ||
    [change.previous, change.next].some((name) => name !== null && domainName(name) !== name)
  )
    throw new Error('Invalid domain change')
  const { previous, next, phase, hadConfig } = change
  const routes = plans(id, hosts, previous, next)
  const original = hadConfig ? routes.original : null
  const previousEnv = withOrigin(env, previous)
  const changingSite = phase === 'site'
  const allowed = [original, routes.candidate]
  if (changingSite) allowed.push(routes.final, routes.isolated)
  if (
    (!hadConfig && routes.original !== caddyfile([])) ||
    change.digest !== digest(change, previousEnv, original) ||
    !allowed.includes(config) ||
    (env !== previousEnv && (!changingSite || env !== withOrigin(previousEnv, next))) ||
    (access !== !!previous && (!changingSite || access !== !!next))
  )
    throw new Error('Unexpected configuration during domain recovery')
  return { previous, env: previousEnv, original, isolated: routes.isolated, changingSite }
}

// Order matters even when the previous configuration is already on disk.
// After process death Caddy and systemd can still be serving earlier state.
export async function restoreRoutes(
  plan: ReturnType<typeof rollbackPlan>,
  operations: {
    isolate: (config: string | null) => void
    restoreSite: (env: string) => Promise<void>
    checkSite: () => Promise<void>
    publish: (config: string) => void
  }
) {
  if (plan.original === null) operations.isolate(null)
  else if (plan.changingSite) operations.isolate(plan.isolated)
  if (plan.changingSite) await operations.restoreSite(plan.env)
  else if (plan.previous) await operations.checkSite()
  if (plan.original !== null) operations.publish(plan.original)
}
