import type { DbClient } from '../db/client'

/** Numbered (`$1`) or positional (`?`) placeholders, collected with their values. Add them in the order the SQL uses them. */
export function sqlParameters(db: DbClient) {
  const values: unknown[] = []
  return {
    values,
    add(value: unknown): string {
      values.push(value)
      return db.dialect === 'postgres' ? `$${values.length}` : '?'
    },
  }
}
export type SqlParameters = ReturnType<typeof sqlParameters>
