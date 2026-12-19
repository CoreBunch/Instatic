/**
 * Cell-value helpers — typed accessors over a `DataRowCells` payload.
 *
 * `cells_json` is `Record<string, unknown>` at the persistence boundary. To
 * keep callers honest, every read goes through one of these helpers, which
 * narrow the unknown to the field's expected runtime type and fall back to
 * a sensible default when the cell is missing or malformed.
 */

import { NodeTreeSchema, normalizePageSlug, pageSlugError, type NodeTree } from '@core/page-tree'
import type { BaseNode } from '@core/page-tree'
import {
  DataFieldSchema,
  RepeaterValueSchema,
  type DataField,
  type DataRowCells,
  type DataTable,
  type RepeaterItemField,
  type RepeaterValue,
  POST_TYPE_FIELD_TITLE,
} from './schemas'
import { dataTableHasField, isPostTypeBuiltInFieldId } from './fields'
import { slugFromTitle } from '@core/utils/slug'
import { safeParseValue } from '@core/utils/typeboxHelpers'

export function readStringCell(cells: DataRowCells, fieldId: string, fallback = ''): string {
  const value = cells[fieldId]
  return typeof value === 'string' ? value : fallback
}

function readNullableStringCell(cells: DataRowCells, fieldId: string): string | null {
  const value = cells[fieldId]
  return typeof value === 'string' && value.length > 0 ? value : null
}

export function readNumberCell(cells: DataRowCells, fieldId: string): number | null {
  const value = cells[fieldId]
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

export function readBooleanCell(cells: DataRowCells, fieldId: string): boolean {
  const value = cells[fieldId]
  return typeof value === 'boolean' ? value : false
}

export function readStringArrayCell(cells: DataRowCells, fieldId: string): string[] {
  const value = cells[fieldId]
  if (!Array.isArray(value)) return []
  return value.filter((item): item is string => typeof item === 'string')
}

/**
 * Read every media-asset id from a media cell, tolerating both cardinalities:
 * a single-value media field stores a bare id string, a multi-value field
 * (`allowMultiple`) stores a `string[]`. Empty / malformed cells yield `[]`.
 */
export function readMediaCellIds(cells: DataRowCells, fieldId: string): string[] {
  const value = cells[fieldId]
  if (typeof value === 'string') return value.length > 0 ? [value] : []
  if (Array.isArray(value)) {
    return value.filter((item): item is string => typeof item === 'string' && item.length > 0)
  }
  return []
}

/**
 * Read an ordered repeater value. Malformed legacy or manually-edited values
 * resolve to an empty collection instead of leaking an untyped shape into
 * record editors and loop projection.
 */
export function readRepeaterCell(cells: DataRowCells, fieldId: string): RepeaterValue {
  const result = safeParseValue(RepeaterValueSchema, cells[fieldId])
  return result.ok ? result.value : []
}

/**
 * Every media-asset id a row's cells hold: each `media` field, and the media
 * fields inside repeater items, recursively. Appends to `ids` and returns it.
 */
export function collectCellMediaIds(
  cells: DataRowCells,
  fields: readonly (DataField | RepeaterItemField)[],
  ids: string[] = [],
): string[] {
  for (const field of fields) {
    if (field.type === 'media') {
      ids.push(...readMediaCellIds(cells, field.id))
      continue
    }
    if (field.type !== 'repeater') continue
    for (const item of readRepeaterCell(cells, field.id)) {
      collectCellMediaIds(item.cells, field.fields, ids)
    }
  }
  return ids
}

/**
 * Convenience for the post-type built-in field ids. These are read often
 * enough that giving them a named accessor avoids string-literal sprawl.
 */
/** What a row with no name of its own is called, everywhere the admin names rows. */
export const UNTITLED_ROW_TITLE = 'Untitled'

/**
 * The name a row goes by in the admin: the table's primary field, else the
 * `title` cell, else the first text field with a value, else "Untitled".
 * Every surface that names a row (the Content explorer, the merge review,
 * the AI document list, the Data delete prompt) reads it here, and none
 * falls back to the row id or slug, which are not names.
 */
export function readDisplayTitle(
  cells: DataRowCells,
  table?: Pick<DataTable, 'primaryFieldId' | 'fields'> | null,
): string {
  const candidates = [
    ...(table ? [table.primaryFieldId] : []),
    POST_TYPE_FIELD_TITLE,
    ...(table ? table.fields.filter((field) => field.type === 'text').map((field) => field.id) : []),
  ]
  for (const id of candidates) {
    if (!id) continue
    const value = cells[id]
    if (typeof value === 'string' && value.trim()) return value.trim()
  }
  return UNTITLED_ROW_TITLE
}

export function readTitleCell(cells: DataRowCells): string {
  return readStringCell(cells, 'title')
}

export function readSlugCell(cells: DataRowCells): string {
  return readStringCell(cells, 'slug')
}

/**
 * Derive the routable slug for a row from its `slug` cell. Returns an empty
 * string when the table has no slug field: the unique index on `data_rows`
 * excludes empty strings, so non-routable tables can hold many rows without
 * slug conflicts.
 *
 * A page slug is a path (`docs/getting-started`), so the pages table keeps
 * its slashes; every other table gets one kebab-case segment.
 */
export function slugForTable(table: Pick<DataTable, 'kind' | 'fields'>, cells: DataRowCells): string {
  if (!dataTableHasField(table, 'slug')) return ''
  const rawSlug = readSlugCell(cells)
  if (table.kind === 'page') return normalizePageSlug(rawSlug)
  return rawSlug ? slugFromTitle(rawSlug) : ''
}

/**
 * Why `slug` cannot be stored on a row of this table, or null when it can.
 * Only a page has rules a slug can break after normalising: it must not be
 * empty and must not start with a reserved public route.
 */
export function rowSlugError(table: Pick<DataTable, 'kind' | 'fields'>, slug: string): string | null {
  if (table.kind !== 'page' || !dataTableHasField(table, 'slug')) return null
  return pageSlugError(slug)
}

/**
 * The cells to store beside `slug` in the `slug` column. A row's slug lives
 * in both places, and every reader is entitled to find the same value in
 * each: the router and the unique index read the column, the admin shows the
 * cell. A table without a slug field has no cell to keep in step.
 */
export function cellsWithSlug(
  table: Pick<DataTable, 'fields'>,
  cells: DataRowCells,
  slug: string,
): DataRowCells {
  if (!dataTableHasField(table, 'slug')) return cells
  if (cells.slug === slug || (slug === '' && cells.slug === undefined)) return cells
  return { ...cells, slug }
}

/**
 * Settle a row's slug before a write: the normalised slug for the column and
 * the cells carrying that same value. The one step every writer that takes a
 * slug from cells goes through.
 */
export function settleRowSlug(
  table: Pick<DataTable, 'kind' | 'fields'>,
  cells: DataRowCells,
): { cells: DataRowCells; slug: string } {
  const slug = slugForTable(table, cells)
  return { cells: cellsWithSlug(table, cells, slug), slug }
}

export function readBodyCell(cells: DataRowCells): string {
  return readStringCell(cells, 'body')
}

export function readFeaturedMediaCell(cells: DataRowCells): string | null {
  return readNullableStringCell(cells, 'featuredMedia')
}

export function readSeoTitleCell(cells: DataRowCells): string {
  return readStringCell(cells, 'seoTitle')
}

export function readSeoDescriptionCell(cells: DataRowCells): string {
  return readStringCell(cells, 'seoDescription')
}

/**
 * The author-set `<head>` overrides for a post-type entry — its `seoTitle`
 * and `seoDescription` built-in fields. Both entry render paths
 * (`renderPublishedDataRowTemplate` for publish, `handleRowPreview` for the
 * Content editor's Live mode) hand the result to `publishPage` as
 * `documentMeta`, so publish and preview stay in parity.
 *
 * A blank field is omitted rather than returned empty, so it falls through
 * to the site-level `metaTitle` / `metaDescription` exactly as before.
 *
 * This deliberately never writes to `page.title`: that also feeds the
 * `{page.title}` binding, which must keep rendering the entry's real title.
 */
export function readEntrySeoOverride(cells: DataRowCells): {
  title?: string
  description?: string
} {
  const title = readSeoTitleCell(cells).trim()
  const description = readSeoDescriptionCell(cells).trim()
  return {
    ...(title ? { title } : {}),
    ...(description ? { description } : {}),
  }
}

/**
 * The subset of a row's cells that belongs to CUSTOM (non-built-in) fields.
 * The Content authoring UI edits the post-type built-ins through dedicated
 * inputs (title, slug, body, featured media, SEO); everything else is a
 * user-defined field edited generically. Key order follows the input record.
 */
export function stripPostTypeBuiltInCells(cells: DataRowCells): DataRowCells {
  return Object.fromEntries(
    Object.entries(cells).filter(([fieldId]) => !isPostTypeBuiltInFieldId(fieldId)),
  )
}

/**
 * Read a `pageTree` cell value. Returns the validated `NodeTree` or null if
 * the cell is missing or does not conform to the expected shape.
 *
 * The generic parameter is `BaseNode` (the persistence-level node shape).
 * Callers that work with richer node types (e.g. `PageNode`) may cast the
 * result — the schema validates the base shape which is structurally
 * compatible.
 */
export function readNodeTreeCell(
  cells: DataRowCells,
  fieldId: string,
): NodeTree<BaseNode> | null {
  const raw = cells[fieldId]
  if (!raw) return null
  const result = safeParseValue(NodeTreeSchema, raw)
  return result.ok ? result.value : null
}

/**
 * Read a `fieldSchema` cell value. Returns the array of `DataField` items,
 * silently dropping any that fail validation. Returns an empty array when the
 * cell is missing or not an array.
 */
export function readFieldSchemaCell(
  cells: DataRowCells,
  fieldId: string,
): DataField[] {
  const raw = cells[fieldId]
  if (!Array.isArray(raw)) return []
  return raw.flatMap((item) => {
    const result = safeParseValue(DataFieldSchema, item)
    return result.ok ? [result.value] : []
  })
}
