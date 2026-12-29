/**
 * Sanitise utility for richtext prop values.
 *
 * WHY THIS EXISTS
 * ---------------
 * The publisher's `escapeProps()` passes richtext props through WITHOUT HTML-escaping,
 * relying on the assumption that DOMPurify has already sanitized them at input time.
 * This module provides that sanitization.
 *
 * USAGE
 * -----
 * Call `sanitizeRichtext(value)` at EVERY write path that stores a richtext prop:
 *   - useSandboxBridge: PROP_CHANGE messages from sandboxed plugin module iframes
 *   - CMS draft hydration before store load
 *   - Phase D agent dispatcher: setProps tool calls for richtext-typed props
 *
 * Never trust that "the UI already sanitized it" — sanitize at every write path.
 *
 * CONFIGURATION
 * -------------
 * Default config allows safe formatting tags (strong, em, u, a, ul, ol, li, p, br, h1-h6)
 * and blocks all script execution. Published content paths use
 * `RICHTEXT_CONTENT_CONFIG`, which also admits images, tables and dividers. Use `sanitizeRichtext(val, STRICT_CONFIG)` to strip
 * all HTML tags and return plain text only (e.g. for meta fields, titles).
 *
 * @see Task #261 — Enforce DOMPurify at Properties Panel boundary
 * @see Contribution #368 — Security Auditor INFO finding
 * @see render.ts escapeProps() — richtext props are passed through unescaped
 */

import DOMPurify, { type Config } from 'dompurify'
import { isExternalHttpUrl, normalizeUrlForParsing, urlScheme } from '@core/html-sanitize'

type DOMPurifyHookNode = {
  tagName?: string
  getAttribute?: (name: string) => string | null
  setAttribute?: (name: string, value: string) => void
  removeAttribute?: (name: string) => void
}

/**
 * A DOMPurify config plus the sentinels this module's own passes read.
 * DOMPurify hands the active config to every hook, so a policy that only one
 * profile wants (the image rules of `MARKDOWN_DOCUMENT_CONFIG`) travels with
 * that profile instead of applying to every sanitised document.
 */
export type SanitizerConfig = Config & {
  /** Regex post-strip pass in `sanitizeRichtext()`. */
  _plainText?: true
  /** Drop `<img src>` that is not absolute http(s) and stamp the rest no-referrer + lazy. */
  _externalImagesOnly?: true
  /**
   * Open only links that leave the site in a new tab. Without it every link
   * does, which suits admin surfaces and email, where following a link in
   * place would replace the admin or has no place to go.
   */
  _newTabForExternalLinksOnly?: true
  /**
   * Keep each attribute in `SCOPED_ATTRIBUTE_RULES` only on the elements it
   * belongs to, and only with a value it may take.
   */
  _scopedAttributes?: true
  /** Keep `data:` images, which cannot run script. */
  _allowDataImages?: true
}

export type DOMPurifyRuntime = {
  sanitize?: (value: string, config?: Config) => unknown
  addHook?: (
    hookName: 'afterSanitizeAttributes',
    callback: (node: DOMPurifyHookNode, hookEvent: null, config: SanitizerConfig) => void,
  ) => void
}

type DOMPurifyFactory = DOMPurifyRuntime & ((window: Window) => DOMPurifyRuntime)

const importedDOMPurify = DOMPurify as unknown as DOMPurifyFactory
let activeDOMPurify: DOMPurifyRuntime | null = null
const hookedPurifiers = new WeakSet<object>()

/**
 * Attributes of published content that mean something on a few elements only,
 * each with those elements and, where the value is a closed set, the values it
 * may take. `align` is what the markdown renderer writes for a GFM column
 * alignment (`| :---: |`); `colspan`, `rowspan` and `scope` only come from a
 * table written as raw HTML. `width` and `height` size an image; a browser
 * also honours them on tables, cells and rules, where they would let one
 * attribute stretch the page.
 */
const SCOPED_ATTRIBUTE_RULES: Record<string, { elements: readonly string[]; value?: RegExp }> = {
  align: { elements: ['TH', 'TD'], value: /^(?:left|center|right)$/ },
  colspan: { elements: ['TH', 'TD'], value: /^[1-9]\d{0,2}$/ },
  rowspan: { elements: ['TH', 'TD'], value: /^[1-9]\d{0,2}$/ },
  scope: { elements: ['TH'], value: /^(?:row|col|rowgroup|colgroup)$/ },
  width: { elements: ['IMG'] },
  height: { elements: ['IMG'] },
}

/**
 * Attribute post-pass, installed once per purifier: every link opens in a new
 * tab with `noopener`, or, for profiles that opt in
 * (`_newTabForExternalLinksOnly`), only the links that leave the site, while
 * a `target` the markup set itself is kept. Images (only in profiles that allow `<img>`) accept
 * http(s) or same-origin relative paths; profiles that opt in
 * (`_externalImagesOnly`) keep only absolute http(s) images, stamped
 * no-referrer + lazy. DOMPurify admits
 * `data:` on <img> regardless of `ALLOWED_URI_REGEXP`, so the image rule
 * cannot be expressed in the config alone. Nor can an attribute that belongs
 * to some elements only: DOMPurify's attribute allowlist is not per element,
 * so profiles that opt in (`_scopedAttributes`) have the attributes in
 * `SCOPED_ATTRIBUTE_RULES` removed here from every other element, and from an
 * element that gives one a value outside its set.
 */
function installAttributeHook(purifier: DOMPurifyRuntime): DOMPurifyRuntime {
  if (!hookedPurifiers.has(purifier) && typeof purifier.addHook === 'function') {
    purifier.addHook('afterSanitizeAttributes', (node, _hookEvent, config) => {
      if (config._scopedAttributes) {
        for (const [name, rule] of Object.entries(SCOPED_ATTRIBUTE_RULES)) {
          const value = node.getAttribute?.(name)
          if (value === null || value === undefined) continue
          if (!rule.elements.includes(node.tagName ?? '') || (rule.value && !rule.value.test(value))) {
            node.removeAttribute?.(name)
          }
        }
      }
      if (node.tagName === 'A') {
        const everyLink = !config._newTabForExternalLinksOnly
        if (everyLink || isExternalHttpUrl(node.getAttribute?.('href') ?? '')) {
          node.setAttribute?.('target', '_blank')
        }
        // A target the markup set itself is kept. Any target can open another
        // browsing context, so each one gets the same guard.
        if (node.getAttribute?.('target')) {
          node.setAttribute?.('rel', 'noopener noreferrer')
        }
      }
      if (node.tagName === 'IFRAME') {
        // Only profiles that add the tag get here. An opaque origin: the frame
        // cannot reach the page that embeds it, whatever it loads.
        node.setAttribute?.('sandbox', 'allow-scripts')
      }
      if (node.tagName === 'IMG') {
        const src = node.getAttribute?.('src') ?? ''
        const scheme = urlScheme(src)
        // Match browser URL normalization before checking relative authority forms.
        // DOMPurify admits image data URIs even without ALLOWED_URI_REGEXP.
        const normalized = normalizeUrlForParsing(src)
        const absoluteHttp = (scheme === 'http:' || scheme === 'https:') && /^https?:\/\//i.test(normalized)
        const relative = scheme === null && !normalized.startsWith('//')
        const dataImage = config._allowDataImages === true && /^data:image\//i.test(normalized)
        if (!dataImage && (normalized.includes('\\') || !(config._externalImagesOnly ? absoluteHttp : absoluteHttp || relative))) {
          node.removeAttribute?.('src')
        }
        if (config._externalImagesOnly) {
          node.setAttribute?.('referrerpolicy', 'no-referrer')
          node.setAttribute?.('loading', 'lazy')
        }
      }
    })
    hookedPurifiers.add(purifier)
  }
  return purifier
}

export function configureRichtextSanitizer(purifier: DOMPurifyRuntime | null): void {
  activeDOMPurify = purifier ? installAttributeHook(purifier) : null
}

function getDOMPurify(): DOMPurifyRuntime | null {
  const direct = activeDOMPurify ?? importedDOMPurify
  if (typeof direct.sanitize === 'function') {
    return installAttributeHook(direct)
  }

  if (typeof window !== 'undefined' && typeof importedDOMPurify === 'function') {
    activeDOMPurify = importedDOMPurify(window)
    if (typeof activeDOMPurify.sanitize === 'function') {
      return installAttributeHook(activeDOMPurify)
    }
  }

  return null
}

/**
 * Regex HTML strip used ONLY when no DOMPurify runtime is available (one-off
 * scripts; browser + Bun server both configure DOMPurify).
 *
 * Three stages, each looped to a fixpoint with a single literal regex — the
 * exact do-while-until-stable form CodeQL recognises as a complete sanitizer
 * (js/incomplete-multi-character-sanitization). Looping matters because removing
 * one match can reveal another: split-tag obfuscation `<scr<script>ipt>` only
 * collapses after the inner match goes. Close tags use `(?:[\s/][^>]*)?` since
 * the HTML parser ends a tag at the first `>` (js/bad-tag-filter). Each pass
 * strictly shrinks the string, so every loop terminates.
 *
 * 1. drop `<script>…</script>` blocks (removes the JS source, not just the tag)
 * 2. drop `<style>…</style>` blocks (CSS can carry `@import url(javascript:…)`)
 * 3. drop every remaining tag, incl. bare/unbalanced `<script`/`<style` openers
 */
function stripHtmlFallback(value: string): string {
  let current = value
  let previous: string
  do {
    previous = current
    current = current.replace(/<script\b[^>]*>[\s\S]*?<\/script(?:[\s/][^>]*)?>/gi, '')
  } while (current !== previous)
  do {
    previous = current
    current = current.replace(/<style\b[^>]*>[\s\S]*?<\/style(?:[\s/][^>]*)?>/gi, '')
  } while (current !== previous)
  do {
    previous = current
    current = current.replace(/<[^>]*>/g, '')
  } while (current !== previous)
  return current
}

// ---------------------------------------------------------------------------
// DOMPurify configuration profiles
// ---------------------------------------------------------------------------

/**
 * Default richtext config — allows safe HTML formatting, blocks all scripts.
 * Suitable for user-authored HTML content (headings, paragraphs, lists, links).
 *
 * Deliberately image-free: admin surfaces such as the AI assistant chat
 * renderer use this default, and a live remote `<img>` there would let a
 * prompt-injected model response exfiltrate data through the image URL.
 * Published content that needs images uses `RICHTEXT_CONTENT_CONFIG`.
 */
const RICHTEXT_CONFIG: Config = {
  // Allow safe semantic/formatting tags
  ALLOWED_TAGS: [
    'p', 'br',
    'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
    'strong', 'b', 'em', 'i', 'u', 's', 'del', 'ins',
    'a', 'ul', 'ol', 'li',
    'blockquote', 'code', 'pre',
    'span', 'div',
  ],
  // Restrict attributes to safe subset; data-* is blocked by default
  ALLOWED_ATTR: ['href', 'target', 'rel', 'class', 'id'],
  // Force all links to open in a new tab with noopener
  ADD_ATTR: ['target'],
  // Never allow data: / javascript: in href
  ALLOW_DATA_ATTR: false,
  // Prevent mXSS via HTML namespace confusion
  NAMESPACE: 'http://www.w3.org/1999/xhtml',
  // Return a string, not a DOM node
  RETURN_DOM: false,
  RETURN_DOM_FRAGMENT: false,
}

/**
 * Content richtext config: the default set plus images, captions, tables and
 * dividers, for site content that is stored and published (entry bodies,
 * richtext props, binding outputs, module placeholders). The attribute hook keeps an `<img src>` only
 * when it is absolute http(s) or a same-origin relative path, so `data:`,
 * `javascript:`, protocol-relative and backslash forms lose their `src`.
 * Links follow the visitor's expectations for a site: only a link to another
 * site opens in a new tab (`_newTabForExternalLinksOnly`).
 * Tables are structure only: beyond `class`, `id` and `title`, which every
 * element of this profile may carry, the only table attributes are `align`,
 * `colspan`, `rowspan` and `scope`, which the attribute hook confines to
 * cells (`_scopedAttributes`, `SCOPED_ATTRIBUTE_RULES`). No `style`, no
 * `background`, no `bgcolor`, no `<col>`, and `width` / `height` stay on
 * images. `<video>`, `<audio>`,
 * `<source>` and `<iframe>` are deliberately absent.
 * Never use this profile for admin-only renderers of untrusted text (the AI
 * chat), where a remote image is an exfiltration channel.
 */
export const RICHTEXT_CONTENT_CONFIG: SanitizerConfig = {
  ...RICHTEXT_CONFIG,
  ALLOWED_TAGS: [
    ...(RICHTEXT_CONFIG.ALLOWED_TAGS ?? []),
    'img', 'figure', 'figcaption',
    'hr',
    'table', 'caption', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td',
  ],
  ALLOWED_ATTR: [
    ...(RICHTEXT_CONFIG.ALLOWED_ATTR ?? []),
    'src', 'alt', 'title', 'width', 'height', 'loading', 'decoding',
    'align', 'colspan', 'rowspan', 'scope',
  ],
  _newTabForExternalLinksOnly: true,
  _scopedAttributes: true,
}

/**
 * Canvas preview of a plugin module. The canvas shares the admin's origin, so
 * a script or event handler in this HTML would run with the operator's
 * session. Everything that only affects the look of the preview is kept,
 * embeds included (each in a sandboxed frame).
 */
export const PLUGIN_PREVIEW_CONFIG: SanitizerConfig = {
  ADD_TAGS: ['iframe'],
  ADD_ATTR: ['target', 'allowfullscreen', 'frameborder'],
  FORBID_ATTR: ['srcdoc'],
  // Keeps a <style> the markup starts with.
  FORCE_BODY: true,
  _newTabForExternalLinksOnly: true,
  _allowDataImages: true,
}

/**
 * Strict config — strips ALL HTML tags; returns plain text only.
 * Use for single-line fields that should never contain markup.
 * Pass this to `sanitizeRichtext()` — it applies a post-strip pass to catch
 * any tags that DOMPurify's `ALLOWED_TAGS: []` might not catch in edge cases.
 */
export const PLAIN_TEXT_CONFIG: SanitizerConfig = {
  ALLOWED_TAGS: [],
  ALLOWED_ATTR: [],
  RETURN_DOM: false,
  RETURN_DOM_FRAGMENT: false,
  _plainText: true,  // sentinel: triggers regex post-strip pass in sanitizeRichtext()
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Sanitize HTML and hand back the parsed tree instead of a string, for a
 * caller that has rules of its own to apply to elements and attributes.
 * Working on the tree the sanitizer itself parsed means there is no second
 * reading of the markup that could disagree with the first. Null when no
 * DOM-backed sanitizer is available.
 */
export function sanitizeToFragment(value: string, config: SanitizerConfig): DocumentFragment | null {
  const purifier = getDOMPurify()
  if (!purifier || typeof purifier.sanitize !== 'function') return null
  return purifier.sanitize(value, { ...config, RETURN_DOM_FRAGMENT: true }) as DocumentFragment
}

/**
 * Sanitize a richtext prop value using DOMPurify.
 *
 * Call this at EVERY write path before storing a richtext prop value in the store.
 * The value returned is safe to insert into an HTML page via the publisher pipeline.
 *
 * @param value  — raw user input (may contain malicious HTML)
 * @param config — DOMPurify config (defaults to RICHTEXT_CONFIG)
 * @returns sanitized HTML string, safe for publisher output
 */
export function sanitizeRichtext(
  value: unknown,
  config: SanitizerConfig = RICHTEXT_CONFIG,
): string {
  const str = String(value ?? '')
  if (!str.trim()) return ''

  // DOMPurify requires a live DOM-backed runtime. The browser has one
  // naturally; the Bun server installs an explicit runtime in
  // `server/richtextSanitizer.ts`. One-off scripts that do neither get the
  // conservative plain-text fallback.
  const purifier = getDOMPurify()
  if (!purifier || typeof purifier.sanitize !== 'function') {
    const stripped = stripHtmlFallback(str)
    return config._plainText ? stripped.trim() : stripped
  }

  const sanitized = String(purifier.sanitize(str, config))

  // When plain-text mode is requested, apply a post-strip pass.
  // DOMPurify's ALLOWED_TAGS:[] covers most cases but certain browsers / DOM
  // implementations may preserve some inline elements. The fixpoint stripper is
  // the guaranteed fallback (and resists split-tag obfuscation).
  if (config._plainText) {
    return stripHtmlFallback(sanitized).trim()
  }

  return sanitized
}

/**
 * Check whether a module schema prop key refers to a richtext type.
 * Canonical key-name heuristic shared across layers (persistence validation,
 * the agent executor, and template binding resolution).
 */
export function isRichtextPropKey(key: string): boolean {
  const k = key.toLowerCase()
  return k === 'richtext' || k === 'html' || k.endsWith('html') || k.endsWith('richtext')
}

// ---------------------------------------------------------------------------
// SVG sanitisation
// ---------------------------------------------------------------------------

/**
 * SVG profile — allows the SVG + SVG-filter element/attribute set, blocks all
 * HTML (so `<foreignObject>` can't smuggle markup), scripts, and event
 * handlers. Used by the `base.svg` module so imported / pasted inline SVG
 * (logos, icons) round-trips and renders, while staying XSS-safe.
 *
 * `currentColor` and presentation attributes survive, so an SVG styled by a
 * CSS class (`fill: currentColor`) keeps inheriting the page's text colour.
 */
const SVG_CONFIG: Config = {
  USE_PROFILES: { svg: true, svgFilters: true },
  // Defence in depth: no HTML embedding (`foreignObject`), no script, no nested
  // anchors, and no `<style>` — DOMPurify keeps `<style>` in the svg profile but
  // does not strip `@import url(javascript:…)` from its CSS, and untrusted SVG
  // should carry no stylesheet of its own regardless. URI-bearing attributes
  // stay under DOMPurify's scheme validation so safe same-document references
  // such as <textPath href="#ring"> still resolve their SVG geometry.
  FORBID_TAGS: ['script', 'foreignObject', 'a', 'style'],
  RETURN_DOM: false,
  RETURN_DOM_FRAGMENT: false,
}

/**
 * Sanitise an inline-SVG markup string for safe inclusion in published HTML
 * and the editor canvas. Returns `''` when no DOMPurify runtime is available
 * (one-off scripts) — the browser and the Bun publish server both configure
 * one, so production paths always sanitise rather than drop.
 *
 * Call at every write path that stores an SVG prop (editor onChange, importer)
 * AND at the publisher boundary (`escapeProps`), per the "never trust the UI"
 * rule that governs richtext.
 */
export function sanitizeSvg(value: unknown): string {
  const str = String(value ?? '')
  if (!str.trim()) return ''

  const purifier = getDOMPurify()
  if (!purifier || typeof purifier.sanitize !== 'function') {
    // No runtime: refuse to emit unsanitised markup. Stripping tags would
    // empty the SVG anyway, so return nothing.
    return ''
  }

  return String(purifier.sanitize(str, SVG_CONFIG))
}

/**
 * Markdown-document config — the richtext set plus the elements GFM READMEs
 * rely on: images (badges, logos), tables, rules, collapsible `<details>`.
 * Used by the Dependencies panel to render package READMEs the publisher's
 * markdown renderer produced. No form controls (a README must not put a live
 * password or file input inside the admin), no `data:` or relative URLs, and
 * every image is stamped `referrerpolicy="no-referrer"` by the attribute
 * hook (`_externalImagesOnly`) so a README badge never learns which CMS
 * origin viewed it.
 *
 * `ALLOWED_URI_REGEXP` is matched against every attribute value that is not
 * URI-safe, so the non-URI attributes this profile adds (`width="120"`,
 * `align="center"`) must be declared URI-safe or DOMPurify drops them.
 */
export const MARKDOWN_DOCUMENT_CONFIG: SanitizerConfig = {
  ...RICHTEXT_CONFIG,
  ALLOWED_TAGS: [
    ...(RICHTEXT_CONFIG.ALLOWED_TAGS ?? []),
    'hr', 'sup', 'sub', 'kbd',
    'img',
    'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td',
    'details', 'summary',
  ],
  // `id` and `class` are deliberately dropped from the richtext set: a README
  // is third-party markup rendered inside the admin, and an attacker-chosen
  // `id` collides with the app's own elements (`#tooltip-root` would capture
  // every tooltip portal). README anchors only need `href="#…"`, which works
  // without ids on the target.
  ALLOWED_ATTR: [
    ...(RICHTEXT_CONFIG.ALLOWED_ATTR ?? []).filter((attr) => attr !== 'id' && attr !== 'class'),
    'src', 'alt', 'title', 'width', 'height', 'align', 'loading', 'referrerpolicy', 'open',
  ],
  ADD_URI_SAFE_ATTR: ['width', 'height', 'align', 'loading', 'referrerpolicy', 'open'],
  ALLOWED_URI_REGEXP: /^(?:https?:\/\/|#)/i,
  _externalImagesOnly: true,
}
