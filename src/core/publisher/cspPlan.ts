/**
 * Content-Security-Policy as data.
 *
 * The published-page CSP is built in stages by different layers: the publisher
 * emits a base policy (`createBaseCspPlan`), then the server-side injection
 * pipeline relaxes it for plugin `frontend.assets[]`, elected media-storage
 * adapters, and the native-form runtime. Historically each stage rewrote the
 * finished `<meta>` string with its own regex, serializing source sets from JS
 * `Set`s whose iteration order depended on which stage ran first — so the same
 * plugins + adapters could emit DIFFERENT CSP strings across runs, breaking
 * content-hashing and making tests brittle.
 *
 * This module is the single source of truth for the CSP. A `CspPlan` is a plain
 * `Map<directive, Set<source>>`. Every stage mutates the plan as DATA
 * (`setCspDirective` to replace, `addCspSources` to union) and `serializeCsp`
 * emits the directive string with DETERMINISTIC ordering — directives sorted by
 * name, sources sorted within each directive. The same inputs therefore always
 * produce a byte-identical policy.
 *
 * `rewriteCspMeta` is the one helper the server post-processing stages use to
 * mutate an already-emitted `<meta>` tag: it parses the policy back into a
 * plan, hands it to a mutator, and re-serializes once — no per-directive regex
 * surgery, no second pass.
 */

/** A CSP policy modelled as data: directive name → set of source expressions. */
interface CspPlan {
  directives: Map<string, Set<string>>
}

/** Matches the published-page CSP `<meta>` tag so its policy can be rewritten. */
const CSP_META_PATTERN =
  /<meta http-equiv="Content-Security-Policy"\s+content="([^"]*)"\s*\/?>/i

/** An empty plan. */
function emptyCspPlan(): CspPlan {
  return { directives: new Map() }
}

/**
 * Replace a directive's source list outright. Use when a stage owns the
 * directive's value (e.g. relaxing `script-src` to exactly `'self'`).
 */
export function setCspDirective(
  plan: CspPlan,
  directive: string,
  sources: Iterable<string>,
): void {
  plan.directives.set(directive, new Set(sources))
}

/**
 * Union extra sources into a directive (creating it if absent). Adding a real
 * source to a `'none'` directive drops `'none'` — `'none'` is only valid as the
 * sole value, and mixing it with a real source is a contradiction.
 */
export function addCspSources(
  plan: CspPlan,
  directive: string,
  sources: Iterable<string>,
): void {
  const set = plan.directives.get(directive) ?? new Set<string>()
  set.delete("'none'")
  for (const source of sources) set.add(source)
  plan.directives.set(directive, set)
}

/**
 * The publisher's base policy. `script-src`/`worker-src` default to `'none'`
 * and relax to `'self'` (+ the importmap hash) once the page carries any
 * script tag; the runtime cache URLs live under the same origin.
 */
export function createBaseCspPlan(opts: {
  anyScriptTag: boolean
  importmapSha?: string
}): CspPlan {
  const plan = emptyCspPlan()
  setCspDirective(plan, 'default-src', ["'self'"])

  const scriptSources = opts.anyScriptTag ? ["'self'"] : ["'none'"]
  if (opts.importmapSha) scriptSources.push(`'sha256-${opts.importmapSha}'`)
  setCspDirective(plan, 'script-src', scriptSources)

  setCspDirective(plan, 'style-src', ["'self'", "'unsafe-inline'"])
  setCspDirective(plan, 'img-src', ["'self'", 'data:', 'https:'])
  // Same sources as `img-src`, and for the same reason. Without an explicit
  // `media-src` the browser falls back to `default-src 'self'` and refuses
  // every cross-origin `<video>` / `<audio>` — so a page could show a remote
  // image but not play a remote video, which is an arbitrary line to draw
  // between two passive, non-executing references. The failure is also
  // invisible in the markup: the element is correct, the URL resolves, and
  // only the console says why nothing happens.
  setCspDirective(plan, 'media-src', ["'self'", 'data:', 'https:'])
  // Fonts, for the third time and the same reason — but this one bites more
  // often than the other two. Base64 `@font-face` sources are routine in
  // third-party CSS (icon fonts especially), so a site brought in through
  // Site Import ships them without the author ever having written one.
  // Falling back to `default-src 'self'` blocked every such face, and the
  // only symptom was a console line: the stylesheet is intact, the rule
  // parses, the text just silently renders in the fallback family.
  setCspDirective(plan, 'font-src', ["'self'", 'data:', 'https:'])
  setCspDirective(plan, 'frame-src', ["'none'"])
  setCspDirective(plan, 'worker-src', opts.anyScriptTag ? ["'self'", 'blob:'] : ["'none'"])
  return plan
}

/**
 * Parse a serialized policy (the `content="…"` value) back into a plan. Splits
 * on `;` for directives and on whitespace for the directive name + its sources.
 * No dynamic `RegExp` is built from the input, so an attacker-controlled
 * directive name cannot inject regex metacharacters.
 */
export function parseCspContent(content: string): CspPlan {
  const plan = emptyCspPlan()
  for (const chunk of content.split(';')) {
    const trimmed = chunk.trim()
    if (!trimmed) continue
    const parts = trimmed.split(/\s+/)
    const directive = parts[0]
    if (!directive) continue
    plan.directives.set(directive, new Set(parts.slice(1)))
  }
  return plan
}

/**
 * Serialize a plan to a CSP policy string with deterministic ordering:
 * directives sorted by name, sources sorted within each directive. Empty
 * directives are dropped. Returns `''` for an empty plan.
 */
export function serializeCsp(plan: CspPlan): string {
  const directives = [...plan.directives.entries()]
    .filter(([, sources]) => sources.size > 0)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  if (directives.length === 0) return ''
  return (
    directives
      .map(([name, sources]) => `${name} ${[...sources].sort().join(' ')}`)
      .join('; ') + ';'
  )
}

/** Render a plan as a complete CSP `<meta>` tag. */
export function cspMetaTag(plan: CspPlan): string {
  return `<meta http-equiv="Content-Security-Policy" content="${serializeCsp(plan)}">`
}

/**
 * Rewrite the CSP `<meta>` tag in an HTML document by mutating its policy as
 * data: parse the current policy into a plan, apply `mutate`, and re-serialize
 * once. A no-op when the document has no CSP meta tag.
 */
export function rewriteCspMeta(html: string, mutate: (plan: CspPlan) => void): string {
  return html.replace(CSP_META_PATTERN, (_full, content: string) => {
    const plan = parseCspContent(content)
    mutate(plan)
    return cspMetaTag(plan)
  })
}

/**
 * Put the document's own policy back after something rewrote the document.
 *
 * `trusted` is the document as the host built it, `rewritten` what came back.
 * A `<meta>` policy only holds when the parser meets it before any code, and
 * searching rewritten markup for the tag cannot prove that (it may sit in a
 * comment, or below a script). So the head must be untouched up to and
 * including the tag; otherwise a doctype of our own and the tag go first,
 * where nothing the rewrite left can precede them.
 */
export function restoreCspMeta(trusted: string, rewritten: string): string {
  const match = CSP_META_PATTERN.exec(trusted)
  if (!match) return rewritten
  if (rewritten.startsWith(trusted.slice(0, match.index + match[0].length))) return rewritten
  // HTML's own whitespace, not `\s`: any other character ahead of the tag
  // opens the body, and a policy in the body is ignored.
  const rest = rewritten.replace(/^[\t\n\f\r ]*<!doctype[^>]*>/i, '')
  return `<!DOCTYPE html>\n${match[0]}${rest}`
}

/**
 * Insert `block` directly after the document's CSP `<meta>` tag. Returns `null`
 * when the document has none.
 *
 * A `<meta>` policy only governs what the parser reaches AFTER it, so anything
 * spliced into `<head>` on a plugin's behalf has to land below the policy, or
 * that code would run (and load whatever it likes) before the policy exists.
 */
export function insertAfterCspMeta(html: string, block: string): string | null {
  const match = CSP_META_PATTERN.exec(html)
  if (!match) return null
  const end = match.index + match[0].length
  return `${html.slice(0, end)}\n${block}${html.slice(end)}`
}
