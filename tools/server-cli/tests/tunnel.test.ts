import { expect, test } from 'bun:test'
import { join } from 'node:path'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { createServer } from 'node:net'
import { once } from 'node:events'

const modulePath = join(import.meta.dir, '../src/tunnel.ts')
const code = 'import {deviceInput, relay} from ' + JSON.stringify(modulePath) + `
import {createConnection} from 'node:net'
import {once} from 'node:events'
const input=await deviceInput()
if (input.streaming) {
  const socket=createConnection(process.argv[1])
  await once(socket,'connect')
  await relay(socket,()=>true)
} else {
  console.log(input.request.action)
}
`

test('a normal JSON command accepts a trailing newline and finishes at EOF', async () => {
  const proc = Bun.spawn([process.execPath, '-e', code], { stdin: Buffer.from('{"action":"health"}\n') })
  expect((await new Response(proc.stdout).text()).trim()).toBe('health')
  expect(await proc.exited).toBe(0)
})

test('the device stream relays binary bytes in both directions without awaiting SSH EOF', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'site-'))
  const path = join(dir, 'test.sock')
  const server = createServer(socket => socket.pipe(socket))
  server.listen(path)
  await once(server, 'listening')
  const proc = Bun.spawn([process.execPath, '-e', code, path], { stdin: 'pipe', stderr: 'inherit' })
  try {
    const reader = proc.stdout.getReader()
    proc.stdin.write('{"action":"tunnel"}\0')
    await proc.stdin.flush()
    expect(Buffer.from((await reader.read()).value!).toString()).toBe('OK\n')
    const data = Buffer.alloc(512000, 231)
    proc.stdin.write(data)
    await proc.stdin.flush()
    let offset = 0
    while (offset < data.length) {
      const { value, done } = await reader.read()
      expect(done).toBe(false)
      expect(Buffer.compare(data.subarray(offset, offset + value!.length), value!)).toBe(0)
      offset += value!.length
    }
    await proc.stdin.end()
    expect(await proc.exited).toBe(0)
  } finally {
    proc.kill()
    server.close()
    rmSync(dir, { force: true, recursive: true })
  }
})

test('server disconnect ends the relay even with SSH input open', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'site-'))
  const path = join(dir, 'test.sock')
  const server = createServer(socket => socket.once('data', () => socket.end('closed')))
  server.listen(path)
  await once(server, 'listening')
  const proc = Bun.spawn([process.execPath, '-e', code, path], { stdin: 'pipe', stderr: 'inherit' })
  try {
    const reader = proc.stdout.getReader()
    proc.stdin.write('{"action":"tunnel"}\0')
    await proc.stdin.flush()
    expect(Buffer.from((await reader.read()).value!).toString()).toBe('OK\n')
    proc.stdin.write('open')
    await proc.stdin.flush()
    expect(Buffer.from((await reader.read()).value!).toString()).toBe('closed')
    expect(await Promise.race([proc.exited, Bun.sleep(2000)])).toBe(0)
  } finally {
    proc.kill()
    server.close()
    rmSync(dir, { force: true, recursive: true })
  }
})
