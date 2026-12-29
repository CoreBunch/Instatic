import { expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { loadCaddyfile, proxyService } from '../src/proxy'

test('reload uses a valid HTTP host over the private socket and rejects errors and redirects', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'reload-'))
  const unix = join(dir, 'admin.sock')
  let status = 200
  const server = Bun.serve({
    unix,
    async fetch(req) {
      expect(req.headers.get('host')).toBe('localhost')
      expect(req.method).toBe('POST')
      expect(new URL(req.url).pathname).toBe('/load')
      expect(req.headers.get('content-type')).toBe('text/caddyfile')
      expect(await req.text()).toBe('fixture')
      return new Response(null, { status, headers: { location: '/other' } })
    },
  })
  try {
    expect(proxyService).toContain('ExecReload=/usr/local/bin/instatic proxy-reload')
    await loadCaddyfile(unix, 'fixture')
    for (status of [302, 400, 500]) await expect(loadCaddyfile(unix, 'fixture')).rejects.toThrow()
  } finally {
    server.stop(true)
    rmSync(dir, { recursive: true, force: true })
  }
})
