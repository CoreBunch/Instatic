/**
 * Port selection for the local dev and start scripts.
 *
 * A port counts as taken when any loopback or wildcard address refuses the
 * bind. Probing one address is not enough: macOS lets a wildcard bind succeed
 * while Vite holds the same port on 127.0.0.1, so a single probe reports a
 * busy port as free.
 */

const PROBE_HOSTS = ['0.0.0.0', '127.0.0.1', '::', '::1'] as const

/** How many ports past the preferred one `findFreePort` tries. */
const SEARCH_SPAN = 100

function errorCode(err: unknown): string | undefined {
  if (typeof err !== 'object' || err === null || !('code' in err)) return undefined
  return typeof err.code === 'string' ? err.code : undefined
}

function bindRefused(hostname: string, port: number): boolean {
  try {
    const probe = Bun.serve({ hostname, port, fetch: () => new Response() })
    probe.stop(true)
    return false
  } catch (err) {
    if (errorCode(err) === 'EADDRINUSE') return true
    // A machine without IPv6 cannot bind `::` at all; that says nothing about
    // whether the port is in use.
    if (hostname.includes(':')) return false
    throw err
  }
}

export function isPortFree(port: number): boolean {
  return !PROBE_HOSTS.some((hostname) => bindRefused(hostname, port))
}

/**
 * The first free port from `preferred` upwards, skipping `reserved` (ports this
 * run has already handed to another process). Throws when the whole span is
 * taken.
 */
export function findFreePort(preferred: number, reserved: ReadonlySet<number> = new Set()): number {
  for (let port = preferred; port < preferred + SEARCH_SPAN && port <= 65535; port++) {
    if (reserved.has(port)) continue
    if (isPortFree(port)) return port
  }
  throw new Error(`No free port between ${preferred} and ${preferred + SEARCH_SPAN - 1}.`)
}
