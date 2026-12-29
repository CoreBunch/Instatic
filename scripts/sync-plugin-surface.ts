/**
 * `bun run sdk:surface [--allow-breaking]`: record the plugin surface.
 *
 * `src/core/plugin-sdk/surface.ts` (`PLUGIN_SURFACE`) says which parts of the
 * plugin surface are Stable and which Experimental. Two committed files are
 * derived from it, and `src/__tests__/plugin-sdk/pluginSurface.test.ts` fails
 * when either is out of date:
 *
 *   - `src/core/plugin-sdk/surface.stable.json`: the Stable set;
 *   - the tier list between the `plugin-surface` markers in
 *     `docs/features/plugin-system.md`.
 *
 * Adding a Stable entry is recorded as it is. Removing or demoting one is a
 * breaking change for plugin authors, so this script refuses to record it
 * unless `--allow-breaking` is passed.
 */
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  REPO_ROOT,
  STABLE_SNAPSHOT_PATH,
  SURFACE_DOC_PATH,
  breakingChangeMessage,
  diffStableSurface,
  readRepoFile,
  readStableSnapshot,
  renderSurfaceDocs,
  replaceSurfaceDocs,
  serializeStableSurface,
  stableSurface,
} from './lib/pluginSurface'

const allowBreaking = Bun.argv.includes('--allow-breaking')
const current = stableSurface()
const { removed, added } = diffStableSurface(await readStableSnapshot(), current)

if (removed.length > 0 && !allowBreaking) {
  console.error(`[sdk:surface] ${breakingChangeMessage(removed)}`)
  process.exit(1)
}

await writeFile(join(REPO_ROOT, STABLE_SNAPSHOT_PATH), serializeStableSurface(current), 'utf-8')
const doc = await readRepoFile(SURFACE_DOC_PATH)
await writeFile(join(REPO_ROOT, SURFACE_DOC_PATH), replaceSurfaceDocs(doc, renderSurfaceDocs()), 'utf-8')

for (const entry of removed) console.warn(`[sdk:surface] removed from Stable (BREAKING): ${entry}`)
for (const entry of added) console.warn(`[sdk:surface] recorded as Stable: ${entry}`)
console.warn(`[sdk:surface] wrote ${STABLE_SNAPSHOT_PATH} and the tier list in ${SURFACE_DOC_PATH}`)
