import { afterEach, beforeEach, expect, it } from 'bun:test'
import { mkdtemp, readFile, readdir, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { defaultSettings, DeployRequestError } from './settings'
import { sync, testConnection } from './transfer'
import { type Remote, TemporaryFileError } from './transferRemote'

const target = {
  ...defaultSettings(), host: 'ftp.example.org', username: 'test',
  password: 'fixture', remoteRoot: '/html',
}
const hash = Bun.SHA256.hash('contents', 'hex')
const home = { 'index.html': hash }
let state: string
let site: string

beforeEach(async () => {
  state = await mkdtemp(join(tmpdir(), 'instatic-transfer-'))
  site = join(state, 'site')
  for (const name of ['index.html', 'blog.html', 'news/a.html', 'assets/a.css', 'image.png', 'old.css', '.htaccess']) {
    await Bun.write(join(site, name), 'contents')
  }
})
afterEach(async () => { await rm(state, { recursive: true, force: true }) })

function fakeHost() {
  const events: string[] = []
  const remote: Remote = {
    async directory(path, create) { events.push((create ? 'ensure ' : 'check ') + path) },
    async put(data, path) {
      expect(Bun.SHA256.hash(data, 'hex')).toBe(hash)
      events.push('put ' + path)
    },
    async rename(from, to) {
      expect(from.startsWith(to + '.deploy-')).toBe(true)
      events.push('rename ' + to)
    },
    async remove(path) { events.push('remove ' + path) },
    close() { events.push('close') },
  }
  async function open() {
    events.push('open')
    return remote
  }
  return { events, remote, open }
}

it('deploys assets before pages and home last, skips unchanged files and isolates target histories', async () => {
  const { open, events } = fakeHost()
  const files = { ...home, 'news/a.html': hash, 'assets/a.css': hash, '.htaccess': hash }
  const changed = await sync(target, state, site, files, false, open)
  expect(changed.uploaded).toBe(4)
  expect(events.filter(event => event.startsWith('rename '))).toEqual([
    'rename /html/assets/a.css', 'rename /html/.htaccess', 'rename /html/news/a.html', 'rename /html/index.html',
  ])
  const name = (await readdir(state)).find(entry => entry.startsWith('managed-'))
  if (!name) throw new Error('Missing manifest')
  expect(await readFile(join(state, name), 'utf8')).not.toContain(target.password)
  events.length = 0
  expect((await sync({ ...target, port: 21 }, state, site, files, false, open)).unchanged).toBe(4)
  expect(events).toHaveLength(0)
  expect((await sync(target, state, site, files, true, open)).uploaded).toBe(4)
  const other = { ...target, remoteRoot: '/other', deleteManaged: true }
  expect(await sync(other, state, site, home, false, open)).toEqual({
    uploaded: 1, deleted: 0, unchanged: 0, retained: 0,
  })
})

it('retains old assets and stops before connecting if removed pages need review', async () => {
  const { open, events } = fakeHost()
  const pages = { ...home, 'blog.html': hash }
  await sync(target, state, site, { ...pages, 'old.css': hash }, false, open)
  events.length = 0
  expect((await sync(target, state, site, pages, false, open)).retained).toBe(1)
  await expect(sync(target, state, site, home, false, open)).rejects.toThrow('removed')
  expect(events).toHaveLength(0)
  const result = await sync({ ...target, deleteManaged: true }, state, site, home, false, open)
  expect(result.deleted).toBe(2)
  expect(events.filter(event => event.startsWith('remove '))).toEqual([
    'remove /html/blog.html', 'remove /html/old.css',
  ])
})

it('checkpoints partial success and never deletes the destination on rename failure', async () => {
  const { open, events, remote } = fakeHost()
  const files = { ...home, 'image.png': hash }
  const rename = remote.rename
  remote.rename = async (from, to) => {
    if (to.endsWith('index.html')) throw new Error(target.password)
    await rename(from, to)
  }
  await expect(sync(target, state, site, files, false, open)).rejects.toThrow('Transfer failed')
  expect(events.at(-1)).toBe('close')
  expect(events.at(-2)).toMatch(/^remove \/html\/index.html\.deploy-.+\.tmp$/)
  expect(events).not.toContain('remove /html/index.html')
  remote.rename = rename
  expect(await sync(target, state, site, files, false, open)).toEqual({
    uploaded: 1, deleted: 0, unchanged: 1, retained: 0,
  })
})

it('refuses traversal paths before uploading or deleting', async () => {
  const { open, events } = fakeHost()
  await expect(sync(target, state, site, { '../file': hash }, false, open)).rejects.toThrow()
  expect(events).toHaveLength(0)
})

it('refuses plain FTP without consent and control characters', async () => {
  const loopback = { ...target, host: '127.0.0.1' }
  await expect(testConnection({ ...loopback, protocol: 'ftp' })).rejects.toThrow('explicit consent')
  await expect(testConnection({ ...loopback, username: 'user\r\nDELE /file' })).rejects.toThrow(DeployRequestError)
})

it('checks the exact bytes before uploading and refuses changed exports', async () => {
  const { open, events } = fakeHost()
  await Bun.write(join(site, 'index.html'), 'changed')
  await expect(sync(target, state, site, home, false, open)).rejects.toThrow('changed before upload')
  expect(events).toEqual(['open', 'close'])
})

it.skipIf(process.platform === 'win32')('does not follow a symlink even when contents match', async () => {
  const { open, events } = fakeHost()
  await symlink(join(site, 'index.html'), join(site, 'link.html'))
  await expect(sync(target, state, site, { 'link.html': hash }, false, open)).rejects.toThrow('symlink')
  expect(events).toEqual(['open', 'close'])
})

it('does not clean up a file it failed to create exclusively', async () => {
  const { open, events, remote } = fakeHost()
  remote.put = async () => { throw new TemporaryFileError('create failed') }
  await expect(sync(target, state, site, home, false, open)).rejects.toThrow('create failed')
  expect(events).toEqual(['open', 'ensure /html', 'close'])
})

it('refuses unsafe names from a previous manifest before deleting', async () => {
  const { open, events } = fakeHost()
  await sync(target, state, site, { ...home, 'old.css': hash }, false, open)
  const name = (await readdir(state)).find(entry => entry.startsWith('managed-'))
  if (!name) throw new Error('Missing manifest')
  const file = join(state, name)
  await Bun.write(file, (await readFile(file, 'utf8')).replace('old.css', '*.css'))
  events.length = 0
  await expect(sync({ ...target, deleteManaged: true }, state, site, home, false, open)).rejects.toThrow()
  expect(events).toHaveLength(0)
})
