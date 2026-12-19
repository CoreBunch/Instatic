/**
 * Gates on the plugin surface registry (`PLUGIN_SURFACE` in
 * `src/core/plugin-sdk/surface.ts`).
 *
 * The registry says which parts of the plugin surface are Stable (a promise
 * to plugin authors from 1.0: additive changes only inside a major) and
 * which are Experimental. These tests keep the source, the TSDoc tags, the
 * committed Stable set and the docs in step with it.
 *
 * Permissions, `api` members, filters and manifest fields are also typed
 * against the SDK's own types inside `surface.ts`, so for those a missing
 * tier already fails `tsc`.
 */
import { describe, expect, it } from 'bun:test'
import * as sdk from '@core/plugin-sdk'
import {
  SURFACE_DOC_PATH,
  breakingChangeMessage,
  compareSurfaceWithSource,
  diffStableSurface,
  extractSurfaceDocs,
  inspectPluginSurface,
  readRepoFile,
  readStableSnapshot,
  renderSurfaceDocs,
  stableSurface,
  unrecordedAdditionMessage,
} from '../../../scripts/lib/pluginSurface'

function fail(lines: string[]): never {
  throw new Error(lines.join('\n'))
}

const list = (entries: string[]): string[] => entries.map((entry) => `  - ${entry}`)

describe('plugin surface registry', () => {
  const problems = compareSurfaceWithSource(inspectPluginSurface())

  it('gives a tier to every permission alias, api member, filter and public export', () => {
    if (problems.untiered.length > 0) {
      fail([
        `${problems.untiered.length} part(s) of the plugin surface have no stability tier:`,
        ...list(problems.untiered),
        '',
        'Add each one to PLUGIN_SURFACE in src/core/plugin-sdk/surface.ts. Use',
        '"experimental" (and tag the declaration `@experimental`) unless its shape',
        'is one Instatic will keep for the whole major version.',
      ])
    }
    if (problems.unknown.length > 0) {
      fail([
        `${problems.unknown.length} entr${problems.unknown.length === 1 ? 'y' : 'ies'} in PLUGIN_SURFACE no longer exist in the source:`,
        ...list(problems.unknown),
        '',
        'Remove them from src/core/plugin-sdk/surface.ts. If one was Stable, the',
        'Stable-set gate in this file will then report the breaking change.',
      ])
    }
  })

  it('lists exactly the runtime exports of @instatic-cms/plugin-sdk', () => {
    expect(Object.keys(sdk.PLUGIN_SURFACE.exports).sort()).toEqual(Object.keys(sdk).sort())
  })

  it('tags a declaration @experimental exactly when the registry says experimental', () => {
    if (problems.untagged.length > 0) {
      fail([
        `${problems.untagged.length} Experimental entr${problems.untagged.length === 1 ? 'y has' : 'ies have'} no TSDoc @experimental tag:`,
        ...list(problems.untagged),
        '',
        'Add `@experimental May change in any minor release.` to the declaration a',
        'plugin author sees (the tag is what their editor shows). An export that is',
        'only re-exported from another module needs a local declaration to carry',
        'it, as in src/admin/plugin-host-ui/index.ts. If the entry is meant to be',
        'Stable, change its tier in src/core/plugin-sdk/surface.ts instead.',
      ])
    }
    if (problems.wronglyTagged.length > 0) {
      fail([
        `${problems.wronglyTagged.length} entr${problems.wronglyTagged.length === 1 ? 'y is' : 'ies are'} tagged @experimental but registered Stable:`,
        ...list(problems.wronglyTagged),
        '',
        'The registry (src/core/plugin-sdk/surface.ts) and the tag must agree.',
        'Remove the tag, or (only if nothing has shipped on it as Stable) demote the',
        'entry, which the Stable-set gate treats as a breaking change.',
      ])
    }
  })
})

describe('Stable plugin surface', () => {
  it('matches the committed Stable set', async () => {
    const { removed, added } = diffStableSurface(await readStableSnapshot(), stableSurface())
    if (removed.length > 0) throw new Error(breakingChangeMessage(removed))
    if (added.length > 0) throw new Error(unrecordedAdditionMessage(added))
  })

  it('is what the tier lists in the plugin docs say', async () => {
    const block = extractSurfaceDocs(await readRepoFile(SURFACE_DOC_PATH))
    if (block !== renderSurfaceDocs()) {
      fail([
        `The tier lists in ${SURFACE_DOC_PATH} do not match PLUGIN_SURFACE.`,
        'Run `bun run sdk:surface` to rewrite them, and commit the result.',
      ])
    }
  })
})
