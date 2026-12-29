/**
 * A plugin's own frontend files are cacheable only while the URL names the
 * bytes on disk: the version is recorded at install and checked when served.
 */
import { afterAll, describe, expect, it } from 'bun:test'
import { mkdtemp, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parsePluginManifest } from '@core/plugins/manifest'
import { PLUGIN_API_VERSION } from '@core/plugin-sdk'
import { assetContentVersion, uploadedAssetCacheControl } from '../../../server/publish/assetVersion'
import { writePluginPackageFiles } from '../../../server/handlers/cms/plugins/shared'

const dirs: string[] = []
async function tempDir() {
  const dir = await mkdtemp(join(tmpdir(), 'instatic-plugin-asset-'))
  dirs.push(dir)
  return dir
}
afterAll(async () => { await Promise.all(dirs.map((dir) => rm(dir, { recursive: true, force: true }))) })

describe('uploadedAssetCacheControl', () => {
  it('lets a URL that names the file be cached, and no other', async () => {
    const file = join(await tempDir(), 'tracker.js')
    await writeFile(file, 'console.info(1)')
    const version = assetContentVersion('console.info(1)')
    expect(await uploadedAssetCacheControl(file, version)).toBe('public, max-age=3600')
    expect(await uploadedAssetCacheControl(file, 'ffffffffffff')).toBeNull()
    expect(await uploadedAssetCacheControl(join(file, 'missing'), version)).toBeNull()
  })

  it('stops honouring an old version once different bytes sit at the same path', async () => {
    const file = join(await tempDir(), 'tracker.js')
    await writeFile(file, 'console.info(1)')
    const old = assetContentVersion('console.info(1)')
    expect(await uploadedAssetCacheControl(file, old)).toBe('public, max-age=3600')
    // Same length, so only the modification time tells the two apart.
    await writeFile(file, 'console.info(2)')
    await utimes(file, new Date(), new Date(Date.now() + 5000))
    expect(await uploadedAssetCacheControl(file, old)).toBeNull()
    expect(await uploadedAssetCacheControl(file, assetContentVersion('console.info(2)'))).toBe('public, max-age=3600')
  })
})

describe('writePluginPackageFiles', () => {
  it('records the content version of each local frontend file', async () => {
    const uploads = await tempDir()
    const manifest = parsePluginManifest({
      id: 'acme.assets', name: 'Assets', version: '1.0.0', apiVersion: PLUGIN_API_VERSION,
      permissions: ['frontend.assets'],
      frontend: {
        origins: { scripts: ['cdn.example.com'] },
        assets: [
          { kind: 'script', src: 'frontend/tracker.js' },
          { kind: 'style', href: 'frontend/site.css' },
          { kind: 'script', src: 'https://cdn.example.com/lib.js' },
          { kind: 'script-inline', content: 'void 0' },
        ],
      },
      // A package cannot choose its own versions.
      assetVersions: { 'frontend/tracker.js': 'ffffffffffff' },
    })
    const written = await writePluginPackageFiles(uploads, manifest, {
      'plugin.json': '{}',
      'frontend/tracker.js': 'console.info(1)',
      'frontend/site.css': new TextEncoder().encode('a{color:red}'),
    })
    expect(written.assetVersions).toEqual({
      'frontend/tracker.js': assetContentVersion('console.info(1)'),
      'frontend/site.css': assetContentVersion('a{color:red}'),
    })
    const onDisk = join(uploads, 'plugins/acme.assets/1.0.0/frontend/tracker.js')
    expect(await uploadedAssetCacheControl(onDisk, written.assetVersions!['frontend/tracker.js'])).toBe('public, max-age=3600')
  })
})
