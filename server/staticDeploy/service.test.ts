import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { StaticDeployConfig } from '@core/staticDeploy'
import { createCapabilityTestHarness, expectStepUpRequired, readJson } from '../../src/__tests__/helpers/capabilityHarness'
import { resetForTests } from '../publish/renderCache'
import { updateArtefactInPlace } from '../publish/staticArtefact'
import { handleServerRequest } from '../router'
import { servePreview } from './preview'
import { StaticDeployService } from './service'
import { defaultSettings, loadSettings, resolveDraft } from './settings'
import { watchPublishedSite } from './watch'

const origin = 'http://localhost:3001'
const api = '/admin/api/cms/static-deploy'
const target = {
  ...defaultSettings(), host: 'ftp.example.org', remoteRoot: '/html', username: 'operator',
  password: 'example-transfer-secret', remoteEnabled: true,
}
const local = { upload: false, force: false, confirmUpload: false, revision: 'initial' }

async function until(condition: () => boolean) {
  const end = Date.now() + 4000
  while (!condition()) {
    if (Date.now() > end) throw new Error('Timed out waiting for static deployment')
    await Bun.sleep(10)
  }
}

describe('native static deployment', () => {
  let root: string
  let dir: string
  let uploadsDir: string
  let service: StaticDeployService
  let request: (req: Request) => Promise<Response>

  beforeEach(async () => {
    resetForTests()
    root = await mkdtemp(join(tmpdir(), 'instatic-static-'))
    dir = join(root, 'state')
    uploadsDir = join(root, 'uploads')
    service = new StaticDeployService({
      dir, uploadsDir, previewHost: '127.0.0.1', previewPort: 0,
      sourceOrigin: origin, publicOrigin: origin, request: req => request(req),
    })
    await service.start()
  })

  afterEach(async () => {
    await service.stop()
    await rm(root, { force: true, recursive: true })
    resetForTests()
  })

  it('gates all endpoints and exports the starter site through the actual publish and anonymous routes', async () => {
    const harness = await createCapabilityTestHarness({ uploadsDir, staticDeploy: service })
    request = req => handleServerRequest(req, { db: harness.db, uploadsDir })
    try {
      const cookie = await harness.setupOwner()
      const reader = await harness.createRoleUser({ slug: 'reader', name: 'Reader', capabilities: ['site.read', 'plugins.configure'] })
      for (const [path, method] of [
        ['/settings', 'GET'], ['/settings', 'PUT'], ['/test', 'POST'], ['/run', 'POST'], ['/status', 'GET'], ['/preview', 'GET'],
      ]) {
        expect((await harness.cms(api + path, { method })).status).toBe(401)
        expect((await harness.cms(api + path, { cookie: reader.cookie, method })).status).toBe(403)
      }
      const res = await harness.cms(api + '/settings', { cookie })
      expect(res.headers.get('cache-control')).toContain('no-store')
      const config = await readJson<StaticDeployConfig>(res)
      expect(config.settings.automatic).toBeFalse()
      expect(config.settings.remoteEnabled).toBeFalse()
      const save = { method: 'PUT', cookie, json: { settings: target, revision: config.revision, confirmUpload: false } }
      const crossSite = new Request(origin + api + '/settings', { method: 'PUT' })
      crossSite.headers.set('origin', 'https://other.example')
      expect((await handleServerRequest(crossSite, { db: harness.db, staticDeploy: service })).status).toBe(403)
      expect((await harness.cms(api + '/settings', { ...save, json: { ...save.json, settings: { ...target, port: -1 } } })).status).toBe(400)
      expect((await harness.cms('/admin/api/cms/publish', { method: 'POST', cookie })).status).toBe(200)
      expect((await harness.cms(api + '/run', { method: 'POST', cookie, json: local })).status).toBe(202)
      await until(() => ['success', 'error'].includes(service.status.state))
      expect(service.status.state).toBe('success')
      expect(await readFile(join(dir, 'site/index.html'), 'utf8')).toContain('<title>Home</title>')
      expect(service.status.files).toBeGreaterThan(3)
      const saved = await harness.cms(api + '/settings', save)
      expect(saved.status).toBe(200)
      expect(await saved.text()).not.toContain(target.password)
      expect((await harness.cms(api + '/settings', save)).status).toBe(409)
    } finally {
      await harness.cleanup()
    }
  }, 15_000)

  it('lets a deployment-only role read the configuration but requires step-up for all writes', async () => {
    const harness = await createCapabilityTestHarness({ uploadsDir, staticDeploy: service })
    try {
      const { cookie } = await harness.createRoleUser({ slug: 'deployer', name: 'Deployer', capabilities: ['deploy.manage'] })
      expect((await harness.cms(api + '/settings', { cookie })).status).toBe(200)
      for (const [path, method] of [['/settings', 'PUT'], ['/test', 'POST'], ['/run', 'POST']]) {
        await expectStepUpRequired(await harness.cms(api + path, { cookie, method }))
      }
    } finally {
      await harness.cleanup()
    }
  }, 15_000)

  it('keeps an SSH key passphrase separate from the remote login password', async () => {
    const saved = await service.save({
      ...target, protocol: 'sftp', knownHosts: 'example host entry', sshKey: 'example private key',
    }, 'initial', false)
    for (const sshKey of ['', 'a new key']) {
      const draft = { ...saved.settings, sshKey }
      await expect(service.test(draft, saved.revision)).rejects.toThrow('Re-enter')
      await expect(service.save(draft, saved.revision, false)).rejects.toThrow('Re-enter')
    }
    const updated = await service.save({ ...saved.settings, sshKey: '', password: 'new login' }, saved.revision, false)
    expect(updated.settings.sshKey).toBe('')
    expect((await loadSettings(dir, origin)).settings.password).toBe('new login')
  })

  it('seals credentials, rejects stale saves and binds masked secrets to the saved destination', async () => {
    const saved = await service.save(target, 'initial', false)
    expect(saved.settings.password).toBe('***')
    expect(await readFile(join(dir, 'settings.json'), 'utf8')).not.toContain(target.password)
    expect((await loadSettings(dir, origin)).settings).toEqual(target)
    expect(() => service.queue({ ...local, revision: saved.revision, upload: true })).toThrow('confirm')
    await expect(service.save(target, 'initial', false)).rejects.toThrow('Reload')
    await expect(service.save({ ...saved.settings, automatic: true }, saved.revision, false)).rejects.toThrow('Confirm')
    for (const changes of [{ host: 'other.example' }, { port: 23 }, { username: 'another' }, { remoteRoot: '/public' }]) {
      const draft = { ...saved.settings, ...changes }
      await expect(service.test(draft, saved.revision)).rejects.toThrow('Re-enter')
      await expect(service.save(draft, saved.revision, false)).rejects.toThrow('Re-enter')
    }
    await expect(service.test({ ...target, host: '127.0.0.1' }, saved.revision)).rejects.toThrow('public IP')
    expect(service.status.state).toBe('idle')
    expect((await loadSettings(dir, origin)).settings).toEqual(target)
    const next = await service.save({ ...saved.settings, pollSeconds: 10 }, saved.revision, false)
    expect((await loadSettings(dir, origin)).settings.password).toBe(target.password)
    await service.save({ ...next.settings, remoteEnabled: false, password: '' }, next.revision, false)
    expect((await loadSettings(dir, origin)).settings.password).toBe('')
  })

  it('refuses plaintext credentials and altered encrypted settings before starting a job', async () => {
    await mkdir(dir, { recursive: true })
    const file = join(dir, 'settings.json')
    await writeFile(file, JSON.stringify({ revision: 'initial', settings: target }))
    await expect(loadSettings(dir, origin)).rejects.toThrow('plaintext')
    await rm(file)
    const saved = await service.save(target, 'initial', false)
    const sealed = await readFile(file, 'utf8')
    expect(sealed).not.toContain(saved.revision)
    expect(sealed).not.toContain(target.host)
    await writeFile(file, sealed.replace('"ciphertext":"', '"ciphertext":"AA'))
    await expect(loadSettings(dir, origin)).rejects.toThrow()
    expect(service.status.state).toBe('idle')
  })

  it('refuses unsafe destinations, missing consent, unverified SSH and invalid origins', () => {
    for (const changes of [
      { protocol: 'ftp' as const }, { protocol: 'sftp' as const }, { password: '' },
      { sshKey: 'key' }, { knownHosts: '-----BEGIN OPENSSH PRIVATE KEY-----' },
      { remoteRoot: '/' }, { remoteRoot: '/html/../other' }, { host: 'ftp://example.org' },
      { publicOrigin: 'https://example.com/site' }, { publicOrigin: 'https://user@site.org' },
    ]) {
      expect(() => resolveDraft({ ...target, ...changes }, defaultSettings(), false)).toThrow()
    }
  })

  it('serializes jobs, keeps the last good export on failure, and restores an interrupted swap', async () => {
    await mkdir(join(uploadsDir, 'published/a'), { recursive: true })
    await writeFile(join(uploadsDir, 'published/current'), 'a')
    await writeFile(join(uploadsDir, 'published/a/index.html'), 'Published')
    request = async () => new Response('Published', { headers: { 'content-type': 'text/html' } })
    service.queue(local)
    expect(() => service.queue(local)).toThrow('busy')
    await until(() => service.status.state === 'success')
    request = async () => new Response(null, { status: 403 })
    service.queue(local)
    await until(() => service.status.state === 'error')
    expect(await readFile(join(dir, 'site/index.html'), 'utf8')).toBe('Published')
    await rename(join(dir, 'site'), join(dir, 'previous'))
    await service.start()
    expect(await readFile(join(dir, 'site/index.html'), 'utf8')).toBe('Published')
    expect(service.status.message).toContain('403')
  })

  it('does not upload with stale credentials when settings change during export', async () => {
    await mkdir(join(uploadsDir, 'published/a'), { recursive: true })
    await writeFile(join(uploadsDir, 'published/current'), 'a')
    await writeFile(join(uploadsDir, 'published/a/index.html'), 'Published')
    const started = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    request = async () => {
      started.resolve()
      await release.promise
      return new Response('Published', { headers: { 'content-type': 'text/html' } })
    }
    const saved = await service.save({ ...target, host: '127.0.0.1' }, 'initial', false)
    service.queue({ ...local, revision: saved.revision, upload: true, confirmUpload: true })
    try {
      await started.promise
      await service.save({ ...saved.settings, remoteEnabled: false }, saved.revision, false)
    } finally {
      release.resolve()
    }
    await until(() => service.status.state === 'error')
    expect(service.status.message).toContain('Settings changed')
    expect(service.status.transfer).toBeUndefined()
  })

  it('serves extensionless pages only under site, with no dotfiles, directory listing or cross-host access', async () => {
    const site = join(dir, 'site')
    await mkdir(site, { recursive: true })
    await writeFile(join(site, 'about.html'), 'About')
    await writeFile(join(site, '.htaccess'), 'internal')
    await writeFile(join(dir, 'settings.json'), 'private')
    const get = (path: string) => servePreview(site, new Request(origin + path))
    expect((await get('/about?test')).status).toBe(200)
    expect((await get('/about/')).headers.get('cache-control')).toBe('no-store')
    expect((await get('/')).status).toBe(404)
    expect((await get('/%2ehtaccess')).status).toBe(404)
    expect((await get('/..%2fsettings.json')).status).toBe(404)
    expect((await servePreview(site, new Request('http://other.example/about'))).status).toBe(403)
    if (process.platform !== 'win32') {
      await symlink(dir, join(site, 'link'))
      expect((await get('/link/settings.json')).status).toBe(404)
    }
  })

  it('waits for stability, coalesces unchanged snapshots and detects incremental publishes', async () => {
    await mkdir(join(uploadsDir, 'published/a'), { recursive: true })
    await writeFile(join(uploadsDir, 'published/current'), 'a')
    await writeFile(join(uploadsDir, 'published/a/index.html'), 'First')
    const applied: string[] = []
    const errors: unknown[] = []
    const stop = watchPublishedSite(uploadsDir, { ...defaultSettings(), pollSeconds: 0.02, settleSeconds: 0.07 },
      () => false, async signature => { applied.push(signature); return true }, error => errors.push(error))
    try {
      await until(() => applied.length === 1)
      await Bun.sleep(120)
      expect(applied).toHaveLength(1)
      await updateArtefactInPlace(uploadsDir, '/', 'Second')
      await until(() => applied.length === 2)
      expect(applied[0]).not.toBe(applied[1])
      expect(errors).toEqual([])
    } finally {
      stop()
    }
  })
})
