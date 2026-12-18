import { randomUUID } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { extname, isAbsolute, join, resolve } from 'node:path'
import * as esbuild from 'esbuild'
import type { Loader, Plugin } from 'esbuild'
import { isPathWithin } from '../../util/pathWithin'

/**
 * Keeps a site-script bundle inside the folders it is allowed to read.
 *
 * Site scripts are authored by editor users and bundled on the server, so
 * without this an import could name any file the server process can read
 * (`import x from '/etc/passwd' with { type: 'text' }`) and get it back in the
 * bundle. The plugin lets the bundler read only:
 *
 *   - the temporary workspace holding the site's own script files, and
 *   - the dependency cache's `node_modules` for the site's locked packages.
 *
 * `onLoad` is the enforcement point: esbuild calls it for every file it reads
 * as a module, however the path was produced, and it decides on the real
 * (link-resolved) path. `onResolve` exists so that an import pointing outside
 * the roots gets the same answer whether or not the file is there.
 *
 * esbuild has three reads that never reach `onLoad`, each closed separately:
 *
 *   - `tsconfig.json` and what it `extends`: `buildSiteRuntimeScripts` passes
 *     `tsconfigRaw`, so none is read from disk.
 *   - Input source maps: a `sourceMappingURL` comment makes esbuild read the
 *     linked map, or every file an inline map lists under `sources`. `onLoad`
 *     disarms those comments.
 *   - Directory listings for pattern imports (`import(`./${name}.js`)`):
 *     esbuild expands them itself by scanning the folder the pattern starts
 *     in. `onLoad` refuses a pattern that can reach above the importing file.
 *   - `data:` URL modules: parsed as code in their own namespace. `onResolve`
 *     refuses them.
 */

/** Import kinds whose target esbuild parses as a script. */
const IMPORTS_CODE: ReadonlySet<esbuild.ImportKind> = new Set([
  'entry-point',
  'import-statement',
  'dynamic-import',
  'require-call',
  'require-resolve',
])

/** Marks the nested `build.resolve` call so `onResolve` does not recurse. */
const NESTED_RESOLVE = { instaticConfinedResolve: true }

type ScriptLoader = Extract<Loader, 'js' | 'jsx' | 'ts' | 'tsx'>

/** esbuild's default loader for the file types this plugin has to read. */
function sourceLoaderFor(path: string): Loader | undefined {
  const lower = path.toLowerCase()
  if (lower.endsWith('.module.css')) return 'local-css'
  switch (extname(lower)) {
    // esbuild reads a file with no extension as JavaScript.
    case '':
    case '.js':
    case '.mjs':
    case '.cjs':
      return 'js'
    case '.jsx':
      return 'jsx'
    case '.ts':
    case '.mts':
    case '.cts':
      return 'ts'
    case '.tsx':
      return 'tsx'
    case '.css':
      return 'css'
    default:
      return undefined
  }
}

function isScriptLoader(loader: Loader): loader is ScriptLoader {
  return loader === 'js' || loader === 'jsx' || loader === 'ts' || loader === 'tsx'
}

/**
 * A source map comment (`//# sourceMappingURL=…`, `/*# … *\/`, the older `@`
 * form). Linked and inline maps are both disarmed, so input source maps are
 * never followed. The match needs the comment marker, which leaves ordinary
 * strings that mention `sourceMappingURL=` as written.
 */
const SOURCE_MAP_COMMENT = /([#@]\s*)sourceMappingURL=/g

/**
 * Cheap test for "this file may hold a call-form `import` or a `require`".
 * It passes on anything that is not plainly a static `import` statement or
 * `import.meta` (so a comment of any kind between `import` and its
 * parenthesis, or `import.source(`, still counts), on `require`, and on an
 * identifier escape that could spell `require`. Files that fail it, which is
 * most ESM library files, skip the probe below.
 */
const MAY_HOLD_IMPORT_CALL = /import(?!\s*[\w$*{"']|\s*\.\s*meta\b)|require|\\u/

/** esbuild's two reports of a pattern import that matched nothing. */
const UNMATCHED_PATTERN_MESSAGE = /^(?:The glob pattern |Could not resolve )[\w.]+\("(.*)"\)/

/** Build settings that change how a file is parsed or folded, so the probe reads it the same way. */
const PARSE_OPTIONS = [
  'define',
  'jsx',
  'jsxFactory',
  'jsxFragment',
  'jsxImportSource',
  'minify',
  'minifySyntax',
  'platform',
  'supported',
  'target',
  'tsconfigRaw',
] as const

/**
 * Whether a script holds a pattern import that can reach above its own folder.
 *
 * esbuild turns `import(`./pages/${name}.js`)` and `require('./x/' + name)`
 * into a scan of the folder the pattern starts in, and bundles every match.
 * A pattern with `..` in it can start that scan anywhere on the server, and
 * the matches (or just how many there were) come back to the caller. Patterns
 * that only go down from the importing file stay inside the roots, so they
 * are left alone.
 *
 * Only esbuild knows which calls it treats as patterns and what text it joins
 * them into (it also expands calls it later deletes as dead code), so the
 * question is put to esbuild: the file is bundled on its own, as if it sat in
 * a folder that does not exist, with every ordinary import left external.
 * From there a pattern that stays below the file can match nothing, and
 * esbuild names it in a message. A pattern that climbs either matches a real
 * file, which shows up as a second file being loaded, or is named in a
 * message with `..` in it. Both are refused, so the answer does not depend on
 * what is on disk.
 */
async function holdsClimbingPatternImport(
  source: string,
  loader: ScriptLoader,
  probeDir: string,
  parseOptions: esbuild.BuildOptions,
): Promise<boolean> {
  if (!MAY_HOLD_IMPORT_CALL.test(source)) return false

  const probePath = join(probeDir, 'probe')
  let matchedAFile = false
  const messages: esbuild.Message[] = []
  try {
    const result = await esbuild.build({
      ...parseOptions,
      bundle: true,
      entryPoints: [probePath],
      format: 'esm',
      logLevel: 'silent',
      write: false,
      plugins: [{
        name: 'instatic-pattern-import-probe',
        setup(probe) {
          probe.onResolve({ filter: /.*/ }, (args) =>
            args.path === probePath ? { path: probePath, namespace: 'file' } : { path: args.path, external: true })
          probe.onLoad({ filter: /.*/ }, (args) => {
            if (args.path === probePath) return { contents: source, loader, resolveDir: probeDir }
            matchedAFile = true
            return { contents: '', loader: 'js' }
          })
        },
      }],
    })
    messages.push(...result.warnings)
  } catch (err) {
    // A file that does not parse fails here too; the build itself reports it.
    if (!isBuildFailure(err)) throw err
    messages.push(...err.errors, ...err.warnings)
  }

  return matchedAFile
    || messages.some((message) => UNMATCHED_PATTERN_MESSAGE.exec(message.text)?.[1]?.includes('..'))
}

function isBuildFailure(err: unknown): err is esbuild.BuildFailure {
  return err instanceof Error && Array.isArray((err as Partial<esbuild.BuildFailure>).errors)
}

function realPathOrNull(path: string): string | null {
  try {
    return realpathSync.native(path)
  } catch (_err) {
    // A path that does not exist cannot be read, so it is not inside a root.
    return null
  }
}

export interface BuildConfinement {
  /** Register first in every server-side build of site scripts. */
  plugin: Plugin
  /** Whether `path`, with links resolved, is a file the build may read. */
  isInsideRoots: (path: string) => boolean
}

export function confineBuildToRoots(roots: readonly string[]): BuildConfinement {
  const realRoots = roots.map(realPathOrNull).filter((root): root is string => root !== null)

  const isWrittenInsideRoots = (path: string): boolean =>
    realRoots.some((root) => isPathWithin(root, path))

  const isInsideRoots = (path: string): boolean => {
    const real = realPathOrNull(path)
    return real !== null && isWrittenInsideRoots(real)
  }

  // The same text esbuild uses for a path it cannot find, so an import that
  // points outside the roots reads the same whether or not the file exists.
  const notResolved = (path: string) => ({ errors: [{ text: `Could not resolve "${path}"` }] })

  const plugin: Plugin = {
    name: 'instatic-confine-site-build',
    setup(build) {
      const parseOptions: esbuild.BuildOptions = Object.fromEntries(
        PARSE_OPTIONS.flatMap((key) => (build.initialOptions[key] === undefined ? [] : [[key, build.initialOptions[key]]])),
      )
      // A folder that does not exist and that no site file can be named into.
      const probeDir = join(realRoots[0] ?? '/', `.instatic-probe-${randomUUID()}`)

      build.onResolve({ filter: /.*/ }, async (args) => {
        if (args.pluginData === NESTED_RESOLVE) return undefined

        const attributeType = args.with.type
        if (attributeType !== undefined && attributeType !== 'json') {
          return {
            errors: [{ text: `Import attribute type "${attributeType}" is not available in site scripts` }],
          }
        }

        // A `data:` module is parsed as code without ever reaching `onLoad`,
        // so nothing above could be checked inside it.
        if (IMPORTS_CODE.has(args.kind) && /^data:/i.test(args.path)) {
          return { errors: [{ text: 'data: URL imports are not available in site scripts' }] }
        }

        // Path imports are settled from the path as written, without asking
        // the disk: inside the roots esbuild resolves them itself (and
        // `onLoad` checks what it finds), outside them they do not resolve.
        if (args.path.startsWith('./') || args.path.startsWith('../') || isAbsolute(args.path)) {
          return isWrittenInsideRoots(resolve(args.resolveDir, args.path)) ? undefined : notResolved(args.path)
        }

        // Everything else (package names, and paths dressed as one such as
        // `pkg/../../x`) is resolved first and judged on where it landed.
        const resolved = await build.resolve(args.path, {
          importer: args.importer,
          kind: args.kind,
          namespace: args.namespace,
          resolveDir: args.resolveDir,
          with: args.with,
          pluginData: NESTED_RESOLVE,
        })
        if (resolved.errors.length > 0) {
          return { errors: resolved.errors, warnings: resolved.warnings }
        }

        if (resolved.external) return { path: resolved.path, external: true, warnings: resolved.warnings }
        // Not a file: a module the package switched off for browsers
        // (`"browser": { "fs": false }`). esbuild settles those itself.
        if (resolved.namespace !== 'file') return undefined
        if (!isInsideRoots(resolved.path)) return notResolved(args.path)

        return {
          path: resolved.path,
          namespace: resolved.namespace,
          sideEffects: resolved.sideEffects,
          suffix: resolved.suffix,
          warnings: resolved.warnings,
        }
      })

      build.onLoad({ filter: /.*/, namespace: 'file' }, async (args) => {
        if (!isInsideRoots(args.path)) {
          return {
            errors: [{ text: 'This file is outside the site\'s script files and packages, so it cannot be bundled' }],
          }
        }

        const loader = sourceLoaderFor(args.path)
        if (!loader) return undefined
        const source = await readFile(args.path, 'utf8')

        if (isScriptLoader(loader) && await holdsClimbingPatternImport(source, loader, probeDir, parseOptions)) {
          return {
            errors: [{ text: 'An import pattern in this file contains "..". Patterns may only reach files beside or below the importing file' }],
          }
        }

        const disarmed = source.replace(SOURCE_MAP_COMMENT, '$1sourceMappingURL-removed=')
        // A script always loads with the loader it was probed with: left to
        // its own defaults esbuild can pick another one (a file named `.ts`
        // is TypeScript to esbuild), and would then read patterns the probe
        // never saw. An untouched stylesheet loads through esbuild's defaults.
        if (isScriptLoader(loader) || disarmed !== source) return { contents: disarmed, loader }
        return undefined
      })
    },
  }

  return { plugin, isInsideRoots }
}
