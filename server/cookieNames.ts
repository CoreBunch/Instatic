/**
 * Names for the cookies Instatic sets.
 *
 * Browsers share cookies between ports on one host, so two dev stacks on
 * `localhost` would overwrite each other's sessions. When `bun run dev` moves
 * off the default ports it sets `INSTATIC_COOKIE_SUFFIX` to the stack's CMS
 * port, and every cookie name gains that suffix. Unset (every deployment, and
 * a dev stack on the default ports), the names are unchanged.
 */

const SUFFIX_PATTERN = /^[A-Za-z0-9]+$/

export function scopedCookieName(base: string, suffix: string | undefined): string {
  if (!suffix) return base
  if (!SUFFIX_PATTERN.test(suffix)) {
    throw new Error(`INSTATIC_COOKIE_SUFFIX must be letters and digits only, got "${suffix}".`)
  }
  return `${base}_${suffix}`
}

const COOKIE_SUFFIX = process.env.INSTATIC_COOKIE_SUFFIX

/** `base`, scoped to this server when `INSTATIC_COOKIE_SUFFIX` is set. */
export function instaticCookieName(base: string): string {
  return scopedCookieName(base, COOKIE_SUFFIX)
}
