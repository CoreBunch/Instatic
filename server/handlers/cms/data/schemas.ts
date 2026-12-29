/**
 * TypeBox schemas for the data endpoints.
 *
 * These describe what every table / row handler accepts on the wire.
 * Handlers use `readValidatedBody(req, Schema)` to refuse anything that
 * doesn't match before any repository code runs.
 *
 * `fields` (on table create / patch) is intentionally `Type.Unknown()`
 * because `normalizeDataTableFields` is the source of truth for that shape —
 * it tolerates partial / legacy payloads and coerces them into the canonical
 * `DataField[]`. Locking the schema here would force us to keep two
 * definitions in sync.
 *
 * `parsePublishDate` sits here too: it is the semantic half of validating the
 * publish-date bodies, which a schema alone cannot express.
 */
import { DataFieldSchema } from '@core/data/schemas'
import { Type, type Static } from '@core/utils/typeboxHelpers'
import { AccessRuleSchema } from '@core/members'

export const TableCreateBodySchema = Type.Object({
  name: Type.String(),
  slug: Type.Optional(Type.String()),
  kind: Type.Optional(Type.String()),
  routeBase: Type.Optional(Type.String()),
  singularLabel: Type.Optional(Type.String()),
  pluralLabel: Type.Optional(Type.String()),
  primaryFieldId: Type.Optional(Type.String()),
  fields: Type.Optional(Type.Unknown()),
})

export const TablePatchBodySchema = Type.Partial(Type.Object({
  name: Type.String(),
  slug: Type.String(),
  routeBase: Type.String(),
  singularLabel: Type.String(),
  pluralLabel: Type.String(),
  primaryFieldId: Type.String(),
  fields: Type.Unknown(),
  appendFields: Type.Array(DataFieldSchema),
}))

export const TableAccessBodySchema = Type.Object({ access: AccessRuleSchema })

export const RowUpsertBodySchema = Type.Object({
  cells: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
})

export const RowCreateBodySchema = Type.Object({
  cells: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
  /**
   * When the requested slug is taken, store the row under the next free
   * `<slug>-N` instead of answering 409. For callers that want "a new row"
   * rather than "this exact slug" — the admin's New and Duplicate actions.
   */
  allocateSlug: Type.Optional(Type.Boolean()),
})

export const RowStatusBodySchema = Type.Object({
  status: Type.Union([Type.Literal('draft'), Type.Literal('unpublished')]),
})

export const RowAuthorBodySchema = Type.Object({
  authorUserId: Type.String(),
})

export const RowTableBodySchema = Type.Object({
  tableId: Type.String(),
})

/**
 * Body for POST /admin/api/cms/data/rows/:id/schedule. `at` is an ISO
 * datetime — the handler additionally verifies that it parses as a
 * Date AND lies in the future before invoking `scheduleDataRowPublish`.
 * The future-time check lives in the handler (not the schema) so we
 * can return a meaningful 400 message instead of a generic schema
 * validation failure.
 */
export const RowScheduleBodySchema = Type.Object({
  at: Type.String(),
})

/** Optional body of `POST /rows/:id/publish` — an explicit publish date. */
export const RowPublishBodySchema = Type.Object({
  publishedAt: Type.Optional(Type.String()),
})

/**
 * Body of `PATCH /rows/:id/published-at`. `null` clears a date set on an entry
 * that is not live.
 */
export const RowPublishedAtBodySchema = Type.Object({
  at: Type.Union([Type.String(), Type.Null()]),
})

/**
 * A publish date picked by an editor may lie anywhere in the past — that is
 * the point (migrated posts keep their original date) — but not in the
 * future: a future date on a live entry is what scheduling is for. A minute
 * of slack absorbs client clock skew.
 */
const PUBLISH_DATE_FUTURE_SLACK_MS = 60_000

export function parsePublishDate(raw: string): { ok: true; iso: string } | { ok: false; error: string } {
  const when = new Date(raw)
  if (Number.isNaN(when.getTime())) {
    return { ok: false, error: 'Invalid publish date — must be a parseable ISO 8601 string' }
  }
  if (when.getTime() > Date.now() + PUBLISH_DATE_FUTURE_SLACK_MS) {
    return { ok: false, error: 'Publish date cannot be in the future — schedule the entry instead' }
  }
  return { ok: true, iso: when.toISOString() }
}

/** Pages publish through the site pipeline, which does not take a date. */
export const PAGE_PUBLISH_DATE_ERROR = 'Pages do not support a custom publish date'

export type TablePatchBody = Static<typeof TablePatchBodySchema>
