import { test, expect } from 'bun:test'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { frameArchive } from '../src/download'

test('large and uneven inputs produce an exact sequence of bounded binary frames', async () => {
  const payload = Buffer.alloc(3 * 1024 * 1024 + 53, 0xa5)
  const wire: Buffer[] = []
  async function* input() {
    yield Buffer.alloc(0)
    yield payload.subarray(0, 8)
    yield payload.subarray(8)
  }
  const result = await frameArchive(input(), async (data) => {
    wire.push(data)
  })
  expect(result).toEqual({
    bytes: payload.length,
    sha256: createHash('sha256').update(payload).digest('hex'),
  })
  const recovered: Buffer[] = []
  for (let i = 0; i < wire.length; i += 2) {
    expect(wire[i]!.length).toBe(4)
    const length = wire[i]!.readUInt32BE()
    expect(length).toBeGreaterThan(0)
    expect(length).toBeLessThanOrEqual(1024 * 1024)
    expect(wire[i + 1]!.length).toBe(length)
    recovered.push(wire[i + 1]!)
  }
  expect(Buffer.concat(recovered).equals(payload)).toBe(true)
  await expect(
    frameArchive(input(), async () => {
      throw new Error('closed')
    })
  ).rejects.toThrow('closed')
})

test('the actual stdout writer preserves order across a full pipe', async () => {
  const child = Bun.spawn(
    [
      process.execPath,
      '-e',
      `import {frameArchive,writeBlock} from './src/download'
 async function* input(){for(let i=1;i<=16;i++)yield Buffer.alloc(550013,i)}
 await frameArchive(input(),writeBlock)
 await writeBlock(Buffer.alloc(4))`,
    ],
    { cwd: join(import.meta.dir, '..'), stdout: 'pipe', stderr: 'ignore' }
  )
  await Bun.sleep(125)
  const data = Buffer.from(await new Response(child.stdout).arrayBuffer())
  expect(await child.exited).toBe(0)
  let cursor = 0
  for (let i = 1; i <= 16; i++) {
    const length = data.readUInt32BE(cursor)
    expect(length).toBe(550013)
    cursor += 4
    expect(data.subarray(cursor, cursor + length).equals(Buffer.alloc(length, i))).toBe(true)
    cursor += length
  }
  expect(data.readUInt32BE(cursor)).toBe(0)
  expect(data.length).toBe(cursor + 4)
})
