/**
 * Architecture gate: a request handler or AI tool that reaches data tables or
 * rows through the repositories decides access with `server/auth/dataAccess.ts`.
 *
 * Capabilities come in two families: `content.*` says what a caller may do to
 * rows, `data.{custom,system}.tables.*` says which tables it may open. Each
 * entry point has its own floor capability (`content.create`, `data.export`,
 * `data.rows.move`, ...), and a floor alone never says which table family the
 * caller may touch. Every time a path loaded a table or row from the
 * repositories and skipped the shared decision, a caller with the floor
 * capability reached system tables it could not open: row reads, author
 * reassignment, AI read tools, then export, row create, row move, the MCP
 * relay and the AI schema tools.
 *
 * The rule is file-scoped: a file under `server/handlers/` or `server/ai/`
 * that calls one of the repository functions below imports from
 * `auth/dataAccess`. The allowlist names the files that reach tables another
 * way, each with the reason that is safe.
 *
 * This is a reminder, not proof: importing the rules does not show a path
 * applies them. Each path's behaviour is pinned by `tableFamilyBoundary.test.ts`.
 */

import { describe, expect, it } from 'bun:test'
import { readdir, readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { dirname, join, relative } from 'node:path'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const SCAN_ROOTS = [join(ROOT, 'server', 'handlers'), join(ROOT, 'server', 'ai')]

const REPOSITORY_CALL =
  /(?<![.\w])(?:getDataRow|getDataRowBySlug|getDataTable|listDataRows|listDataTables|listDataTablesWithCounts|searchDataRows|createDataRow|updateDataRowTable|fetchPublishedDataRowItems|listDataRowVersions|upsertDataRow|updateDataTable)\s*\(/

const IMPORTS_DATA_ACCESS = /from\s+['"][./]+\/auth\/dataAccess['"]/

/** Files that reach tables or rows without importing `dataAccess`, and why that is safe. */
const ALLOWLIST: Record<string, string> = {
  'server/handlers/cms/importApply.ts':
    'Applies a bundle after import.ts / importArchive.ts ran authorizeImportedTables.',
  'server/handlers/cms/importPreview.ts':
    'Calls authorizeImportedTables (import.ts) before comparing the bundle with local rows.',
  'server/handlers/cms/setup.ts':
    'First-run setup seeds the home page before any account or role exists.',
  'server/handlers/cms/shared.ts':
    'siteCollectionRowsResponse serves pages / components / layouts to the Site workspace, gated by site capabilities in its three callers.',
  'server/handlers/cms/siteDocument.ts':
    'Reads and writes the site document (pages, components, layouts) under the site write policy.',
  'server/handlers/cms/plugins/pack.ts':
    'Plugin pack install and removal, gated by plugin management capabilities.',
  'server/handlers/cms/data/meta.ts':
    'Table metadata for callers with content-row access, the same audience canSeeTableSchema admits.',
  'server/ai/content/treeService.ts':
    'Page-tree field access for the plugin host, which decides access first (assertTreeReach).',
}

function stripNonCode(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/[^\n]*/g, '')
}

async function tsFilesIn(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true, recursive: true })
  return entries
    .filter((entry) => entry.isFile() && entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts'))
    .map((entry) => join(entry.parentPath, entry.name))
}

describe('handlers and AI tools decide table access through dataAccess', () => {
  it('every file that reaches tables or rows imports the shared access rules', async () => {
    const reaching: string[] = []
    const offenders: string[] = []
    for (const root of SCAN_ROOTS) {
      for (const file of await tsFilesIn(root)) {
        const rel = relative(ROOT, file)
        const source = await readFile(file, 'utf-8')
        if (!REPOSITORY_CALL.test(stripNonCode(source))) continue
        reaching.push(rel)
        if (!IMPORTS_DATA_ACCESS.test(source) && !(rel in ALLOWLIST)) offenders.push(rel)
      }
    }
    expect(offenders).toEqual([])
    // An allowlist entry for a file that no longer reaches tables is stale.
    expect(Object.keys(ALLOWLIST).filter((rel) => !reaching.includes(rel))).toEqual([])
  })
})
