import { safeParseValue, type Static, type TSchema } from '@core/utils/typeboxHelpers'

/** Whether a `*_json` column holds what this version understands. For what must not quietly become its fallback. */
export function isJsonColumnReadable(schema: TSchema, value: unknown): boolean {
  return safeParseValue(schema, value).ok
}

/** A `*_json` column's value, or `fallback` when what is stored does not match. */
export function readJsonColumn<T extends TSchema>(schema: T, value: unknown, fallback: Static<T>): Static<T> {
  const parsed = safeParseValue(schema, value)
  return parsed.ok ? parsed.value : fallback
}
