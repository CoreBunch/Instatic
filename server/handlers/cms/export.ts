import { exportRowAttachments } from '../../repositories/rowAttachments'
import { PrivateArchiveFiles } from '../../archive/privateFiles'
import { attachmentArchivePath, type BundleAttachment } from '@core/data/attachments'
/**
 * Site bundle export endpoint.
 *
 *   GET  /admin/api/cms/export
 *   POST /admin/api/cms/export
 *   POST /admin/api/cms/export/estimate   → { bytes } (size only, no download)
 *
 * Returns a ZIP archive that captures a full or partial site state:
 *   - `.instatic/site-bundle.json` with the portable manifest
 *   - `media/<storagePath>` raw files when media is included
 *
 * The manifest contains:
 *   - optionally the lean site shell (breakpoints, settings, classes, files, runtime)
 *   - selected (or all) data tables
 *   - selected (or all) non-deleted data rows
 *   - optionally: non-deleted media asset metadata
 *
 * The `/export/estimate` path runs the IDENTICAL selection logic but reports
 * only the bundle's byte size — without reading media files off disk or
 * assembling the ZIP. The estimate is therefore exact: stored archive size
 * depends only on manifest bytes, entry names, and media byte lengths.
 *
 * Filter options (GET → query string, POST → JSON body or form field via ExportRequestSchema):
 *   tables       — comma-separated table ids (GET) or string[] (POST); default all
 *   rowIds       — comma-separated row ids (GET) or string[] (POST); default all
 *   includeMedia — `1`/`0` (GET) or boolean (POST); default false
 *   includeSite  — `1`/`0` (GET, default 1) or boolean (POST, default true)
 *
 * Requires the `data.export` capability — split out of `site.read` in
 * B8 because the bundle bytes include every author's drafts, which
 * `site.read` (held by Client) should not imply.
 *
 * Additionally: table and row visibility use the same predicates as direct
 * row/attachment reads. The transfer capability never grants access to
 * otherwise unreadable content or private attachments.
 * The draft site shell needs `site.read`, and media files and folders need
 * `media.read`; without them the bundle leaves those parts out, as it does
 * for tables.
 * The bundle holds the rows the caller can read: every row of the table
 * families it can open, or only its own rows when it is held to those.
 */
import { exportBundlePublication } from '../../repositories/bundlePublication'
import { runtimeArchivePath, type BundlePublication } from '@core/data/bundlePublication'
import { serializeCollabAwareWrite } from '../../repositories/rowWriteEvents'
import { withPublishLock } from '../../publish/publishState'
import { runPublishFlush } from '../../publish/publishFlush'
import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { DbClient } from '../../db/client'
import { requireCapability, userHasCapability } from '../../auth/authz'
import { getDraftSite } from '../../repositories/site'
import { listDataTables } from '../../repositories/data/tables'
import { listProtectedTables } from '../../repositories/data/tableAccess'
import type { AccessRule } from '@core/members'
import { listDataRows } from '../../repositories/data/rows'
import { listExportableRedirects } from '../../repositories/data/publish'
import { listMediaAssetsForExport, countMediaAssetsForExport } from '../../repositories/media'
import { listExportableMediaFolders } from '../../repositories/mediaFolders'
import { jsonResponse, readValidatedBody } from '../../http'
import { CMS_API_PREFIX, type CmsHandlerOptions } from './shared'
import { ExportRequestSchema, type MediaAssetMetadata, type SiteBundle } from '@core/data/bundleSchema'
import {
  BUNDLE_ARCHIVE_MANIFEST_PATH,
  mediaArchivePath,
  type SiteBundleArchiveManifest,
} from '@core/data/bundleArchive'
import { canReadTable, canReadDataRow, rowVisibilityFor, seesOnlyOwnRows } from '../../auth/dataAccess'
import { createStoredZipStream, estimateStoredZipSize, type StoredZipEntry } from '../../archive/storedZip'
import { isMainScope, resolveBranchScopeById, type BranchScope } from '../../branches/scope'

const EXPORT_PATH = `${CMS_API_PREFIX}/export`
const EXPORT_ESTIMATE_PATH = `${CMS_API_PREFIX}/export/estimate`
const EXPORT_SUMMARY_PATH = `${CMS_API_PREFIX}/export/summary`

/** A media asset row enriched with its storage path, as loaded for export. */
type ExportableAsset = Awaited<ReturnType<typeof listMediaAssetsForExport>>[number]

interface ExportArchiveAsset {
  asset: ExportableAsset
  filePath: string
  sizeBytes: number
}

/**
 * The metadata fields of a bundle media entry — everything except the Base64
 * payload. Shared by the real export (which appends the encoded bytes) and the
 * estimate (which appends an empty string and sizes the bytes analytically).
 */
function mediaEntryMetadata(asset: ExportableAsset, sizeBytes = asset.sizeBytes): MediaAssetMetadata {
  return {
    id: asset.id,
    filename: asset.filename,
    mimeType: asset.mimeType,
    sizeBytes,
    altText: asset.altText,
    caption: asset.caption,
    title: asset.title,
    tags: asset.tags,
    width: asset.width,
    height: asset.height,
    durationMs: asset.durationMs,
    dominantColor: asset.dominantColor,
    blurHash: asset.blurHash,
    storagePath: asset.storagePath,
    posterPath: asset.posterPath,
    folderIds: asset.folderIds,
  }
}

interface ExportSelection {
  shell: NonNullable<Awaited<ReturnType<typeof getDraftSite>>>
  tables: Awaited<ReturnType<typeof listDataTables>>
  /** Access rules of the exported tables that are not open to anyone. */
  tableAccess: Record<string, AccessRule>
  rows: Awaited<ReturnType<typeof listDataRows>>
  publication: BundlePublication
  runtimeBytes: Uint8Array[]
  attachments: BundleAttachment[]
  attachmentPaths: string[]
  includeMedia: boolean
  includeSite: boolean
  /** Folder tree, or undefined when folders weren't requested. */
  mediaFolders: SiteBundle['mediaFolders']
  /** Self-consistent redirect set, or undefined when redirects weren't requested. */
  redirects: SiteBundle['redirects']
}

export async function handleExportRoute(
  req: Request,
  db: DbClient,
  scope: BranchScope,
  options: CmsHandlerOptions = {},
): Promise<Response | null> {
  const url = new URL(req.url)
  const isEstimate = url.pathname === EXPORT_ESTIMATE_PATH
  const isSummary = url.pathname === EXPORT_SUMMARY_PATH
  if (url.pathname !== EXPORT_PATH && !isEstimate && !isSummary) return null
  if (req.method !== 'GET' && req.method !== 'POST') {
    return jsonResponse({ error: 'Method not allowed' }, { status: 405 })
  }

  const user = await requireCapability(req, db, 'data.export')
  if (user instanceof Response) return user

  const mayReadSite = userHasCapability(user, 'site.read')
  const mayReadMedia = userHasCapability(user, 'media.read')

  // Summary — total counts of the non-table export categories, so the dialog
  // can label and disable categories independent of the current selection.
  if (isSummary) {
    const [media, mediaFolders, redirects] = await Promise.all([
      mayReadMedia ? countMediaAssetsForExport(db) : 0,
      mayReadMedia ? listExportableMediaFolders(db) : [],
      listExportableRedirects(db),
    ])
    return jsonResponse({ media, mediaFolders: mediaFolders.length, redirects: redirects.length })
  }

  // Parse filter options from query string (GET) or JSON body (POST). A
  // `selections` of `undefined` means "every table, all rows" (full export);
  // otherwise each entry names a table and, optionally, a row subset.
  let selections: { tableId: string; rowIds?: string[] }[] | undefined
  let includeMedia: boolean
  let includeSite: boolean
  let includeMediaFolders: boolean
  let includeRedirects: boolean
  // The form-POST download names its branch in the body (see ExportRequestSchema).
  let exportScope = scope

  if (req.method === 'POST') {
    const exportReq = await readValidatedBody(req, ExportRequestSchema, {
      formJsonField: 'exportRequest',
    })
    if (!exportReq) {
      return jsonResponse({ error: 'Invalid export request body' }, { status: 400 })
    }
    selections = exportReq.tables
    includeMedia = exportReq.includeMedia ?? false
    includeSite = exportReq.includeSite ?? true
    includeMediaFolders = exportReq.includeMediaFolders ?? true
    includeRedirects = exportReq.includeRedirects ?? true
    if (exportReq.branchId !== undefined) {
      const requested = await resolveBranchScopeById(req, db, exportReq.branchId)
      if (requested instanceof Response) return requested
      exportScope = requested
    }
  } else {
    // GET supports whole-table selection only (comma-separated ids); row-level
    // subsets are a POST-only concern (the export dialog always POSTs).
    const tablesParam = url.searchParams.get('tables')
    selections = tablesParam
      ? tablesParam.split(',').filter(Boolean).map((tableId) => ({ tableId }))
      : undefined
    includeMedia = url.searchParams.get('includeMedia') === '1'
    includeSite = url.searchParams.get('includeSite') !== '0'
    includeMediaFolders = url.searchParams.get('includeMediaFolders') !== '0'
    includeRedirects = url.searchParams.get('includeRedirects') !== '0'
  }

  includeSite &&= mayReadSite
  includeMedia &&= mayReadMedia
  includeMediaFolders &&= mayReadMedia

  const privateFiles = new PrivateArchiveFiles()
  try {
    await runPublishFlush()
    const selection = await withPublishLock(() => serializeCollabAwareWrite(() => db.transaction(async (db): Promise<ExportSelection | Response> => {
      // Always load the site shell — needed for sourceSiteName even when includeSite=false
      const shell = await getDraftSite(db, exportScope)
      if (!shell) {
        return jsonResponse({ error: 'Site not initialised — run setup before exporting' }, { status: 404 })
      }

      // Resolve the table set: all tables for a full export, or just the named ones.
      const selectionByTable = selections ? new Map(selections.map((s) => [s.tableId, s])) : null
      // A table family the caller cannot open is not exported: `data.export`
      // says the caller may take a bundle, not which tables it may read.
      let tables = (await listDataTables(db, exportScope)).filter((table) => canReadTable(user, table))
      if (selectionByTable) {
        tables = tables.filter((t) => selectionByTable.has(t.id))
      }

      // Apply the same table and row gates as direct downloads before collecting
      // publication snapshots or private bytes. Export is not a read capability.
      const visibility = rowVisibilityFor(user)
      const rowsPerTable = await Promise.all(
        tables.map(async (table) => {
          const all = (await listDataRows(db, exportScope, table.id, visibility)).filter((row) => canReadDataRow(user, row))
          const sel = selectionByTable?.get(table.id)
          if (!sel?.rowIds) return all
          const want = new Set(sel.rowIds)
          return all.filter((r) => want.has(r.id))
        }),
      )
      const rows = rowsPerTable.flat().map((row) => isMainScope(exportScope) ? row : { ...row, status: 'draft' as const, publishedAt: null, scheduledPublishAt: null })

      // Media folder tree — cheap; gather whenever requested.
      const mediaFolders = includeMediaFolders ? await listExportableMediaFolders(db) : undefined

      // Redirects — keep the bundle self-consistent: only include redirects whose
      // table AND target row are part of this export, so the import can restore
      // them without dangling foreign keys (both FKs cascade-delete in the schema).
      let redirects: SiteBundle['redirects']
      if (includeRedirects) {
        const selectedTableIds = new Set(tables.map((t) => t.id))
        const selectedRowIds = new Set(rows.map((r) => r.id))
        const all = await listExportableRedirects(db)
        redirects = all.filter(
          (r) => selectedTableIds.has(r.tableId) && selectedRowIds.has(r.targetRowId),
        )
      }

      // A table's access rule is a live setting on the main branch.
      const exportedTableIds = new Set(tables.map((t) => t.id))
      const tableAccess = Object.fromEntries(
        (isMainScope(exportScope) ? await listProtectedTables(db) : [])
          .filter((entry) => exportedTableIds.has(entry.id))
          .map((entry) => [entry.id, entry.rule]),
      )

      const { publication, bytes: runtimeBytes } = await exportBundlePublication(db, exportScope, rows.map((row) => row.id))
      // A published site snapshot holds every page, component and layout. A
      // row that was once a page keeps its link to one after it is moved to a
      // custom table, so only an exporter who may read all of the site gets
      // the versions with their snapshots.
      if (!mayReadSite || !canReadTable(user, { system: true }) || seesOnlyOwnRows(user)) {
        publication.snapshots = []
        for (const row of publication.rows) row.versions = row.versions.map((version) => ({ ...version, siteSnapshotId: null }))
      }
      const { attachments, paths: attachmentPaths } = await exportRowAttachments(db, exportScope, rows.map((row) => row.id), isEstimate ? undefined : (bytes) => privateFiles.add(bytes))
      const selection: ExportSelection = {
        attachments, attachmentPaths,
        shell,
        publication,
        runtimeBytes,
        tables,
        tableAccess,
        rows,
        includeMedia,
        includeSite,
        mediaFolders,
        redirects,
      }

      return selection
    })))
    if (selection instanceof Response) return selection

    // Media is embedded only when requested AND an uploads dir is configured —
    // both the estimate and the real export gate on this so they stay in sync.
    const wantMedia = includeMedia && Boolean(options.uploadsDir)
    const assets = wantMedia ? await listMediaAssetsForExport(db) : []
    const archiveAssets = wantMedia && options.uploadsDir
      ? await resolveArchiveAssets(assets, options.uploadsDir)
      : []

    if (isEstimate) {
      return estimateResponse(selection, wantMedia, archiveAssets)
    }

    return await downloadResponse(selection, wantMedia, archiveAssets, privateFiles)
  } catch (err) {
    await privateFiles.cleanup()
    throw err
  }
}

/**
 * Compute the exact ZIP byte size without reading media files. Export archives
 * use stored entries (no compression), so size depends only on manifest bytes,
 * entry names, and media byte lengths.
 */
function estimateResponse(
  selection: ExportSelection,
  wantMedia: boolean,
  assets: ExportArchiveAsset[],
): Response {
  const mediaMetadata: SiteBundleArchiveManifest['media'] = wantMedia
    ? assets.map(({ asset, sizeBytes }) => mediaEntryMetadata(asset, sizeBytes))
    : undefined

  const manifest = buildArchiveManifest(selection, mediaMetadata)
  const manifestBytes = new TextEncoder().encode(JSON.stringify(manifest))
  const archiveEntries = [
    {
      path: BUNDLE_ARCHIVE_MANIFEST_PATH,
      sizeBytes: manifestBytes.byteLength,
      usesDataDescriptor: false,
    },
    ...selection.attachments.map((file, index) => ({ path: attachmentArchivePath(index), sizeBytes: file.sizeBytes })),
    ...selection.publication.files.map((file, index) => ({ path: runtimeArchivePath(index), sizeBytes: file.sizeBytes })),
    ...(wantMedia
      ? assets.map(({ asset, sizeBytes }) => ({
          path: mediaArchivePath(asset.storagePath),
          sizeBytes,
        }))
      : []),
  ]

  return jsonResponse({ bytes: estimateStoredZipSize(archiveEntries) })
}

/** Build the full archive and stream it as a download. */
async function downloadResponse(
  selection: ExportSelection,
  wantMedia: boolean,
  assets: ExportArchiveAsset[],
  privateFiles: PrivateArchiveFiles,
): Promise<Response> {
  const media: SiteBundleArchiveManifest['media'] = wantMedia
    ? assets.map(({ asset, sizeBytes }) => mediaEntryMetadata(asset, sizeBytes))
    : undefined

  const manifest = buildArchiveManifest(selection, media)
  const manifestBytes = new TextEncoder().encode(JSON.stringify(manifest))
  const archiveEntries: StoredZipEntry[] = [
    {
      path: BUNDLE_ARCHIVE_MANIFEST_PATH,
      sizeBytes: manifestBytes.byteLength,
      source: manifestBytes,
    },
    ...selection.attachments.map((file, index) => ({ path: attachmentArchivePath(index), sizeBytes: file.sizeBytes, source: selection.attachmentPaths[index]! })),
    ...selection.publication.files.map((file, index) => ({ path: runtimeArchivePath(index), sizeBytes: file.sizeBytes, source: selection.runtimeBytes[index]! })),
    ...assets.map(({ asset, filePath, sizeBytes }) => ({
      path: mediaArchivePath(asset.storagePath),
      sizeBytes,
      source: filePath,
    })),
  ]

  const timestamp = new Date().toISOString().slice(0, 19).replace(/[:.]/g, '-')
  return new Response(privateFiles.stream(createStoredZipStream(archiveEntries)), {
    headers: {
      'content-type': 'application/zip',
      'content-disposition': `attachment; filename="site-bundle-${timestamp}.zip"`,
      'cache-control': 'private, no-store',
      'x-content-type-options': 'nosniff',
    },
  })
}

async function resolveArchiveAssets(
  assets: ExportableAsset[],
  uploadsDir: string,
): Promise<ExportArchiveAsset[]> {
  const resolved = await Promise.all(
    assets.map(async (asset) => {
      try {
        const filePath = join(uploadsDir, asset.storagePath)
        const fileStat = await stat(filePath)
        if (!fileStat.isFile()) return null
        return { asset, filePath, sizeBytes: fileStat.size }
      } catch {
        // Missing files are omitted from both the manifest and the archive so
        // the exported bundle stays internally consistent.
        return null
      }
    }),
  )
  return resolved.filter((item): item is ExportArchiveAsset => item !== null)
}

/** Assemble the archive manifest from a selection plus already-resolved media metadata. */
function buildArchiveManifest(
  selection: ExportSelection,
  media: SiteBundleArchiveManifest['media'],
): SiteBundleArchiveManifest {
  return {
    schemaVersion: 1,
    exportedAt: new Date().toISOString(),
    sourceSiteName: selection.shell.name,
    ...(selection.includeSite ? { site: selection.shell } : {}),
    publication: selection.publication,
    attachments: selection.attachments,
    tables: selection.tables,
    ...(Object.keys(selection.tableAccess).length > 0 ? { tableAccess: selection.tableAccess } : {}),
    rows: selection.rows,
    ...(media !== undefined ? { media } : {}),
    ...(selection.mediaFolders !== undefined ? { mediaFolders: selection.mediaFolders } : {}),
    ...(selection.redirects !== undefined ? { redirects: selection.redirects } : {}),
  }
}
