/**
 * Architecture gate: plugin React runtime shims cover React's public API.
 *
 * Plugin bundles externalize `react`, `react-dom` and the JSX runtimes; the
 * import map in index.html resolves them to the static shims in
 * `public/runtime/`, which re-export the host's live instance by name. A
 * name the shim does not list is simply missing for plugins — the bundle
 * fails to link with "does not provide an export named …" at load time
 * (that is how `use`, `useEffectEvent` and `useOptimistic` went missing).
 *
 * This test compares each shim's `export const` names with the installed
 * package's public exports (everything not prefixed `__`), both ways, so a
 * React upgrade that adds an API fails here until the shim lists it.
 */

import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import * as React from 'react'
import * as ReactDOM from 'react-dom'
import * as ReactJsxDevRuntime from 'react/jsx-dev-runtime'
import * as ReactJsxRuntime from 'react/jsx-runtime'

const ROOT = join(import.meta.dir, '../../..')

function shimExports(file: string): string[] {
  const src = readFileSync(join(ROOT, 'public/runtime', file), 'utf-8')
  return [...src.matchAll(/^export const (\w+) = G\.(\w+)$/gm)].map(([, name, source]) => {
    expect(source).toBe(name)
    return name!
  }).sort()
}

function publicExports(mod: object): string[] {
  return Object.keys(mod)
    .filter((name) => name !== 'default' && !name.startsWith('__'))
    .sort()
}

describe('plugin React runtime shims', () => {
  const cases = [
    ['react.js', React],
    ['react-dom.js', ReactDOM],
    ['react-jsx-runtime.js', ReactJsxRuntime],
    ['react-jsx-dev-runtime.js', ReactJsxDevRuntime],
  ] as const

  for (const [file, mod] of cases) {
    it(`public/runtime/${file} re-exports the package's public API`, () => {
      expect(shimExports(file)).toEqual(publicExports(mod))
    })
  }
})
