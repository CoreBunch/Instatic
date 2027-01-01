/**
 * Slot-aware static-artefact IO helpers for Layer A of the publishing
 * architecture.
 *
 * Layout on disk:
 *
 *   <uploadsDir>/published/
 *     current             (one-line pointer file: `a` or `b`)
 *     a/                  (active or inactive slot)
 *       index.html        (for URL /)
 *       about.html        (for URL /about)
 *       posts/hello.html  (for URL /posts/hello)
 *     b/                  (the other slot — mirror structure)
 *
 * `current` is a plain FILE naming the active slot, swapped with the same
 * tmp + `rename` trick as every artefact. It used to be a symlink, which
 * read as one syscall but cannot be created by a standard user on Windows
 * (symlinks need admin rights or Developer Mode, so unprivileged users hit
 * EPERM). A pointer file needs no privilege on any OS, renames
 * atomically everywhere, and keeps one code path; `getActiveSlot` still
 * reads a legacy symlink so pre-existing installs keep serving until their
 * next publish rewrites `current` as a file.
 *
 * The two-slot swap guarantees that `current` always names a COMPLETE,
 * valid slot. Visitors see either the old generation or the new generation
 * — never a partial state, never a missing file: a slot is only ever wiped
 * while INACTIVE (`prepareInactiveSlot`), so a reader that resolved the
 * pointer just before a swap still reads a complete (old) generation.
 *
 * Full publish protocol (e.g. `publishDraftSite`):
 *   1. `prepareInactiveSlot`  — wipe the inactive slot directory, recreate empty
 *   2. `writeArtefact` × N   — write each page's HTML into the inactive slot
 *   3. `swapSlot`             — atomic pointer rename; `current` now names the new slot
 *
 * Incremental publish protocol (e.g. `publishDataRow`):
 *   - `updateArtefactInPlace` — tmp + rename into the ACTIVE slot
 *   - `removeArtefactInPlace` — unlink from the ACTIVE slot (slug change / deletion)
 *   - `removeArtefactsInPlace` — the same for a batch (pages whose loops went
 *     stale, see `loopArtefacts.ts`)
 *
 * Path safety: every on-disk path derived from a URL is validated by the
 * private `resolveArtefactPath` helper, which matches the style of
 * `assertPathWithin` in `server/util/pathWithin.ts`.
 */

import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path'
import {
  mkdir,
  readFile,
  readdir,
  readlink,
  rename,
  rm,
  rmdir,
  unlink,
  writeFile,
} from 'node:fs/promises'

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

type Slot = 'a' | 'b'

/**
 * Artefact URL path the site's `notFound` template bakes to. Maps to
 * `404.html` in the slot — deliberately the static-hosting convention
 * (Netlify / GitHub Pages serve `404.html` for unmatched routes), so a
 * published slot keeps working as a self-contained static export. The
 * dispatcher's fall-through 404 handler reads this artefact and serves it
 * with status 404.
 */
export const NOT_FOUND_ARTEFACT_URL_PATH = '/404'

/** Artefact URL path a page bakes to: the `index` slug is the site root. */
export function pageArtefactUrlPath(slug: string): string {
  return slug === 'index' ? '/' : `/${slug}`
}

// ---------------------------------------------------------------------------
// Private path helpers
// ---------------------------------------------------------------------------

function getPublishedDir(uploadsDir: string): string {
  return join(uploadsDir, 'published')
}

function getSlotDir(uploadsDir: string, slot: Slot): string {
  return join(getPublishedDir(uploadsDir), slot)
}

function getCurrentPointerPath(uploadsDir: string): string {
  return join(getPublishedDir(uploadsDir), 'current')
}

/**
 * URL path → relative disk path inside a slot directory.
 *
 * A page has ONE artefact whatever form its URL takes: `/foo` and `/foo/`
 * are the same route to the public router, so both map to `foo.html`. The
 * only `index.html` in a slot is the site root.
 *
 * Examples:
 *   /          → index.html
 *   /foo       → foo.html
 *   /foo/      → foo.html
 *   /foo/bar   → foo/bar.html
 */
function urlToDiskRelPath(urlPath: string): string {
  const stripped = urlPath.replace(/^\/+|\/+$/g, '')
  return stripped === '' ? 'index.html' : `${stripped}.html`
}

/**
 * Decode + validate a URL path, returning the safe (leading-slash-stripped)
 * relative path. Rejects:
 *   - `..` segments after URL-decoding (catches `%2e%2e` and similar)
 *   - Paths that resolve to an absolute path after stripping the leading `/`
 *
 * Throws on any violation. The raw relative path is what asset files
 * (CSS/JS bundles) map to; HTML artefacts run it through `urlToDiskRelPath`
 * for the `.html` / `index.html` mapping.
 */
function safeRelPath(urlPath: string): string {
  // Decode URL-encoded characters so %2e%2e is treated the same as ..
  let decoded: string
  try {
    decoded = decodeURIComponent(urlPath)
  } catch {
    throw new Error(`Artefact URL path "${urlPath}" is not valid URL-encoded text`)
  }

  // Reject any segment that is '..' (post-decode)
  const segments = decoded.split('/')
  if (segments.some((s) => s === '..')) {
    throw new Error(`Artefact URL path "${urlPath}" contains '..' path segments`)
  }

  // Reject embedded absolute paths after stripping the leading slash
  const stripped = decoded.startsWith('/') ? decoded.slice(1) : decoded
  if (isAbsolute(stripped)) {
    throw new Error(`Artefact URL path "${urlPath}" contains an embedded absolute path`)
  }

  return stripped
}

/**
 * Validate a URL path and return its relative disk path for an HTML artefact.
 *
 * Called by `resolveArtefactPath` (for write/remove paths) and directly by
 * `readArtefact` (for read paths).
 */
function computeDiskRelPath(urlPath: string): string {
  return urlToDiskRelPath(`/${safeRelPath(urlPath)}`)
}

/**
 * Resolve a URL path to an absolute on-disk path within `slotDir`.
 *
 * Applies `computeDiskRelPath` for URL validation, joins with `slotDir`,
 * then performs a final containment check — defence-in-depth, matching the
 * style of `assertPathWithin` in `server/util/pathWithin.ts`.
 *
 * Throws on any escape attempt.
 */
function resolveArtefactPath(slotDir: string, urlPath: string): string {
  const diskRelPath = computeDiskRelPath(urlPath)
  const resolved = join(slotDir, diskRelPath)
  const rel = relative(slotDir, resolved)

  // Defence-in-depth containment check
  if (rel.startsWith('..') || isAbsolute(rel)) {
    throw new Error(`Artefact URL path "${urlPath}" escapes the publish root`)
  }

  return resolved
}

// ---------------------------------------------------------------------------
// Portable stylesheet links
// ---------------------------------------------------------------------------

/** A stylesheet link to a CSS bundle, root-absolute as the publisher emits it. */
const ROOT_STYLESHEET_LINK = /(<link rel="stylesheet" href=")\/(?=_instatic\/css\/)/g

/** The same link as `toPortableStylesheetLinks` writes it to disk. */
const PORTABLE_STYLESHEET_LINK = /(<link rel="stylesheet" href=")(?:\.\.\/)*(?=_instatic\/css\/)/g

/**
 * Point a page's CSS bundle links at the slot's own `_instatic/css/`,
 * relative to the page's file (`posts/hello.html` → `../_instatic/css/…`).
 * A copy of the slot then still finds its styles from a subfolder of another
 * site.
 *
 * `404.html` keeps its root-absolute links: static hosts answer every missed
 * address with that one file, at any depth, so no relative link fits them all.
 */
function toPortableStylesheetLinks(slotDir: string, filePath: string, html: string): string {
  if (filePath === resolveArtefactPath(slotDir, NOT_FOUND_ARTEFACT_URL_PATH)) return html
  const toSlotRoot = relative(dirname(filePath), slotDir).split(sep).join('/')
  const prefix = toSlotRoot === '' ? '' : `${toSlotRoot}/`
  return html.replace(ROOT_STYLESHEET_LINK, `$1${prefix}`)
}

/**
 * Undo `toPortableStylesheetLinks` for a page the server is about to send.
 * One file answers both `/about` and `/about/`, and a browser resolves a
 * relative link differently for each.
 */
function toRootStylesheetLinks(html: string): string {
  return html.replace(PORTABLE_STYLESHEET_LINK, '$1/')
}

/** Type guard for Node.js system errors with an `errno` code. */
function isNodeError(err: unknown): err is NodeJS.ErrnoException {
  return err instanceof Error && 'code' in err
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Return the currently-active slot (`'a'` or `'b'`) by reading the `current`
 * pointer file.
 *
 * Returns `'a'` when the pointer does not exist (first-ever publish; the
 * inactive slot defaults to `'b'` in that case so the first
 * `prepareInactiveSlot` call writes into `b/` and swaps to it).
 *
 * Legacy compatibility: installs that published before the pointer-file
 * mechanism have `current` as a symlink. `readFile` on a directory symlink
 * fails (EISDIR and friends), so fall through to `readlink` and accept both
 * relative (`a`) and absolute (junction-style) targets. The next `swapSlot`
 * replaces the symlink with a pointer file.
 */
export async function getActiveSlot(uploadsDir: string): Promise<Slot> {
  const currentPath = getCurrentPointerPath(uploadsDir)
  try {
    const pointer = (await readFile(currentPath, 'utf-8')).trim()
    if (pointer === 'a' || pointer === 'b') return pointer
  } catch (err) {
    if (isNodeError(err) && err.code !== 'ENOENT') {
      try {
        const target = basename((await readlink(currentPath)).trim())
        if (target === 'a' || target === 'b') return target
      } catch {
        // Neither a pointer file nor a readable symlink — first ever publish.
      }
    }
  }
  return 'a'
}

/**
 * Return the inactive slot — whichever of `'a'` and `'b'` the `current`
 * symlink does NOT point to. Defaults to `'b'` on first run (no symlink).
 */
export async function getInactiveSlot(uploadsDir: string): Promise<Slot> {
  const active = await getActiveSlot(uploadsDir)
  return active === 'a' ? 'b' : 'a'
}

/**
 * Wipe and recreate the inactive slot directory — step 1 of the full publish
 * protocol.
 *
 * Safe because:
 *   - The `current` symlink still points to the ACTIVE slot during this step.
 *   - No visitor request ever reads through the inactive slot.
 *   - In-flight readers that opened files in the old inactive slot (impossible
 *     in a correctly functioning publish cycle) would still hold valid fds.
 *
 * Returns the slot name and its absolute path.
 */
export async function prepareInactiveSlot(
  uploadsDir: string,
): Promise<{ slot: Slot; slotDir: string }> {
  const slot = await getInactiveSlot(uploadsDir)
  const dir = getSlotDir(uploadsDir, slot)

  // Ensure the parent published/ directory exists before touching the slot
  await mkdir(getPublishedDir(uploadsDir), { recursive: true })

  // Wipe any stale files from the previous generation (safe: inactive slot)
  await rm(dir, { recursive: true, force: true })

  // Recreate as a clean empty directory
  await mkdir(dir, { recursive: true })

  return { slot, slotDir: dir }
}

/**
 * Atomic per-file write into a slot directory — step 2 of the full publish
 * protocol (repeated per page).
 *
 * Writes to `<final>.tmp`, then `rename(2)`s into place so no reader ever
 * sees a partial write. Creates the necessary subdirectory tree as needed.
 * The file on disk links its CSS bundles relatively; `readArtefact` returns
 * the HTML as it was passed in here.
 *
 * @param slotDir  Absolute path to the target slot directory.
 * @param urlPath  The public route URL path (e.g. `/about` or `/posts/foo`).
 * @param html     The HTML string to write.
 */
export async function writeArtefact(
  slotDir: string,
  urlPath: string,
  html: string,
): Promise<void> {
  const finalPath = resolveArtefactPath(slotDir, urlPath)
  const tmpPath = `${finalPath}.tmp`

  await mkdir(dirname(finalPath), { recursive: true })
  await writeFile(tmpPath, toPortableStylesheetLinks(slotDir, finalPath, html), 'utf-8')
  await rename(tmpPath, finalPath)
}

/**
 * Atomic pointer swap — step 3 (the final step) of the full publish protocol.
 *
 * Writes the target slot name to `current.tmp`, then `rename`s it over
 * `current`. A file-over-file rename is atomic on POSIX and replaces the
 * target on Windows too (`MoveFileEx` with replace) — no privileges needed
 * anywhere, unlike the symlink this mechanism replaced.
 *
 * Any leftover `current.tmp` from a previously-crashed publish is silently
 * removed before creating a new one.
 *
 * Legacy migration: when `current` is still a symlink from the pre-pointer
 * mechanism, the rename can be refused (directory-style links on Windows).
 * The fallback drops the old link entry and renames again — a
 * sub-millisecond window where `current` is absent, which `getActiveSlot`
 * resolves as the default slot; the swap completes immediately after.
 */
export async function swapSlot(uploadsDir: string, targetSlot: Slot): Promise<void> {
  const publishDir = getPublishedDir(uploadsDir)
  const currentPath = getCurrentPointerPath(uploadsDir)
  const tmpPath = join(publishDir, 'current.tmp')

  // Ensure the published/ directory exists (may be first ever publish)
  await mkdir(publishDir, { recursive: true })

  // Remove any leftover tmp entry from a previous crashed publish
  await removeCurrentEntry(tmpPath)

  await writeFile(tmpPath, targetSlot, 'utf-8')

  // Atomically replace `current` with the new pointer.
  try {
    await rename(tmpPath, currentPath)
  } catch (err) {
    // Replacing a legacy symlink can be refused (notably directory-style
    // links on Windows): drop the old entry, then rename into the free path.
    const code = (err as NodeJS.ErrnoException).code
    if (code !== 'EEXIST' && code !== 'EPERM' && code !== 'EISDIR' && code !== 'EACCES') throw err
    await removeCurrentEntry(currentPath)
    await rename(tmpPath, currentPath)
  }
}

/**
 * Remove a `current`/`current.tmp` entry cross-platform, tolerating every
 * historical shape: a pointer file or a POSIX symlink (`unlink`), or a
 * Windows directory symlink/junction from the legacy mechanism, which can
 * reject `unlink` (`EPERM`/`EISDIR`) — there `rmdir` removes the link entry
 * without recursing into the slot it points at. A missing path is a no-op.
 */
async function removeCurrentEntry(path: string): Promise<void> {
  try {
    await unlink(path)
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    if (code === 'ENOENT') return
    if (code !== 'EPERM' && code !== 'EISDIR' && code !== 'EACCES') throw err
    try {
      await rmdir(path)
    } catch (err2) {
      if ((err2 as NodeJS.ErrnoException).code !== 'ENOENT') throw err2
    }
  }
}

/**
 * Read a file from the currently-active slot: resolve the `current` pointer,
 * then read `<slot>/<relPath>`.
 *
 * **Races and retry:** the pointer resolve and the file read are two IO
 * operations, and the writer's rename/wipe runs in parallel on the Bun IO
 * thread pool, so transient misses are possible:
 *
 *   - The reader resolves the pointer to the OLD slot just before a swap.
 *     That slot is still a complete previous generation — a valid read —
 *     until the NEXT publish's `prepareInactiveSlot` wipes it, which is the
 *     only way `ENOENT`/`ENOTDIR` appears mid-read. By then the pointer
 *     names the new slot, so the next attempt reads the fully-written
 *     generation.
 *   - `EINVAL` is kept from the symlink era (macOS APFS surfaced it while an
 *     entry was mid-rename) — harmless to retry, defensive to keep while
 *     legacy symlinks are still being migrated.
 *
 * Up to 5 attempts with a `setImmediate` drain between each so the writer's
 * pending IO callbacks fire first; every other error is a miss (`null`).
 */
async function readFromActiveSlot(uploadsDir: string, relPath: string): Promise<Buffer | null> {
  for (let attempt = 0; attempt < 5; attempt++) {
    // Re-resolve the pointer on every attempt so a mid-retry swap lands the
    // read in the new generation.
    const slot = await getActiveSlot(uploadsDir)
    try {
      return await readFile(join(getSlotDir(uploadsDir, slot), relPath))
    } catch (err) {
      const code = isNodeError(err) ? err.code : null
      if (code !== 'ENOENT' && code !== 'ENOTDIR' && code !== 'EINVAL') {
        return null // Non-retriable IO error — treat as miss
      }
      if (attempt < 4) {
        await new Promise<void>((resolve) => setImmediate(resolve))
      }
    }
  }

  return null
}

/**
 * Read a static artefact from the currently-active slot.
 *
 * Returns `null` if:
 *   - Nothing has been published yet (`current` pointer absent, empty slot).
 *   - The file does not exist in the active slot (route not published to disk).
 *   - The URL path escapes the published root (path safety).
 *   - Any other IO error occurs (treated as a miss, never thrown).
 *
 * Cheap enough to call on every canonical-query-empty visitor request (Layer A
 * fast path: a one-line pointer read + one file read on cache hit, no DB).
 */
export async function readArtefact(uploadsDir: string, urlPath: string): Promise<string | null> {
  // Validate the URL and compute the relative disk path
  let diskRelPath: string
  try {
    diskRelPath = computeDiskRelPath(urlPath)
  } catch {
    // Unsafe path — return null rather than throw (callers expect null on miss)
    return null
  }

  const buffer = await readFromActiveSlot(uploadsDir, diskRelPath)
  return buffer === null ? null : toRootStylesheetLinks(buffer.toString('utf-8'))
}

/**
 * Write a single artefact into the ACTIVE slot in-place.
 *
 * Used by `publishDataRow` for incremental updates. Uses the same
 * `<final>.tmp` + `rename(2)` trick as `writeArtefact`, so the old HTML is
 * visible to readers up to the exact moment the new HTML is ready.
 *
 * Per-file atomicity is sufficient here because only a single file changes;
 * the two-slot swap is only needed for full publishes where many files change
 * at once.
 */
export async function updateArtefactInPlace(
  uploadsDir: string,
  urlPath: string,
  html: string,
): Promise<void> {
  const slot = await getActiveSlot(uploadsDir)
  const dir = getSlotDir(uploadsDir, slot)
  await writeArtefact(dir, urlPath, html)
}

/**
 * Remove a single artefact from the ACTIVE slot in-place.
 *
 * Used when an incremental publish removes or renames a row (slug change or
 * deletion). No-op if the artefact does not exist. Unsafe paths are ignored
 * silently (path safety: never throw from a remove path).
 *
 * The inactive slot is not touched — any stale file there will be swept by
 * the next `prepareInactiveSlot` call.
 */
export async function removeArtefactInPlace(
  uploadsDir: string,
  urlPath: string,
): Promise<void> {
  await removeArtefactsInPlace(uploadsDir, [urlPath])
}

/**
 * Remove several artefacts from the ACTIVE slot in-place, resolving the slot
 * once. Same contract as `removeArtefactInPlace` per path: a missing file is a
 * no-op and an unsafe path is skipped.
 */
export async function removeArtefactsInPlace(
  uploadsDir: string,
  urlPaths: readonly string[],
): Promise<void> {
  if (urlPaths.length === 0) return
  const slot = await getActiveSlot(uploadsDir)
  const dir = getSlotDir(uploadsDir, slot)

  for (const urlPath of urlPaths) {
    let filePath: string
    try {
      filePath = resolveArtefactPath(dir, urlPath)
    } catch {
      // Unsafe path — ignore silently
      continue
    }
    // force: true makes this a no-op if the file doesn't exist
    await rm(filePath, { force: true })
  }
}

/**
 * Remove every baked HTML page from BOTH slots, leaving CSS and runtime
 * assets in place. Every route then renders live until the next publish
 * rebuilds the slot. For changes that can alter any baked page at once and
 * must not wait for a publish (a table's access rule: its rows may be listed
 * on any page). The inactive slot is cleared too: it is not served, but it
 * is the previous generation and would otherwise keep the old pages on disk.
 */
export async function removeAllHtmlArtefactsInPlace(uploadsDir: string): Promise<void> {
  const walk = async (dir: string): Promise<void> => {
    let entries
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch (err) {
      if (isNodeError(err) && err.code === 'ENOENT') return // nothing published yet
      throw err
    }
    for (const entry of entries) {
      const full = join(dir, entry.name)
      if (entry.isDirectory()) await walk(full)
      else if (entry.name.endsWith('.html')) await rm(full, { force: true })
    }
  }
  for (const slot of ['a', 'b'] as const) await walk(getSlotDir(uploadsDir, slot))
}

// ---------------------------------------------------------------------------
// Static asset IO (CSS bundles + runtime JS) — complete static publishing
//
// Published pages reference their CSS at `/_instatic/css/<bundle>-<hash>.css` and
// their JS at `/_instatic/assets/<versionId>/...`. To make the published slot a
// self-contained, server-independent static export, the full publish writes
// those exact files into the slot under the same path. The visitor router
// then serves them straight off disk (no DB, no per-request rebuild). The
// content hash in each filename keeps `Cache-Control: immutable` correct
// across slot swaps.
// ---------------------------------------------------------------------------

/**
 * Write an asset (CSS/JS) into a slot directory at the relative path derived
 * from its public URL path (e.g. `/_instatic/css/style-abc123.css`). Mirrors
 * `writeArtefact`'s tmp + `rename(2)` atomicity. No-op-safe to call repeatedly
 * with identical content-hashed filenames across pages.
 */
export async function writeStaticAsset(
  slotDir: string,
  publicPath: string,
  bytes: Uint8Array,
): Promise<void> {
  const relPath = safeRelPath(publicPath)
  const finalPath = join(slotDir, relPath)
  const rel = relative(slotDir, finalPath)
  if (rel.startsWith('..') || isAbsolute(rel)) {
    throw new Error(`Static asset path "${publicPath}" escapes the publish root`)
  }
  const tmpPath = `${finalPath}.tmp`
  await mkdir(dirname(finalPath), { recursive: true })
  await writeFile(tmpPath, bytes)
  await rename(tmpPath, finalPath)
}

/**
 * Read a static asset from the active publish slot. Returns the raw bytes,
 * or `null` on any miss (nothing published, file absent, unsafe path).
 * Shares `readArtefact`'s pointer-resolve + retry loop so it survives the
 * brief slot-swap window on every OS.
 */
export async function readStaticAsset(uploadsDir: string, publicPath: string): Promise<Uint8Array | null> {
  let relPath: string
  try {
    relPath = safeRelPath(publicPath)
  } catch {
    return null
  }
  if (relPath === '' || relPath.endsWith('/')) return null

  const buffer = await readFromActiveSlot(uploadsDir, relPath)
  return buffer === null ? null : new Uint8Array(buffer)
}
