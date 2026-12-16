/**
 * Dynamic prop binding — resolves runtime values from the publisher's
 * entry stack into a node's static props at render time.
 *
 * The stack semantics are the heart of how templates compose with loops:
 *  - The publisher seeds the stack with the page's primary entry when
 *    rendering a single-entry content template.
 *  - The `base.loop` renderer renders each iteration against a fresh child
 *    `RenderConfig` whose `entryStack` is an immutable snapshot
 *    (`[...baseStack, item]`) — there is no in-place push/pop on a shared
 *    array, so a nested loop or VC ref in the body sees a stable per-iteration
 *    stack.
 *  - `dynamicBindings.source: 'currentEntry'` always reads the stack top,
 *    i.e. "the closest enclosing entity". Inside a loop nested in a
 *    template, that's the loop iteration; outside the loop it's still
 *    the template entry.
 *  - `dynamicBindings.source: 'parentEntry'` reads one frame below the
 *    top — useful inside a loop nested in a template, where you want to
 *    refer to the outer template entry from inside an iteration.
 *
 * Field lookup is generic: each `LoopItem` carries a `fields` map, and
 * the resolver simply reads `fields[binding.field]`. Format coercions
 * (e.g. markdown → HTML for body bindings with `format: 'html'`) happen
 * here as a thin shim so already-persisted bindings keep working without
 * the source needing to pre-render every variant.
 */

import type { DynamicPropBinding } from '@core/page-tree'
import { renderMarkdownToHtml } from '@core/markdown/renderMarkdown'
import { isRichtextPropKey, RICHTEXT_CONTENT_CONFIG, sanitizeRichtext } from '@core/sanitize'
import type { TemplateRenderDataContext } from './renderDataContext'

export type { TemplateMediaAsset, TemplateRenderDataContext } from './renderDataContext'
import {
  containsTokens,
  interpolateTokens,
  readFrame,
  walkFieldPath,
} from './tokenInterpolation'

/**
 * Resolve a single binding to its runtime value.
 *
 * Dispatch by source:
 *   - `currentEntry` / `parentEntry` — read from the entry stack
 *     (top / second-from-top).
 *   - `page` / `site` / `route` — read from the corresponding
 *     named frame on the context.
 *
 * Returns `undefined` for fields that don't exist on the resolved frame
 * (or when the requested frame doesn't exist) — the caller decides
 * whether to fall back to the static prop or substitute an empty value.
 *
 * Field paths are dotted (`author.name`, `parent.slug`). The first
 * segment opens against the frame; subsequent segments walk plain
 * objects via `walkFieldPath`. Relation traversal is represented as ordinary
 * multi-segment paths against `currentEntry`.
 *
 * `readFrame` / `walkFieldPath` are shared with the token interpolator
 * — both live in `./tokenInterpolation.ts` to avoid duplication.
 */
function resolveBindingValue(
  propKey: string,
  binding: DynamicPropBinding,
  context: TemplateRenderDataContext,
): unknown {
  const frame = readFrame(binding.source, context)
  if (!frame) return undefined

  const value = walkFieldPath(frame, binding.field)

  // Media shim: a `format: 'media'` binding promises the destination prop a
  // served URL. Items built from `data_rows` already carry one (their media
  // cells are projected to public paths when the item is built), and so do
  // external URLs: a value with a path or scheme passes through untouched.
  // An item whose source hands the stored ASSET ID through unchanged (a
  // plugin loop source) is translated through the context's media lookup. A miss
  // (deleted asset, or a surface without a lookup) resolves as "missing" so
  // the caller's fallback strategy applies instead of the raw id leaking
  // into `src` attributes.
  if (binding.format === 'media' && typeof value === 'string' && value !== '') {
    if (value.includes('/') || value.includes(':')) return value
    return context.media?.get(value)?.publicPath
  }

  // Markdown shim: when a `format: 'html'` binding targets the `body` cell
  // (post-type rows) or lands in a richtext-typed prop (`html`, `*richtext`,
  // …) — the outlet bound to any custom rich field — render the value
  // through the markdown pipeline so the module receives ready-to-embed
  // HTML. richText cells stored as HTML survive unchanged (block HTML passes
  // through the GFM renderer verbatim), so one code path serves both storage
  // formats. Tokens embedded inside the value are interpolated FIRST so
  // authors can write `Hello {currentEntry.title|untitled}` directly in a
  // blog post body and have it resolve against the same render context as
  // page props.
  if (
    binding.format === 'html' &&
    typeof value === 'string' &&
    (binding.field === 'body' || binding.field === 'bodyMarkdown' || isRichtextPropKey(propKey))
  ) {
    const interpolated = containsTokens(value) ? interpolateTokens(value, context) : value
    return renderMarkdownToHtml(interpolated)
  }

  return value
}

/**
 * The DEFAULT binding every `base.outlet` carries: its `html` prop is filled
 * with the current entry's markdown body, rendered to HTML. An outlet is, by
 * definition, the hole the current entry's content flows into — there is no UI
 * to set this default and it is never persisted on the node. Resolving it here
 * means ANY outlet renders the body, including one a user drags onto a custom
 * template by hand (which carries no `dynamicBindings` overlay). Outside an
 * entry route the entry stack is empty, so `currentEntry.body` resolves to
 * nothing and the outlet stays empty — an `everywhere` layout's outlet then
 * hosts a whole page instead.
 */
const OUTLET_BODY_BINDING: DynamicPropBinding = {
  source: 'currentEntry',
  field: 'body',
  format: 'html',
}

/**
 * The bindings that actually apply to a node at render time: the implicit
 * outlet body binding for `base.outlet` overlaid with the node's persisted
 * `dynamicBindings`. Persisted bindings win — an author or plugin can point
 * an outlet's `html` at ANY rich field (a custom table's richText cell, not
 * just `body`); the implicit binding is only the default for outlets that
 * carry no overlay of their own. Both the publisher (`renderNode`) and the
 * editor canvas (`NodeRenderer`) resolve through this so the two surfaces
 * render identically.
 */
export function effectiveNodeBindings(node: {
  moduleId: string
  dynamicBindings?: Record<string, DynamicPropBinding>
}): Record<string, DynamicPropBinding> | undefined {
  if (node.moduleId === 'base.outlet') {
    return { html: OUTLET_BODY_BINDING, ...node.dynamicBindings }
  }
  return node.dynamicBindings
}

export function resolveDynamicProps(
  staticProps: Record<string, unknown>,
  bindings: Record<string, DynamicPropBinding> | undefined,
  context: TemplateRenderDataContext | undefined,
): Record<string, unknown> {
  if (!context) {
    // No render context — still pass through static props. Tokens inside
    // strings need a context to resolve, so they're left untouched.
    return staticProps
  }

  // Step 1: structured whole-prop binding overrides (for non-string props, this
  // is the only way a prop gets a dynamic value).
  let resolved: Record<string, unknown> | null = null
  if (bindings) {
    resolved = { ...staticProps }
    for (const [propKey, binding] of Object.entries(bindings)) {
      const value = resolveBindingValue(propKey, binding, context)
      if (value === undefined || value === null) {
        if (binding.fallback === 'empty') resolved[propKey] = ''
        continue
      }
      resolved[propKey] = value
    }
  }

  // Step 2: token interpolation for every string-typed prop value. Both
  // the original static props and any string overwritten by step 1 are
  // re-examined — a binding result might itself contain tokens
  // (uncommon but well-defined). The fast path inside
  // `interpolateTokens` skips work for strings with no token markers.
  //
  // Richtext shim: when the destination prop is a richtext/HTML key
  // (`html`, `richtext`, `*html`, `*richtext`), the interpolated value is
  // assumed to be markdown source — typically `{currentEntry.body}` for
  // post-type templates — and is rendered to HTML here. Plain richtext
  // values typed by the page author flow through untouched (token-free
  // values short-circuit before this code). This keeps token interpolation
  // working *and* keeps explicit
  // `dynamicBindings` with `format: 'html'` working (the binding resolver
  // already runs `renderMarkdownToHtml`; the resulting value contains no
  // tokens so the loop below does nothing).
  const target = resolved ?? staticProps
  let mutated = resolved !== null
  const ensureCopy = () => {
    if (!mutated) {
      resolved = { ...staticProps }
      mutated = true
    }
  }

  for (const key of Object.keys(target)) {
    const v = target[key]

    // `htmlAttributes` is the one prop that holds strings a level down, and
    // its values are authored the same way every other string prop is — an
    // `href` written on a link interpolates, so a `src` written on a custom
    // tag has to as well. Without this the token ships to the browser as
    // literal text and the attribute silently points nowhere.
    if (key === HTML_ATTRIBUTES_PROP_KEY) {
      if (!isStringRecord(v)) continue
      const withTokens = Object.entries(v).filter(([, av]) => containsTokens(av))
      if (withTokens.length === 0) continue
      ensureCopy()
      const attrs = { ...v }
      for (const [attrName, attrValue] of withTokens) {
        // Never markdown-rendered: an attribute value is a value, not a body.
        attrs[attrName] = interpolateTokens(attrValue, context)
      }
      resolved![key] = attrs
      continue
    }

    if (typeof v !== 'string') continue
    if (!containsTokens(v)) continue
    ensureCopy()
    const interpolated = interpolateTokens(v, context)
    resolved![key] = isRichtextPropKey(key)
      ? renderMarkdownToHtml(interpolated)
      : interpolated
  }

  // Richtext binding outputs render through `dangerouslySetInnerHTML` on the
  // editor canvas (base.outlet's `html`) with no other guard, so sanitise every
  // resolved richtext-keyed value the way the publisher's `escapeProps` does.
  // The publisher sanitises these again in escapeProps, so this is idempotent
  // on the publish path; the canvas has no escapeProps, so this is its only
  // sanitiser (GHSA-7vxr-r5h2-rh76).
  if (resolved) {
    for (const key of Object.keys(resolved)) {
      const value = resolved[key]
      if (typeof value === 'string' && isRichtextPropKey(key)) {
        resolved[key] = sanitizeRichtext(value, RICHTEXT_CONTENT_CONFIG)
      }
    }
  }

  return resolved ?? staticProps
}

/** Prop holding author-set HTML attributes — see the loop in `resolveDynamicProps`. */
const HTML_ATTRIBUTES_PROP_KEY = 'htmlAttributes'

function isStringRecord(value: unknown): value is Record<string, string> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  return Object.values(value).every((entry) => typeof entry === 'string')
}
