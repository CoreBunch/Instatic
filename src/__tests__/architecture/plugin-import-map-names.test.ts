/**
 * The editor's import map is how a plugin's editor bundle finds the SDK and
 * the two host modules. It must answer the names the CLI leaves as bare
 * imports today, and the names plugin zips built before 1.0 carry: those zips
 * are installed on live sites and are never rebuilt, so dropping a name
 * breaks them.
 */
import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  HOST_HOOKS_SPECIFIER,
  HOST_UI_SPECIFIER,
  PRE_1_0_HOST_SPECIFIERS,
  SDK_PACKAGE_NAME,
} from '@core/plugin-sdk/cli/sdkPackage'

function importMap(): Record<string, string> {
  const html = readFileSync(join(import.meta.dir, '../../../index.html'), 'utf-8')
  const json = html.match(/<script type="importmap">([\s\S]*?)<\/script>/)?.[1]
  if (!json) throw new Error('index.html has no import map')
  const parsed: unknown = JSON.parse(json)
  if (typeof parsed !== 'object' || parsed === null || !('imports' in parsed)) throw new Error('import map has no imports')
  return Object.fromEntries(Object.entries(parsed.imports as object).map(([key, value]) => [key, String(value)]))
}

test('the import map answers the SDK and host module names plugins are built with', () => {
  const map = importMap()
  expect(map[SDK_PACKAGE_NAME]).toBe('/runtime/plugin-sdk.js')
  expect(map[HOST_UI_SPECIFIER]).toBe('/runtime/host-ui.js')
  expect(map[HOST_HOOKS_SPECIFIER]).toBe('/runtime/host-hooks.js')
})

test('the import map keeps the names installed plugin zips were built with before 1.0', () => {
  const map = importMap()
  expect([...PRE_1_0_HOST_SPECIFIERS]).toEqual(['@instatic/plugin-sdk', '@instatic/host-ui', '@instatic/host-hooks'])
  expect(map['@instatic/plugin-sdk']).toBe(map[SDK_PACKAGE_NAME])
  expect(map['@instatic/host-ui']).toBe(map[HOST_UI_SPECIFIER])
  expect(map['@instatic/host-hooks']).toBe(map[HOST_HOOKS_SPECIFIER])
})
