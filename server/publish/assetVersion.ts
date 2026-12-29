/**
 * Content-versioned script assets: the version stamped into a script URL and
 * the caching rule its route answers with.
 *
 * `assetContentVersion` is a short SHA-256 of a script body. It is stamped as
 * `?v=` on the tags that reference `/_instatic/module-js/<id>.js`,
 * `/_instatic/hole-runtime.js` and `/_instatic/assets/loop-runtime.js`, so the
 * URL changes exactly when the body does. It is derived from the body alone:
 * it survives a restart (unlike the process-local `publishVersion`) and
 * changes on a CMS upgrade that ships a new script (unlike the site snapshot
 * hash).
 *
 * `serveVersionedScript` is the one response rule those three routes share.
 *
 * A plugin's own frontend files (`/uploads/plugins/<id>/<version>/...`) follow
 * the same rule from a file on disk: the version is recorded in the manifest
 * at install (`assetVersions`), stamped on the tag at publish, and checked
 * against the file by `uploadedAssetCacheControl` when it is served.
 */
import { createHash } from 'node:crypto'

export function assetContentVersion(body: string | Uint8Array): string {
  return createHash('sha256').update(body).digest('hex').slice(0, 12)
}

/** How long a URL that names its body may be reused without asking again. */
const VERSIONED_CACHE_CONTROL = 'public, max-age=3600'

type FileVersion = { size: number; mtimeMs: number; version: string }
const fileVersions = new Map<string, FileVersion>()
/** Plugin files are few; the bound only keeps a long-lived server from growing. */
const FILE_VERSIONS_MAX = 500
const VERSIONED_FILE_MAX_BYTES = 8 * 1024 * 1024

/**
 * The caching rule for an uploaded plugin file asked for with `?v=`:
 * `public, max-age=3600` when `v` is the content version of the file as it
 * is on disk now, else `null` (the caller keeps its `no-cache`). The file is
 * hashed once and again only when its size or modification time changes, so
 * reinstalling different bytes under the same path stops the old `v` matching.
 */
export async function uploadedAssetCacheControl(filePath: string, urlVersion: string): Promise<string | null> {
  const file = Bun.file(filePath)
  // Scripts and stylesheets are small. A large file (a plugin's data set) is
  // never linked with a version, and is not worth reading to find that out.
  if (!(await file.exists()) || file.size > VERSIONED_FILE_MAX_BYTES) return null
  let known = fileVersions.get(filePath)
  if (!known || known.size !== file.size || known.mtimeMs !== file.lastModified) {
    known = { size: file.size, mtimeMs: file.lastModified, version: assetContentVersion(new Uint8Array(await file.arrayBuffer())) }
    fileVersions.delete(filePath)
    if (fileVersions.size >= FILE_VERSIONS_MAX) fileVersions.delete(fileVersions.keys().next().value!)
    fileVersions.set(filePath, known)
  }
  return known.version === urlVersion ? VERSIONED_CACHE_CONTROL : null
}

/** True when an `If-None-Match` header names `etag` (weak comparison, `*` included). */
function ifNoneMatchNames(header: string | null, etag: string): boolean {
  if (!header) return false
  return header.split(',').some((candidate) => {
    const tag = candidate.trim()
    return tag === '*' || (tag.startsWith('W/') ? tag.slice(2) : tag) === etag
  })
}

/**
 * Answer a GET for a script whose URL may carry its content version.
 *
 * - `?v=` equal to `version`: the URL names this body, so it is cacheable for
 *   an hour (`public, max-age=3600`).
 * - Any other URL (a page baked before the script changed, or no `?v=`):
 *   `no-cache`, so a stale URL never pins a body it does not name.
 *
 * Every response carries `ETag: "<version>"`, and a request whose
 * `If-None-Match` names it gets `304 Not Modified` with no body. That is what
 * keeps a stale URL cheap: it revalidates on each view instead of
 * re-downloading the script.
 */
export function serveVersionedScript(
  req: Request,
  url: URL,
  script: { body: string; version: string },
): Response {
  const etag = `"${script.version}"`
  const headers = {
    'content-type': 'text/javascript; charset=utf-8',
    'cache-control': url.searchParams.get('v') === script.version ? VERSIONED_CACHE_CONTROL : 'no-cache',
    etag,
  }
  if (ifNoneMatchNames(req.headers.get('if-none-match'), etag)) {
    return new Response(null, { status: 304, headers })
  }
  return new Response(script.body, { headers })
}
