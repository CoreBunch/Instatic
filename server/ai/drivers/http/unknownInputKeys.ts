/**
 * Find the keys of a tool input that its schema has no place for.
 *
 * `parseValue` cleans a value before checking it, so a key the schema does not
 * declare is removed without a word: a misspelt argument (`breakpoint` for
 * `breakpointId`) or a field the tool never had (`seo.ogImage`) vanished and
 * the tool still answered `ok`. `executeAiTool` runs this walk first and
 * refuses the call instead.
 *
 * Only closed objects are checked. A record (`patch`, `fields`), an object
 * that allows additional properties, and an `unknown` value hold arbitrary
 * keys by declaration; the tool that owns them decides what is valid there.
 */

import type { TSchema } from '@core/utils/typeboxHelpers'

/** Unknown keys found at one object in the input, with what that object accepts. */
export interface UnknownInputKeys {
  /** Dotted path of the object holding the keys; empty for the input root. */
  readonly path: string
  readonly keys: readonly string[]
  readonly validKeys: readonly string[]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function schemaList(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.filter(isRecord) : []
}

function childPath(path: string, key: string): string {
  return path ? `${path}.${key}` : key
}

function walk(schema: Record<string, unknown>, value: unknown, path: string): UnknownInputKeys[] {
  // A union accepts the value through whichever branch fits it best: one
  // branch with nothing unknown clears it, otherwise report the closest.
  const branches = [...schemaList(schema.anyOf), ...schemaList(schema.oneOf)]
  if (branches.length > 0) {
    let closest: UnknownInputKeys[] | null = null
    for (const branch of branches) {
      if (!branchFits(branch, value)) continue
      const found = walk(branch, value, path)
      if (found.length === 0) return []
      if (!closest || countKeys(found) < countKeys(closest)) closest = found
    }
    return closest ?? []
  }

  if (Array.isArray(value)) {
    const items = schema.items
    if (!isRecord(items)) return []
    return value.flatMap((item, index) => walk(items, item, `${path}[${index}]`))
  }

  if (!isRecord(value) || !isRecord(schema.properties)) return []

  const properties = schema.properties
  const found: UnknownInputKeys[] = []
  const open =
    schema.additionalProperties === true
    || isRecord(schema.additionalProperties)
    || isRecord(schema.patternProperties)
  if (!open) {
    const keys = Object.keys(value).filter((key) => !Object.hasOwn(properties, key))
    if (keys.length > 0) found.push({ path, keys, validKeys: Object.keys(properties) })
  }
  for (const [key, propertySchema] of Object.entries(properties)) {
    if (isRecord(propertySchema) && Object.hasOwn(value, key)) {
      found.push(...walk(propertySchema, value[key], childPath(path, key)))
    }
  }
  return found
}

/** A `null` or string branch says nothing about an object's keys. */
function branchFits(branch: Record<string, unknown>, value: unknown): boolean {
  if (branch.anyOf !== undefined || branch.oneOf !== undefined) return true
  if (Array.isArray(value)) return branch.type === 'array'
  return isRecord(value) && branch.type === 'object'
}

function countKeys(found: readonly UnknownInputKeys[]): number {
  return found.reduce((total, entry) => total + entry.keys.length, 0)
}

export function findUnknownInputKeys(schema: TSchema, value: unknown): UnknownInputKeys[] {
  return walk(schema, value, '')
}

/** One sentence per offending object: the keys refused and the keys it accepts. */
export function describeUnknownInputKeys(toolName: string, found: readonly UnknownInputKeys[]): string {
  const refused = found.flatMap((entry) => entry.keys.map((key) => childPath(entry.path, key)))
  const accepted = found.map((entry) => {
    const where = entry.path ? `\`${entry.path}\` accepts` : 'The tool accepts'
    return `${where}: ${entry.validKeys.join(', ')}.`
  })
  return (
    `${toolName} has no input key(s): ${refused.join(', ')}. ${accepted.join(' ')} `
    + 'The call was not run.'
  )
}
