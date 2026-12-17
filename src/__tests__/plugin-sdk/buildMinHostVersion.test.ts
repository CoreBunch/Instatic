/**
 * `instatic-plugin build` and `minHostVersion`: a config that states none
 * gets the release of the SDK doing the build, as `major.minor.0`; a stated
 * value is written as it is.
 */
import { describe, expect, it } from 'bun:test'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { parsePluginManifest } from '@core/plugins/manifest'
import { INSTATIC_VERSION } from '@core/version'
import { buildPlugin } from '../../core/plugin-sdk/cli/build'
import { defaultMinHostVersion, SDK_HOST_VERSION } from '../../core/plugin-sdk/cli/sdkPackage'

const PROJECT_ROOT = join(import.meta.dir, '../../..')

/** Build a config-only plugin inside the checkout and return the `plugin.json` it wrote. */
async function builtManifest(config: Record<string, unknown>) {
  const parentDir = join(PROJECT_ROOT, '.tmp-lint')
  await mkdir(parentDir, { recursive: true })
  const dir = await mkdtemp(join(parentDir, 'min-host-'))
  try {
    await writeFile(
      join(dir, 'instatic-plugin.config.ts'),
      `import { definePlugin } from '@core/plugin-sdk'\nexport default definePlugin(${JSON.stringify(config, null, 2)})\n`,
      'utf-8',
    )
    const built = await buildPlugin(dir, { zip: false })
    return parsePluginManifest(JSON.parse(await readFile(join(built.outputDir, 'plugin.json'), 'utf-8')))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

const config = { id: 'acme.minhost', name: 'Min host', version: '1.0.0', permissions: [] }

describe('defaultMinHostVersion', () => {
  it('keeps major.minor and drops the patch and any pre-release suffix', () => {
    expect(defaultMinHostVersion('1.3.2')).toBe('1.3.0')
    expect(defaultMinHostVersion('1.0.0-rc.1')).toBe('1.0.0')
    expect(defaultMinHostVersion('0.0.24')).toBe('0.0.0')
    expect(defaultMinHostVersion('12.34.56+build.7')).toBe('12.34.0')
  })

  it('refuses a version it cannot read rather than writing a guess', () => {
    expect(() => defaultMinHostVersion('nightly')).toThrow('Cannot derive minHostVersion')
  })
})

describe('instatic-plugin build', () => {
  it('reads the SDK release from the checkout when run from source', () => {
    expect(SDK_HOST_VERSION).toBe(INSTATIC_VERSION)
  })

  it('writes the SDK release as major.minor.0 when the config states no minHostVersion', async () => {
    const manifest = await builtManifest(config)
    expect(manifest.minHostVersion).toBe(defaultMinHostVersion(INSTATIC_VERSION))
  })

  it('keeps a minHostVersion the config states', async () => {
    const manifest = await builtManifest({ ...config, minHostVersion: '0.0.7' })
    expect(manifest.minHostVersion).toBe('0.0.7')
  })
})
