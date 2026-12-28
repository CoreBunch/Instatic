/**
 * Exercise the release archive, outside the checkout and without any installed
 * modules in the server's working directory. Call with the tagged version.
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { createConnection, createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { strToU8, zipSync } from 'fflate'
import { assertOk, readEnvelope } from '@core/http'
import { safeParseJson } from '@core/utils/jsonValidate'
import { Type } from '@core/utils/typeboxHelpers'
import { hostTarget } from './lib/serverArtifactTargets'
import { checkCollaboration, checkForm, checkMembers, publishFixture } from './lib/serverArtifactSite'

function pluginPackage(): FormData {
  const permissions = ['cms.routes', 'cms.routes.public']
  const archive = zipSync({
    'plugin.json': strToU8(JSON.stringify({
      id: 'release.smoke', name: 'Release smoke', version: '1.0.0', apiVersion: 1,
      permissions, entrypoints: { server: 'server.js' }, resources: [], adminPages: [],
    })),
    'server.js': strToU8(`export function activate(api) {
      api.cms.routes.public.get('/probe', () => ({ active: true }))
    }`),
  })
  const form = new FormData()
  form.set('file', new File([Uint8Array.from(archive)], 'plugin.zip', { type: 'application/zip' }))
  form.set('grantedPermissions', JSON.stringify(permissions))
  return form
}

async function exercise(origin: string, version: string, token: string, unix?: string): Promise<void> {
  const info = await fetch(origin + '/_instatic/manager/v1/info', {
    unix,
    headers: { authorization: `Bearer ${token}` },
  })
  await readEnvelope(info, Type.Object({
    version: Type.Literal(version), needsSetup: Type.Literal(true), empty: Type.Literal(true), firstCopy: Type.Null(),
  }), 'Bad instance')

  const credentials = { email: 'owner@example.test', password: crypto.randomUUID() }
  function request(path: string, data?: unknown, cookie = '', method = data === undefined ? 'GET' : 'POST') {
    const form = data instanceof FormData
    return fetch(origin + path, {
      unix,
      method, redirect: 'error',
      headers: { origin, cookie, ...(!form && data ? { 'content-type': 'application/json' } : {}) },
      body: form ? data : JSON.stringify(data),
    })
  }
  let cookie = ''
  async function post(path: string, data: FormData | Record<string, string>): Promise<Response> {
    const response = await request('/admin/api/cms/' + path, data, cookie)
    await assertOk(response, path)
    if (path === 'login' || path === 'auth/step-up') {
      cookie = response.headers.get('set-cookie')?.split(';')[0] ?? ''
      assert(cookie, 'Missing session cookie')
    }
    return response
  }
  await post('setup', { siteName: 'Release smoke', ...credentials })
  await post('login', credentials)
  await post('auth/step-up', { password: credentials.password })

  // A 96px PNG produces a 64px WebP and an intrinsic-size WebP. The server
  // still accepts the original if the native image worker cannot start.
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAGAAAABgCAMAAADVRocKAAAAA1BMVEX/pQDKkkGbAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAIElEQVRoge3BgQAAAADDoPlTX+AIVQEAAAAAAAAAAHQNJGAAAbenHgoAAAAASUVORK5CYII=', 'base64')
  const media = new FormData()
  media.set('file', new File([png], 'fixture.png', { type: 'image/png' }))
  await readEnvelope(await post('media', media), Type.Object({
    asset: Type.Object({ variants: Type.Array(Type.Object({ format: Type.Literal('webp') }), { minItems: 2 }) }),
  }), 'Missing image variants')

  await post('plugins/package', pluginPackage())
  await readEnvelope(await fetch(origin + '/_instatic/plugins/release.smoke/probe', { unix }),
    Type.Object({ active: Type.Literal(true) }), 'Plugin worker did not answer')
  const table = await publishFixture(request, cookie)
  await checkForm(request, cookie, table)
  await checkMembers(request, cookie)
  await checkCollaboration(origin, cookie)
  await assertOk(await fetch(origin + '/', { unix }), 'Missing published homepage')
  await assertOk(await fetch(origin + '/admin/', { unix }), 'Missing admin app')
}

async function smoke(dir: string, version: string): Promise<void> {
  const platform = hostTarget()
  const name = `instatic-server-${version}-${platform}`
  const archive = resolve('.tmp/server-artifacts', name + '.tar.gz')
  execFileSync('tar', ['-xzf', archive, '-C', dir])
  const root = join(dir, name)
  const manifest = safeParseJson(await Bun.file(join(root, 'manifest.json')).text(), Type.Object({
    name: Type.Literal('instatic-server'), version: Type.Literal(version), platform: Type.Literal(platform),
    unixSocket: Type.Literal(process.platform === 'linux'),
  }))
  if (!manifest.ok) throw manifest.error

  const host = '127.0.0.1'
  // Keep the TCP port occupied on Linux. The CMS must serve only its Unix
  // socket. Bridge the WebSocket client, which cannot dial Unix directly.
  const unix = manifest.value.unixSocket ? join(dir, 'cms.sock') : undefined
  const listener = createServer(client => {
    if (!unix) return client.destroy()
    const upstream = createConnection(unix)
    client.on('error', () => upstream.destroy())
    upstream.on('error', () => client.destroy())
    client.pipe(upstream).pipe(client)
  })
  listener.listen(0, host)
  await once(listener, 'listening')
  listener.unref()
  const address = listener.address()
  assert(address && typeof address !== 'string')
  const port = String(address.port)
  if (!unix) listener.close()
  const origin = `http://${host}:${port}`
  const token = crypto.randomUUID()
  const server = Bun.spawn([join(root, platform === 'windows-x64' ? 'instatic-server.exe' : 'instatic-server')], {
    cwd: dir,
    env: {
      HOST: host, PORT: port, PUBLIC_ORIGIN: origin, INSTATIC_MANAGER_TOKEN: token,
      NODE_ENV: 'development', INSTATIC_SECRET_KEY: randomBytes(32).toString('base64'),
      ...(unix ? { INSTATIC_SOCKET: unix } : {}),
      DATABASE_URL: 'sqlite:./site.db', UPLOADS_DIR: './uploads', STATIC_DIR: join(root, 'dist'), TMPDIR: dir,
    },
    stdout: 'inherit', stderr: 'inherit',
  })
  try {
    const deadline = Date.now() + 30_000
    while (true) {
      if (server.exitCode !== null) throw new Error(`Server exited during startup (${server.exitCode})`)
      if (Date.now() >= deadline) throw new Error('Server did not start')
      if ((await fetch(origin + '/health', { unix, signal: AbortSignal.timeout(1000) }).catch(() => null))?.ok) break
      await Bun.sleep(200)
    }
    await exercise(origin, version, token, unix)
  } finally {
    if (unix) listener.close()
    server.kill()
    await server.exited
  }
}

const version = Bun.argv[2]
if (!version) throw new Error('Expected the server release version')
const dir = await mkdtemp(join(tmpdir(), 'instatic-artifact-'))
try {
  await smoke(dir, version)
} finally {
  await rm(dir, { recursive: true, force: true })
}
