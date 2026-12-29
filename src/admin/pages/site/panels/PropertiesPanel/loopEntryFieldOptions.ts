/**
 * The fields a "Current entry field" loop can iterate, for the Field picker in
 * the Loop panel.
 *
 * What "the current entry" is depends on where the loop sits: a row of the
 * nearest enclosing `data.rows` loop, the entry of a post-type template, or,
 * inside a loop over a repeater, one item of that repeater.
 */

import { ENTRY_FIELD_FILTER_KEY, ENTRY_FIELD_SOURCE_ID } from '@core/loops'
import type { DataField, DataTableListItem, RepeaterItemField } from '@core/data/schemas'
import { getAncestors, type Page, type PageNode } from '@core/page-tree'

export function entryCollectionFieldOptions(
  activePage: Page | null,
  nodeId: string,
  tables: DataTableListItem[],
): Array<{ label: string; value: string }> {
  if (!activePage) return []

  // Nearest loop first: the closest enclosing loop decides what "the current
  // entry" is for this one.
  const enclosingLoops = [...getAncestors(activePage, nodeId)]
    .reverse()
    .filter((node) => node.moduleId === 'base.loop')
  const nearestLoop = enclosingLoops[0]
  const nearestFilters = loopFilters(nearestLoop)

  // Inside a loop over a repeater, the current entry is one repeater item,
  // so the choices are that repeater's own multi-value sub-fields.
  if (nearestLoop?.props.sourceId === ENTRY_FIELD_SOURCE_ID) {
    const repeaterFieldId = nearestFilters[ENTRY_FIELD_FILTER_KEY]
    const outerTables = contextTablesFor(activePage, enclosingLoops.slice(1), tables)
    const options: Array<{ label: string; value: string }> = []
    const seen = new Set<string>()
    for (const table of outerTables) {
      const repeater = table.fields.find((field) => field.id === repeaterFieldId)
      if (repeater?.type !== 'repeater') continue
      for (const field of repeater.fields) {
        if (!isCollectionField(field) || seen.has(field.id)) continue
        seen.add(field.id)
        options.push({ label: field.label, value: field.id })
      }
    }
    return options
  }

  const contextTables = contextTablesFor(activePage, enclosingLoops, tables)
  const showTableName = contextTables.length > 1
  const seen = new Set<string>()
  const options: Array<{ label: string; value: string }> = []
  for (const table of contextTables) {
    for (const field of table.fields) {
      if (!isCollectionField(field) || seen.has(field.id)) continue
      seen.add(field.id)
      options.push({
        label: showTableName ? `${table.name} → ${field.label}` : field.label,
        value: field.id,
      })
    }
  }
  return options
}

/** Fields an `entry.field` loop can iterate: multi-value fields and repeaters. */
function isCollectionField(field: DataField | RepeaterItemField): boolean {
  return (
    field.type === 'multiSelect' ||
    field.type === 'repeater' ||
    ((field.type === 'media' || field.type === 'relation') && field.allowMultiple === true)
  )
}

function loopFilters(loop: PageNode | undefined): Record<string, unknown> {
  const filters = loop?.props.filters
  return filters && typeof filters === 'object' && !Array.isArray(filters)
    ? (filters as Record<string, unknown>)
    : {}
}

/**
 * The tables whose rows can be the current entry: the nearest enclosing
 * `data.rows` loop's table, else the post types the template targets.
 */
function contextTablesFor(
  activePage: Page,
  enclosingLoops: PageNode[],
  tables: DataTableListItem[],
): DataTableListItem[] {
  const dataRowsLoop = enclosingLoops.find((node) => node.props.sourceId === 'data.rows')
  const enclosingTableId = loopFilters(dataRowsLoop).tableId
  if (typeof enclosingTableId === 'string' && enclosingTableId) {
    return tables.filter((table) => table.id === enclosingTableId)
  }
  if (activePage.template?.target.kind === 'postTypes') {
    const slugs = new Set(activePage.template.target.tableSlugs)
    return tables.filter((table) => slugs.has(table.slug))
  }
  return []
}
