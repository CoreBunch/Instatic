/**
 * Auth-adjacent security helpers — request-side concerns that don't fit
 * inside the auth.ts crypto/session module.
 *
 * Two independent mechanisms live here, and they no longer overlap:
 *
 *   - CSRF origin (configured public origin). `expectedOrigin` / `originAllowed`
 *     derive the site's canonical origin ONLY from `configurePublicOrigins`
 *     (set from `PUBLIC_ORIGIN` / `RENDER_EXTERNAL_URL` / `RAILWAY_PUBLIC_DOMAIN`).
 *     Forwarded headers (`X-Forwarded-Host` / `X-Forwarded-Proto`) are NOT
 *     consulted for CSRF — a TLS-terminating edge is handled by configuring
 *     the public origin, not by trusting a proxy to relay the host/scheme.
 *
 *   - Client-IP attribution (`TRUSTED_PROXY_CIDRS`). `clientIp` / `stampSocketIp`
 *     / `configureTrustedProxyCidrs` exist solely to attribute the real client
 *     IP for audit logs and rate-limit keys. `clientIp` walks `X-Forwarded-For`
 *     right-to-left and returns the nearest untrusted hop only when the socket
 *     peer is a configured trusted proxy. A private Unix socket has no IP peer.
 *     Only an explicit `INSTATIC_TRUST_UNIX_PROXY` enables single-hop attribution
 *     on that listener. Neither mode affects CSRF.
 *
 * Helper roster:
 *   - `isStateChangingMethod`  — POST/PUT/PATCH/DELETE
 *   - `expectedOrigin`         — the configured canonical public origin, or a
 *                                Host/req.url fallback when none is configured.
 *   - `configuredPublicOrigin`: the configured canonical public origin, or
 *                                null when none is configured. For callers
 *                                that must never fall back to the Host header
 *                                (the MCP OAuth issuer, which unauthenticated
 *                                clients read back).
 *   - `originAllowed`          — true when the request's Origin matches a
 *                                configured public origin / expectedOrigin, or
 *                                is on the dev allowlist.
 *   - `publicOriginIsHttps`    — true when the canonical public origin is https
 *                                (used to set the cookie `Secure` flag).
 *   - `configurePublicOrigins` — boot-time list of normalized public origins.
 *   - `clientIp`               — the nearest untrusted client IP from a
 *                                trusted proxy chain, or the socket peer
 *                                address stamped by the Bun.serve boundary.
 *   - `stampSocketIp`          — called once at the Bun.serve boundary; strips
 *                                any inbound spoof of the synthetic header
 *                                and stamps the real socket peer address so
 *                                `clientIp` has a non-proxy fallback.
 *   - `stampPrivateSite`       — called at the same boundary for the private
 *                                site listener only; `isPrivateSiteRequest`
 *                                reads the mark back.
 *   - `configureTrustedProxyCidrs`
 *                              — boot-time allowlist for proxy socket peers
 *                                whose `X-Forwarded-For` may be trusted for
 *                                client-IP attribution.
 *
 * Used by the CMS/AI handlers for CSRF defense-in-depth and by the login
 * endpoint for rate limiting.
 */
import { isIP } from 'node:net'
import { normalizeOrigin } from '../config'

/** Extra origins allowed by the Origin check (set via env in dev/test). */
export const DEV_ORIGIN_ALLOWLIST: string[] = [
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  'http://localhost:5174',
  'http://127.0.0.1:5174',
  process.env.VITE_ALLOWED_ORIGIN ?? '',
].filter(Boolean)

/** Methods that mutate server state — the only ones the Origin check applies to. */
export function isStateChangingMethod(method: string): boolean {
  return method === 'POST' || method === 'PUT' || method === 'PATCH' || method === 'DELETE'
}

/**
 * Normalized public origins, set once at boot from
 * `resolvePublicOrigins(env)`. The first entry is the canonical origin used by
 * `expectedOrigin`; the full set is matched against by `originAllowed` so a
 * platform domain and a custom domain can both be accepted.
 */
let publicOrigins: string[] = []

export function configurePublicOrigins(origins: readonly string[]): void {
  publicOrigins = origins.map(normalizeOrigin).filter((origin): origin is string => origin !== null)
}

export function resetPublicOrigins(): void {
  publicOrigins = []
}

/**
 * The origin the client *should* be talking to.
 *
 * When a public origin is configured (the normal managed-platform / reverse-
 * proxy case), the canonical first entry is authoritative — a TLS-terminating
 * edge that hands the container plain HTTP no longer breaks the CSRF check, and
 * forged `X-Forwarded-*` headers can't influence the result because we never
 * read them here. With nothing configured (direct connection), fall back to the
 * inbound `Host` header with the scheme from `req.url`.
 */
export function expectedOrigin(req: Request): string {
  const configured = configuredPublicOrigin()
  if (configured) return configured
  const fallback = new URL(req.url)
  const proto = fallback.protocol.replace(':', '').toLowerCase()
  const host = req.headers.get('host') ?? fallback.host
  return `${proto}://${host}`
}

/**
 * The canonical configured public origin, or null when none is configured.
 *
 * Unlike `expectedOrigin` this never falls back to the inbound Host header.
 * Anything that echoes an origin back to unauthenticated clients (the MCP
 * OAuth issuer and its discovery documents) branches on this so a spoofed
 * Host can never become a URL the server vouches for.
 */
export function configuredPublicOrigin(): string | null {
  return publicOrigins[0] ?? null
}

/** True when the canonical configured public origin uses https. */
export function publicOriginIsHttps(): boolean {
  return configuredPublicOrigin()?.startsWith('https://') ?? false
}

/**
 * True when the request's `Origin` header is acceptable for a state-changing
 * action. The check is a CSRF defense-in-depth on top of `SameSite=Lax`:
 *
 *   - No Origin header → trust (curl, server-to-server, same-origin form
 *     POST in some browsers); cannot be a cross-origin browser fetch since
 *     all modern browsers send Origin for CORS-significant requests.
 *   - Origin matches expectedOrigin(req) → allow.
 *   - Origin is one of the configured public origins (custom domain +
 *     platform domain both accepted) → allow.
 *   - Origin is in the dev allowlist (Vite at :5173, etc.) → allow.
 *   - Anything else → reject.
 *
 * Both sides are normalized with `normalizeOrigin` so trailing-slash / case
 * differences never cause a false reject.
 */
export function originAllowed(req: Request): boolean {
  const rawOrigin = req.headers.get('origin')
  if (!rawOrigin) return true
  return isSiteOrigin(req, rawOrigin)
}

/**
 * True when `rawOrigin` is one of this site's own origins for `req`: the
 * expected origin, any configured public origin, or a dev allowlist entry.
 */
export function isSiteOrigin(req: Request, rawOrigin: string): boolean {
  const origin = normalizeOrigin(rawOrigin)
  if (!origin) return false
  if (origin === normalizeOrigin(expectedOrigin(req))) return true
  if (publicOrigins.includes(origin)) return true
  return DEV_ORIGIN_ALLOWLIST.some((dev) => normalizeOrigin(dev) === origin)
}

/**
 * Internal synthetic header used to ferry the socket peer address from the
 * `Bun.serve` fetch boundary (where `server.requestIP(req)` is available)
 * down to the handler stack (where only `Request` is in scope).
 *
 * The header is intentionally namespaced so it can't be confused with a
 * standard one, and any inbound version is stripped in `stampSocketIp`
 * before we set our own value — clients cannot spoof it.
 */
export const BUN_SOCKET_IP_HEADER = 'x-bun-socket-ip'

/**
 * Internal synthetic header marking a request that arrived on the private site
 * listener. Like the peer address, it is a header so it survives a handler
 * rebuilding the `Request`, and `stampSocketIp` strips any inbound copy.
 */
export const PRIVATE_SITE_HEADER = 'x-instatic-private-site'

interface ParsedIpAddress {
  family: 4 | 6
  value: bigint
}

interface TrustedProxyRange {
  raw: string
  family: 4 | 6
  base: bigint
  prefixBits: number
  totalBits: number
}

let trustedProxyRanges: TrustedProxyRange[] = []

export function configureTrustedProxyCidrs(entries: readonly string[]): void {
  trustedProxyRanges = entries.map(parseTrustedProxyRange)
}

export function resetTrustedProxyCidrs(): void {
  trustedProxyRanges = []
}

function normalizeIpLiteral(raw: string): string {
  const trimmed = raw.trim()
  const unbracketed = trimmed.startsWith('[') && trimmed.endsWith(']')
    ? trimmed.slice(1, -1)
    : trimmed
  const withoutZone = unbracketed.split('%', 1)[0] ?? unbracketed
  const lower = withoutZone.toLowerCase()

  const dotted = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(lower)
  if (dotted?.[1]) return dotted[1]

  const hex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(lower)
  if (hex?.[1] && hex[2]) {
    const hi = parseInt(hex[1], 16)
    const lo = parseInt(hex[2], 16)
    return `${hi >> 8}.${hi & 0xff}.${lo >> 8}.${lo & 0xff}`
  }

  return lower
}

function parseIpv4ToBigInt(ip: string): bigint | null {
  const parts = ip.split('.')
  if (parts.length !== 4) return null
  let value = 0
  for (const part of parts) {
    if (!/^\d+$/.test(part)) return null
    const byte = Number(part)
    if (!Number.isInteger(byte) || byte < 0 || byte > 255) return null
    value = value * 256 + byte
  }
  return BigInt(value)
}

function parseIpv6Part(part: string): number[] | null {
  if (!part) return []
  const out: number[] = []
  const tokens = part.split(':')
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]
    if (!token) return null
    if (token.includes('.')) {
      if (i !== tokens.length - 1) return null
      const ipv4 = parseIpv4ToBigInt(token)
      if (ipv4 === null) return null
      out.push(Number((ipv4 >> 16n) & 0xffffn), Number(ipv4 & 0xffffn))
      continue
    }
    if (!/^[0-9a-f]{1,4}$/i.test(token)) return null
    out.push(parseInt(token, 16))
  }
  return out
}

function parseIpv6ToBigInt(ip: string): bigint | null {
  const chunks = ip.split('::')
  if (chunks.length > 2) return null

  const head = parseIpv6Part(chunks[0] ?? '')
  const tail = chunks.length === 2 ? parseIpv6Part(chunks[1] ?? '') : []
  if (!head || !tail) return null

  if (chunks.length === 1) {
    if (head.length !== 8) return null
    return hextetsToBigInt(head)
  }

  const missing = 8 - head.length - tail.length
  if (missing < 1) return null
  return hextetsToBigInt([...head, ...Array(missing).fill(0), ...tail])
}

function hextetsToBigInt(hextets: readonly number[]): bigint | null {
  if (hextets.length !== 8) return null
  let value = 0n
  for (const hextet of hextets) {
    if (!Number.isInteger(hextet) || hextet < 0 || hextet > 0xffff) return null
    value = (value << 16n) + BigInt(hextet)
  }
  return value
}

function parseIpAddress(raw: string): ParsedIpAddress | null {
  const normalized = normalizeIpLiteral(raw)
  const family = isIP(normalized)
  if (family === 4) {
    const value = parseIpv4ToBigInt(normalized)
    return value === null ? null : { family, value }
  }
  if (family === 6) {
    const value = parseIpv6ToBigInt(normalized)
    return value === null ? null : { family, value }
  }
  return null
}

/**
 * One spelling per address, so one visitor is one key: IPv4 in dotted form
 * (an IPv4-mapped IPv6 address included), IPv6 lowercased and compressed as
 * RFC 5952 writes it (the longest run of two or more zero groups becomes
 * `::`, the first when tied). Null for anything that is not an IP address.
 */
export function canonicalIp(raw: string): string | null {
  const parsed = parseIpAddress(raw)
  if (!parsed) return null
  if (parsed.family === 4) return ipv4String(parsed.value)
  if (parsed.value >> 32n === 0xffffn) return ipv4String(parsed.value & 0xffffffffn)
  return ipv6String(parsed.value)
}

/** `64:ff9b::/96`, the well-known NAT64 prefix (RFC 6052), as its top 96 bits. */
const NAT64_WELL_KNOWN_PREFIX = 0x0064ff9b0000000000000000n

/**
 * The key for "one visitor" in a per-visitor limit: an IPv4 address as it
 * is, an IPv6 address as its /64 (`2001:db8:1:2::/64`), since one household
 * or phone network is given a whole /64 and can rotate through it. An
 * address in the well-known NAT64 prefix `64:ff9b::/96` stands for the IPv4
 * address in its last 32 bits, so it is keyed on that address, as an
 * IPv4-mapped one is; otherwise every IPv4 site reached through NAT64 would
 * share one /64. Null for anything that is not an IP address.
 */
export function visitorIpKey(raw: string): string | null {
  const canonical = canonicalIp(raw)
  if (canonical === null || !canonical.includes(':')) return canonical
  const parsed = parseIpAddress(canonical)
  if (!parsed) return null
  if (parsed.value >> 32n === NAT64_WELL_KNOWN_PREFIX) return ipv4String(parsed.value & 0xffffffffn)
  return `${ipv6String(maskAddress(parsed.value, 64, 128))}/64`
}

/** RFC 5952 text for a 128-bit IPv6 value. */
function ipv6String(value: bigint): string {
  const groups: number[] = []
  for (let shift = 112n; shift >= 0n; shift -= 16n) groups.push(Number((value >> shift) & 0xffffn))
  let bestStart = -1
  let bestLength = 0
  for (let i = 0; i < 8; ) {
    if (groups[i] !== 0) { i++; continue }
    let end = i
    while (end < 8 && groups[end] === 0) end++
    if (end - i > bestLength) { bestStart = i; bestLength = end - i }
    i = end
  }
  const hex = groups.map((group) => group.toString(16))
  if (bestLength < 2) return hex.join(':')
  return `${hex.slice(0, bestStart).join(':')}::${hex.slice(bestStart + bestLength).join(':')}`
}

function ipv4String(value: bigint): string {
  return [24n, 16n, 8n, 0n].map((shift) => Number((value >> shift) & 0xffn)).join('.')
}

function maskAddress(value: bigint, prefixBits: number, totalBits: number): bigint {
  if (prefixBits === 0) return 0n
  const hostBits = BigInt(totalBits - prefixBits)
  return (value >> hostBits) << hostBits
}

function parseTrustedProxyRange(rawEntry: string): TrustedProxyRange {
  const entry = rawEntry.trim()
  if (!entry) throw new Error('Trusted proxy CIDR cannot be empty')

  const parts = entry.split('/')
  if (parts.length > 2) throw new Error(`Invalid trusted proxy CIDR "${entry}"`)
  const parsed = parseIpAddress(parts[0] ?? '')
  if (!parsed) throw new Error(`Invalid trusted proxy address "${entry}"`)

  const totalBits = parsed.family === 4 ? 32 : 128
  const prefixBits = parts[1] === undefined ? totalBits : Number(parts[1])
  if (!Number.isInteger(prefixBits) || prefixBits < 0 || prefixBits > totalBits) {
    throw new Error(`Invalid trusted proxy CIDR prefix "${entry}"`)
  }

  return {
    raw: entry,
    family: parsed.family,
    base: maskAddress(parsed.value, prefixBits, totalBits),
    prefixBits,
    totalBits,
  }
}

function trustedProxyRangeContains(range: TrustedProxyRange, rawIp: string): boolean {
  const parsed = parseIpAddress(rawIp)
  if (!parsed || parsed.family !== range.family) return false
  return maskAddress(parsed.value, range.prefixBits, range.totalBits) === range.base
}

function isTrustedProxyPeer(rawIp: string): boolean {
  return trustedProxyRanges.some((range) => trustedProxyRangeContains(range, rawIp))
}

/**
 * Called once per request at the `Bun.serve` fetch boundary, before any
 * handler logic runs. Strips any inbound copy of the synthetic headers
 * (defense against spoofing) and stamps the real socket peer address that
 * Bun surfaces via `server.requestIP(req)`.
 *
 * This is how `clientIp(req)` can return a real address in dev or any
 * self-hosted deployment that isn't fronted by a proxy setting
 * `X-Forwarded-For`.
 */
export function stampSocketIp(req: Request, address: string | null): void {
  req.headers.delete(BUN_SOCKET_IP_HEADER)
  req.headers.delete(PRIVATE_SITE_HEADER)
  if (address) req.headers.set(BUN_SOCKET_IP_HEADER, address)
}

/**
 * The proxy must replace X-Forwarded-For with its immediate client's IP.
 * Consume it here so TCP proxy chain rules can never run on a Unix request.
 */
export function stampUnixSocketIp(req: Request, trustProxy: boolean): void {
  const raw = trustProxy ? req.headers.get('x-forwarded-for') : null
  req.headers.delete('x-forwarded-for')
  // Reject ports, scope IDs, bracketed addresses and lists before normalizing.
  stampSocketIp(req, raw && !raw.includes('%') && isIP(raw) ? canonicalIp(raw) : null)
}

/**
 * Mark a request from the private site listener, after its peer is stamped. It
 * has no peer address, but `privateSiteRequest` has already checked that it is
 * addressed to a loopback host, and only the site's own tunnel reaches it.
 */
export function stampPrivateSite(req: Request): void {
  req.headers.set(PRIVATE_SITE_HEADER, '1')
}

/** Whether the request arrived on the private site listener. */
export function isPrivateSiteRequest(req: Request): boolean {
  return req.headers.has(PRIVATE_SITE_HEADER)
}

/**
 * Whether the browser says this request came from another site (a link or a
 * form on another page). `Sec-Fetch-Site` is set by the browser and cannot be
 * changed by page script; a request without it (an old browser, a script
 * client) is not treated as coming from another site.
 */
export function isCrossSiteFetch(req: Request): boolean {
  const fetchSite = req.headers.get('sec-fetch-site')
  return fetchSite !== null && fetchSite !== 'same-origin' && fetchSite !== 'none'
}

/**
 * Best-effort client IP.
 *
 *   1. If the socket peer is a configured trusted proxy, walk
 *      `X-Forwarded-For` right-to-left and return the nearest untrusted IP.
 *      That avoids trusting a spoofed leftmost value preserved by the proxy.
 *      Entries written as `host:port` / `[v6]:port` are read without the
 *      port; an entry that holds no address stops the walk at the nearest
 *      trusted hop (never past it).
 *   2. Otherwise ignore forwarding headers and fall back to the synthetic
 *      `x-bun-socket-ip` header that `stampSocketIp` writes from
 *      `server.requestIP(req)`. That covers dev (`bun run dev`) and any
 *      self-hosted deployment without a fronting proxy.
 *   3. If neither is available, return `null` — audit/activity logs render
 *      this as "unknown" rather than persisting a fake address.
 */
export function clientIp(req: Request): string | null {
  const socketIp = req.headers.get(BUN_SOCKET_IP_HEADER)
  if (!socketIp) return null

  const forwardedFor = req.headers.get('x-forwarded-for')
  if (!forwardedFor || !isTrustedProxyPeer(socketIp)) return socketIp

  // Right to left: each entry was written by the hop to its right, the
  // rightmost by the socket peer. The nearest hop that is not a trusted
  // proxy is the client. An entry that cannot be read ends the walk at the
  // last trusted hop: nothing to its left can be vouched for, and skipping
  // it would hand the answer to whatever the client wrote further left.
  let nearestTrustedHop = socketIp
  const chain = forwardedFor.split(',')
  for (let i = chain.length - 1; i >= 0; i--) {
    const address = forwardedAddress(chain[i]?.trim() ?? '')
    if (address === null) return nearestTrustedHop
    if (!isTrustedProxyPeer(address)) return address
    nearestTrustedHop = address
  }
  return nearestTrustedHop
}

/**
 * The address in one `X-Forwarded-For` entry, normalised, or null when the
 * entry holds none. Some proxies (Azure Application Gateway, IIS ARR) write
 * their client as `host:port`, or `[v6]:port`; the port is dropped. A bare
 * IPv6 address has colons of its own and is never read as `host:port`.
 */
function forwardedAddress(entry: string): string | null {
  const bracketed = /^\[([^\]]+)\](?::(\d{1,5}))?$/.exec(entry)
  const ipv4WithPort = /^(\d{1,3}(?:\.\d{1,3}){3}):(\d{1,5})$/.exec(entry)
  const host = bracketed?.[1] ?? ipv4WithPort?.[1] ?? entry
  const port = bracketed?.[2] ?? ipv4WithPort?.[2]
  if (port !== undefined && (Number(port) < 1 || Number(port) > 65535)) return null
  // Validate the wire representation before normalising mapped IPv6 to IPv4.
  const family = isIP(host)
  if (!family || (bracketed && family !== 6)) return null
  return canonicalIp(host)
}
