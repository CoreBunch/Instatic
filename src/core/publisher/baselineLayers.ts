/**
 * Publisher — cascade layers for the CMS's own baseline CSS.
 *
 * Why this exists
 * ───────────────
 * Unlayered CSS beats every cascade layer, whatever the specificity or source
 * order. A stylesheet that keeps all its rules in layers (every Tailwind v4
 * build: `@layer theme, base, components, utilities`) therefore lost to an
 * unlayered reset and unlayered framework tokens: the imported sheet shipped
 * intact and did nothing, and the page showed the CMS defaults instead.
 *
 * What is layered
 * ───────────────
 * Only what the site owner never chose:
 *
 *   instatic-reset      the publisher reset
 *   instatic-framework  `@font-face` rules and framework `:root` tokens
 *
 * The order statement comes first on the page, so both layers sit below any
 * layer a stylesheet declares later, and below all unlayered CSS.
 *
 * What stays unlayered
 * ────────────────────
 * Everything someone put on the page on purpose: framework utility classes
 * (applied to a node by hand), module CSS (a module placed on the page needs
 * its own structural rules to hold against an imported `img { height: auto }`),
 * and the class registry. These keep beating layered imported CSS, and tie
 * with unlayered imported CSS on specificity and source order as before.
 *
 * The canvas and every publish path build their CSS from these helpers, so
 * the preview and the published page cannot disagree about precedence.
 */

import { PUBLISHER_RESET_CSS } from './reset'

const RESET_LAYER = 'instatic-reset'
const FRAMEWORK_LAYER = 'instatic-framework'

/**
 * The reset as every page ships it: the layer order statement, then the reset
 * inside its layer. Must be the first CSS on the page.
 */
export const PUBLISHER_LAYERED_RESET_CSS =
  `@layer ${RESET_LAYER}, ${FRAMEWORK_LAYER};\n@layer ${RESET_LAYER} {\n${PUBLISHER_RESET_CSS}\n}`

/**
 * Put framework fonts and tokens in the framework layer. Empty input stays
 * empty, so a site without a framework still skips the `framework.css` link.
 */
export function inFrameworkLayer(css: string): string {
  return css ? `@layer ${FRAMEWORK_LAYER} {\n${css}\n}` : ''
}
