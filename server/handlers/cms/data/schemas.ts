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

/** Body of `PATCH /rows/:id/published-at`. */
export const RowPublishedAtBodySchema = Type.Object({
  at: Type.String(),
})

export type TablePatchBody = Static<typeof TablePatchBodySchema>
