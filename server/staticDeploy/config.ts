import { lstat, realpath } from 'node:fs/promises'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { isSqliteUrl, parseSqlitePath } from '../db'
import { instanceStateDir } from '../instanceDir'
import { isPathWithin } from '../util/pathWithin'

export function readStaticDeployConfig(
  env: Record<string, string | undefined>,
  uploadsDir: string,
  databaseUrl: string,
) {
  const root = env.STATIC_DEPLOY_ROOT?.trim() || instanceStateDir(uploadsDir, databaseUrl)
  return {
    dir: resolve(root, 'static-deploy'),
    previewHost: env.STATIC_PREVIEW_HOST ?? '127.0.0.1',
    // A supervised Unix-only instance must never open an additional TCP port.
    previewPort: env.INSTATIC_SOCKET ? 0 : Number(env.STATIC_PREVIEW_PORT ?? 8787),
  }
}

// A first boot need not have created uploads, the state directory or even
// their parents. Resolve existing ancestors, failing closed on dangling links.
async function canonicalPath(path: string): Promise<string> {
  const absolute = resolve(path)
  try {
    await lstat(absolute)
  } catch (error) {
    const parent = dirname(absolute)
    if (parent === absolute || !(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error
    return join(await canonicalPath(parent), basename(absolute))
  }
  return realpath(absolute)
}

/** The site swap owns its whole tree. Never expose private state through a
 * served path, or replace the database or another subsystem's storage. */
export async function separateDeploymentStorage(
  dir: string,
  databaseUrl: string,
  otherDirs: string[],
): Promise<boolean> {
  const state = await canonicalPath(dir)
  if (isSqliteUrl(databaseUrl)) {
    const database = await canonicalPath(parseSqlitePath(databaseUrl))
    if (!relative(state, database) || isPathWithin(state, database)) return false
  }
  for (const other of otherDirs) {
    const path = await canonicalPath(other)
    if (!relative(state, path) || isPathWithin(state, path) || isPathWithin(path, state)) return false
  }
  return true
}
