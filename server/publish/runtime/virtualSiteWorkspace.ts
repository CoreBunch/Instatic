import { mkdtemp, mkdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import type { SiteDocument } from '@core/page-tree'
import { isSafePath, normalizePath } from '@core/files/pathValidation'
import { isPathWithin } from '../../util/pathWithin'

interface SiteScriptWorkspace {
  rootDir: string
  entryPointByFileId: Map<string, string>
  cleanup: () => Promise<void>
}

/**
 * File names the bundler reads as configuration, not as code. A site script
 * file with one of these names would steer how other imports resolve (a
 * `package.json` `main` or `browser` map, a folder posing as an installed
 * package), so it is not written into the workspace.
 */
const BUNDLER_CONFIG_FILE_NAMES = new Set([
  'package.json',
  'tsconfig.json',
  'jsconfig.json',
  '.pnp.cjs',
  '.pnp.js',
  '.pnp.data.json',
])

function steersTheBundler(normalizedPath: string): boolean {
  const segments = normalizedPath.toLowerCase().split('/')
  return segments.includes('node_modules') || BUNDLER_CONFIG_FILE_NAMES.has(segments[segments.length - 1] ?? '')
}

export async function materializeSiteScriptWorkspace(site: SiteDocument): Promise<SiteScriptWorkspace> {
  const tempDir = await mkdtemp(join(tmpdir(), 'instatic-site-runtime-'))
  const rootDir = await realpath(tempDir)
  const entryPointByFileId = new Map<string, string>()

  try {
    for (const file of site.files) {
      if (file.type !== 'script' || typeof file.content !== 'string') continue

      const normalized = normalizePath(file.path)
      if (!isSafePath(normalized) || steersTheBundler(normalized)) continue

      const absolutePath = resolve(rootDir, normalized)
      // Bare `startsWith(rootDir)` would also accept a sibling directory whose
      // name merely begins with the root. Use the shared containment rule.
      if (!isPathWithin(rootDir, absolutePath)) continue

      await mkdir(dirname(absolutePath), { recursive: true })
      await writeFile(absolutePath, file.content, 'utf8')
      entryPointByFileId.set(file.id, absolutePath)
    }
  } catch (error) {
    await rm(rootDir, { recursive: true, force: true })
    throw error
  }

  return {
    rootDir,
    entryPointByFileId,
    cleanup: () => rm(rootDir, { recursive: true, force: true }),
  }
}
