/**
 * The styles of an email drawn in the canvas builder.
 *
 * `MAIL_MODULE_STYLES` is what each email module looks like before anyone
 * styles it. The canvas shows it as CSS with no specificity
 * (`mailCanvasCss`), so any class wins over it; the compiler starts from the
 * same table. `computeMailStyles` then does by hand what a browser's cascade
 * does on the canvas (defaults, classes in order, inline styles, inherited
 * text properties), because an email carries its styles inline.
 */
import type { PageNode, StyleRule } from '@core/page-tree'
import { MAIL_ROOT_MODULE_ID, type MailDesign } from './schema'

/** The context id of the mobile frame on the email canvas. */
export const MAIL_MOBILE_CONTEXT = 'mobile'
export const MAIL_MOBILE_QUERY = '(max-width: 600px)'
export const MAIL_CONTENT_WIDTH = 600

export const MAIL_FONT_STACK = 'Helvetica, Arial, sans-serif'

export type MailStyles = Record<string, string>

/**
 * The CSS an email may use. Everything else (flex, grid, position, shadows,
 * filters) is dropped by a mail client that matters, Outlook on Windows
 * first of all, so the builder does not offer it.
 */
export const MAIL_STYLE_PROPERTIES: ReadonlySet<string> = new Set([
  'backgroundColor',
  'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft',
  'marginTop', 'marginBottom',
  'width', 'maxWidth', 'height',
  'borderTopWidth', 'borderTopStyle', 'borderTopColor',
  'borderRightWidth', 'borderRightStyle', 'borderRightColor',
  'borderBottomWidth', 'borderBottomStyle', 'borderBottomColor',
  'borderLeftWidth', 'borderLeftStyle', 'borderLeftColor',
  'borderTopLeftRadius', 'borderTopRightRadius', 'borderBottomLeftRadius', 'borderBottomRightRadius',
  'fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'lineHeight', 'letterSpacing',
  'textAlign', 'textDecoration', 'textTransform', 'color',
])

/** Every side at once, for a style stored as a shorthand. */
const SHORTHANDS: Readonly<Record<string, readonly string[]>> = {
  borderWidth: ['borderTopWidth', 'borderRightWidth', 'borderBottomWidth', 'borderLeftWidth'],
  borderStyle: ['borderTopStyle', 'borderRightStyle', 'borderBottomStyle', 'borderLeftStyle'],
  borderColor: ['borderTopColor', 'borderRightColor', 'borderBottomColor', 'borderLeftColor'],
  borderRadius: ['borderTopLeftRadius', 'borderTopRightRadius', 'borderBottomLeftRadius', 'borderBottomRightRadius'],
}

const MARGIN = ['marginTop', 'marginBottom']
const BORDER = ['Top', 'Right', 'Bottom', 'Left'].flatMap((side) => [`border${side}Width`, `border${side}Style`, `border${side}Color`])
const CORNERS = ['borderTopLeftRadius', 'borderTopRightRadius', 'borderBottomLeftRadius', 'borderBottomRightRadius']
const PADDING = ['paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft']
const TEXT = ['fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'lineHeight', 'letterSpacing', 'textAlign', 'textDecoration', 'textTransform', 'color']
const BOX = ['backgroundColor', ...PADDING, ...BORDER, ...CORNERS]

/** The styles the compiler carries out on each module. A module that is not listed takes none. */
const MODULE_PROPERTIES: Readonly<Record<string, ReadonlySet<string>>> = {
  [MAIL_ROOT_MODULE_ID]: new Set(['backgroundColor', ...PADDING, ...TEXT]),
  'email.section': new Set([...BOX, ...MARGIN, ...TEXT, 'maxWidth']),
  'email.columns': new Set([...BOX, ...MARGIN, ...TEXT]),
  'email.column': new Set([...BOX, ...TEXT]),
  'email.heading': new Set([...BOX, ...MARGIN, ...TEXT]),
  'email.text': new Set([...BOX, ...MARGIN, ...TEXT]),
  'email.button': new Set([...BOX, ...MARGIN, ...TEXT]),
  'email.links': new Set([...BOX, ...MARGIN, ...TEXT]),
  'email.image': new Set([...MARGIN, ...BORDER, ...CORNERS, 'width']),
  'email.divider': new Set([...MARGIN, ...BORDER]),
  'email.spacer': new Set([...MARGIN, 'height', 'backgroundColor']),
}

/** Whether an email shows this style on this module. The builder offers no other. */
export function mailModuleTakes(moduleId: string, property: string): boolean {
  const names = SHORTHANDS[property] ?? [property]
  return names.every((name) => MODULE_PROPERTIES[moduleId]?.has(name) ?? false)
}

const INHERITED = [
  'fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'lineHeight', 'letterSpacing', 'textAlign', 'textTransform', 'color',
] as const

const pad = (top: string, right = top, bottom = top, left = right): MailStyles => ({
  paddingTop: top, paddingRight: right, paddingBottom: bottom, paddingLeft: left,
})
const radius = (value: string): MailStyles => ({
  borderTopLeftRadius: value, borderTopRightRadius: value, borderBottomLeftRadius: value, borderBottomRightRadius: value,
})

export const MAIL_MODULE_STYLES: Readonly<Record<string, MailStyles>> = {
  [MAIL_ROOT_MODULE_ID]: {
    backgroundColor: '#f4f4f5',
    ...pad('32px', '0px'),
    fontFamily: MAIL_FONT_STACK,
    fontSize: '16px',
    lineHeight: '1.6',
    color: '#27272a',
    textAlign: 'left',
  },
  'email.section': { maxWidth: `${MAIL_CONTENT_WIDTH}px`, backgroundColor: '#ffffff', ...pad('32px') },
  'email.columns': { marginBottom: '16px' },
  'email.column': {},
  'email.heading': { fontWeight: '700', lineHeight: '1.25', color: '#18181b', marginBottom: '12px' },
  'email.text': { marginBottom: '16px' },
  'email.button': {
    backgroundColor: '#18181b', color: '#ffffff', fontWeight: '600', fontSize: '16px', lineHeight: '1.25',
    textAlign: 'center', ...pad('14px', '24px'), ...radius('6px'), marginBottom: '16px',
  },
  'email.image': { width: '100%', marginBottom: '16px' },
  'email.divider': {
    borderTopWidth: '1px', borderTopStyle: 'solid', borderTopColor: '#e4e4e7', marginTop: '8px', marginBottom: '24px',
  },
  'email.spacer': { height: '24px' },
  'email.links': { textAlign: 'center', fontSize: '14px', marginBottom: '16px' },
}

/** A heading's size follows its level until someone sets one. */
export const MAIL_HEADING_SIZES: Readonly<Record<string, string>> = { h1: '30px', h2: '22px', h3: '18px' }

/** A module's starting look for these props. */
function moduleStyles(node: PageNode): MailStyles {
  const base = MAIL_MODULE_STYLES[node.moduleId] ?? {}
  if (node.moduleId !== 'email.heading') return base
  return { ...base, fontSize: MAIL_HEADING_SIZES[String(node.props.level)] ?? MAIL_HEADING_SIZES.h2 }
}

const camelToKebab = (name: string) => name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)

const declarations = (styles: MailStyles) =>
  Object.entries(styles).map(([name, value]) => `${camelToKebab(name)}:${value}`).join(';')

/**
 * The stylesheet the canvas shows an unstyled email with. `:where()` has no
 * specificity, so whatever the author sets wins, as it does when compiled.
 * The layout rules (flex) exist on the canvas only: the compiler writes the
 * same arrangement as tables.
 */
export function mailCanvasCss(): string {
  const rules: string[] = [
    `:where(body){margin:0;min-height:100vh;box-sizing:border-box;${declarations(MAIL_MODULE_STYLES[MAIL_ROOT_MODULE_ID])}}`,
    ':where([data-module-id^="email."]){box-sizing:border-box;margin:0}',
    ':where([data-module-id="email.section"]){display:flex;flex-direction:column;width:100%;margin-left:auto;margin-right:auto}',
    ':where([data-module-id="email.columns"]){display:flex;align-items:flex-start;gap:var(--mail-gap)}',
    ':where([data-mail-valign="middle"]){align-items:center}',
    ':where([data-mail-valign="bottom"]){align-items:flex-end}',
    ':where([data-mail-empty]){margin:0;padding:16px;border:1px dashed #a1a1aa;border-radius:4px;color:#71717a;font-size:13px;text-align:center}',
    ':where([data-module-id="email.column"]){display:flex;flex-direction:column;flex:1 1 0;min-width:0}',
    ...[1, 2, 3, 4, 5, 6].map((at) => `:where([data-module-id="email.columns"]) > :where(:nth-child(${at})){flex-grow:var(--mail-share-${at})}`),
    ':where([data-module-id="email.button"]){display:inline-block;align-self:flex-start;text-decoration:none}',
    ':where([data-module-id="email.image"]){display:block;height:auto;max-width:100%}',
    ':where([data-module-id="email.links"] a){color:inherit;text-decoration:underline}',
    ':where([data-module-id="email.text"]) :where(p,ul,ol,blockquote,h1,h2,h3){margin:0 0 12px}',
    ':where([data-module-id="email.text"]) :where(ul,ol){padding-left:24px}',
    ':where([data-module-id="email.text"]) :where(a){color:inherit;text-decoration:underline}',
    ':where([data-module-id="email.text"]) > :last-child{margin-bottom:0}',
    ':where([data-mail-align="center"]){align-self:center}',
    ':where([data-mail-align="right"]){align-self:flex-end}',
    ':where([data-mail-align="full"]){align-self:stretch;display:block}',
  ]
  for (const [moduleId, styles] of Object.entries(MAIL_MODULE_STYLES)) {
    if (moduleId === MAIL_ROOT_MODULE_ID) continue
    rules.push(`:where([data-module-id="${moduleId}"]){${declarations(styles)}}`)
  }
  for (const [level, size] of Object.entries(MAIL_HEADING_SIZES)) {
    rules.push(`:where(${level}[data-module-id="email.heading"]){font-size:${size}}`)
  }
  rules.push(
    `@media ${MAIL_MOBILE_QUERY}{` +
      ':where([data-module-id="email.columns"][data-mail-stack="true"]){flex-direction:column;align-items:stretch;gap:16px}' +
      ':where([data-module-id="email.columns"][data-mail-stack="true"]) > :where(*){flex:none;width:100%}' +
      '[data-module-id][data-mail-hide-on-phone="true"]{display:none}}',
  )
  return rules.join('\n')
}

// ─── Values a mail client reads ────────────────────────────────────────────

const HEX = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i
const NAMED: Readonly<Record<string, string>> = { black: '#000000', white: '#ffffff', red: '#ff0000', blue: '#0000ff', green: '#008000', gray: '#808080', grey: '#808080' }

const hex2 = (value: number) => Math.round(Math.min(255, Math.max(0, value))).toString(16).padStart(2, '0')

/** Any colour the picker writes, as six-digit hex on white. Null for one no mail client would read. */
export function mailColor(value: string): string | null {
  const text = value.trim().toLowerCase()
  if (text in NAMED) return NAMED[text]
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
export function mailPixels(value: string | undefined): number | null {
  const match = /^(-?\d*\.?\d+)(px|rem|em|pt)?$/.exec(value?.trim() ?? '')
  if (!match) return null
  const amount = parseFloat(match[1])
  if (!Number.isFinite(amount) || amount < 0) return null
  const unit = match[2]
  return Math.round(unit === 'rem' || unit === 'em' ? amount * 16 : unit === 'pt' ? (amount * 4) / 3 : amount)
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

const KEYWORDS: Readonly<Record<string, RegExp>> = {
  fontWeight: /^(normal|bold|[1-9]00)$/,
  fontStyle: /^(normal|italic)$/,
  textAlign: /^(left|center|right)$/,
  textDecoration: /^(none|underline|line-through)$/,
  textTransform: /^(none|uppercase|lowercase|capitalize)$/,
}

/** One declaration as an email carries it, or null when the property or value has no email form. */
export function mailValue(name: string, value: string): string | null {
  if (!MAIL_STYLE_PROPERTIES.has(name)) return null
  if (name in KEYWORDS) return KEYWORDS[name].test(value) ? value : null
  if (name === 'color' || name === 'backgroundColor' || name.endsWith('Color')) {
    return value === 'transparent' && name === 'backgroundColor' ? value : mailColor(value)
  }
  if (name.endsWith('Style')) return /^(none|solid|dashed|dotted|double)$/.test(value) ? value : null
  if (name === 'fontFamily') return mailFontFamily(value)
  if (name === 'lineHeight' && /^\d*\.?\d+$/.test(value)) return value
  if (name === 'letterSpacing') return value === 'normal' ? '0' : /^-?\d*\.?\d+(px|em)$/.test(value) ? value : null
  if (/%$/.test(value)) {
    const share = parseFloat(value)
    if (name === 'lineHeight') return String(share / 100)
    return name === 'width' && share > 0 && share <= 100 ? `${share}%` : null
  }
  const pixels = mailPixels(value)
  return pixels === null ? null : `${pixels}px`
}

function apply(moduleId: string, target: MailStyles, styles: Record<string, unknown> | undefined, dropped: Set<string>): void {
  for (const [name, raw] of Object.entries(styles ?? {})) {
    if (raw === null || raw === undefined || raw === '') continue
    const text = String(raw).trim()
    for (const property of SHORTHANDS[name] ?? [name]) {
      const value = MODULE_PROPERTIES[moduleId]?.has(property) ? mailValue(property, text) : null
      if (value === null) dropped.add(camelToKebab(name))
      else target[property] = value
    }
  }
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
  const compute = (context: keyof ComputedMailStyles): MailStyles => {
    const styles: MailStyles = {}
    for (const name of INHERITED) {
      const value = parent?.[context][name]
      if (value !== undefined) styles[name] = value
    }
    Object.assign(styles, moduleStyles(node))
    for (const rule of rules) apply(node.moduleId, styles, rule.styles, dropped)
    if (context === 'mobile') for (const rule of rules) apply(node.moduleId, styles, rule.contextStyles[MAIL_MOBILE_CONTEXT], dropped)
    apply(node.moduleId, styles, node.inlineStyles, dropped)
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

/**
 * What an element looks like before its own classes: its module's look and
 * what it inherits. The builder shows these as the values in force.
 */
export function mailStartingStyles(design: MailDesign, nodeId: string): MailStyles {
  const { nodes } = design.tree
  const path: PageNode[] = []
  for (let node: PageNode | undefined = nodes[nodeId]; node; node = node.parentId ? nodes[node.parentId] : undefined) path.unshift(node)
  const own = path.pop()
  if (!own) return {}
  let parent: ComputedMailStyles | null = null
  for (const node of path) parent = computeMailStyles(design, node, parent, new Set())
  return computeMailStyles(design, { ...own, classIds: [], inlineStyles: undefined }, parent, new Set()).desktop
}
