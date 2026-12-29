/**
 * A plugin that states a `minHostVersion` newer than this Instatic.
 *
 * Installing or updating to it is refused before anything is written. One
 * that is already installed (Instatic was downgraded, or the row came with a
 * restored database) is not loaded: its row is parked in `error` with the
 * message, it is not treated as a corrupt manifest, nothing is deleted, and
 * it loads again by itself once the host is new enough. Real handlers, real
 * SQLite, a real plugin worker.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'bun:test'
import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { strToU8, zipSync } from 'fflate'
import { INSTATIC_VERSION } from '@core/version'
import { setHostVersionForTests } from '../../../server/plugins/hostCompatibility'
import { hostPlugins, setPluginHostContext } from '../../../server/plugins/host/registry'
import { resetPluginWorker } from '../../../server/plugins/host/workerPool'
import { activateInstalledServerPlugins } from '../../../server/plugins/runtime'
import { getInstalledPlugin } from '../../../server/repositories/plugins'
import { createCapabilityTestHarness, readJson, type CapabilityTestHarness } from '../helpers/capabilityHarness'

const PERMISSIONS = ['cms.routes']

function manifestFor(id: string, version: string, minHostVersion?: string) {
  return {
    id,
    name: 'Min host',
    version,
    apiVersion: 1,
    ...(minHostVersion ? { minHostVersion } : {}),
    permissions: PERMISSIONS,
    entrypoints: { server: 'server/index.js' },
    resources: [],
    adminPages: [],
  }
}

function packageFor(id: string, version: string, minHostVersion?: string): FormData {
  const zipped = zipSync({
    'plugin.json': strToU8(JSON.stringify(manifestFor(id, version, minHostVersion))),
    'server/index.js': strToU8('export function activate() {}'),
  })
  const form = new FormData()
  form.set('file', new File([zipped], 'minhost.zip', { type: 'application/zip' }))
  form.set('grantedPermissions', JSON.stringify(PERMISSIONS))
  return form
}

function needs(id: string, version: string, minHostVersion: string, host: string): string {
  return (
    `Plugin "${id}" ${version} needs Instatic ${minHostVersion} or newer. This site runs Instatic ${host}. ` +
    'Update Instatic, or install an older version of the plugin.'
  )
}

let harness: CapabilityTestHarness
let cookie = ''
let uploadsDir = ''

const upload = (id: string, version: string, minHostVersion?: string) =>
  harness.cms('/admin/api/cms/plugins/package', {
    method: 'POST',
    cookie,
    body: packageFor(id, version, minHostVersion),
  })

async function storedRow(id: string) {
  const { rows } = await harness.db<{ version: string; lifecycle_status: string; last_error: string | null }>`
    select version, lifecycle_status, last_error from installed_plugins where id = ${id}
  `
  return rows[0]
}

const pluginFiles = (id: string, version: string) => join(uploadsDir, 'plugins', id, version, 'server', 'index.js')

beforeAll(async () => {
  uploadsDir = await mkdtemp(join(tmpdir(), 'instatic-minhost-'))
  harness = await createCapabilityTestHarness({ uploadsDir })
  cookie = await harness.setupOwner()
  setPluginHostContext({ db: harness.db, uploadsDir })
})

afterEach(() => {
  setHostVersionForTests(null)
})

afterAll(async () => {
  setHostVersionForTests(null)
  await resetPluginWorker()
  await harness.cleanup()
  await rm(uploadsDir, { recursive: true, force: true })
})

describe('installing a plugin that needs a newer Instatic', () => {
  it('refuses the package before any file or row is written', async () => {
    const res = await upload('acme.future', '2.1.0', '999.0.0')
    expect(res.status).toBe(400)
    expect((await readJson<{ error: string }>(res)).error).toBe(needs('acme.future', '2.1.0', '999.0.0', INSTATIC_VERSION))
    expect(await storedRow('acme.future')).toBeUndefined()
    expect(existsSync(join(uploadsDir, 'plugins', 'acme.future'))).toBe(false)
  })

  it('refuses a JSON install the same way', async () => {
    const res = await harness.cms('/admin/api/cms/plugins', {
      method: 'POST',
      cookie,
      json: {
        manifest: { id: 'acme.futurejson', name: 'Future', version: '1.0.0', apiVersion: 1, minHostVersion: '999.0.0' },
        grantedPermissions: [],
      },
    })
    expect(res.status).toBe(400)
    expect((await readJson<{ error: string }>(res)).error).toBe(
      needs('acme.futurejson', '1.0.0', '999.0.0', INSTATIC_VERSION),
    )
    expect(await storedRow('acme.futurejson')).toBeUndefined()
  })

  it('refuses an update to such a version and leaves the running one alone', async () => {
    expect((await upload('acme.updated', '1.0.0')).status).toBe(201)
    expect(hostPlugins.has('acme.updated')).toBe(true)

    const res = await upload('acme.updated', '1.1.0', '999.0.0')
    expect(res.status).toBe(400)
    expect((await readJson<{ error: string }>(res)).error).toBe(needs('acme.updated', '1.1.0', '999.0.0', INSTATIC_VERSION))

    expect(await storedRow('acme.updated')).toMatchObject({ version: '1.0.0', lifecycle_status: 'active', last_error: null })
    expect(hostPlugins.has('acme.updated')).toBe(true)
    expect(existsSync(join(uploadsDir, 'plugins', 'acme.updated', '1.1.0'))).toBe(false)
  })

  it('installs when the host is a pre-release of the stated version', async () => {
    setHostVersionForTests('1.3.0-rc.1')
    expect((await upload('acme.prerelease', '1.0.0', '1.3.0')).status).toBe(201)
    expect(await storedRow('acme.prerelease')).toMatchObject({ lifecycle_status: 'active' })
  })
})

describe('an installed plugin that needs a newer Instatic than the one now running', () => {
  const ID = 'acme.shop'
  const MESSAGE = needs(ID, '2.1.0', '1.3.0', '1.1.2')

  it('is parked in error at boot with the message, not loaded, and not treated as broken', async () => {
    setHostVersionForTests('1.3.0')
    expect((await upload(ID, '2.1.0', '1.3.0')).status).toBe(201)
    expect(hostPlugins.has(ID)).toBe(true)

    setHostVersionForTests('1.1.2')
    await activateInstalledServerPlugins(harness.db, uploadsDir)

    expect(hostPlugins.has(ID)).toBe(false)
    expect(await storedRow(ID)).toMatchObject({ version: '2.1.0', lifecycle_status: 'error', last_error: MESSAGE })
    const result = await getInstalledPlugin(harness.db, ID)
    expect(result?.kind).toBe('ok')
    // Nothing was deleted: the package is still on disk for the day it runs.
    expect(existsSync(pluginFiles(ID, '2.1.0'))).toBe(true)

    // The admin list shows it as the plugin it is, with the message.
    const list = await readJson<{ plugins: Array<{ id: string; lifecycleStatus: string; lastError: string | null; enabled: boolean }> }>(
      await harness.cms('/admin/api/cms/plugins', { cookie }),
    )
    expect(list.plugins.find((entry) => entry.id === ID)).toMatchObject({
      lifecycleStatus: 'error',
      lastError: MESSAGE,
      enabled: true,
    })
  })

  it('stays parked through a restart and through disable then enable', async () => {
    setHostVersionForTests('1.1.2')

    const restart = await harness.cms(`/admin/api/cms/plugins/${ID}/restart`, { method: 'POST', cookie })
    expect(restart.status).toBe(400)
    expect((await readJson<{ error: string }>(restart)).error).toBe(`Restart failed: ${MESSAGE}`)
    expect(await storedRow(ID)).toMatchObject({ lifecycle_status: 'error', last_error: MESSAGE })

    // Turning it off works without running its code.
    const disable = await harness.cms(`/admin/api/cms/plugins/${ID}`, { method: 'PATCH', cookie, json: { enabled: false } })
    expect(disable.status).toBe(200)
    expect(await storedRow(ID)).toMatchObject({ lifecycle_status: 'disabled', last_error: null })

    const enable = await harness.cms(`/admin/api/cms/plugins/${ID}`, { method: 'PATCH', cookie, json: { enabled: true } })
    expect(enable.status).toBe(200)
    expect(await storedRow(ID)).toMatchObject({ lifecycle_status: 'error', last_error: MESSAGE })
    expect(hostPlugins.has(ID)).toBe(false)
    expect((await getInstalledPlugin(harness.db, ID))?.kind).toBe('ok')
  })

  it('loads again and clears the error at the next boot on a new enough Instatic', async () => {
    setHostVersionForTests('1.3.0')
    await activateInstalledServerPlugins(harness.db, uploadsDir)

    expect(hostPlugins.has(ID)).toBe(true)
    expect(await storedRow(ID)).toMatchObject({ lifecycle_status: 'active', last_error: null })
  })

  it('can be removed while it cannot run', async () => {
    setHostVersionForTests('1.1.2')
    await activateInstalledServerPlugins(harness.db, uploadsDir)
    expect(await storedRow(ID)).toMatchObject({ lifecycle_status: 'error' })

    const remove = await harness.cms(`/admin/api/cms/plugins/${ID}`, { method: 'DELETE', cookie })
    expect(remove.status).toBe(200)
    expect(await storedRow(ID)).toBeUndefined()
  })
})
