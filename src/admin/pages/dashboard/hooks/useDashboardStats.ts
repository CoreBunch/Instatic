/**
 * Per-widget dashboard data hooks.
 *
 * Each hook owns ONE network round-trip against a per-domain endpoint
 * (`/admin/api/cms/dashboard/<domain>`). The widget hooks fire in parallel
 * when the dashboard mounts, and each widget unblocks AS ITS DATA
 * ARRIVES — the dashboard fills in progressively instead of stalling
 * on the slowest endpoint (the audit-events-driven Activity feed).
 *
 *   • `usePagesStats()`        — Pages widget (cheap; 2 small counts)
 *   • `usePostsStats()`        — Posts widget (one query per postType
 *                                  + a 28-day histogram)
 *   • `useMediaStats()`        — Media widget (totals + 16 thumbs)
 *   • `usePluginsStats()`      — Plugins widget (one scan of
 *                                  `installed_plugins`)
 *   • `useStorageStats()`      — Storage widget (media bytes + plugin
 *                                  dir size + database file/db size +
 *                                  the active dialect label)
 *   • `usePublishLineupStats()`— Publish Lineup widget (three small
 *                                  range queries)
 *   • `useRecentActivityStats()`— Activity widget (a 50-row audit-events
 *                                  scan + projections; slowest)
 *   • `useDomainStats()`       — Domain widget (configured public origin)
 *
 * Validation: each response is validated at the JSON boundary against the
 * TypeBox schema below via the canonical `apiRequest` (`@core/http`).
 * Storage and Domain expose loading and error state. Storage includes an
 * explicit permission message.
 * Other hooks keep the existing behavior: on non-OK status or an invalid payload,
 * the hook keeps `null` (the widget keeps showing its skeleton, which is
 * better than throwing and blanking the dashboard). That swallow-on-failure
 * behaviour is `useAsyncResource`'s `swallowErrors` mode.
 *
 * Cancellation + boundary validation are handled by the shared
 * `useAsyncResource` primitive (each load aborts its in-flight request on
 * unmount and discards stale responses).
 *
 * No SWR / cache here yet — the dashboard is a single mount per
 * session and the responses are small. If we later cache across
 * mounts, do it module-level so multiple sibling widgets that share a
 * domain (none today) reuse one fetch.
 */
import type { TSchema, TProperties } from '@sinclair/typebox'
import { PublishLineupStatsSchema } from '@core/dashboard'
import { Type, type Static } from '@core/utils/typeboxHelpers'
import { ApiError, apiRequest, isAbortError } from '@core/http'
import { useAsyncResource } from '@admin/lib/useAsyncResource'

// ---------------------------------------------------------------------------
// Response shapes (must stay in sync with `server/handlers/cms/dashboard.ts`).
// The schemas are the source of truth; the exported types follow. Objects
// allow additional properties so a server-side additive change never trips
// the boundary and blanks a widget.
// ---------------------------------------------------------------------------

const looseObject = <T extends TProperties>(properties: T) =>
  Type.Object(properties, { additionalProperties: true })

const DashboardMediaThumbSchema = looseObject({
  id: Type.String(),
  publicPath: Type.String(),
  altText: Type.String(),
  mimeType: Type.String(),
  width: Type.Union([Type.Number(), Type.Null()]),
  height: Type.Union([Type.Number(), Type.Null()]),
  variants: Type.Array(
    looseObject({
      width: Type.Number(),
      height: Type.Number(),
      format: Type.String(),
      path: Type.String(),
    }),
  ),
})

const DashboardPluginRowSchema = looseObject({
  id: Type.String(),
  name: Type.String(),
  version: Type.String(),
  state: Type.Union([Type.Literal('active'), Type.Literal('disabled'), Type.Literal('error')]),
  /**
   * Public URL for the plugin's manifest-declared icon, resolved on the
   * server. `null` when the plugin omits an icon — the widget renders
   * its fallback plug glyph in that case.
   */
  iconUrl: Type.Union([Type.String(), Type.Null()]),
})
export type DashboardPluginRow = Static<typeof DashboardPluginRowSchema>

const DashboardActivityActorSchema = looseObject({
  displayName: Type.String(),
  email: Type.String(),
  avatarUrl: Type.Union([Type.String(), Type.Null()]),
  gravatarHash: Type.String(),
})

const DashboardActivityEntrySchema = looseObject({
  id: Type.String(),
  action: Type.String(),
  actor: Type.Union([DashboardActivityActorSchema, Type.Null()]),
  targetCode: Type.Union([Type.String(), Type.Null()]),
  targetText: Type.Union([Type.String(), Type.Null()]),
  createdAt: Type.String(),
})
export type DashboardActivityEntry = Static<typeof DashboardActivityEntrySchema>

export const DashboardPagesStatsSchema = looseObject({
  total: Type.Number(),
  published: Type.Number(),
  drafts: Type.Number(),
  scheduled: Type.Number(),
  deltaPublishedThisWeek: Type.Number(),
})

const DashboardPostsStatsSchema = looseObject({
  total: Type.Number(),
  categories: Type.Number(),
  scheduled: Type.Number(),
  daily28: Type.Array(Type.Number()),
})

const DashboardMediaStatsSchema = looseObject({
  count: Type.Number(),
  totalBytes: Type.Number(),
  latestThumbs: Type.Array(DashboardMediaThumbSchema),
})

const DashboardPluginsStatsSchema = looseObject({
  total: Type.Number(),
  active: Type.Number(),
  disabled: Type.Number(),
  errored: Type.Number(),
  rows: Type.Array(DashboardPluginRowSchema),
})

/**
 * Storage widget payload. Mirrors `StorageStats` on the server (see
 * `server/handlers/cms/dashboard.ts`). All byte counts are raw integers;
 * the widget formats them with the `formatSize` helper. `dialect` powers
 * the "SQLite" / "Postgres" label the widget shows in its caption so
 * operators can see at a glance which adapter is in use.
 *
 * Media is split into `imageBytes` / `videoBytes` / `documentBytes` by
 * mime-type prefix on the server; anything that isn't `image/*` or
 * `video/*` (PDFs, audio, archives, rows with NULL mime_type) lands in
 * `documentBytes`, so the three sub-counters sum to the full media total.
 */
const DashboardStorageStatsSchema = looseObject({
  imageBytes: Type.Number(),
  videoBytes: Type.Number(),
  documentBytes: Type.Number(),
  pluginBytes: Type.Number(),
  databaseBytes: Type.Number(),
  totalBytes: Type.Number(),
  dialect: Type.Union([Type.Literal('sqlite'), Type.Literal('postgres')]),
})
type DashboardStorageStats = Static<typeof DashboardStorageStatsSchema>

const DashboardActivityStatsSchema = looseObject({
  rows: Type.Array(DashboardActivityEntrySchema),
})

const DashboardDomainStatsSchema = looseObject({
  publicOrigin: Type.Union([Type.String({ minLength: 1 }), Type.Null()]),
})

// ---------------------------------------------------------------------------
// Generic fetch hook factory
// ---------------------------------------------------------------------------

/**
 * One validated read of a dashboard endpoint. `useDashboardEndpoint` wraps it
 * for the widgets; `useOnboardingState` calls it directly inside its own
 * `Promise.allSettled` so the onboarding facts land in one round trip.
 */
export function fetchDashboardEndpoint<S extends TSchema>(
  endpoint: string,
  schema: S,
  signal?: AbortSignal,
): Promise<Static<S>> {
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone
  return apiRequest(`/admin/api/cms/dashboard/${endpoint}`, {
    schema,
    signal,
    query: { tz: timeZone },
  })
}

/**
 * Per-domain fetcher over {@link useAsyncResource}: TypeBox boundary validation
 * via `apiRequest` and abort-on-unmount. A failed read surfaces as `error`, so
 * the widget shows a message with a Retry action instead of a skeleton that
 * never resolves.
 *
 * Every request carries the viewer's IANA timezone (`tz`) so server readers
 * that bin timestamps per calendar day (the Posts histogram) bucket into the
 * operator's local day rather than UTC. Endpoints that don't bucket ignore it.
 */
function useDashboardEndpoint<S extends TSchema>(endpoint: string, schema: S, what: string) {
  return useAsyncResource<Static<S>>(
    async (signal) => {
      try {
        return await fetchDashboardEndpoint(endpoint, schema, signal)
      } catch (err) {
        if (isAbortError(err)) throw err
        // One plain sentence per tile, not the server's raw envelope text.
        throw new Error(`Couldn’t load ${what}.`, { cause: err })
      }
    },
    [endpoint, schema],
  )
}

// ---------------------------------------------------------------------------
// Per-domain hooks
// ---------------------------------------------------------------------------

/** Pages widget. Two cheap counts on `data_rows` for the system pages table. */
export function usePagesStats() {
  return useDashboardEndpoint('pages', DashboardPagesStatsSchema, 'pages')
}

/** Posts widget. One query per postType table + a 28-day histogram. */
export function usePostsStats() {
  return useDashboardEndpoint('posts', DashboardPostsStatsSchema, 'posts')
}

/** Media widget. Totals + 16 most-recent image thumbnails. */
export function useMediaStats() {
  return useDashboardEndpoint('media', DashboardMediaStatsSchema, 'media')
}

/** Plugins widget. One scan of `installed_plugins`. */
export function usePluginsStats() {
  return useDashboardEndpoint('plugins', DashboardPluginsStatsSchema, 'plugins')
}

/**
 * Storage widget. One mime-bucketed sum over `media_assets.size_bytes`
 * (image / video / other) + an `fs.stat` walk of `<uploadsDir>/plugins/`
 * + a dialect-aware database size query.
 */
export function useStorageStats() {
  return useAsyncResource<DashboardStorageStats>(async (signal) => {
    try {
      return await fetchDashboardEndpoint('storage', DashboardStorageStatsSchema, signal)
    } catch (err) {
      if (err instanceof ApiError && err.status === 403) {
        throw new Error('You don’t have permission to view storage usage.', { cause: err })
      }
      throw err
    }
  }, [], { fallbackError: 'Couldn’t load storage usage.' })
}

/** Publish Lineup widget. Three small queries against `data_rows`. */
export function usePublishLineupStats() {
  return useDashboardEndpoint('publish-lineup', PublishLineupStatsSchema, 'the publish lineup')
}

/** Activity widget. The heaviest endpoint — a 50-row `audit_events` scan. */
export function useRecentActivityStats() {
  return useDashboardEndpoint('activity', DashboardActivityStatsSchema, 'recent activity')
}

export function useDomainStats() {
  return useDashboardEndpoint('domain', DashboardDomainStatsSchema, 'the public URL')
}
