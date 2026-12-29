# Site Transfer

Export and import — move a complete site between self-hosted instances. One ZIP bundle carries the shell, all data tables, all data rows and their publication history, frozen published site snapshots and compiled runtime scripts, the media library (metadata + raw files + the folder tree), and published-URL redirects. Everything that defines the *site* travels in one archive, so re-importing into a fresh instance reproduces an **identical** site.

Use the portable bundle for site-content backups, environment promotion (staging → production), or migrating between hosts. It does not carry accounts, credentials, plugins, or server configuration; use database and filesystem backups for full-instance recovery. Runtime npm dependencies are restored from the frozen dependency lock through the existing dependency cache, requiring registry access on a cold destination. Authored compiled scripts and media bytes travel inside the archive.

The **Export site** dialog (`src/admin/pages/data/components/ExportDialog`) is a sibling of the Site Import modal: a two-column category navigator with a detail pane. Every category is selected by default — the primary action is a one-click **full export**. Untick any category to narrow the bundle. A live, server-accurate size estimate updates as the selection changes.

---

## TL;DR

- Format: `site-bundle-<timestamp>.zip` — `.instatic/site-bundle.json` plus `media/<storagePath>` and `runtime/<index>` entries. The archive manifest schema lives in `src/core/data/bundleArchive.ts`; the internal import payload schema lives in `src/core/data/bundleSchema.ts`.
- Endpoints:
  - `GET /admin/api/cms/export` or `POST /admin/api/cms/export` — produce a bundle from the current site
  - `POST /admin/api/cms/export/estimate` — exact byte size for an `ExportRequest`, without reading media off disk
  - `GET /admin/api/cms/export/summary` — total counts of the non-table categories (media, folders, redirects) so the dialog can label/disable them
  - `POST /admin/api/cms/import/preview` — analyze a bundle without applying (diff summary)
  - `POST /admin/api/cms/import[?strategy=...]` — apply the bundle
  - `POST /admin/api/cms/import/archive[?strategy=...]` — apply the user-facing ZIP archive, validating and staging selected media before data import
- Export categories: **theme & settings** (the shell), each **content table**, the **media library**, **media folders**, and **redirects** — all on by default.
- Import categories use the same selection model: the Site Import Review step can include or exclude the shell, tables/rows, media files, folders, and redirects before applying a bundle.
- The admin dialog starts downloads with a same-origin form POST, not `fetch().blob()`, so large media-heavy bundles are streamed by the browser's download stack instead of being materialized in JavaScript blob storage.
- UI entry (export): **Export site** in the Data workspace opens `src/admin/pages/data/components/ExportDialog`.
- UI entry (import): drop the exported `.zip` into the canonical Site Import modal (`src/admin/modals/SiteImport`). Spotlight and workspace **Import site** actions open this same global shell modal.
- Three import strategies: `replace` (destructive — the full-restore path), `merge-add` (insert if new), `merge-overwrite` (upsert).
- Media bytes are stored as raw files under `media/`. Export and archive import stream media bytes; the browser and server do not assemble a media-heavy archive as a JSON/base64 payload.
- Media folders + redirects are restored by the **`replace`** strategy (the full-restore path); merge strategies leave the local folder tree and redirects untouched.
- A `replace` that carries media and the shell on main (with no other branch) removes the previous media library, rows and files, before the bundle's media lands. See "Replace and the media library" below.

---

## Where the code lives

```text
src/core/data/bundleArchive.ts
├── SiteBundleArchiveManifestSchema — archive `.instatic/site-bundle.json` shape
├── BUNDLE_ARCHIVE_MANIFEST_PATH    — `.instatic/site-bundle.json`
└── mediaArchivePath()              — maps storagePath → `media/<storagePath>`

src/core/data/bundleSchema.ts
├── MediaAssetMetadataSchema     — one media asset without bytes
├── MediaAssetExportSchema       — internal import payload asset with bytesBase64 + folderIds
├── BundleMediaFolderSchema      — one media-library folder (tree via parentId)
├── BundleRedirectSchema         — one published-URL redirect (raw row)
├── ImportStrategySchema         — 'replace' | 'merge-add' | 'merge-overwrite'
├── ExportRequestSchema          — POST /export body
├── ExportEstimateSchema         — GET/POST /export/estimate response
├── ExportSummarySchema          — GET /export/summary response (category counts)
├── BundlePreviewSchema          — diff summary
├── ImportResultSchema           — what was applied
└── SiteBundleSchema             — the full bundle shape

server/handlers/cms/
├── export.ts                    — GET+POST /admin/api/cms/export
├── import.ts                    — POST /admin/api/cms/import
├── importArchive.ts             — POST /admin/api/cms/import/archive
└── importPreview.ts             — POST /admin/api/cms/import/preview

src/core/persistence/cmsTransfer.ts   — client-side wrapper (typed fetch + archive parse helpers)
```

---

## Archive Shape

```text
site-bundle-2026-06-17T15-58-44.zip
├── .instatic/
│   └── site-bundle.json
└── media/
    └── <storagePath>
```

`.instatic/site-bundle.json` is the first stored ZIP entry and is a `SiteBundleArchiveManifest`:

```ts
interface SiteBundleArchiveManifest {
  schemaVersion:  1
  exportedAt:     string                    // ISO datetime
  sourceSiteName?: string                   // human-readable name of source site

  /** Optional site shell — settings, breakpoints, classes, files, runtime, package.json */
  site?: SiteShell

  /** All (or selected) data tables — `data_tables` rows */
  tables: DataTable[]

  /** Access rules of exported tables that are not open to anyone, by table id (main branch only) */
  tableAccess?: Record<string, AccessRule>

  /** All (or selected) data rows — `data_rows` rows. Cells included verbatim. */
  rows:   DataRow[]

  /** Optional: media asset metadata. Bytes live at media/<storagePath>. */
  media?: MediaAssetMetadata[]

  /** Optional: the media-library folder tree (rebuilt from `parentId` links). */
  mediaFolders?: BundleMediaFolder[]

  /** Optional: published-URL redirects. Each targets a row present in `rows`. */
  redirects?: BundleRedirect[]
}
```

`media[].folderIds` carries each asset's folder membership; on import it's restored only into folders that arrived in `mediaFolders`. The export keeps the bundle self-consistent: it only includes a redirect when both its table and its target row are part of the same bundle, so the import never hits a dangling foreign key.

The archive manifest parses through TypeBox before import. The admin import path reads only the first stored manifest entry for preview. Commit sends the original ZIP to `/admin/api/cms/import/archive`, which applies the validated manifest and streams selected `media/<storagePath>` entries through temporary files before moving them to `uploads/<storagePath>`.

`MediaAssetExport.storagePath` (and `posterPath`) are constrained at the schema level: the TypeBox pattern forbids a leading `/` and any `..` segment. The import handler enforces a second containment check at the write sink — `assertPathWithin(uploadsDir, join(uploadsDir, storagePath))` in `server/handlers/cms/import.ts` — so a tampered bundle cannot write bytes outside the uploads root even if the schema check were bypassed.

### What's NOT in a bundle

A portable bundle deliberately carries **no secrets and no instance-runtime state** — it travels between hosts and lands as a downloadable file, so credentials must never be in it.

| Excluded                | Why                                                                   |
|-------------------------|-----------------------------------------------------------------------|
| Sessions                | Per-device, security-sensitive                                        |
| Users / roles + passwords | Bundles are for site content, not account migration; password hashes must not travel |
| AI provider keys        | Credentials — never in a portable file                                |
| Audit / login logs      | Local to the host                                                     |
| Published HTML files    | Re-rendered on first publish after import                             |
| Media variants          | Omitted; imported assets fall back to originals until a later upload/replace regenerates variants |
| Plugin packages + install state | Plugin-owned `data_rows` are in `rows`; the installed-plugin set + package bytes are a separate subsystem |
| Per-user preferences    | Per-device — `localStorage` + `user_preferences` rows                 |

Folder and row authorship (`created_by_user_id`) is **reset to null** on import — the users it referenced don't exist on a fresh instance, exactly like data-row author references.

---

## Export

`GET /admin/api/cms/export` or `POST /admin/api/cms/export`

GET accepts filter options as query-string params. POST accepts either a JSON body matching `ExportRequestSchema` or an HTML form field named `exportRequest` containing that same JSON shape:

```ts
{
  // Tables to include, each with an optional row subset. OMIT the whole field
  // for a full export (all tables, all rows). Per entry: omit `rowIds` for the
  // whole table, or list specific row ids for a subset. A table absent from
  // this array is not exported at all.
  tables?:              { tableId: string; rowIds?: string[] }[]
  includeMedia?:        boolean     // include media files; default: false (the dialog sends true)
  includeSite?:         boolean     // include site shell; default: true
  includeMediaFolders?: boolean     // include the folder tree + asset membership; default: true
  includeRedirects?:    boolean     // include published-URL redirects; default: true
  branchId?:            string      // site branch to export (the form POST cannot carry the branch header); default: main
}
```

The redesigned **Export site** dialog defaults every category on and content tables to all rows, so its one-click action is a complete full-site export. Opening a content table reveals a **per-row checklist** (pages, posts, components, …) with per-table All / None, so an operator can include or exclude individual entries; the dialog then sends that table with an explicit `rowIds` subset. A table left untouched is sent with no `rowIds` (the whole table) and never needs its rows fetched. `GET` supports whole-table selection only (`?tables=posts,pages`); row-level subsets are POST-only.

The form field exists for the admin dialog's native attachment download path. It preserves row-level POST selection without forcing the returned bundle through a JS `Blob`.

The handler:

1. Capability-gates on `data.export`, and drops the shell and the media categories the caller may not read.
2. Loads the shell (always, for `sourceSiteName` even when `includeSite: false`), tables, rows.
3. If `includeMedia: true`, stats each existing media file under `uploadsDir` and writes it as a streamed `media/<storagePath>` archive entry.
4. Assembles `.instatic/site-bundle.json` as the first stored entry.
5. Returns a stored ZIP64 stream with `Content-Type: application/zip` and `Content-Disposition: attachment`.

Row visibility: the bundle holds the rows the caller can read, every row of the table families it can open, or only its own rows when it holds `content.edit.own` / `content.publish.own` without an any-row right (`rowVisibilityFor`).

---

## Import preview

`POST /admin/api/cms/import/preview`

Body: an internal `SiteBundle` JSON (verbatim — no wrapper object). The admin importer builds this from the exported ZIP before previewing.
For user-facing ZIP archives, the admin importer builds this preview payload from `.instatic/site-bundle.json` only; media entries use empty `bytesBase64` placeholders because preview never needs file bytes.

Returns a `BundlePreview`:

```ts
{
  meta: {
    exportedAt:      string        // from the bundle
    sourceSiteName:  string | null // from the bundle
    schemaVersion:   1
  }
  tables: Array<{
    id:           string
    name:         string
    kind:         DataTableKind
    inBundle:     number    // rows in bundle for this table
    willReplace:  number    // bundle rows whose id exists locally
    willAdd:      number    // bundle rows whose id does not exist locally
    currentLocal: number    // current non-deleted rows on local instance
  }>
  totals: {
    rows:          number   // total rows in bundle
    mediaFiles:    number   // total media assets in bundle
    mediaEmbedded: boolean  // true if media bytes are present in the internal import payload
    mediaFolders:  number   // total folders in bundle
    redirects:     number   // total redirects in bundle
  }
  rowConflicts: Array<{
    tableId:       string
    tableName:     string
    rowId:         string
    rowTitle:      string
    slug:          string
    existingRowId: string
    suggestedSlug: string
  }>
}
```

The preview runs a **dry-run** of the import logic — same code path, just doesn't write. It also reports row slug collisions where an incoming row id is new but its slug is already used by another active local row in the same table. Super Import routes those rows through the shared Conflicts step before applying.

Capability-gated by `data.export`.

---

## Import

`POST /admin/api/cms/import[?strategy=replace|merge-add|merge-overwrite]`

Body: an internal `SiteBundle` JSON (verbatim). Strategy is a query-string parameter (default: `replace`).

`POST /admin/api/cms/import/archive[?strategy=replace|merge-add|merge-overwrite]`

Body: the user-facing ZIP archive emitted by export. The manifest must be the first stored entry at `.instatic/site-bundle.json`; media entries must be stored under `media/<storagePath>` and compiled runtime entries under `runtime/<index>`. This is the path used by Super Import when a dropped ZIP is an Instatic transfer archive.

The archive endpoint also accepts a `selection` query parameter containing `BundleImportSelection` JSON. The browser still posts the original ZIP Blob; the server filters the manifest before delegating to the JSON import handler and streams only selected media entries to disk, draining unselected archive entries as needed. Row slug conflict resolutions travel in the same selection as `rowSlugOverrides: { tableId, rowId, slug }[]`; the server applies those overrides to the manifest row before import.

```ts
type ImportStrategy = 'replace' | 'merge-add' | 'merge-overwrite'
```

| Strategy           | Tables                            | Rows                              | Media                              | Folders + redirects          |
|--------------------|-----------------------------------|-----------------------------------|------------------------------------|------------------------------|
| `replace`          | Wipe + recreate from bundle       | Wipe + recreate                   | Wipe + write all bytes (conditions below) | Wipe + recreate from bundle  |
| `merge-add`        | Skip if exists; add if new        | Skip if id or active slug exists; add if new | Skip if exists; add if new         | Left untouched               |
| `merge-overwrite`  | Upsert (incoming wins)            | Upsert (incoming wins)            | Upsert (incoming bytes win)        | Left untouched               |

Folder membership (`media_asset_folders`) is restored **after** the media bytes land, and only into folders the bundle actually carried. Redirect rows are inserted after their target rows exist (in `replace`, the rows' cascade-delete clears the old redirects first). Folders + redirects ride only the `replace` (full-restore) path because merging a folder tree or redirect set into a populated instance risks unique-key collisions — the same reason the site shell is `replace`/`merge-overwrite`-only.

### Draft and published state

`BundlePublicationSchema` (`src/core/data/bundlePublication.ts`) stores each included row's version history and active version pointer separately from its editable `cells`. Active page versions carry their frozen `site_snapshots` (shared styles, components, layouts, runtime settings and importmap); superseded versions export with a null `siteSnapshotId`, because each full publish prunes the snapshots no active version references (`pruneUnreferencedSiteSnapshots` in `server/repositories/publish.ts`). Every version keeps its tree in `pageTrees` (by hash; the import recomputes each hash rather than trusting the bundle's, and `pageTrees` is optional so older bundles still import), and compiled runtime files are raw ZIP entries with manifest metadata. `scheduledPublishAt` is preserved on editable rows. Branch exports contain draft content only, because branches have no independent publication.

Export flushes pending collaboration writes, then reads rows and publication state in a transaction under the publish and collaboration write locks. Selecting rows also selects their versions and referenced snapshots/files; ZIP runtime entry indices always refer to the original archive manifest.

On main, `applySiteBundle` validates references and runtime bytes before mutation, then restores publication inside the same transaction as the rows. `replace` restores all included state; `merge-add` leaves existing rows and their publication untouched; `merge-overwrite` replaces the history and active pointer for updated rows. Snapshot IDs are remapped to protect unrelated target snapshots. Version IDs are retained because compiled chunks contain immutable version URLs. A conflicting published route aborts the transaction. Slug overrides change editable rows; they do not rewrite historical published URLs.

After commit, an empty static slot replaces the previous baked output and the render cache generation changes. The existing public renderer serves restored snapshots immediately; no draft republish or script rebuild is needed. Runtime dependency caches for active snapshots are prepared before the transaction. Import into a branch changes drafts only and never activates published versions on main.

Malformed references, missing runtime files, size mismatches and CRC failures are rejected before replace can delete target data. Publication restore requires publishing capabilities and step-up authentication in addition to the normal import gates. So does an overwrite that takes a live row on main offline or puts it in another table. And so does a bundle that carries a `scheduled` row into main: the scheduler publishes that row when it falls due, so importing it is a publish (`authorizeImportedPublication` in `server/handlers/cms/import.ts`). This format preserves future exports; it does not reconstruct publication data absent from older bundles.

#### Rows the import cannot publish

On main a row is served through its published version, and `status = 'published'` is the switch that serves it. A bundle row's `published` status is therefore a claim the import can only honour by restoring a live version. A bundle exported before publication travelled in it has no `publication` section, so it brings none.

`landingPublication` (`server/handlers/cms/importApply.ts`) decides the state each row lands with, for both import endpoints and every strategy:

| Bundle row | Target | Lands as |
|---|---|---|
| `published`, and the import restores a live version for it | any | `published`, as the bundle says |
| `published`, no live version restored | new row | `draft`, `publishedAt` cleared |
| `published`, no live version restored | row already on main (`merge-overwrite`) | the publication state the row already has; only its draft content is replaced |
| `published`, no live version restored | row already on main with a pending schedule | `draft`, schedule cancelled: the scheduler would otherwise publish the content the import just put in its place |
| `draft`, `unpublished`, `scheduled` | any | as the bundle says (a `scheduled` row on main needs publishing rights, see "Capability gates") |

So the import never creates a row that reads Published with nothing public, and never puts a row that was taken offline back up on its old version. A row that is live stays live on its local version while the bundle replaces its draft. `ImportResult.rowsImportedAsDraft` counts the rows that landed as drafts for this reason (new rows and cancelled schedules); the Site Import completion step reports it and tells the operator to publish, and the success toast carries the count. Importing such a bundle with `replace` therefore leaves the public site unpublished until the operator publishes again.

A branch serves nothing, so rows imported into a branch keep the status the bundle gives them.

### Replace and the media library

Media is not branch-scoped, and records outside an import can reference it, so `replace` wipes the library only when nothing that survives the replace can (`replacesMediaLibrary` in `server/handlers/cms/importApply.ts`):

- the import carries the media category (`media` present in the bundle or the selected archive manifest, even empty). A bundle exported without media leaves the library alone, like folders and redirects;
- it carries the site shell. A kept shell can reference media (favicon, `@font-face` sources, style-rule backgrounds);
- it runs on main and no other branch exists. Branches share main's library and their rows and shells reference it.

When it applies, `deleteSiteMediaAssets` (`server/repositories/media.ts`) deletes every `media_assets` row, trashed ones included, inside the import transaction; folder memberships and usage refs cascade. It spares assets owned by records that survive a replace: user avatars (`users.avatar_media_id`) and plugin-managed media (`plugin_media_sources`). After the transaction commits, and before the bundle's media is written, `removeDeletedMediaFiles` sweeps each deleted asset's original and variants through its pinned storage adapter (`removeMediaAssetFiles`, the same sweep a single purge uses). A rolled-back import therefore never loses a file, and a bundle file at a deleted asset's storage path is written after the old bytes are gone. When the conditions do not hold, a bundle asset whose path is already taken by a kept asset still fails on `media_assets.public_path`.

The JSON handler:

1. Checks the strategy gate (`authorizeImportStrategy`), validates the bundle against `SiteBundleSchema`, then checks the shell gate (`authorizeImportedShell`); see the capability gates below.
2. Calls `applySiteBundle`, which wraps the apply in a **single DB transaction** on the collab-aware write lane:
   - Tables: insert / update / delete per strategy.
   - Rows: insert / update / soft-delete per strategy, preserving schedules. A `published` row lands published only when a live version is restored for it (see "Rows the import cannot publish").
   - Publication: restore versions, frozen snapshots, runtime files and active pointers for imported rows on main.
   - Site shell: if the bundle carries `site`, overwrite the `site` row.
   - `replace` only: the media library (see above), folders, and redirects.
3. Removes the bytes of media rows a `replace` deleted.
4. **Outside the transaction**, writes media bytes to `uploads/<storagePath>`. Before writing, the handler calls `assertPathWithin(uploadsDir, target)` (from `server/util/pathWithin.ts`) as a defense-in-depth check — the schema already forbids traversal, but the sink re-asserts containment after `path.join()` resolves symlinks. Media writes are best-effort — if a disk write fails, the row import has already committed and the asset is skipped with a log entry.
5. Returns `ImportResult` with counts, including `rowsImportedAsDraft`.

The archive handler:

1. Capability-gates on `data.import`.
2. Reads and validates the first ZIP entry as `.instatic/site-bundle.json`.
3. Applies the optional selection filter and row slug overrides to the manifest.
4. Runs the JSON handler's capability gates (`authorizeImportStrategy`, `authorizeImportedShell`, `authorizeImportedMedia` and the table gates) on the selected part of the manifest.
5. Streams selected media and runtime entries into temporary files, validating declared size, CRC, missing selected entries, and unexpected archive entries before data is mutated. Runtime bytes are read from staging for transactional database storage.
6. Applies the manifest's site/data/folder/redirect content through `applySiteBundle` (the JSON handler's transaction), stating whether the selection carries media, then removes the bytes of media rows a `replace` deleted.
7. Moves staged media into `uploads/<storagePath>` and upserts the matching media row.
8. Returns the same `ImportResult` shape with `mediaImported` from the staged entries.

The transaction is **all-or-nothing** for the DB side — if any insert fails, the DB rolls back. Malformed archive media is rejected before the DB transaction starts. A disk failure while moving already-validated staged media can still leave media partially written after the data import, matching the JSON import handler's best-effort filesystem semantics.

### Conflict resolution

Per strategy:

- **`replace`**: incoming bundle wins for everything (media under the conditions in "Replace and the media library").
- **`merge-add`**: existing rows / tables / media are untouched. Incoming-only items added.
- **`merge-overwrite`**: matching ids upsert. Items not in the bundle are **kept** (vs. `replace` which deletes them).

Primary merge identity is **id**: a row in the bundle with the same id as an existing row is the same row. Row slugs still have a table-scoped uniqueness constraint for active rows, so a new incoming row can collide with an unrelated local row's slug. Preview reports those collisions as `rowConflicts`; Super Import lets the operator rename or skip them. The `merge-add` repository path also uses `on conflict do nothing`, so a missed slug collision is skipped instead of surfacing as a 500.

### Access rules

An import never opens something that was limited to members (`applySiteBundle` in `server/handlers/cms/importApply.ts`, tested in `importAccessRules.test.ts`):

- **Tables.** A table's rule is the `data_tables.access_json` column, which the bundle's table writes do not set. A stored rule always stays, including through `replace`, which deletes and recreates custom tables. The bundle's `tableAccess` is only used to add a rule to a table that has none: on `replace` and `merge-overwrite` for every table in the bundle, on `merge-add` only for tables it creates. A bundle that carries a rule for a table it brings needs what the table access endpoint needs (`authorizeImportedTableAccess`): the right to manage each such table, tags a member can be granted, and step-up. Each table the import limits is recorded in the audit log as `data.table.access` with `source: "import"` (`recordImportedTableAccess`).
- **Pages.** A page's rule is the `access` cell of its row, so it travels with the row. On `replace` and `merge-overwrite`, a page that already exists keeps its stored rule, and its `seo` head settings, unless the importer holds `site.structure.edit` (`keepPageStructuralCells`). Global head settings also require this capability in the imported site shell and restored publication snapshots. Page head settings follow the same rule everywhere the bundle carries them: the row, each restored published version's `seo` cell, and each page of the restored site snapshots (what the public renderer reads). Without that right an existing page keeps its draft's settings and a new page gets none; with it they are normalised through `parsePageSeo`. The same holds for the published versions restored from the bundle's publication history: each gets the rule its address was published with, or the draft's rule.
- **Addresses, not only ids.** A different table that ends up on a protected table's route base, or a different page on a protected page's slug, takes that rule.

### Capability gates

| Operation                             | Required capability                                 |
|---------------------------------------|-----------------------------------------------------|
| Export                                | `data.export`. The site shell is left out without `site.read`, published site snapshots also when the caller reads only its own rows or cannot open the system tables, media and folders without `media.read` |
| Preview                               | `data.export`                                       |
| Apply (any strategy)                  | `data.import`                                       |
| Apply with `replace` strategy         | `data.import` AND `content.manage` AND step-up      |
| Apply bundle that carries `site` shell| ALSO `site.structure.edit`                          |
| Apply bundle carrying media or media folders | ALSO `media.write`                         |
| Apply bundle with a media file whose id or storage path is already in use (trash included) | ALSO `media.replace` |
| Apply with `replace`, carrying media folders, or media and the shell | ALSO `media.delete` |
| Apply bundle that changes what the public sees: published versions, a `scheduled` row imported into main, or an overwrite that takes a live row on main offline or moves it to another table | ALSO `pages.publish`, `content.publish.any` and step-up |
| Apply bundle carrying a table access rule | ALSO `data.custom.tables.manage` / `data.system.tables.manage` for those tables, and step-up |

---

## Round-trip parity

The export → import path round-trips losslessly for everything in the bundle. This is verified by:

- `src/__tests__/server/bundlePublishedState.test.ts` — published/draft separation, collection loops, schedules, history, runtime bytes, selected rows, permissions and invalid-archive rollback on SQLite and PostgreSQL. Also bundles without a `publication` section: published rows land as drafts under every strategy and both endpoints, a live row stays live, and a retracted row stays offline. And scheduled rows: importing one into main needs publishing rights on both endpoints, and an overwrite cancels the pending schedule of the row it replaces.
- `tests/e2e/backup-published-state.e2e.ts` — UI backup restore replaces later published content while retaining the backed-up unfinished draft.

- `src/__tests__/architecture/cmsTransferExport.test.ts` — export produces a valid bundle.
- `src/__tests__/architecture/cmsTransferPreview.test.ts` — preview matches what import would do.
- `src/__tests__/architecture/cmsTransferImport.test.ts` — applying then re-exporting produces a bundle equivalent to the original.
- `src/__tests__/architecture/import-export-roundtrip.test.ts` — full round-trip, including a dedicated block that proves the **media folder tree, asset folder membership, and redirects** survive an export → `replace`-import into a pristine instance.

If you change a persisted shape (a new column on `data_rows`, a new field on `data_tables`), you also need to:

1. Add the new field to the matching schema in `bundleSchema.ts`.
2. Handle the new field in `export.ts` (read into the bundle).
3. Handle it in `import.ts` (write from the bundle).
4. Update the round-trip tests so they cover the new field.

---

## Cookbook

### Export everything

```text
POST /admin/api/cms/export
{
  "includeSite": true,
  "includeMedia": true
}
```

Save the response ZIP to disk (browser handles the download automatically).

### Move a site between hosts

1. On the source host: export with `includeSite: true, includeMedia: true`.
2. On the destination host: setup wizard completes (creates an owner account, empty site).
3. On the destination host: open **Import Site** from Spotlight or the Data workspace, then drop the exported ZIP bundle.
4. Review the preview and import with `strategy: replace`.
5. Visitors immediately see the backed-up published state; newer unfinished edits remain drafts. Do not republish to finish restoration: publishing would intentionally replace the restored public content with those drafts.

A bundle exported before publication travelled in it is the exception: it restores drafts only. The completion step says how many rows it marked published arrived as drafts; publish the site and those rows to put them live.

### Selective export (one table only)

```text
POST /admin/api/cms/export
{
  "includeSite": false,
  "tables": [{ "tableId": "posts" }],
  "includeMedia": true
}
```

Or a specific subset of rows from one table:

```text
POST /admin/api/cms/export
{
  "includeSite": false,
  "tables": [{ "tableId": "posts", "rowIds": ["row_abc", "row_def"] }]
}
```

Useful for moving content (not styling) between sites with similar layouts.

### Backup script

A nightly cron can hit `/admin/api/cms/export` with an admin session cookie and pipe the response to disk. For larger sites, prefer the DB-level `pg_dump` (Postgres) or file copy (SQLite + `Litestream`) — see [docs/deployment/backup-restore.md](../deployment/backup-restore.md).

---

## Forbidden patterns

| Pattern                                                              | Use instead                                              |
|----------------------------------------------------------------------|----------------------------------------------------------|
| Importing without a preview                                          | Always preview first — `replace` is destructive          |
| Customising the export to add server secrets (DB URL, API keys)      | Bundles travel between hosts — never include secrets     |
| Hand-editing a bundle JSON to patch a row                            | The bundle is validated against `SiteBundleSchema`. Hand edits will be rejected if the shape's wrong; use the admin UI for one-off edits. |
| Renaming a `data_table.id` between export and import                 | Match is by id — different id = different table         |
| Importing media without the matching `data_rows` references           | Orphan media is fine but won't render anywhere          |
| Concurrent imports on the same site                                  | Wrap import in a transaction (already done) but don't run two at once — capability gate + step-up reduces accidental concurrency |
| Storing bundles in version control                                   | Large + binary media bloats the repo. Use object storage / drive. |
| Crafting a bundle with a `storagePath` containing `..` or a leading `/` | Rejected by `MediaAssetExportSchema` at parse time and by `assertPathWithin` at the write sink. Do not rely on either check alone — both must hold. |

---

## Related

- [docs/architecture.md](../architecture.md) — system overview
- [docs/features/fragments.md](fragments.md) — `fragmentSourceFromBundleArchive` reads the export archive to extract fragments
- [docs/server.md](../server.md) — handler patterns + transactions
- [docs/features/content-storage.md](content-storage.md) — `data_tables` + `data_rows` schemas
- [docs/features/media.md](media.md) — imported media falls back to originals when variants are absent
- [docs/features/site-shell.md](site-shell.md) — site shell shape
- [docs/deployment/backup-restore.md](../deployment/backup-restore.md) — broader backup options
- Source-of-truth files:
  - `src/core/data/bundleSchema.ts` — `SiteBundleSchema`, `ImportStrategySchema`, `BundlePreviewSchema`, `ImportResultSchema`
  - `server/handlers/cms/export.ts` — `GET+POST /export`
  - `server/handlers/cms/import.ts` — `POST /import` and shared authorization gates
  - `server/handlers/cms/importApply.ts` — shared import transaction and publication/cache restore
  - `server/archive/zipBodyReader.ts` — incremental stored-ZIP reader
  - `server/handlers/cms/importArchive.ts` — `POST /import/archive`
  - `server/handlers/cms/importPreview.ts` — `POST /import/preview`
  - `src/core/persistence/cmsTransfer.ts` — client-side transfer helpers, including native export form submission
  - `server/util/pathWithin.ts` — `assertPathWithin` containment helper (media write sink)
- Gate tests:
  - `src/__tests__/architecture/cmsTransferExport.test.ts`
  - `src/__tests__/architecture/cmsTransferPreview.test.ts`
  - `src/__tests__/architecture/cmsTransferImport.test.ts`
  - `src/__tests__/architecture/import-export-roundtrip.test.ts`
  - `src/__tests__/server/importReplaceMedia.test.ts`: `replace` media wipe, same-path re-import, rollback keeps files, spared avatars, conditions, merge strategies untouched
