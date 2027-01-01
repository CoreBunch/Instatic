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
import { handleMcpHttp } from './server/ai/mcp/transports/http'
import { createBearerConnection } from './server/ai/mcp/connectors/store'
import { generatePersonalAccessToken } from './server/ai/mcp/connectors/token'
import { hashOpaqueToken } from './server/oauth/secrets'
import { createSqliteClient } from './server/db/sqlite'
import { sqliteMigrations } from './server/db/migrations-sqlite'
import { runMigrations } from './server/db/runMigrations'

const db = createSqliteClient(':memory:')
await runMigrations(db, sqliteMigrations)
await db\`
  insert into users (id, email, email_normalized, display_name, password_hash, role_id)
  values ('user', 'user@example.com', 'user@example.com', 'User', 'x', 'owner')
\`
const token = generatePersonalAccessToken()
await createBearerConnection(db, {
  userId: 'user', label: 'L', capabilities: ['ai.chat', 'site.read'], tokenHash: await hashOpaqueToken(token),
})

const server = Bun.serve({
  port: 0,
  idleTimeout: 0,
  async fetch(req) {
    const { pathname } = new URL(req.url)
    if (pathname === '/events') return handlePluginEventsStream(req)
    if (pathname === '/bridge') return new Response(createEditorBridgeStream('user', 'site', req.signal))
    if (pathname === '/_instatic/mcp') return handleMcpHttp(req, db)
    await Bun.sleep(300)
    return new Response('page')
  },
})
const events = await fetch(new URL('/events', server.url))
const bridge = await fetch(new URL('/bridge', server.url))
const mcp = await fetch(new URL('/_instatic/mcp', server.url), {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
    Authorization: 'Bearer ' + token,
    'MCP-Protocol-Version': '2026-07-28',
    'Mcp-Method': 'subscriptions/listen',
  },
  body: JSON.stringify({
    jsonrpc: '2.0', id: 1, method: 'subscriptions/listen',
    params: {
      notifications: {},
      _meta: {
        'io.modelcontextprotocol/protocolVersion': '2026-07-28',
        'io.modelcontextprotocol/clientInfo': { name: 'test', version: '0' },
        'io.modelcontextprotocol/clientCapabilities': {},
      },
    },
  }),
})
const listen = await mcp.text()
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
  pending, drained, listen, page: await page, late, registered: hasEditorBridge('user', 'site'), left: server.pendingRequests,
}))
process.exit(0)
`

test('a shutdown ends endless streams at once and lets a loading page finish', async () => {
  const child = Bun.spawn([process.execPath, '-e', script], { cwd: root, stdout: 'pipe', stderr: 'inherit' })
  const result = JSON.parse(await new Response(child.stdout).text())
  // An MCP client has nothing to wait for, as the tool list never changes, so its stream ends at once.
  // If one ever stays open, `drainRequests` has to end it too.
  expect(result.listen).toContain('"resultType":"complete"')
  expect(result).toMatchObject({ pending: 3, page: 'page', registered: false, left: 0 })
  expect(result.drained).toBeGreaterThan(200)
  expect(result.drained).toBeLessThan(3000)
}, 20_000)
