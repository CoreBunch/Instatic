import { htmlAttributesAttr } from '@core/publisher'

/**
 * Add the accessible label and the authored HTML attributes to the opening
 * `<svg>` tag of already-sanitised markup.
 *
 * The publisher's `render()` and the canvas `SvgEditor` both build the root
 * from this one string, so the browser's HTML parser settles them the same
 * way: SVG attribute-name case adjustment (`viewbox` becomes `viewBox`) and
 * first-wins resolution of duplicates. The label goes first, then the
 * authored attributes, then the markup's own root attributes.
 *
 * `escapedLabel` must already be HTML-escaped. The publisher's `escapeProps`
 * escapes `title` before `render()`; the editor escapes it itself.
 */
export function withSvgRootAttributes(
  markup: string,
  escapedLabel: string,
  htmlAttributes: unknown,
): string {
  const label = escapedLabel.trim()
  const labelAttrs = label ? ` role="img" aria-label="${label}"` : ''
  const rootAttrs = `${labelAttrs}${htmlAttributesAttr(htmlAttributes)}`
  if (!rootAttrs) return markup
  return markup.replace(/^(\s*<svg\b)/i, `$1${rootAttrs}`)
}
