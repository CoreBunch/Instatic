import { afterEach, expect, test } from 'bun:test'
import { existsSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { caddyfile } from '../../src/domains'

// The distribution package, as on every supported host.
const caddy = process.env.CADDY_BIN ?? '/usr/bin/caddy'
const withCaddy = test.skipIf(!existsSync(caddy))
const port = 18080
const cleanup: (() => unknown)[] = []
afterEach(async () => {
  for (const step of cleanup.splice(0).reverse()) await step()
})

/** The real routes of one site, on a plain local port and with its sockets in a private directory. */
async function proxy() {
  const dir = mkdtempSync(join(tmpdir(), 'proxy-'))
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }))
  const all = caddyfile([{ id: 'shop', hostname: 'shop.example.org' }])
  const routes = /\nhttps:\/\/shop\.example\.org (\{[^]*?\n\})\n/.exec(all)![1]!
  const file = join(dir, 'Caddyfile')
  writeFileSync(
    file,
    `{\n\tadmin off\n\tauto_https off\n}\nhttp://:${port} ${routes.replaceAll('/run/instatic-shop', dir)}\n`
  )
  const child = Bun.spawn([caddy, 'run', '--config', file, '--adapter', 'caddyfile'], {
    stdout: 'ignore',
    stderr: 'ignore',
    env: { HOME: dir, PATH: '/usr/bin:/bin' },
  })
  cleanup.push(async () => {
    child.kill()
    await child.exited
  })
  const url = `http://127.0.0.1:${port}`
  for (let n = 0; n < 100; n++) {
    try {
      await (await fetch(url + '/_instatic/manager')).text()
      return { dir, url }
    } catch {
      await Bun.sleep(50)
    }
  }
  throw new Error('The web server did not start')
}

withCaddy('a page view that reached the site is never repeated', async () => {
  const { dir, url } = await proxy()
  let visits = 0
  const site = Bun.listen({
    unix: join(dir, 'cms.sock'),
    socket: {
      data(socket) {
        visits++
        socket.terminate()
      },
    },
  })
  cleanup.push(() => site.stop(true))
  // The other methods pass the gate first, which this site keeps open.
  const gate = Bun.serve({ unix: join(dir, 'gate.sock'), fetch: () => new Response('ok') })
  cleanup.push(() => gate.stop(true))
  // curl sends any method, which fetch does not.
  const methods = ['GET', 'POST', 'DELETE', 'NONE']
  for (const method of methods) {
    const child = Bun.spawn(['curl', '-s', '-o', '/dev/null', '-w', '%{http_code}', '-X', method, url + '/crash'])
    expect(await new Response(child.stdout).text()).toBe('502')
  }
  await Bun.sleep(500)
  expect(visits).toBe(methods.length)
})

withCaddy('visitors of a restarting site wait, and keep what they send', async () => {
  const { dir, url } = await proxy()
  const body = 'x'.repeat(300_000)
  const answers = [fetch(url + '/page'), fetch(url + '/form', { method: 'POST', body })]
  await Bun.sleep(1000)
  const site = Bun.serve({
    unix: join(dir, 'cms.sock'),
    fetch: async (req) => new Response(req.method + ' ' + (await req.text()).length),
  })
  cleanup.push(() => site.stop(true))
  symlinkSync('cms.sock', join(dir, 'gate.sock'))
  const [page, form] = await Promise.all(answers.map(async (answer) => (await answer).text()))
  expect(page).toBe('GET 0')
  expect(form).toBe('POST ' + body.length)
})
