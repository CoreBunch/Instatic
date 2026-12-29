/**
 * Loop entity sources — pluggable data backends for the `base.loop` module.
 *
 * A `LoopEntitySource` describes WHERE a loop pulls items from (content
 * entries, site pages, media assets, plugin-defined collections) and WHAT
 * fields are available for `dynamicBindings` inside the loop's child
 * subtrees. Sources self-register with the singleton in `./registry.ts`,
 * the same pattern used by ModuleRegistry.
 *
 * The shape stays deliberately neutral: each source produces `LoopItem`
 * objects with a generic `fields: Record<string, unknown>` map. The
 * publisher's dynamic-binding resolver reads field values by name; format
 * coercions (e.g. markdown → HTML for body, mediaId → public path for
 * featured media) happen in the source's `fetch()` so the resolver stays
 * a one-line lookup.
 *
 * IDs MUST be namespaced (e.g. `data.rows`, `site.pages`,
 * `acme.products`) so plugins can't shadow built-in sources. Enforced by
 * the registry and by the architecture test
 * `loop-source-id-format.test.ts`.
 */

import { Type, type Static } from '@core/utils/typeboxHelpers'
import type { PropertySchema } from '@core/module-engine'
import type { SiteDocument } from '@core/page-tree'
import type { CurrentMember } from '@core/members'

// ---------------------------------------------------------------------------
// Field metadata
// ---------------------------------------------------------------------------

/**
 * One field offered by a source. The optional `format` hint travels with
 * the binding so the publisher knows whether to HTML-escape, treat as a
 * URL, or pass-through richtext. See `escapeProps` in the publisher.
 */
export interface LoopSourceField {
  id: string
  label: string
  description?: string
  /**
   * Format hint for downstream rendering:
   *  - 'plain' (default): treat as a string, HTML-escape on emit
   *  - 'html'           : already-rendered HTML, pass through unescaped
   *  - 'url'            : run through `isSafeUrl` before emitting
   *  - 'media'          : URL pointing at a media asset path
   */
  format?: 'plain' | 'html' | 'url' | 'media'
}

// ---------------------------------------------------------------------------
// LoopItem — the unit a loop iterates over
// ---------------------------------------------------------------------------

/**
 * A single item produced by a `LoopEntitySource`. The `fields` map carries
 * resolved values — never IDs that need a second lookup. For example, a
 * `data.rows` LoopItem stores `featuredMediaPath` (the resolved
 * public URL) rather than just `featuredMediaId`.
 *
 * The shape is intentionally generic across source types so that the same
 * publisher / resolver code paths handle every source.
 */
export const LoopItemSchema = Type.Object({
  /** Stable identity — used for keying in the editor and infinite-load dedup. */
  id: Type.String(),
  /** Field values keyed by `LoopSourceField.id`. */
  fields: Type.Record(Type.String(), Type.Unknown()),
})

export type LoopItem = Static<typeof LoopItemSchema>

export type LoopDirection = 'asc' | 'desc'

// ---------------------------------------------------------------------------
// Source contract
// ---------------------------------------------------------------------------

/**
 * Tagged-template SQL surface used by source fetch implementations.
 *
 * Mirrors the essential subset of the server-side `DbClient` (kept in
 * `server/db/client.ts`) so `src/core/loops/` stays free of server-only
 * imports. The publisher passes the real `DbClient` at runtime; it is
 * structurally compatible with this interface.
 *
 * `unsafe` + `dialect` are included so sources can build dialect-aware
 * dynamic SQL (e.g. batched IN-lists) without reaching into the server
 * module tree.
 */
export interface LoopSourceDb {
  <Row = Record<string, unknown>>(
    strings: TemplateStringsArray,
    ...values: unknown[]
  ): Promise<{ rows: Row[]; rowCount: number }>
  /**
   * Execute a raw SQL string with positional parameters.
   * Use `dialect` to emit the correct placeholder style:
   *   postgres → $1, $2, …   sqlite → ?, ?, …
   */
  unsafe<Row = Record<string, unknown>>(
    sql: string,
    params?: unknown[],
  ): Promise<{ rows: Row[]; rowCount: number }>
  readonly dialect: 'postgres' | 'sqlite'
}

/**
 * Context handed to `LoopEntitySource.fetch()` server-side.
 *
 * `db` is the per-request DB connection — Postgres or SQLite. Sources
 * MUST write only ANSI-standard SQL that works on both engines per the
 * rules in CLAUDE.md.
 */
export interface SourceFetchContext {
  db: LoopSourceDb
  site: SiteDocument
  /** Source-specific filter values, validated against `filterSchema`. */
  filters: Record<string, unknown>
  /** One of the source's `orderByOptions[].id` values. */
  orderBy: string
  /** The loop's stored direction, or the source's `defaultDirection` when it has none. */
  direction: LoopDirection
  /** Hard cap from the loop instance; sources may further clamp. */
  limit: number
  offset: number
  /**
   * Originating page request context — only populated when the loop is
   * rendered at request time inside a Layer C hole (i.e. the source is
   * `requestDependent` / `perVisitor`). At publish time this is `undefined`
   * and the source must produce publish-time-deterministic output.
   *
   * `cookies` is populated ONLY for `perVisitor` sources (uncacheable holes);
   * for plain `requestDependent` (shared-cache) sources it is an empty object,
   * because cookies would fragment the Layer B cache per visitor.
   */
  request?: SourceRequestContext
  /**
   * What this visitor may not open on the published site. A listing leaves
   * these out, so a loop never shows a row or a page the visitor could not
   * open by its address. Set on every public render; absent in the admin
   * (previews show everything).
   */
  closed?: ClosedContent
  /**
   * The only tables (by logical id) the signed-in reader of an admin render
   * may read rows from. Absent means every table. A list of what is open,
   * not of what is closed, so a table nobody listed stays shut.
   */
  openTableIds?: ReadonlySet<string>
  /**
   * Tables outside `openTableIds` whose published rows any visitor can
   * open. The reader gets those rows as a visitor would: main's published
   * versions, never a draft.
   */
  publicTableIds?: ReadonlySet<string>
  /**
   * Read draft rows instead of published versions. Unset, the source decides
   * from `branchId` (drafts off main). The merge review sets it on both
   * sides, because a merge compares drafts with drafts.
   */
  drafts?: boolean
  /**
   * Branch whose rows the source reads. Publishing and public rendering run
   * on `main`; the editor's runtime preview and branch previews pass the
   * branch being viewed so `data.rows` addresses that branch's tables (see
   * `@core/branches`). Absent means main.
   */
  branchId?: string
}

/** Tables (by logical id) and pages (by slug) a visitor may not open. */
export interface ClosedContent {
  tableIds: ReadonlySet<string>
  pageSlugs: ReadonlySet<string>
}

/**
 * Per-request data delivered to a request-dependent loop source's `fetch()`.
 * Mirrors the publisher's route frame plus parsed cookies, derived from the
 * originating page URL forwarded by the hole runtime.
 */
export interface SourceRequestContext {
  /** Parsed query params of the originating page request (e.g. `?q=shoes`). */
  query: Record<string, string>
  /** Path of the originating page (`/search`), NOT the `/_instatic/hole/…` path. */
  path: string
  /** Trailing path segment, mirrors `RouteFrame.slug`. */
  slug: string | null
  /**
   * Parsed request cookies. Populated ONLY for `perVisitor` sources; empty
   * for shared-cache `requestDependent` sources.
   */
  cookies: Record<string, string>
  /**
   * The signed-in site member. Given ONLY to a `perVisitor` source, and
   * always present for one: `null` when nobody is signed in, or when the
   * render has no visitor (a preview). The request is built per source, so a
   * shared source never has this field, even beside a per-visitor list in
   * the same fragment; nothing about a member can reach a cached fragment.
   * A plugin's per-visitor source without `members.read` has no field either.
   */
  member?: SourceRequestMember | null
}

/** A site member as a per-visitor loop source sees them: the same record a plugin route gets. */
export type SourceRequestMember = Pick<CurrentMember, 'id' | 'email' | 'tags' | 'profile'>

/**
 * Context handed to `LoopEntitySource.preview()` editor-side. No DB
 * available — sources synthesise representative items from the site
 * document or from in-memory state.
 */
interface SourcePreviewContext {
  site: SiteDocument
  filters: Record<string, unknown>
  limit: number
}

export interface LoopFetchResult {
  items: LoopItem[]
  /** Total matching items across all pages. Used for hasMore + paginators. */
  totalItems: number
}

/**
 * Properties shared by every loop source.
 *
 * Most sources are prefetched: their items come from the database, site
 * document, or a plugin fetch hook before the synchronous render walk starts.
 * Contextual sources are different: they derive their items from the active
 * render entry (for example a multi-media field on the current Project).
 */
interface LoopEntitySourceBase {
  /** Namespaced ID, e.g. `data.rows`, `site.pages`, `acme.products`. */
  id: string
  /** Human label for the source picker. */
  label: string
  description?: string
  /**
   * Whether this source's fetch output varies per visitor request.
   *
   * When `true`, any `base.loop` node using this source is classified as
   * dynamic by `findDynamicNodeIds` and will not receive a
   * pre-rendered disk artefact (Layer A). The loop instead falls through to
   * the Layer B render cache or a Layer C hole.
   *
   * Default (`false` / unset): the source is publish-time-deterministic.
   * Built-in sources (`data.rows`, `site.pages`, `site.media`) all
   * leave this unset — they pull from the CMS database at publish time and
   * bake the result into the static HTML. Plugin sources that hit live
   * external APIs should set this to `true`.
   *
   * A `requestDependent` (but not `perVisitor`) hole is rendered at request
   * time and then CACHED by Layer B keyed on `(nodeId, query, publishVersion)`,
   * so the source's `fetch()` runs once per publish-version per distinct query
   * — not once per visitor. Its `fetch()` receives `ctx.request.query` but an
   * empty `ctx.request.cookies` (cookies would fragment the shared cache).
   */
  requestDependent?: boolean
  /**
   * Whether this source's output varies per individual visitor (cookies,
   * randomisation, wall-clock). Implies `requestDependent` for the purpose
   * of dynamic classification.
   *
   * A `perVisitor` hole BYPASSES the Layer B cache: its `fetch()` runs on
   * EVERY page load and receives the full request context including
   * `ctx.request.cookies` and `ctx.request.member`. A fragment is per-visitor
   * when any list in it uses such a source; it is sent with
   * `Cache-Control: private, no-store`.
   * Use sparingly — every per-visitor hole is an uncached request-time render.
   */
  perVisitor?: boolean
  /**
   * Whether this per-visitor source may be told who is signed in, asked on
   * each fetch. Unset means yes (in-process sources). A plugin's source sets
   * it to its `members.read` grant, so the member is neither looked up nor
   * sent for a plugin that would not be given it.
   */
  mayKnowMember?: () => boolean
  /**
   * Property controls rendered in the loop's Properties Panel after the
   * source has been picked. Empty schema = no source-specific filters.
   */
  filterSchema: PropertySchema
  /** Allowed values for the loop's `orderBy` property. */
  orderByOptions: { id: string; label: string }[]
  /**
   * The direction a loop uses when its author never picked one. Unset means
   * `'asc'`. Each source decides what a direction means for it, so this is
   * the direction under which `fetch()` lists items in their natural order:
   * `'desc'` for the newest-first listings (`data.rows`, `site.media`,
   * `members.apps`). Resolved by `resolveLoopDirection`.
   */
  defaultDirection?: LoopDirection
  /** Fields available for `dynamicBindings` inside the loop. */
  fields: LoopSourceField[]
}

/**
 * A source whose data is resolved before the publisher's synchronous walk.
 *
 * `kind` is optional so existing first-party and plugin sources remain the
 * concise default. Contextual sources opt into their distinct behavior with
 * the explicit `kind: 'contextual'` discriminant.
 */
export interface PrefetchedLoopEntitySource extends LoopEntitySourceBase {
  kind?: 'prefetched'
  /** Server-side: produce items + totalItems for the resolved filters/page. */
  fetch(ctx: SourceFetchContext): Promise<LoopFetchResult>
  /**
   * Editor-side: synthesise representative items without DB access. Called
   * in the browser, so only an in-process source has one; a plugin's source
   * is previewed through its worker (see `RemoteLoopEntitySource`).
   */
  preview?(ctx: SourcePreviewContext): LoopItem[]
}

/**
 * A source resolved against the current render entry for each enclosing loop
 * iteration. It performs no I/O and therefore has no fetch/preview callbacks;
 * the shared loop engine owns its deterministic projection.
 */
export interface ContextualLoopEntitySource extends LoopEntitySourceBase {
  kind: 'contextual'
}

/**
 * A plugin's source as the editor knows it: the descriptor only. The fetch
 * and preview functions live in the plugin's sandbox on the server, where the
 * same id is registered as a prefetched source. The editor lists it, offers
 * its fields and filters, and asks the server for sample items
 * (`previewCmsLoopSource`). Registered only in the browser, by
 * `replaceRemoteLoopSources`.
 */
export interface RemoteLoopEntitySource extends LoopEntitySourceBase {
  kind: 'remote'
  /** The plugin that registered it. The picker shows the name. */
  provider: { pluginId: string; pluginName: string }
  /** New on every load of the plugin; see `RemoteLoopSourceSchema`. */
  revision: string
}

/**
 * Pluggable entity source.
 *
 * Built-in sources live under `src/core/loops/sources/*` and self-register
 * on import. Plugins register prefetched sources via the plugin SDK.
 */
export type LoopEntitySource =
  | PrefetchedLoopEntitySource
  | ContextualLoopEntitySource
  | RemoteLoopEntitySource

// ---------------------------------------------------------------------------
// Registry interface
// ---------------------------------------------------------------------------

export interface ILoopSourceRegistry {
  register(source: LoopEntitySource): void
  registerOrReplace(source: LoopEntitySource): void
  unregister(id: string): void
  get(id: string): LoopEntitySource | undefined
  getOrThrow(id: string): LoopEntitySource
  has(id: string): boolean
  list(): LoopEntitySource[]
  /** Called after every change to the set of sources. Returns an unsubscribe. */
  subscribe(listener: () => void): () => void
  /**
   * The registered sources as an immutable list, replaced by a new one on
   * every change and otherwise the same array: a `useSyncExternalStore`
   * snapshot.
   */
  getSnapshot(): readonly LoopEntitySource[]
}
