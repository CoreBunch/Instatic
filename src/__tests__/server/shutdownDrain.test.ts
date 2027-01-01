/**
 * An open admin tab holds streams that never end by themselves. A restart must
 * not wait for them, but it does wait for a page that is still loading.
 * `drainRequests` ends them for good, so this runs in a process of its own.
 */
import { expect, test } from 'bun:test'
import { join } from 'node:path'

const root = join(import.meta.dir, '../../..')

const script = `
import { drainRequests } from './server/shutdown'
import { handlePluginEventsStream } from './server/handlers/cms/plugins/events'
import { createEditorBridgeStream, hasEditorBridge } from './server/ai/mcp/editorBridge'

const server = Bun.serve({
  port: 0,
  idleTimeout: 0,
  async fetch(req) {
    const { pathname } = new URL(req.url)
    if (pathname === '/events') return handlePluginEventsStream(req)
    if (pathname === '/bridge') return new Response(createEditorBridgeStream('user', 'site', req.signal))
    await Bun.sleep(300)
    return new Response('page')
  },
})
const events = await fetch(new URL('/events', server.url))
const bridge = await fetch(new URL('/bridge', server.url))
const page = fetch(new URL('/page', server.url)).then((res) => res.text())
await Bun.sleep(50)
const pending = server.pendingRequests
const start = performance.now()
await drainRequests([server])
const drained = performance.now() - start
await events.text()
await bridge.text()
const late = await new Response(createEditorBridgeStream('user', 'site', new AbortController().signal)).text()
console.log(JSON.stringify({
  pending, drained, page: await page, late, registered: hasEditorBridge('user', 'site'), left: server.pendingRequests,
}))
process.exit(0)
`

test('a shutdown ends open admin streams at once and lets a loading page finish', async () => {
  const child = Bun.spawn([process.execPath, '-e', script], { cwd: root, stdout: 'pipe', stderr: 'inherit' })
  const result = JSON.parse(await new Response(child.stdout).text())
  expect(result).toMatchObject({ pending: 3, page: 'page', registered: false, left: 0 })
  expect(result.drained).toBeGreaterThan(200)
  expect(result.drained).toBeLessThan(3000)
}, 20_000)
