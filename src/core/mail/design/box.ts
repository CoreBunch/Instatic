/**
 * The shared vocabulary of the email compiler: what a piece of an email is,
 * where it goes, and styles as inline CSS.
 */
import type { PageNode } from '@core/page-tree'
import { isRecord } from '@core/utils/isRecord'
import { setEscapedBracesAside } from '../filling'
import { mailCss, mailPixels, mailTag, type ComputedMailStyles, type MailStyles } from './styles'

export const SIDES = ['Top', 'Right', 'Bottom', 'Left'] as const
export const TEXT = ['fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'lineHeight', 'letterSpacing', 'textAlign', 'textDecoration', 'textTransform', 'color']
export const PADDING = SIDES.map((side) => `padding${side}`)
export const BORDER = SIDES.flatMap((side) => [`border${side}Width`, `border${side}Style`, `border${side}Color`])
export const CORNERS = ['borderTopLeftRadius', 'borderTopRightRadius', 'borderBottomRightRadius', 'borderBottomLeftRadius']
export const TABLE = '<table role="presentation" cellspacing="0" cellpadding="0" border="0"'
export const KEPT_INLINE_TAGS = new Set(['strong', 'b', 'em', 'i', 'u', 's', 'del', 'code', 'sub', 'sup'])
/** The margins that put a table left, right or in the middle. */
export const MARGINS_OF_TABLE = { left: '0', center: '0 auto', right: '0 0 0 auto' } as const
export const NO_STYLES: ComputedMailStyles = { desktop: {}, mobile: {} }

export type Align = 'left' | 'center' | 'right'
/** Top, right, bottom, left, in pixels. */
export type Sides = [number, number, number, number]
export const NONE: Sides = [0, 0, 0, 0]

export const px = (styles: MailStyles, name: string) => mailPixels(styles[name]) ?? 0
export const sides = (styles: MailStyles, name: 'padding' | 'margin'): Sides => SIDES.map((side) => px(styles, `${name}${side}`)) as Sides
export const padding = ([top, right, bottom, left]: Sides) =>
  `padding:${right === left && top === bottom ? (top === right ? `${top}px` : `${top}px ${right}px`) : `${top}px ${right}px ${bottom}px ${left}px`};`

/** The border of an element as inline CSS: only sides that are drawn. */
export function borderCss(styles: MailStyles): string {
  let css = ''
  for (const side of SIDES) {
    if (borderWidth(styles, side) > 0) {
      css += `border-${side.toLowerCase()}:${borderWidth(styles, side)}px ${styles[`border${side}Style`]} ${styles[`border${side}Color`] ?? styles.color};`
    }
  }
  return css
}

export function borderWidth(styles: MailStyles, side: (typeof SIDES)[number]): number {
  const line = styles[`border${side}Style`]
  return line && line !== 'none' ? px(styles, `border${side}Width`) : 0
}

export const background = (styles: MailStyles) =>
  styles.backgroundColor && styles.backgroundColor !== 'transparent' ? styles.backgroundColor : null

export const hasBox = (styles: MailStyles) =>
  background(styles) !== null || borderCss(styles) !== '' || PADDING.some((name) => px(styles, name) > 0)

export const innerWidth = (styles: MailStyles, width: number) =>
  Math.max(1, width - px(styles, 'paddingLeft') - px(styles, 'paddingRight') - borderWidth(styles, 'Left') - borderWidth(styles, 'Right'))

/** Where something narrower than its place goes, from what flex and grid call it. Null when it fills its place. */
export function placing(value: string | undefined): Align | null {
  if (value === undefined || value === 'normal' || value === 'stretch' || value === 'auto') return null
  if (value === 'center') return 'center'
  return value === 'flex-end' || value === 'end' || value === 'self-end' || value === 'right' ? 'right' : 'left'
}

export const valignOf = (value: string | undefined) => ({ left: 'top', center: 'middle', right: 'bottom' })[placing(value) ?? 'left']
export const own = (value: string | undefined, container: string | undefined) => (value === undefined || value === 'auto' ? container : value)

export interface Address {
  html: string
  text: string
}

/** Where an element goes. */
export interface Place {
  /** The room there is, on a desktop and on a phone. */
  width: number
  phone: number
  /** As wide as its content, rather than as wide as its place. */
  fit: boolean
  /** Whether a picture grows to fill the place. */
  stretch: boolean
  /** Its own width was used to divide the row it is in. */
  measured: boolean
  measuredPhone: boolean
  align: Align
  alignPhone: Align
  /** Its first and last margins meet its parent's, which has them already. */
  open: boolean
  /** The link everything here is a part of. */
  link: Address | null
}

export interface Item {
  node: PageNode
  styles: ComputedMailStyles
  /** Sits in a line of text. */
  inline: boolean
}

export interface Block {
  html: string
  text: string
  /** The text ends with the address of a link, which nothing may touch. */
  addressed?: boolean
}

/** Something on a row of its own in a table. */
export interface TableRow extends Block {
  desktop: Sides
  mobile: Sides
  align: Align
  alignPhone: Align
  /** `display:none` on one of the two. */
  styles: ComputedMailStyles
}

/** A line of text while it is put together: values are checked against all of it. */
export interface Line {
  flat: string
  at: number
  filled: string
}

/** Whether a margin inside meets the one outside: nothing is drawn between them, and it is no layout of its own. */
export const isOpen = (styles: MailStyles, side: 'Top' | 'Bottom') =>
  /^(block|list-item)$/.test(styles.display ?? 'block') && px(styles, `padding${side}`) === 0 && borderWidth(styles, side) === 0 &&
  (side === 'Top' || (mailPixels(styles.height) === null && px(styles, 'minHeight') === 0))

export interface Gap {
  across: number
  down: number
  acrossPhone: number
  downPhone: number
}

export const roundedCss = (styles: MailStyles) => (CORNERS.some((corner) => px(styles, corner) > 0) ? mailCss(styles, CORNERS) : '')
export const alignment = (align: Align) => (align === 'left' ? '' : ` align="${align}"`)
export const shownDisplay = ({ desktop, mobile }: ComputedMailStyles) => (desktop.display === 'none' ? mobile.display : desktop.display) ?? 'block'

/** Where `auto` margins put an element, or null without any. */
export function marginAlign(styles: MailStyles): Align | null {
  if (styles.marginLeft !== 'auto') return null
  return styles.marginRight === 'auto' ? 'center' : 'right'
}

export const blockWords = (value: unknown) => setEscapedBracesAside(String(value ?? '')).trim()

/** What an element says. Without a tag of its own, a line break in it is a space, as in any HTML. */
export function textOf(node: PageNode): string {
  const { label, items, text: words } = node.props
  const text = String((node.moduleId === 'base.button' ? label : node.moduleId === 'base.list' ? items : words) ?? '').replace(/\r\n?/g, '\n')
  return (mailTag(node) === 'none' ? text.replace(/\n/g, ' ') : text).replace(/[ \t]+/g, ' ')
}

/** An address after the words of its link, and before the space that follows them: nothing else may touch it. */
export function withAddress(words: string, address: Address): string {
  const spoken = words.trimEnd()
  return `${spoken} (${address.text})${words.slice(spoken.length)}`
}

/** The text of a line. The address of a link is kept apart from what follows it, or a mail client would read them as one. */
export function joinText(parts: readonly Block[]): Pick<Block, 'text' | 'addressed'> {
  let text = ''
  for (const part of parts.toReversed()) {
    const touches = part.addressed && text !== '' && !/^[.,;:!?)"']*(\s|$)/.test(text)
    text = `${part.text}${touches ? ' ' : ''}${text}`
  }
  return { text, addressed: parts.findLast((part) => part.text !== '')?.addressed }
}

/** Whether a new line starts before an element that is in a line of text with others: one of the two is a block. */
export const breaksBefore = (items: readonly Item[], at: number) => at > 0 && !(items[at].inline && items[at - 1].inline)

/** An author says a picture means nothing by giving it an empty description. */
export const isDecorative = ({ props }: PageNode) => isRecord(props.htmlAttributes) && props.htmlAttributes.alt === ''

export const isBlank = ({ node }: Item) => mailTag(node) === 'none' && String(node.props.text ?? '').trim() === ''
/** Something in a line that is a box and not words. */
export const isBoxed = ({ node, styles }: Item) =>
  node.moduleId === 'base.button' || shownDisplay(styles) !== 'inline' || (mailTag(node) !== 'none' && hasBox(styles.desktop))
