/**
 * What `read` answers, asked again only after `ttlMs`. For values that are
 * the same for every email of a long run (the sender, the settings, the
 * wording) and may change while it goes on. A read that failed is not kept.
 */
export function remember<T>(read: () => Promise<T>, ttlMs: number): () => Promise<T> {
  let kept: { value: Promise<T>; until: number } | null = null
  return () => {
    if (kept && Date.now() < kept.until) return kept.value
    const value = read()
    const mine = { value, until: Date.now() + ttlMs }
    kept = mine
    value.catch(() => {
      if (kept === mine) kept = null
    })
    return value
  }
}
