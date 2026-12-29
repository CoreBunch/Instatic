/**
 * `minHostVersion`: the manifest field, and the one function that compares
 * it with the Instatic release a plugin is about to run on.
 */
import { afterEach, describe, expect, it, spyOn } from 'bun:test'
import { checkPluginHostCompatibility } from '@core/plugins/hostCompatibility'
import { parsePluginManifest } from '@core/plugins/manifest'

const plugin = { id: 'acme.shop', version: '2.1.0', minHostVersion: '1.3.0' }

describe('checkPluginHostCompatibility', () => {
  let warn: ReturnType<typeof spyOn> | null = null
  afterEach(() => {
    warn?.mockRestore()
    warn = null
  })

  it('accepts a host on exactly the stated version', () => {
    expect(checkPluginHostCompatibility(plugin, '1.3.0')).toEqual({ compatible: true })
  })

  it('accepts a newer host, comparing numbers and not text', () => {
    for (const host of ['1.3.1', '1.4.0', '2.0.0', '1.10.0', '10.0.0']) {
      expect(checkPluginHostCompatibility(plugin, host)).toEqual({ compatible: true })
    }
  })

  it('refuses an older host and says which side to update', () => {
    expect(checkPluginHostCompatibility(plugin, '1.1.2')).toEqual({
      compatible: false,
      message:
        'Plugin "acme.shop" 2.1.0 needs Instatic 1.3.0 or newer. This site runs Instatic 1.1.2. ' +
        'Update Instatic, or install an older version of the plugin.',
    })
    for (const host of ['1.2.9', '0.9.0', '1.2.99']) {
      expect(checkPluginHostCompatibility(plugin, host).compatible).toBe(false)
    }
  })

  it('ignores a pre-release or build suffix on the host version', () => {
    expect(checkPluginHostCompatibility(plugin, '1.3.0-rc.1')).toEqual({ compatible: true })
    expect(checkPluginHostCompatibility(plugin, '1.3.0+build.7')).toEqual({ compatible: true })
    expect(checkPluginHostCompatibility(plugin, '1.2.9-rc.1').compatible).toBe(false)
  })

  it('accepts every host when the plugin states no minHostVersion', () => {
    expect(checkPluginHostCompatibility({ id: 'acme.shop', version: '2.1.0' }, '0.0.1')).toEqual({ compatible: true })
  })

  it('lets the plugin through, with a warning, when the host version cannot be read', () => {
    warn = spyOn(console, 'warn').mockImplementation(() => {})
    expect(checkPluginHostCompatibility(plugin, 'nightly')).toEqual({ compatible: true })
    expect(checkPluginHostCompatibility(plugin, '')).toEqual({ compatible: true })
    expect(warn).toHaveBeenCalledTimes(2)
    expect(String(warn.mock.calls[0]?.[0])).toContain('"nightly" could not be read')
  })
})

describe('minHostVersion in the manifest', () => {
  const base = { id: 'acme.shop', name: 'Shop', version: '2.1.0', apiVersion: 1 }

  it('is optional, and carried through when stated', () => {
    expect(parsePluginManifest(base).minHostVersion).toBeUndefined()
    expect(parsePluginManifest({ ...base, minHostVersion: '1.3.0' }).minHostVersion).toBe('1.3.0')
    expect(parsePluginManifest({ ...base, minHostVersion: '0.0.0' }).minHostVersion).toBe('0.0.0')
  })

  it('accepts only plain major.minor.patch', () => {
    for (const value of ['1.3', '1', '1.3.0-rc.1', '1.3.0+build', '^1.3.0', '>=1.3.0', '1.3.x', 'v1.3.0', '', 130]) {
      expect(() => parsePluginManifest({ ...base, minHostVersion: value })).toThrow('Invalid plugin manifest')
    }
  })

  it('does not make a manifest invalid for asking for a newer Instatic', () => {
    // The parser is what decides "corrupt manifest"; a version this host does
    // not reach yet must never land there.
    expect(parsePluginManifest({ ...base, minHostVersion: '999.0.0' }).minHostVersion).toBe('999.0.0')
  })
})
