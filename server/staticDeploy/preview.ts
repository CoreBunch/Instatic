import { lstat } from 'node:fs/promises'
import { join } from 'node:path'
import { safeRelativePath } from './paths'

// A separate origin lets absolute asset URLs work without mounting exported
// scripts under the authenticated admin application.
export async function servePreview(site: string, req: Request): Promise<Response> {
  const headers = {
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
  }
  const host = req.headers.get('host') ?? new URL(req.url).host
  if (!/^(localhost|127\.0\.0\.1)(:\d+)?$/i.test(host)) return new Response(null, { status: 403, headers })
  if (!['GET', 'HEAD'].includes(req.method)) return new Response(null, { status: 405, headers })
  try {
    if (!(await lstat(site)).isDirectory()) return new Response(null, { status: 404, headers })
    const path = decodeURIComponent(new URL(req.url).pathname).slice(1).replace(/\/$/, '')
    if (path) safeRelativePath(path)
    const candidates = path ? [path, path + '.html', path + '/index.html'] : ['index.html']
    for (const candidate of candidates) {
      let file = site
      for (const segment of candidate.split('/')) {
        file = join(file, segment)
        const stat = await lstat(file).catch(() => null)
        if (!stat || stat.isSymbolicLink()) break
        if (file === join(site, candidate) && stat.isFile()) {
          return new Response(Bun.file(file), { headers })
        }
      }
    }
  } catch (_err) {
    // Invalid escapes and prohibited paths look like missing files.
  }
  return new Response('Not found', { status: 404, headers })
}

export function startPreview(site: string, hostname: string, port: number) {
  return Bun.serve({
    hostname, port, development: false,
    fetch: (req) => servePreview(site, req),
  })
}
