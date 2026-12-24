/**
 * A form after its saved values were loaded again: what nobody touched here
 * takes the new value, what was typed meanwhile stays.
 */
export function reseedForm<T extends object>(form: T, seededFrom: T, saved: T): T {
  const next = { ...saved }
  for (const key of Object.keys(saved) as Array<keyof T>) {
    if (form[key] !== seededFrom[key]) next[key] = form[key]
  }
  return next
}
