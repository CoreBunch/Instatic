/**
 * The origin that links in emails are built from.
 *
 * A link is built from the configured public origin, never from the
 * request's `Host` header, so a forged Host cannot aim a reset link at
 * someone else's server. Without a configured origin, links are only built
 * for a loopback request (local development) or one on the private site
 * listener, which only the site's own tunnel reaches.
 */
import { clientIp, configuredPublicOrigin, isPrivateSiteRequest } from '../auth/security'

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]'])
const LOOPBACK_PEERS = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1'])

/** The origin links in emails use, or null when none can be trusted. */
export function mailLinkOrigin(req: Request): string | null {
  const configured = configuredPublicOrigin()
  if (configured) return configured
  // No configured origin: only a request that really came from this machine
  // may use its own address. A remote caller sending `Host: localhost` must
  // not get links built at all, and neither may one whose address is unknown:
  // behind a Unix socket that is any visitor the proxy let through.
  const peer = clientIp(req)
  const local = isPrivateSiteRequest(req) || (peer !== null && LOOPBACK_PEERS.has(peer))
  if (!local) return null
  const url = new URL(req.url)
  return LOOPBACK_HOSTS.has(url.hostname) ? url.origin : null
}
