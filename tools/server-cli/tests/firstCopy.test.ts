import { test, expect } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { transfer } from '../src/firstCopy'
import { readCopyRequest } from '../src/firstCopyProtocol'

const host = 'a'.repeat(64)
const identity = 'b'.repeat(64)
const operation = 'c'.repeat(32)
const fingerprint = 'd'.repeat(16)
const id = 'tr_' + 'e'.repeat(24)
const version = '1.0.0'
const database = { sizeBytes: 1234, sha256: host }
const path = 'media/50%?#.txt'
const body = {
  source: { version: version + '+local', migrations: [], secretKeyFingerprint: fingerprint },
  database,
  files: [{ ...database, path }],
  allowSecretKeyMismatch: false,
}
const input = (verb: string, value: unknown, raw = '') =>
  readCopyRequest(verb, new Blob([JSON.stringify({ host, identity, body: value }) + '\n' + raw]).stream())

test('first-copy only accepts bounded, unambiguous frames with matching-key policy', async () => {
  for (const verb of ['snapshot', 'GET', 'info\n', 'login-links'])
    await expect(input(verb, null)).rejects.toThrow()
  for (const file of ['../test', '/etc', 'a//b', './file', 'a\\b', 'a\0b', 'a/../b']) {
    await expect(input('chunk', { id, path: file, offset: 0 }, 'x')).rejects.toThrow()
    await expect(input('open', { ...body, files: [{ ...database, path: file }] })).rejects.toThrow()
  }
  for (const invalid of [
    { ...body, allowSecretKeyMismatch: true },
    { ...body, firstCopyOperation: operation },
    { ...body, source: { ...body.source, secretKeyFingerprint: null } },
  ])
    await expect(input('open', invalid)).rejects.toThrow()
  await expect(input('chunk', { id, path: null, offset: -1 }, 'x')).rejects.toThrow()
  await expect(input('chunk', { id, path: null, offset: 0 })).rejects.toThrow()
  await expect(input('chunk', { id, path, offset: 0 }, 'x'.repeat(8388609))).rejects.toThrow()
  await expect(input('info', null, 'extra')).rejects.toThrow()
  await expect(input('commit', { id, restart: false })).rejects.toThrow()
  await expect(input('abort', { id: '../snapshots' })).rejects.toThrow()
  await expect(readCopyRequest('info', new Blob(['{}']).stream())).rejects.toThrow()
  const message = await input('chunk', { id, path: null, offset: 1 }, 'a\n\0b')
  expect(message.raw).toEqual(Buffer.from('a\n\0b'))
})

test('first-copy binds the receipt, validates Manager state and resumes a lost commit over Unix', async () => {
  const dir = mkdtempSync('/tmp/first-copy-')
  const unix = join(dir, 'cms.sock')
  const token = crypto.randomUUID()
  const summary = {
    id,
    expiresAt: new Date().toISOString(),
    firstCopyOperation: operation,
    committed: false,
  }
  const fresh = {
    apiVersion: 1,
    version,
    database: { kind: 'postgres', sizeBytes: 0 },
    uploads: { sizeBytes: 0, fileCount: 0 },
    firstCopy: null,
    empty: true,
    needsSetup: true,
    pendingRestore: false,
    restoreError: null,
    transfer: null,
    secretKeyFingerprint: fingerprint,
    privateValue: token,
  }
  let info: unknown = fresh
  let commits = 0
  let restarts = 0
  let calls = 0
  const server = Bun.serve({
    unix,
    async fetch(req) {
      calls++
      if (req.headers.get('authorization') !== 'Bearer ' + token) return new Response(null, { status: 401 })
      const route = new URL(req.url)
      const endpoint = req.method + ' ' + route.pathname + route.search
      const root = '/_instatic/manager/v1/'
      if (endpoint === 'GET ' + root + 'info') return Response.json(info)
      if (endpoint === 'POST ' + root + 'transfers') {
        expect(await req.json()).toEqual({ ...body, firstCopyOperation: operation })
        info = { ...fresh, transfer: summary }
        return Response.json({ ...summary, chunkBytes: 8, missing: [path] }, { status: 201 })
      }
      const base = root + 'transfers/' + id
      if (endpoint === 'PUT ' + base + '/files/media/50%25%3F%23.txt?offset=0') {
        expect(await req.text()).toBe('hello')
        return Response.json(
          { error: 'offset-mismatch', receivedBytes: 5, message: token },
          { status: 409 }
        )
      }
      if (endpoint === 'POST ' + base + '/commit') {
        commits++
        expect(await req.json()).toEqual({ restart: false, revokeSessions: true })
        info = { ...fresh, transfer: { ...summary, committed: true }, pendingRestore: true }
        return Response.json({ restarting: false, staged: true }, { status: 202 })
      }
      return Response.json({ message: token }, { status: 422 })
    },
  })
  const target = {
    site: 'fresh',
    host,
    identity,
    operation,
    fingerprint,
    version,
    completed: true,
    connect: () => ({ unix, token }),
    restart: async () => {
      if (++restarts === 1) throw new Error('test interruption')
      info = { ...fresh, empty: false, needsSetup: false, firstCopy: { id, operation } }
    },
  }
  try {
    const read = await input('info', null)
    for (const change of [{ completed: false }, { host: identity }, { identity: host }])
      await expect(transfer({ ...target, ...change }, read)).rejects.toThrow()
    expect(calls).toBe(0)
    const open = await input('open', body)
    for (const bad of [
      { needsSetup: false },
      { empty: false },
      { empty: undefined },
      { version: '2.0.0' },
      { transfer: { ...summary, firstCopyOperation: '1'.repeat(32) } },
      { pendingRestore: true },
      { secretKeyFingerprint: null },
      { secretKeyFingerprint: '1'.repeat(16) },
      { restoreError: token },
      { uploads: { fileCount: 1, sizeBytes: 0 } },
    ]) {
      info = { ...fresh, ...bad }
      await expect(transfer(target, open)).rejects.toThrow()
    }
    info = fresh
    expect(JSON.stringify(await transfer(target, read))).not.toContain(token)
    expect(await transfer(target, open)).toEqual({ id, chunkBytes: 8, missing: [path] })
    const chunk = await input('chunk', { id, path, offset: 0 }, 'hello')
    expect(await transfer(target, chunk)).toEqual({ receivedBytes: 5 })
    const commit = await input('commit', { id })
    await expect(transfer(target, commit)).rejects.toThrow('test interruption')
    await expect(transfer(target, open)).rejects.toThrow()
    await expect(transfer(target, chunk)).rejects.toThrow()
    expect(await transfer(target, commit)).toEqual({ ok: true })
    expect(await transfer(target, commit)).toEqual({ ok: true })
    expect(await transfer(target, read)).toMatchObject({ copied: true, copiedTransfer: id })
    expect(commits).toBe(1)
    expect(restarts).toBe(2)
    await expect(transfer(target, open)).rejects.toThrow()
    await expect(transfer(target, await input('commit', { id: 'tr_' + '0'.repeat(24) }))).rejects.toThrow()
  } finally {
    await server.stop(true)
    rmSync(dir, { recursive: true, force: true })
  }
})
