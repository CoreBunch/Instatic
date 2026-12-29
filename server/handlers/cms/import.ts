import { AttachmentConflictError } from '../../repositories/rowAttachments'
import { BundleAttachmentError } from '../../repositories/bundleAttachments'
/**
 * Site bundle import endpoint.
 *
 *   POST /admin/api/cms/import[?strategy=replace|merge-add|merge-overwrite]
 *
 * Accepts a `SiteBundle` JSON body (as produced by GET/POST /admin/api/cms/export)
 * and applies it to the local instance using the specified strategy.
 *
 * Strategies:
 *   replace         (default) — delete everything, reimport from bundle atomically.
 *   merge-add                 — insert rows/tables that don't exist locally; skip
 *                               those whose id already exists. Never overwrites.
 *   merge-overwrite           — upsert rows/tables: add missing, update existing.
 *
 * All DB mutations run inside a single transaction. Media writes happen after
 * the transaction (filesystem); individual media failures log and continue
 * without aborting the import.
 *
 * `replace` also wipes the media library when the import replaces everything
 * that can reference it (`replacesMediaLibrary`). The rows go inside the
 * transaction; their stored bytes are removed after it commits and BEFORE the
 * bundle's media is written, so a bundle file at a deleted asset's storage
 * path lands after the old one is gone.
 *
 * `applySiteBundle` is the DB half both import endpoints share: this JSON
 * endpoint and `/import/archive` (`./importArchive.ts`), which streams media
 * from the ZIP instead of Base64.
 *
 * Capability matrix (G6 fix — was a single `site.structure.edit` for
 * everything, which let a Designer with structure-edit but no
 * content rights wipe every row via the import endpoint):
 *
 *   ALL strategies require:        `data.import`
 *   `replace` strategy ALSO needs: `content.manage` AND step-up
 *                                  (wipe-and-reload is the highest blast
 *                                  radius operation in the CMS)
 *   bundles carrying a `site`:     ALSO `site.structure.edit` (the site
 *                                  shell replace is a structural edit)
 *   bundles that publish:          ALSO `pages.publish`, `content.publish.any`
 *                                  AND step-up (published versions, a
 *                                  `scheduled` row on main, or a live row
 *                                  on main taken offline or moved)
 */
import { validateBundlePublication, BundlePublicationError } from '../../repositories/bundlePublication'
import { applySiteBundle, changesLiveRow, removeDeletedMediaFiles, SYSTEM_TABLE_IDS } from './importApply'
import { canManageTable, canReadDataRow, canReadTable } from '../../auth/dataAccess'
import { isGrantableMemberTag } from '@core/members'
import { existsSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { DbClient } from '../../db/client'
import { validateAndSanitizeMediaBytes, resolveMediaWriteTarget } from './importMediaValidation'
import { mediaContentHash } from './mediaUpload'
import { mayPublishEverything, requireCapability, requireStepUp, userHasCapability } from '../../auth/authz'
import type { AuthUser } from '../../repositories/users'
import type { DataTable } from '@core/data/schemas'
import { importMediaAsset, assignAssetToFolders, listStoredMediaIds } from '../../repositories/media'
import { jsonResponse, readJsonBodyBytes, validatedJsonBytes } from '../../http'
import { parseValue, Type } from '@core/utils/typeboxHelpers'
import { ChangedBranchError, ReviewedBranchSchema } from '../../branches/review'
import { SiteBundleSchema, ImportStrategySchema, ImportResultSchema, type ImportStrategy, type SiteBundle } from '@core/data/bundleSchema'
import { CMS_API_PREFIX, requestAuditContext, type CmsHandlerOptions } from './shared'
import { createAuditEvent } from '../../repositories/audit'
import { isMainScope, type BranchScope } from '../../branches/scope'
import { listStoredRowPlaces } from '../../repositories/data/rows'
import { listDataTables } from '../../repositories/data/tables'

/** ZIP local-file-header magic (`PK\x03\x04`) — enough to tell an archive from JSON. */
function looksLikeZipArchive(head: Uint8Array): boolean {
  if (head.byteLength < 4) return false
  return head[0] === 0x50 && head[1] === 0x4b && head[2] === 0x03 && head[3] === 0x04
}

const ReviewedImportSchema = Type.Object({
  review: ReviewedBranchSchema,
  // Only the branch data covered by the review. File writes and site-wide
  // publication or access changes do not share the draft transaction.
  bundle: Type.Pick(SiteBundleSchema, ['schemaVersion', 'exportedAt', 'site', 'tables', 'rows'], { additionalProperties: false }),
}, { additionalProperties: false })

export async function handleImportRoute(
  req: Request,
  db: DbClient,
  scope: BranchScope,
  options: CmsHandlerOptions = {},
): Promise<Response | null> {
  const url = new URL(req.url)
  const reviewed = url.pathname === `${CMS_API_PREFIX}/import/reviewed`
  if (!reviewed && url.pathname !== `${CMS_API_PREFIX}/import`) return null
  if (req.method !== 'POST') return jsonResponse({ error: 'Method not allowed' }, { status: 405 })

  // Base gate — any import requires `data.import`.
  const user = await requireCapability(req, db, 'data.import')
  if (user instanceof Response) return user

  // Parse strategy from query string (default: replace)
  if (reviewed && (isMainScope(scope) || url.searchParams.has('strategy'))) {
    return jsonResponse({ error: 'Reviewed imports require a draft branch and a fixed merge strategy' }, { status: 400 })
  }
  const strategyParam = reviewed ? 'merge-overwrite' : url.searchParams.get('strategy') ?? 'replace'
  let strategy: ImportStrategy
  try {
    strategy = parseValue(ImportStrategySchema, strategyParam)
  } catch {
    return jsonResponse(
      { error: 'Invalid strategy — must be replace, merge-add, or merge-overwrite' },
      { status: 400 },
    )
  }

  const strategyDenied = await authorizeImportStrategy(req, db, user, strategy)
  if (strategyDenied) return strategyDenied

  // Parse and validate the bundle body. This endpoint takes the JSON bundle;
  // the ZIP archive the export UI downloads belongs to /import/archive. Sent
  // here it fails schema validation, and a bare schema error sends the caller
  // hunting a bug in their bundle instead of at the wrong door — so name the
  // mistake when the body is recognisably an archive.
  const rawBody = await readJsonBodyBytes(req)
  if (looksLikeZipArchive(rawBody)) {
    return jsonResponse(
      {
        error:
          'This endpoint accepts a JSON site bundle. The exported .zip archive goes to '
          + `${CMS_API_PREFIX}/import/archive (same strategy query parameter).`,
      },
      { status: 400 },
    )
  }
  const guarded = reviewed ? validatedJsonBytes(rawBody, ReviewedImportSchema) : null
  const bundle: SiteBundle | null | undefined = reviewed ? guarded?.bundle : validatedJsonBytes(rawBody, SiteBundleSchema)
  if (!bundle) {
    return jsonResponse({ error: 'Invalid bundle: body does not conform to SiteBundleSchema' }, { status: 400 })
  }

  const shellDenied = authorizeImportedShell(user, bundle.site !== undefined)
  if (shellDenied) return shellDenied
  const lockDenied = authorizeImportedDependencyLock(user, bundle)
  if (lockDenied) return lockDenied
  const mediaDenied = await authorizeImportedMedia(db, user, bundle, strategy, options.uploadsDir)
  if (mediaDenied) return mediaDenied
  const tablesDenied = await authorizeImportedTables(db, scope, user, bundle, strategy)
  if (tablesDenied) return tablesDenied

  const tableAccessDenied = await authorizeImportedTableAccess(req, db, scope, user, bundle)
  if (tableAccessDenied) return tableAccessDenied

  const publicationInvalid = validateImportedPublication(bundle)
  if (publicationInvalid) return publicationInvalid
  const publicationDenied = await authorizeImportedPublication(req, db, user, scope, bundle, strategy)
  if (publicationDenied) return publicationDenied

  const applied = await applySiteBundle(db, scope, {
    review: guarded?.review,
    bundle,
    strategy,
    carriesMedia: bundle.media !== undefined,
    mayChangePageStructure: userHasCapability(user, 'site.structure.edit'),
    mayPublish: mayPublishEverything(user),
    uploadsDir: options.uploadsDir,
  }).catch((err: unknown) => {
    if (err instanceof ChangedBranchError) return jsonResponse({ error: err.message, code: 'branch_changed' }, { status: 409 })
    if (err instanceof BundlePublicationError || err instanceof BundleAttachmentError || err instanceof AttachmentConflictError) return jsonResponse({ error: err.message }, { status: 400 })
    throw err
  })
  if (applied instanceof Response) return applied
  await recordImportedTableAccess(req, db, user, applied.tableAccessAdded)
  // After commit, before the bundle's media lands: a bundle file at a deleted
  // asset's storage path must be written after the old bytes are removed.
  await removeDeletedMediaFiles(applied.deletedMedia)

  let mediaImported = 0

  // ---------------------------------------------------------------------------
  // Media — outside the DB transaction (filesystem writes)
  // ---------------------------------------------------------------------------
  if (bundle.media && bundle.media.length > 0 && options.uploadsDir) {
    const uploadsDir = options.uploadsDir
    await mkdir(uploadsDir, { recursive: true })

    for (const asset of bundle.media) {
      try {
        // Same security gate the archive import and upload pipeline apply:
        //   - destination: no traversal, never a reserved served subtree
        //     (published/plugins/fonts) — `resolveMediaWriteTarget`;
        //   - content: real MIME must match the declared type + extension and
        //     SVG is sanitised — `validateAndSanitizeMediaBytes`.
        // Without this, a `data.import` caller could write arbitrary HTML/JS
        // (e.g. `published/current/index.html`) served same-origin as /admin.
        const target = resolveMediaWriteTarget(uploadsDir, asset.storagePath)
        const bundleBytes = Buffer.from(asset.bytesBase64, 'base64')
        const safeBytes = validateAndSanitizeMediaBytes(bundleBytes, asset)
        await mkdir(dirname(target), { recursive: true })
        await writeFile(target, safeBytes)

        // Upsert the media_assets row
        await importMediaAsset(db, {
          id: asset.id,
          filename: asset.filename,
          mimeType: asset.mimeType,
          sizeBytes: safeBytes.length,
          contentHash: mediaContentHash(bundleBytes),
          storagePath: asset.storagePath,
          publicPath: `/uploads/${asset.storagePath}`,
          altText: asset.altText,
          caption: asset.caption,
          title: asset.title,
          tags: asset.tags,
          width: asset.width,
          height: asset.height,
          durationMs: asset.durationMs,
          dominantColor: asset.dominantColor,
          blurHash: asset.blurHash,
          posterPath: asset.posterPath,
        })

        // Restore folder membership — but only into folders we actually
        // imported, so a stale folderId can't violate the membership FK.
        const targetFolders = asset.folderIds.filter((id) => applied.importedFolderIds.has(id))
        if (targetFolders.length > 0) {
          await assignAssetToFolders(db, asset.id, { add: targetFolders })
        }

        mediaImported++
      } catch (err) {
        console.error('[import] Failed to import media asset:', asset.id, err)
        // Continue with remaining assets — a single failed asset should not
        // abort the whole import (data is already committed).
      }
    }
  }

  const result = {
    ok: true as const,
    strategy,
    tablesAffected: applied.tablesAffected,
    rowsInserted: applied.rowsInserted,
    rowsReplaced: applied.rowsReplaced,
    rowsSkipped: applied.rowsSkipped,
    rowsImportedAsDraft: applied.rowsImportedAsDraft,
    mediaImported,
    mediaFoldersImported: applied.mediaFoldersImported,
    redirectsImported: applied.redirectsImported,
  }

  // Paranoia: validate result shape before returning
  parseValue(ImportResultSchema, result)

  return jsonResponse(result)
}

/**
 * Strategy gate every bundle import passes on top of `data.import` (G6 fix —
 * was a single `site.structure.edit` for everything, which let a Designer
 * with structure-edit but no content rights wipe every row via the import
 * endpoint). Checked before the body is read. Shared with the archive
 * endpoint. Returns the error response, or `null` to proceed.
 *
 * `replace` = wipe every data row and reinsert, the highest-blast-radius
 * operation in the CMS. It requires `content.manage` (so a caller with
 * `data.import` but no content rights can still merge-add but not wipe) AND
 * step-up (mirrors users.ts delete / publish.ts publish).
 */
export async function authorizeImportStrategy(
  req: Request,
  db: DbClient,
  user: AuthUser,
  strategy: ImportStrategy,
): Promise<Response | null> {
  if (strategy !== 'replace') return null
  if (!userHasCapability(user, 'content.manage')) {
    return jsonResponse({ error: 'Forbidden' }, { status: 403 })
  }
  return requireStepUp(req, db, user)
}

/**
 * Bundles that carry a site shell additionally require `site.structure.edit`:
 * replacing the shell is a structural site edit even when the strategy is
 * merge-overwrite. Shared with the archive endpoint.
 */
export function authorizeImportedShell(user: AuthUser, carriesSite: boolean): Response | null {
  if (carriesSite && !userHasCapability(user, 'site.structure.edit')) {
    return jsonResponse({ error: 'Forbidden' }, { status: 403 })
  }
  return null
}

/**
 * `data.import` lets the caller apply a bundle, not manage the media library.
 * The media part asks for what the media routes ask for: adding files or
 * folders is `media.write`, putting a file where one already is
 * `media.replace`, and a `replace` that empties the files or folders
 * `media.delete`.
 * Shared with the archive endpoint.
 */
export async function authorizeImportedMedia(
  db: DbClient,
  user: AuthUser,
  bundle: {
    site?: unknown
    media?: ReadonlyArray<{ id: string; storagePath: string }>
    mediaFolders?: readonly unknown[]
  },
  strategy: ImportStrategy,
  uploadsDir: string | undefined,
): Promise<Response | null> {
  const denied = (action: string): Response =>
    jsonResponse({ error: `You do not have permission to ${action}. Import this bundle without its media.` }, { status: 403 })
  const media = bundle.media ?? []
  if ((media.length > 0 || (bundle.mediaFolders?.length ?? 0) > 0) && !userHasCapability(user, 'media.write')) {
    return denied('add media')
  }
  // What `applySiteBundle` empties on a `replace`: folders whenever the bundle
  // carries that part, even an empty one, and files when the shell comes along.
  const empties = bundle.mediaFolders !== undefined || (bundle.media !== undefined && bundle.site !== undefined)
  if (strategy === 'replace' && empties && !userHasCapability(user, 'media.delete')) {
    return denied('replace the media library')
  }
  if (media.length > 0 && !userHasCapability(user, 'media.replace') && await landsOnExistingMedia(db, media, uploadsDir)) {
    return denied('replace existing media files')
  }
  return null
}

/** By id, and by path on disk: a new id at a stored path overwrites that file just the same. */
async function landsOnExistingMedia(
  db: DbClient,
  media: ReadonlyArray<{ id: string; storagePath: string }>,
  uploadsDir: string | undefined,
): Promise<boolean> {
  const stored = await listStoredMediaIds(db)
  if (media.some((asset) => stored.has(asset.id))) return true
  if (!uploadsDir) return false
  for (const asset of media) {
    if (existsSync(resolveMediaWriteTarget(uploadsDir, asset.storagePath))) return true
  }
  return false
}

/**
 * A bundle whose site or published snapshots lock runtime packages makes the
 * server install them, which is what `runtime.dependencies` is for. Shared
 * with the archive endpoint.
 */
export function authorizeImportedDependencyLock(
  user: AuthUser,
  bundle: Pick<SiteBundle, 'site' | 'publication'>,
): Response | null {
  const sites = [bundle.site, ...(bundle.publication?.snapshots ?? []).map((snapshot) => snapshot.site)]
  const locksPackages = sites.some((site) => Object.keys(site?.runtime?.dependencyLock?.packages ?? {}).length > 0)
  if (locksPackages && !userHasCapability(user, 'runtime.dependencies')) {
    return jsonResponse(
      { error: 'This bundle installs runtime packages, which requires the "Manage runtime dependencies" capability' },
      { status: 403 },
    )
  }
  return null
}

/**
 * The family each table id belongs to on this installation. A local table has
 * its stored flag; a table an import would create lands custom unless its id
 * is one of the four system ids. A bundle's own `system` flag is never read:
 * the import does not write it, so it says nothing about where a table lands.
 */
async function tableFamilyResolver(db: DbClient, scope: BranchScope): Promise<{
  localTables: DataTable[]
  familyOf: (tableId: string) => { system: boolean }
}> {
  const localTables = await listDataTables(db, scope)
  const localSystem = new Map(localTables.map((table) => [table.id, table.system]))
  return {
    localTables,
    familyOf: (tableId) => ({ system: localSystem.get(tableId) ?? SYSTEM_TABLE_IDS.has(tableId) }),
  }
}

/** JSON with object keys sorted, so two equal values compare equal however they were stored. */
function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, inner: unknown) =>
    inner !== null && typeof inner === 'object' && !Array.isArray(inner)
      ? Object.fromEntries(Object.entries(inner).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : inner)
}

/** The part of a table an import writes, as one comparable string. */
function importedSchema(table: SiteBundle['tables'][number]): string {
  return canonicalJson([
    table.name, table.slug, table.routeBase, table.singularLabel, table.pluralLabel, table.primaryFieldId, table.fields,
    // `replace` recreates custom tables, so it writes these two as well.
    table.kind, table.createdByPluginId ?? null,
  ])
}

/**
 * An import writes into tables, so the importer needs the same table-family
 * read capability a row write through the data routes needs. `data.import`
 * says the caller may apply a bundle, not which tables it may open. Shared
 * with the archive and preview endpoints.
 *
 * The families are taken from where the import actually lands, not from what
 * the bundle says about itself:
 *   - every table the bundle carries (its schema is created or rewritten);
 *   - the table each row names, which need not be one the bundle carries;
 *   - the current table of a local row with the same id, trashed rows
 *     included, which the import overwrites or moves;
 *   - both families for `replace`, which deletes every row first.
 * A table that exists locally is judged by its local `system` flag.
 *
 * Creating a table, or changing or deleting the schema of one that exists,
 * is table management, as it is through the table routes: it needs the
 * family's manage capability, not just the right to open it.
 */
export async function authorizeImportedTables(
  db: DbClient,
  scope: BranchScope,
  user: AuthUser,
  bundle: Pick<SiteBundle, 'tables' | 'rows' | 'redirects'>,
  strategy: ImportStrategy | 'preview',
): Promise<Response | null> {
  // A stored id is `<branch>:<id>` off main, so a bundle id holding the
  // separator would address another branch's table or row. No real id has it.
  const ids = [
    ...bundle.tables.map((table) => table.id),
    ...bundle.rows.flatMap((row) => [row.id, row.tableId]),
    ...(bundle.redirects ?? []).flatMap((redirect) => [redirect.tableId, redirect.targetRowId]),
  ]
  if (ids.some((id) => id.includes(':'))) {
    return jsonResponse({ error: 'A table or row id in this bundle contains ":"' }, { status: 400 })
  }
  const denied = jsonResponse({ error: 'This bundle holds tables you do not have permission to open' }, { status: 403 })
  if (strategy === 'replace' && !(canReadTable(user, { system: true }) && canReadTable(user, { system: false }))) return denied

  const { localTables, familyOf } = await tableFamilyResolver(db, scope)
  const mayOpen = (tableId: string): boolean => canReadTable(user, familyOf(tableId))

  const touched = new Set([...bundle.tables.map((table) => table.id), ...bundle.rows.map((row) => row.tableId)])
  if (![...touched].every(mayOpen)) return denied

  if (strategy !== 'preview') {
    const localById = new Map(localTables.map((table) => [table.id, table]))
    const managed = bundle.tables.filter((table) => {
      const local = localById.get(table.id)
      if (!local) return true
      return strategy !== 'merge-add' && importedSchema(table) !== importedSchema(local)
    }).map((table) => familyOf(table.id))
    // `replace` deletes every custom table the bundle does not bring back.
    const bundleTableIds = new Set(bundle.tables.map((table) => table.id))
    if (strategy === 'replace' && localTables.some((table) => !table.system && !bundleTableIds.has(table.id))) {
      managed.push({ system: false })
    }
    if (!managed.every((table) => canManageTable(user, table))) {
      return jsonResponse({ error: 'This bundle creates or changes tables, which requires permission to manage them' }, { status: 403 })
    }
  }

  const current = await listStoredRowPlaces(db, scope, [...new Set(bundle.rows.map((row) => row.id))])
  if (!current.every((row) => canReadTable(user, row))) return denied
  // An importer held to its own rows may not replace, or learn of, a row that
  // is someone else's: the bundle row would land on it by id.
  if (!current.every((row) => canReadDataRow(user, row))) {
    return jsonResponse({ error: 'This bundle holds rows you do not have permission to open' }, { status: 403 })
  }
  return null
}

/**
 * A bundle that limits a table to members sets who may open it, which is what
 * the table access endpoint does. It asks for the same: the right to manage
 * each such table, tags a member can be granted, and step-up.
 */
export async function authorizeImportedTableAccess(
  req: Request,
  db: DbClient,
  scope: BranchScope,
  user: AuthUser,
  bundle: Pick<SiteBundle, 'tables' | 'tableAccess'>,
): Promise<Response | null> {
  const limited = bundle.tables.flatMap((table) => {
    const rule = bundle.tableAccess?.[table.id]
    return rule && rule.level !== 'public' ? [{ table, rule }] : []
  })
  if (limited.length === 0) return null
  if (limited.some(({ rule }) => rule.level === 'tags' && !rule.tags.every(isGrantableMemberTag))) {
    return jsonResponse({ error: 'A tag in a table access rule cannot be granted to a member' }, { status: 400 })
  }
  const { familyOf } = await tableFamilyResolver(db, scope)
  const mayManage = limited.every(({ table }) => canManageTable(user, familyOf(table.id)))
  if (!mayManage) {
    return jsonResponse({ error: 'Importing table access rules requires permission to manage those tables' }, { status: 403 })
  }
  return requireStepUp(req, db, user)
}

/** An import that limited a table changed who may open it; the audit log says so. */
export async function recordImportedTableAccess(
  req: Request,
  db: DbClient,
  user: AuthUser,
  added: ReadonlyArray<{ tableId: string; slug: string }>,
): Promise<void> {
  for (const table of added) {
    await createAuditEvent(db, {
      actorUserId: user.id,
      action: 'data.table.access',
      targetType: 'data_table',
      targetId: table.tableId,
      metadata: { slug: table.slug, source: 'import' },
      ...requestAuditContext(req),
    })
  }
}

export function validateImportedPublication(bundle: SiteBundle): Response | null {
  try {
    if (bundle.publication) validateBundlePublication(bundle.publication, bundle.rows)
    return null
  } catch (err) {
    if (err instanceof BundlePublicationError) return jsonResponse({ error: err.message }, { status: 400 })
    throw err
  }
}

/** Whether an overwrite takes a live row offline or moves it to another table. */
async function landsOnLiveRow(db: DbClient, scope: BranchScope, rows: SiteBundle['rows']): Promise<boolean> {
  const live = new Map((await listStoredRowPlaces(db, scope, rows.map((row) => row.id)))
    .flatMap((stored) => (stored.live ? [[stored.id, stored.tableId] as const] : [])))
  return rows.some((row) => {
    const tableId = live.get(row.id)
    return tableId !== undefined && changesLiveRow(row, tableId)
  })
}

/**
 * Changing what the public sees is a publish operation. A bundle does that by
 * restoring published versions (with their scripts and shared resources), by
 * carrying a `scheduled` row, which on main the scheduler publishes when it
 * falls due, or by landing on a row that is live: one it gives another status
 * goes offline, and one it puts in another table is served there, under that
 * table's address and access rule. A branch serves and schedules nothing.
 * `replace` empties the site first and asks for its own rights.
 */
export async function authorizeImportedPublication(
  req: Request,
  db: DbClient,
  user: AuthUser,
  scope: BranchScope,
  bundle: SiteBundle,
  strategy: ImportStrategy,
): Promise<Response | null> {
  const restoresVersions = bundle.publication?.rows.some((row) => row.versions.length > 0) ?? false
  const schedulesPublish = isMainScope(scope) && bundle.rows.some((row) => row.status === 'scheduled')
  const changesLiveRow = isMainScope(scope) && strategy === 'merge-overwrite' && await landsOnLiveRow(db, scope, bundle.rows)
  if (!restoresVersions && !schedulesPublish && !changesLiveRow) return null
  if (!mayPublishEverything(user)) {
    return jsonResponse({ error: 'Importing published or scheduled content, or changing where or whether a published row is served, requires page and content publishing permissions' }, { status: 403 })
  }
  return requireStepUp(req, db, user)
}
