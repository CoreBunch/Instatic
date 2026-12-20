/**
 * Token-level expansion of editor-modeled CSS shorthands whose values contain
 * substitution or math functions (`var()`, `env()`, `clamp()`, `min()`, `max()`).
 *
 * Plain shorthands without those functions are expanded by the browser / CSSOM
 * engine during parsing. Substitution declarations bypass the engine via
 * `--instatic-sub-*` custom properties so engines cannot mangle or drop them,
 * which previously left shorthands (`border`, `border-top`, `padding`, `margin`,
 * …) stored verbatim under the shorthand key instead of the per-side longhands
 * the editor controls (`BorderControl`, `SpacingBoxControl`) read and write.
 *
 * Expanding them here on decode keeps storage canonical (one shape regardless
 * of whether a value uses `var()` or a literal) while preserving any genuinely
 * ambiguous shorthand (such as `border: var(--card-border)`) verbatim.
 */

const SIDES = ['Top', 'Right', 'Bottom', 'Left'] as const
type Side = (typeof SIDES)[number]

const CSS_WIDE_KEYWORDS = new Set(['inherit', 'initial', 'unset', 'revert', 'revert-layer'])

const BORDER_STYLE_KEYWORDS = new Set([
  'none', 'hidden', 'dotted', 'dashed', 'solid',
  'double', 'groove', 'ridge', 'inset', 'outset',
])

const BORDER_WIDTH_KEYWORDS = new Set(['thin', 'medium', 'thick'])

const BORDER_LENGTH_RE =
  /^(?:0|[+-]?(?:\d+\.?\d*|\.\d+)(?:px|em|rem|ex|ch|lh|rlh|vw|vh|vmin|vmax|vi|vb|svw|svh|lvw|lvh|dvw|dvh|cm|mm|q|in|pc|pt|cqw|cqh|cqi|cqb|cqmin|cqmax))$/i

const MATH_FN_RE = /^(?:calc|min|max|clamp)\(/i

const HEX_COLOR_RE = /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i

const COLOR_FN_RE =
  /^(?:rgb|rgba|hsl|hsla|hwb|lab|lch|oklab|oklch|color|color-mix|light-dark|device-cmyk)\(/i

const VAR_OR_ENV_RE = /^(?:var|env)\(/i

const BARE_IDENT_RE = /^[a-z]+$/i

const BORDER_SIDE_MAP: Record<string, Side> = {
  'border-top': 'Top',
  'border-right': 'Right',
  'border-bottom': 'Bottom',
  'border-left': 'Left',
}

type BorderRole = 'width' | 'style' | 'color'

/**
 * Split a CSS value into top-level whitespace-separated tokens, respecting
 * nested parentheses, brackets, quoted strings, and CSS comments.
 * Returns `null` if delimiters or strings are unbalanced.
 */
function splitCssValueTokens(value: string): string[] | null {
  const tokens: string[] = []
  let current = ''
  let depth = 0
  let quote: '"' | "'" | null = null
  let i = 0

  while (i < value.length) {
    const ch = value[i]

    if (quote) {
      current += ch
      if (ch === '\\' && i + 1 < value.length) {
        current += value[i + 1]
        i += 2
        continue
      }
      if (ch === quote) quote = null
      i += 1
      continue
    }

    if (ch === '/' && value[i + 1] === '*') {
      const end = value.indexOf('*/', i + 2)
      if (end === -1) return null
      if (depth === 0 && current) {
        tokens.push(current)
        current = ''
      }
      i = end + 2
      continue
    }

    if (ch === '"' || ch === "'") {
      quote = ch
      current += ch
      i += 1
      continue
    }

    if (ch === '(' || ch === '[') {
      depth += 1
      current += ch
      i += 1
      continue
    }

    if (ch === ')' || ch === ']') {
      if (depth === 0) return null
      depth -= 1
      current += ch
      i += 1
      continue
    }

    if (depth === 0 && /\s/.test(ch)) {
      if (current) {
        tokens.push(current)
        current = ''
      }
      i += 1
      continue
    }

    current += ch
    i += 1
  }

  if (depth !== 0 || quote !== null) return null
  if (current) tokens.push(current)
  return tokens
}

/** Map 1–4 box-shorthand tokens to `[top, right, bottom, left]`. */
function expandBoxSides(tokens: string[]): [string, string, string, string] | null {
  if (tokens.length === 1) return [tokens[0], tokens[0], tokens[0], tokens[0]]
  if (tokens.length === 2) return [tokens[0], tokens[1], tokens[0], tokens[1]]
  if (tokens.length === 3) return [tokens[0], tokens[1], tokens[2], tokens[1]]
  if (tokens.length === 4) return [tokens[0], tokens[1], tokens[2], tokens[3]]
  return null
}

/**
 * Extract the fallback expression of a `var(--name, <fallback>)` token at top
 * level inside its outer parentheses, or `null` when none is present.
 */
function extractVarFallback(token: string): string | null {
  if (!/^var\(/i.test(token) || !token.endsWith(')')) return null
  const inner = token.slice(4, -1)
  let depth = 0
  let quote: '"' | "'" | null = null
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i]
    if (quote) {
      if (ch === '\\') i += 1
      else if (ch === quote) quote = null
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
    } else if (ch === '(' || ch === '[') {
      depth += 1
    } else if (ch === ')' || ch === ']') {
      depth -= 1
    } else if (ch === ',' && depth === 0) {
      const fallback = inner.slice(i + 1).trim()
      return fallback || null
    }
  }
  return null
}

function classifyBorderToken(token: string, allowVarFallback: boolean): BorderRole | null {
  const lower = token.toLowerCase()
  if (CSS_WIDE_KEYWORDS.has(lower)) return null
  if (BORDER_STYLE_KEYWORDS.has(lower)) return 'style'
  if (BORDER_WIDTH_KEYWORDS.has(lower) || BORDER_LENGTH_RE.test(token) || MATH_FN_RE.test(token)) {
    return 'width'
  }
  if (
    HEX_COLOR_RE.test(token) ||
    COLOR_FN_RE.test(token) ||
    lower === 'transparent' ||
    lower === 'currentcolor'
  ) {
    return 'color'
  }
  if (VAR_OR_ENV_RE.test(token)) {
    if (!allowVarFallback) return null
    const fallback = extractVarFallback(token)
    if (!fallback) return null
    const fbTokens = splitCssValueTokens(fallback)
    if (!fbTokens || fbTokens.length !== 1) return null
    return classifyBorderToken(fbTokens[0], true)
  }
  // Any remaining bare alphabetic keyword in a `<border>` shorthand (e.g.
  // `red`, `rebeccapurple`, `CanvasText`) is a named CSS color.
  if (BARE_IDENT_RE.test(token)) return 'color'
  return null
}

function parseBorderComponents(
  tokens: string[],
): { width: string; style: string; color: string } | null {
  if (tokens.length < 1 || tokens.length > 3) return null
  if (tokens.length === 1 && CSS_WIDE_KEYWORDS.has(tokens[0].toLowerCase())) return null

  const assigned: Partial<Record<BorderRole, string>> = {}
  const unknown: string[] = []

  // Pass 1: classify concrete tokens (without peeking into var() fallbacks yet).
  for (const token of tokens) {
    const role = classifyBorderToken(token, false)
    if (role) {
      if (assigned[role] !== undefined) return null
      assigned[role] = token
    } else {
      unknown.push(token)
    }
  }

  // Pass 2: if a single unknown token remains and two slots are already filled,
  // it must occupy the one remaining slot (e.g. `1px solid var(--border)`).
  if (unknown.length === 1) {
    const openRoles = (['width', 'style', 'color'] as const).filter((r) => assigned[r] === undefined)
    if (openRoles.length === 1) {
      assigned[openRoles[0]] = unknown[0]
      unknown.length = 0
    }
  }

  // Pass 3: classify remaining `var(--x, <fallback>)` tokens via their fallback,
  // then re-check if a single open slot remains.
  if (unknown.length > 0) {
    const stillUnknown: string[] = []
    for (const token of unknown) {
      const role = classifyBorderToken(token, true)
      if (role && assigned[role] === undefined) {
        assigned[role] = token
      } else {
        stillUnknown.push(token)
      }
    }
    if (stillUnknown.length === 1) {
      const openRoles = (['width', 'style', 'color'] as const).filter((r) => assigned[r] === undefined)
      if (openRoles.length === 1) {
        assigned[openRoles[0]] = stillUnknown[0]
        stillUnknown.length = 0
      }
    }
    if (stillUnknown.length > 0) return null
  }

  return {
    width: assigned.width ?? 'medium',
    style: assigned.style ?? 'none',
    color: assigned.color ?? 'initial',
  }
}

/**
 * Expand an editor-modeled CSS shorthand (`border`, `border-top/right/bottom/left`,
 * `border-width/style/color`, `padding`, `margin`) into its canonical camelCase
 * per-side longhands.
 *
 * Returns `null` when `kebab` is not an expanded shorthand or when `value`
 * cannot be unambiguously split (e.g. `border: var(--card-border)`), in which
 * case the caller stores the declaration verbatim under its authored key.
 */
export function expandShorthandDeclaration(
  kebab: string,
  value: string,
): Array<[string, string]> | null {
  const lower = kebab.toLowerCase()
  const tokens = splitCssValueTokens(value)
  if (!tokens || tokens.length === 0) return null

  if (tokens.length === 1 && CSS_WIDE_KEYWORDS.has(tokens[0].toLowerCase())) {
    return null
  }

  if (lower === 'padding' || lower === 'margin') {
    const sides = expandBoxSides(tokens)
    if (!sides) return null
    return SIDES.map((side, i) => [`${lower}${side}`, sides[i]])
  }

  if (lower === 'border-width' || lower === 'border-style' || lower === 'border-color') {
    const sides = expandBoxSides(tokens)
    if (!sides) return null
    const suffix = lower === 'border-width' ? 'Width' : lower === 'border-style' ? 'Style' : 'Color'
    return SIDES.map((side, i) => [`border${side}${suffix}`, sides[i]])
  }

  if (lower === 'border') {
    const parts = parseBorderComponents(tokens)
    if (!parts) return null
    return SIDES.flatMap((side): Array<[string, string]> => [
      [`border${side}Width`, parts.width],
      [`border${side}Style`, parts.style],
      [`border${side}Color`, parts.color],
    ])
  }

  const singleSide = BORDER_SIDE_MAP[lower]
  if (singleSide) {
    const parts = parseBorderComponents(tokens)
    if (!parts) return null
    return [
      [`border${singleSide}Width`, parts.width],
      [`border${singleSide}Style`, parts.style],
      [`border${singleSide}Color`, parts.color],
    ]
  }

  return null
}
