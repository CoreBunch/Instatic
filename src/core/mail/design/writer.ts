import type { PageNode } from '@core/page-tree'
import { escapeHtml } from '@core/publisher'
import { readShowWhen } from '@core/members'
import { fill, resolveAddress, setEscapedBracesAside, trackedAddress, unmark, type Filling } from '../filling'
import {
  blockWords, isOpen, marginAlign, MARGINS_OF_TABLE, NO_STYLES, padding, px, shownDisplay, sides, TABLE,
  type Address, type Block, type Item, type Line, type Place, type Sides, type TableRow,
} from './box'
import type { MailDesign } from './schema'
import { computeMailStyles, mailCss, type ComputedMailStyles } from './styles'

/** Something about a design worth telling its author. An `error` stops it from being sent. */
export interface MailDesignIssue {
  level: 'error' | 'warning'
  message: string
  /** The element it is about, so the builder can select it. */
  nodeId: string | null
}

/** What the media library knows of a picture. Its description and its size are kept there, for pages too. */
export interface MailPicture {
  alt: string
  width: number | null
  height: number | null
}
/** By the address the design has for it. */
export type MailPictures = Readonly<Record<string, MailPicture>>

/** What every element needs while an email is written: values, phone styles, and what is in a container. */
export abstract class MailWriter {
  /** An element as a block: its content, in its box, as wide as it is. */
  protected abstract block(item: Item, place: Place): Block

  readonly issues: MailDesignIssue[] = []
  readonly filling: Filling
  protected readonly design: MailDesign
  protected readonly pictures: MailPictures | undefined
  protected readonly dropped = new Set<string>()
  private readonly mobileRules: string[] = []
  /** Last in the stylesheet: what is hidden on a phone is hidden whatever else it is there. */
  private readonly hidingRules: string[] = []
  /** The class of each set of phone styles, so that the same ones are written once. */
  private readonly mobileClasses = new Map<string, string>()
  private readonly itemsOf = new Map<string, Item[]>()
  private readonly marginsOf = new Map<string, Sides>()

  constructor(design: MailDesign, filling: Filling, pictures: MailPictures | undefined) {
    this.design = design
    this.filling = filling
    this.pictures = pictures
  }

  protected issue(level: MailDesignIssue['level'], node: PageNode, message: string): void {
    this.issues.push({ level, message, nodeId: node.id })
  }

  // ─── What differs on a phone ─────────────────────────────────────────────

  /** A class with these styles on a phone. `inside` are for what is in the element, each with its selector. */
  protected onPhone(css: string, inside: ReadonlyArray<[string, string]> = []): string {
    const key = [css, ...inside.flat()].join('|')
    let name = this.mobileClasses.get(key)
    if (!name) {
      name = `m${this.mobileClasses.size + 1}`
      this.mobileClasses.set(key, name)
      if (css) (css === 'display:none;' ? this.hidingRules : this.mobileRules).push(`.${name}{${css.replaceAll(';', ' !important;')}}`)
      for (const [selector, rule] of inside) this.mobileRules.push(`.${name}${selector}{${rule.replaceAll(';', ' !important;')}}`)
    }
    return name
  }

  protected phoneRules(): string {
    return [...this.mobileRules, ...this.hidingRules].join('')
  }

  protected changed({ desktop, mobile }: ComputedMailStyles, names: readonly string[]): string {
    return mailCss(mobile, names.filter((name) => mobile[name] !== desktop[name]))
  }

  protected changedClass(styles: ComputedMailStyles, names: readonly string[]): string {
    const css = this.changed(styles, names)
    return css === '' ? '' : this.onPhone(css)
  }

  protected paddingClass(desktop: Sides, mobile: Sides): string {
    return desktop.every((side, at) => side === mobile[at]) ? '' : this.onPhone(padding(mobile))
  }

  /** For an element that is shown on one of the two only. */
  protected hiding({ desktop, mobile }: ComputedMailStyles, shown: string): { name: string; css: string } {
    if (desktop.display === 'none') return { name: this.onPhone(`display:${shown};`), css: 'display:none;mso-hide:all;' }
    return { name: mobile.display === 'none' ? this.onPhone('display:none;') : '', css: '' }
  }

  protected attr(...classes: string[]): string {
    const names = [...new Set(classes.filter(Boolean))]
    return names.length > 0 ? ` class="${names.join(' ')}"` : ''
  }

  // ─── Words and addresses ─────────────────────────────────────────────────

  /** A text with its values in, for the HTML (escaped) and the text part. */
  protected words(value: unknown, line?: Line): Block {
    const source = line ? setEscapedBracesAside(String(value ?? '')) : blockWords(value)
    const filled = fill(source, this.filling, line ? [{ flat: line.flat, offset: line.at }] : undefined)
    if (line) {
      line.at += source.length
      line.filled += filled
    }
    const text = unmark(filled)
    return { html: escapeHtml(text).replace(/\n/g, '<br>'), text }
  }

  /** A link's address for the HTML and for the text part, or null (with an issue) when it is not one. */
  protected address(node: PageNode, written: unknown, what: string): Address | null {
    const raw = String(written ?? '').trim()
    if (raw === '' || raw === '#') {
      this.issue('error', node, `${what} has no address.`)
      return null
    }
    const resolved = resolveAddress(raw, this.filling, true)
    if (resolved === '#') {
      const names = [...raw.matchAll(/\{([a-zA-Z0-9_.]+)[^}]*\}/g)].map((match) => match[1])
      // A variable with no value or an unknown one is reported by name already.
      if (!names.some((name) => this.filling.missing.has(name) || this.filling.unknown?.has(name))) {
        this.issue('error', node, `${what} has an address that is not a web or email address: ${raw}`)
      }
      return null
    }
    return { html: escapeHtml(trackedAddress(raw, resolved, this.filling)), text: resolved }
  }

  protected checkReadable(node: PageNode, styles: ComputedMailStyles): void {
    if (px(styles.mobile, 'fontSize') < 12) this.issue('warning', node, 'Text smaller than 12px is hard to read on a phone.')
  }

  // ─── The elements of a container ─────────────────────────────────────────

  protected items(node: PageNode, styles: ComputedMailStyles): Item[] {
    const known = this.itemsOf.get(node.id)
    if (known) return known
    const items = node.children
      .map((id) => this.design.tree.nodes[id])
      .filter((child) => !child.hidden)
      .map((child) => {
        const own = computeMailStyles(this.design, child, styles, this.dropped)
        return { node: child, styles: own, inline: this.isInline(child, own) }
      })
      .filter(({ styles: { desktop, mobile } }) => desktop.display !== 'none' || mobile.display !== 'none')
    for (const item of items) {
      if (readShowWhen(item.node.props)) this.issue('warning', item.node, 'This has a rule for who sees it. An email shows it to everyone.')
    }
    this.itemsOf.set(node.id, items)
    return items
  }

  /** A link or a span around a picture or a paragraph is laid out like them. */
  protected isInline(node: PageNode, styles: ComputedMailStyles): boolean {
    if (node.moduleId === 'base.list') return false
    const display = shownDisplay(styles)
    if (!display.startsWith('inline')) return false
    if (display !== 'inline') return true
    return this.items(node, styles).every((child) => child.inline)
  }

  protected place(width: number, phone: number, link: Address | null): Place {
    return { width, phone, fit: false, stretch: false, measured: false, measuredPhone: false, align: 'left', alignPhone: 'left', open: false, link }
  }

  /** Rows as a table, or what is in the only one when it needs no table around it. */
  protected table(rows: readonly TableRow[]): Block {
    const text = rows.map((row) => row.text).filter(Boolean).join('\n\n')
    if (rows.length === 0) return { html: '', text }
    const [only] = rows
    const bare = rows.length === 1 && only.align === 'left' && only.alignPhone === 'left' && only.styles === NO_STYLES && [...only.desktop, ...only.mobile].every((side) => side === 0)
    if (bare) return { html: only.html, text }
    const html = rows.map((row) => {
      const hiding = this.hiding(row.styles, 'table-row')
      return `<tr${this.attr(hiding.name)}${hiding.css ? ` style="${hiding.css}"` : ''}><td${row.align === 'left' ? '' : ` align="${row.align}"`}` +
        `${this.attr(this.paddingClass(row.desktop, row.mobile), row.alignPhone === row.align ? '' : this.onPhone(`text-align:${row.alignPhone};`, [['>table', `float:none;margin:${MARGINS_OF_TABLE[row.alignPhone]};`]]))} style="${padding(row.desktop)}">${row.html}</td></tr>`
    }).join('')
    return { html: `${TABLE} width="100%" style="width:100%;">${html}</table>`, text }
  }

  protected row(item: Item, place: Place, desktop: Sides, mobile: Sides): TableRow {
    const { styles } = item
    const align = marginAlign(styles.desktop) ?? place.align
    const alignPhone = marginAlign(styles.mobile) ?? place.alignPhone
    const block = this.block(item, {
      ...place,
      align,
      alignPhone,
      width: Math.max(1, place.width - desktop[1] - desktop[3]),
      phone: Math.max(1, place.phone - mobile[1] - mobile[3]),
    })
    return { ...block, desktop, mobile, align, alignPhone, styles: styles.desktop.display === styles.mobile.display || (styles.desktop.display !== 'none' && styles.mobile.display !== 'none') ? NO_STYLES : styles }
  }

  /** The margins of an element among others, with those of its first and last child where they meet. */
  protected margins(item: Item, on: keyof ComputedMailStyles): Sides {
    const key = `${on} ${item.node.id}`
    const known = this.marginsOf.get(key)
    if (known) return known
    const margins = sides(item.styles[on], 'margin')
    if (!item.inline && item.node.children.length > 0) {
      const inside = this.items(item.node, item.styles)
      const [first, last] = [inside[0], inside[inside.length - 1]]
      if (first && !first.inline && isOpen(item.styles[on], 'Top')) margins[0] = Math.max(margins[0], this.margins(first, on)[0])
      if (last && !last.inline && isOpen(item.styles[on], 'Bottom')) margins[2] = Math.max(margins[2], this.margins(last, on)[2])
    }
    this.marginsOf.set(key, margins)
    return margins
  }
}
