/**
 * The styles of an email drawn in the canvas builder.
 *
 * The canvas shows an email with the browser's own cascade, over the same
 * reset a page has. An email carries its styles inline, so
 * `computeMailStyles` does by hand what that cascade does: what each element
 * starts from, its classes in order, its inline styles, and the text
 * properties it inherits.
 */
import type { PageNode, StyleRule } from '@core/page-tree'
import { resolveHtmlTag } from '@core/htmlAttributes'
import type { MailDesign } from './schema'

/** The context id of the mobile frame on the email canvas. */
export const MAIL_MOBILE_CONTEXT = 'mobile'
export const MAIL_MOBILE_QUERY = '(max-width: 600px)'
/** The widths of the two frames of the email canvas. */
export const MAIL_DESKTOP_WIDTH = 680
export const MAIL_PHONE_WIDTH = 375

const MAIL_FONT_STACK = 'Helvetica, Arial, sans-serif'

export type MailStyles = Record<string, string>

const SIDES = ['Top', 'Right', 'Bottom', 'Left'] as const
const PADDING = SIDES.map((side) => `padding${side}`)
const MARGIN = SIDES.map((side) => `margin${side}`)
const CORNERS = ['borderTopLeftRadius', 'borderTopRightRadius', 'borderBottomRightRadius', 'borderBottomLeftRadius']

/**
 * The CSS an email may use. Flex and grid are written as tables. Position,
 * shadows, filters and pictures behind text have no form that Outlook on
 * Windows shows, so the builder does not offer them.
 */
export const MAIL_STYLE_PROPERTIES: ReadonlySet<string> = new Set([
  'backgroundColor', ...PADDING, ...MARGIN, ...CORNERS,
  'width', 'maxWidth', 'height', 'minHeight',
  ...SIDES.flatMap((side) => [`border${side}Width`, `border${side}Style`, `border${side}Color`]),
  'fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'lineHeight', 'letterSpacing',
  'textAlign', 'textDecoration', 'textTransform', 'color', 'listStyleType',
  'display', 'flexDirection', 'flexWrap', 'justifyContent', 'alignItems', 'alignSelf', 'justifyItems', 'justifySelf',
  'flexGrow', 'flexShrink', 'flexBasis', 'rowGap', 'columnGap', 'gridTemplateColumns', 'gridColumnStart', 'gridColumnEnd',
])

/** Split on spaces outside brackets. */
export const cssWords = (value: string): string[] => value.match(/(?:[^\s()]+(?:\([^()]*(?:\([^()]*\)[^()]*)*\))?|\([^()]*\))+/g) ?? []

const perSide = (names: readonly string[]) => (value: string): MailStyles => {
  const [top, right = top, bottom = top, left = right] = cssWords(value)
  return Object.fromEntries([top, right, bottom, left].map((part, at) => [names[at], part]))
}
const line = (sides: readonly string[]) => (value: string): MailStyles => {
  const styles: MailStyles = {}
  for (const word of cssWords(value)) {
    const part = /^(none|hidden|solid|dashed|dotted|double|groove|ridge|inset|outset)$/.test(word) ? 'Style' : /^[\d.]/.test(word) ? 'Width' : 'Color'
    for (const side of sides) styles[`border${side}${part}`] = word
  }
  return styles
}
const both = (first: string, second: string, split: RegExp) => (value: string): MailStyles => {
  const [one, two] = value.split(split)
  return { [first]: one, [second]: two ?? one }
}

/** Styles that stand for several, as the ones they stand for. */
const SHORTHANDS: Readonly<Record<string, (value: string) => MailStyles>> = {
  padding: perSide(PADDING),
  margin: perSide(MARGIN),
  borderWidth: perSide(SIDES.map((side) => `border${side}Width`)),
  borderStyle: perSide(SIDES.map((side) => `border${side}Style`)),
  borderColor: perSide(SIDES.map((side) => `border${side}Color`)),
  borderRadius: perSide(CORNERS),
  border: line(SIDES),
  ...Object.fromEntries(SIDES.map((side) => [`border${side}`, line([side])])),
  gap: both('rowGap', 'columnGap', /\s+/),
  gridColumn: (value) => {
    const [start, end = 'auto'] = value.split('/').map((part) => part.trim())
    return { gridColumnStart: start, gridColumnEnd: end }
  },
  flex: (value) => {
    if (value === 'none') return { flexGrow: '0', flexShrink: '0', flexBasis: 'auto' }
    if (value === 'auto') return { flexGrow: '1', flexShrink: '1', flexBasis: 'auto' }
    const words = cssWords(value)
    const numbers = words.filter((word) => /^[\d.]+$/.test(word))
    const [grow = '1', shrink = '1'] = numbers
    return { flexGrow: grow, flexShrink: shrink, flexBasis: words.find((word) => !numbers.includes(word)) ?? '0%' }
  },
  listStyle: (value) => ({ listStyleType: value }),
}

/** Whether an email can carry this style, so that the builder offers it. */
export function mailTakesStyle(property: string): boolean {
  return MAIL_STYLE_PROPERTIES.has(property) || Object.hasOwn(SHORTHANDS, property)
}

const INHERITED = [
  'fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'lineHeight', 'letterSpacing', 'textAlign', 'textDecoration', 'textTransform', 'color', 'listStyleType',
] as const

/** What the page of an email starts from: the reset every page of a site has. */
const ROOT_STYLES: MailStyles = {
  fontFamily: "-apple-system, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif",
  fontSize: '16px', fontWeight: 'normal', fontStyle: 'normal', lineHeight: '1.5', letterSpacing: '0',
  textAlign: 'left', textTransform: 'none', color: '#000000', listStyleType: 'none', textDecoration: 'none', backgroundColor: 'transparent',
}

/** What a browser gives a tag by itself, as far as the reset leaves it. */
const TAG_STYLES: Readonly<Record<string, MailStyles>> = {
  h1: { fontSize: '2em', fontWeight: 'bold' }, h2: { fontSize: '1.5em', fontWeight: 'bold' }, h3: { fontSize: '1.17em', fontWeight: 'bold' },
  h4: { fontWeight: 'bold' }, h5: { fontSize: '0.83em', fontWeight: 'bold' }, h6: { fontSize: '0.67em', fontWeight: 'bold' },
  small: { fontSize: '0.8333em' }, strong: { fontWeight: 'bold' }, b: { fontWeight: 'bold' }, em: { fontStyle: 'italic' }, i: { fontStyle: 'italic' },
  u: { textDecoration: 'underline' }, s: { textDecoration: 'line-through' }, del: { textDecoration: 'line-through' },
  code: { fontFamily: 'Menlo, Consolas, monospace', fontSize: '0.8125em' },
  hr: { borderTopWidth: '1px', borderTopStyle: 'solid', borderTopColor: '#808080' },
}
const INLINE_TAGS: ReadonlySet<string> = new Set([
  'span', 'small', 'strong', 'em', 'a', 'b', 'i', 'u', 's', 'del', 'code', 'mark', 'sub', 'sup', 'br', 'label', 'time', 'abbr', 'cite', 'q', 'none',
])

/** The tag an element is on the canvas. `none` is a text without one. */
export function mailTag(node: PageNode): string {
  switch (node.moduleId) {
    case 'base.container': return resolveHtmlTag(node.props.tag, node.props.customTag).toLowerCase()
    case 'base.text': return String(node.props.tag || 'p')
    case 'base.list': return node.props.listType === 'ordered' ? 'ol' : 'ul'
    case 'base.link': return 'a'
    case 'base.button': return 'button'
    case 'base.image': return 'img'
    default: return 'body'
  }
}

function startingStyles(node: PageNode): MailStyles {
  const tag = mailTag(node)
  const styles: MailStyles = { ...TAG_STYLES[tag] }
  if (tag === 'button') styles.display = 'inline-block'
  else styles.display = INLINE_TAGS.has(tag) ? 'inline' : 'block'
  return styles
}

/**
 * The stylesheet of the email canvas, on top of a page's reset: the few
 * things browsers do not agree on, pinned to what the email will have.
 */
export function mailCanvasCss(): string {
  const rules = Object.entries(TAG_STYLES).map(([tag, styles]) => `:where(${tag}){${tag === 'hr' ? 'border:0;' : ''}${mailCss(styles, Object.keys(styles))}}`)
  return [`:where(body){${mailCss(ROOT_STYLES, Object.keys(ROOT_STYLES))}}`, ...rules, ':where([data-module-id="base.button"]){display:inline-block}'].join('\n')
}

const camelToKebab = (name: string) => name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)

// ─── Values a mail client reads ────────────────────────────────────────────

const HEX = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i
const NAMED: Readonly<Record<string, string>> = { black: '#000000', white: '#ffffff', red: '#ff0000', blue: '#0000ff', green: '#008000', gray: '#808080', grey: '#808080' }

const hex2 = (value: number) => Math.round(Math.min(255, Math.max(0, value))).toString(16).padStart(2, '0')

/** Any colour the picker writes, as six-digit hex on white. Null for one no mail client would read. */
export function mailColor(value: string): string | null {
  const text = value.trim().toLowerCase()
  if (Object.hasOwn(NAMED, text)) return NAMED[text]
  let channels: [number, number, number, number]
  if (HEX.test(text)) {
    let digits = text.slice(1)
    if (digits.length <= 4) digits = [...digits].map((digit) => digit + digit).join('')
    const read = (at: number) => parseInt(digits.slice(at, at + 2), 16)
    channels = [read(0), read(2), read(4), digits.length === 8 ? read(6) / 255 : 1]
  } else {
    const call = /^(rgba?|hsla?)\(([^()]+)\)$/.exec(text)
    const parts = call?.[2].split(/[\s,/]+/).filter(Boolean) ?? []
    if (!call || parts.length < 3) return null
    const alphaText = parts[3]
    const alpha = alphaText === undefined ? 1 : alphaText.endsWith('%') ? parseFloat(alphaText) / 100 : parseFloat(alphaText)
    if (call[1].startsWith('rgb')) {
      const [r, g, b] = parts.map((part) => (part.endsWith('%') ? parseFloat(part) * 2.55 : parseFloat(part)))
      channels = [r, g, b, alpha]
    } else {
      const h = parseFloat(parts[0])
      const s = parseFloat(parts[1]) / 100
      const l = parseFloat(parts[2]) / 100
      const channel = (n: number) => {
        const k = (n + h / 30) % 12
        return 255 * (l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1)))
      }
      channels = [channel(0), channel(8), channel(4), alpha]
    }
  }
  if (channels.some((channel) => !Number.isFinite(channel))) return null
  const [r, g, b, a] = channels
  if (a <= 0) return null
  const onWhite = (channel: number) => hex2(channel * a + 255 * (1 - a))
  return `#${onWhite(r)}${onWhite(g)}${onWhite(b)}`
}

/** A length in whole pixels, or null when it is not one (a percentage, `auto`, `calc()`). */
export function mailPixels(value: string | undefined, em = 16): number | null {
  const match = /^(-?\d*\.?\d+)(px|rem|em|pt)?$/.exec(value?.trim() ?? '')
  if (!match) return null
  const amount = parseFloat(match[1])
  if (!Number.isFinite(amount) || amount < 0) return null
  const unit = match[2]
  return Math.round(unit === 'em' ? amount * em : unit === 'rem' ? amount * 16 : unit === 'pt' ? (amount * 4) / 3 : amount)
}

function mailFontFamily(value: string): string {
  const names = value
    .split(',')
    .map((name) => name.replace(/["']/g, '').trim())
    .filter((name) => /^[\p{L}\p{N} _-]+$/u.test(name))
  if (names.length === 0) return MAIL_FONT_STACK
  const quoted = names.map((name) => (/^(serif|sans-serif|monospace)$/.test(name) || !/\s/.test(name) ? name : `'${name}'`))
  return /^(serif|sans-serif|monospace)$/.test(names[names.length - 1]) ? quoted.join(', ') : `${quoted.join(', ')}, ${MAIL_FONT_STACK}`
}

const POSITIONS = /^(normal|stretch|start|end|left|right|center|flex-start|flex-end|self-start|self-end|baseline|space-between|space-around|space-evenly|auto)$/
const KEYWORDS: Readonly<Record<string, RegExp>> = {
  fontWeight: /^(normal|bold|[1-9]00)$/,
  fontStyle: /^(normal|italic)$/,
  textAlign: /^(left|center|right)$/,
  textDecoration: /^(none|underline|line-through)$/,
  textTransform: /^(none|uppercase|lowercase|capitalize)$/,
  listStyleType: /^(none|disc|circle|square|decimal)$/,
  display: /^(none|block|inline|inline-block|flex|inline-flex|grid|inline-grid|flow-root|list-item)$/,
  flexDirection: /^(row|column|row-reverse|column-reverse)$/,
  flexWrap: /^(nowrap|wrap)$/,
  justifyContent: POSITIONS, alignItems: POSITIONS, alignSelf: POSITIONS, justifyItems: POSITIONS, justifySelf: POSITIONS,
  flexGrow: /^\d*\.?\d+$/, flexShrink: /^\d*\.?\d+$/,
  gridTemplateColumns: /^[\w\s().,%-]+$/,
  gridColumnStart: /^(auto|span \d+|-?\d+)$/, gridColumnEnd: /^(auto|span \d+|-?\d+)$/,
}
/** What undoes a style set elsewhere, and so is no length. */
const NO_LIMIT: Readonly<Record<string, string>> = { width: 'auto', height: 'auto', maxWidth: 'none', minHeight: 'auto', flexBasis: 'auto', marginLeft: 'auto', marginRight: 'auto' }
const SHARES = new Set(['width', 'maxWidth', 'flexBasis'])

/** One declaration as an email carries it, or null when the property or value has no email form. `em` is the size of the text. */
export function mailValue(name: string, value: string, em = 16): string | null {
  if (!MAIL_STYLE_PROPERTIES.has(name)) return null
  if (name in KEYWORDS) return KEYWORDS[name].test(value) ? value : value === 'start' && name === 'textAlign' ? 'left' : null
  if (NO_LIMIT[name] === value) return value
  if ((name === 'rowGap' || name === 'columnGap') && value === 'normal') return '0px'
  if (name === 'color' || name.endsWith('Color')) return value === 'transparent' && name === 'backgroundColor' ? value : mailColor(value)
  if (name.endsWith('Style')) return /^(none|hidden|solid|dashed|dotted|double)$/.test(value) ? value.replace('hidden', 'none') : null
  if (name === 'fontFamily') return mailFontFamily(value)
  if (name === 'lineHeight' && /^\d*\.?\d+$/.test(value)) return value
  if (name === 'lineHeight' && value === 'normal') return '1.2'
  if (name === 'letterSpacing') return value === 'normal' ? '0' : /^-?\d*\.?\d+(px|em)$/.test(value) || value === '0' ? value : null
  if (/%$/.test(value)) {
    const share = parseFloat(value)
    if (name === 'lineHeight') return String(share / 100)
    if (name === 'fontSize') return `${Math.round((em * share) / 100)}px`
    return SHARES.has(name) && share >= 0 && share <= 100 ? `${share}%` : null
  }
  const pixels = mailPixels(value, em)
  return pixels === null ? null : `${pixels}px`
}

export interface ComputedMailStyles {
  desktop: MailStyles
  /** The same element on a phone: what differs from `desktop` goes into the media query. */
  mobile: MailStyles
}

/** What a node looks like, given what its parent passes on. `dropped` collects the CSS that has no email form. */
export function computeMailStyles(
  design: MailDesign,
  node: PageNode,
  parent: ComputedMailStyles | null,
  dropped: Set<string>,
): ComputedMailStyles {
  const rules = node.classIds
    .map((id): StyleRule | undefined => design.styleRules[id])
    .filter((rule): rule is StyleRule => rule !== undefined && rule.kind === 'class')
    .sort((a, b) => a.order - b.order)

  /** The last value of each property that an email can carry, as it is written. */
  const cascade = (context: keyof ComputedMailStyles): MailStyles => {
    const written: MailStyles = {}
    const apply = (styles: Record<string, unknown> | undefined) => {
      for (const [name, raw] of Object.entries(styles ?? {})) {
        if (raw === null || raw === undefined || raw === '') continue
        const value = String(raw).trim()
        for (const [property, part] of Object.entries(Object.hasOwn(SHORTHANDS, name) ? SHORTHANDS[name](value) : { [name]: value })) {
          if (part === 'inherit' || part === 'unset' || part === 'initial') delete written[property]
          else if (part === undefined || mailValue(property, part) === null) dropped.add(camelToKebab(name))
          else written[property] = part
        }
      }
    }
    for (const rule of rules) apply(rule.styles)
    if (context === 'mobile') for (const rule of rules) apply(rule.contextStyles[MAIL_MOBILE_CONTEXT])
    apply(node.inlineStyles)
    return written
  }

  const compute = (context: keyof ComputedMailStyles): MailStyles => {
    const styles: MailStyles = parent ? {} : { ...ROOT_STYLES }
    for (const name of INHERITED) {
      const value = parent?.[context][name]
      if (value !== undefined) styles[name] = value
    }
    const written = { ...startingStyles(node), ...cascade(context) }
    if (written.fontSize) styles.fontSize = mailValue('fontSize', written.fontSize, mailPixels(styles.fontSize) ?? 16) ?? styles.fontSize
    const em = mailPixels(styles.fontSize) ?? 16
    for (const [name, value] of Object.entries(written)) {
      if (name !== 'fontSize') styles[name] = mailValue(name, value, em) ?? value
    }
    return styles
  }
  return { desktop: compute('desktop'), mobile: compute('mobile') }
}

/** Inline CSS out of the named properties, in a stable order. */
export function mailCss(styles: MailStyles, names: readonly string[]): string {
  let css = ''
  for (const name of names) {
    const value = styles[name]
    if (value !== undefined) css += `${camelToKebab(name)}:${value};`
  }
  return css
}
