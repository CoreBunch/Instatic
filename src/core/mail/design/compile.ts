/**
 * Turns an email drawn in the canvas builder into the HTML and plain text
 * that are sent.
 *
 * Mail clients are not browsers: Outlook on Windows lays out with Word, and
 * many clients drop `<style>`. So the output is nested tables with every
 * style inline. A flex row or a grid becomes a table; one that turns into a
 * column on a phone is of the "fluid hybrid" kind, which wraps there even
 * without media queries and has a fixed table for Outlook. The one `<style>`
 * block only refines that. No flex, grid, variables or relative units ever
 * reach the output.
 *
 * Values are put in by `filling.ts`, line by line, so the rules about where
 * a value may go are the same as for a text email.
 */
import { escapeHtml } from '@core/publisher'
import type { PageNode } from '@core/page-tree'
import { isRecord } from '@core/utils/isRecord'
import {
  createFilling, fill, isPluginMailTemplateKey, resolveAddress, restoreEscapedBraces, setEscapedBracesAside, singleLine, unmark, type MailVariables,
} from '../filling'
import type { MailTemplateVariable } from '../schemas'
import type { RenderedMail } from '../templates'
import {
  alignment, background, BORDER, borderCss, breaksBefore, CORNERS, hasBox, innerWidth, isBlank, isBoxed, isDecorative, isOpen, joinText, KEPT_INLINE_TAGS,
  MARGINS_OF_TABLE, NONE, NO_STYLES, PADDING, padding, px, roundedCss, shownDisplay, sides, TABLE, TEXT, textOf, valignOf, withAddress,
  type Address, type Align, type Block, type Item, type Line, type Place, type Sides, type TableRow,
} from './box'
import { length } from './layout'
import { RowWriter } from './rows'
import type { MailDesign } from './schema'
import {
  computeMailStyles, MAIL_DESKTOP_WIDTH, MAIL_MOBILE_QUERY, MAIL_PHONE_WIDTH, mailCss, mailPixels, mailTag, type ComputedMailStyles, type MailStyles,
} from './styles'
import type { MailDesignIssue, MailPicture, MailPictures } from './writer'

export interface RenderedMailDesign extends RenderedMail {
  issues: MailDesignIssue[]
}

/** The addresses of a design's pictures, for whoever looks them up in the library. */
export function mailPicturePaths(design: MailDesign | null): string[] {
  const paths = Object.values(design?.tree.nodes ?? {}).flatMap((node) =>
    node.moduleId === 'base.image' && typeof node.props.src === 'string' && node.props.src.startsWith('/') ? [node.props.src] : [])
  return [...new Set(paths)]
}

/** The words and addresses a reader gets to see on every screen: not in a hidden layer, nor in one that shows on phones or desktops only. */
export function shownMailTexts(design: MailDesign): string[] {
  const texts: string[] = []
  /** Whether there was anything to see. */
  const visit = (id: string, parent: ComputedMailStyles | null): boolean => {
    const node = design.tree.nodes[id]
    if (node.hidden) return false
    const styles = computeMailStyles(design, node, parent, new Set())
    if (styles.desktop.display === 'none' || styles.mobile.display === 'none') return false
    const inside = node.children.map((child) => visit(child, styles)).includes(true)
    // The words of a link are what is in it, when there is something in it.
    const words = node.moduleId === 'base.image' ? '' : node.children.length === 0 ? textOf(node).trim() : ''
    if (words !== '') texts.push(words)
    const seen = inside || words !== '' || (node.moduleId === 'base.image' && Boolean(node.props.src))
    if (seen && typeof node.props.href === 'string') texts.push(node.props.href)
    return seen
  }
  visit(design.tree.rootNodeId, null)
  return texts
}

class Compiler extends RowWriter {
  /** Everything in a container, in the room inside its box. */
  private layout(node: PageNode, styles: ComputedMailStyles, place: Place): Block {
    const items = this.items(node, styles)
    const inner = this.place(innerWidth(styles.desktop, place.width), innerWidth(styles.mobile, place.phone), place.link)
    const display = shownDisplay(styles)
    if (items.length > 0 && /flex|grid/.test(display)) {
      // Text straight in a flex container is an element of its own.
      return this.flexible(items.map((item) => ({ ...item, inline: false })), styles, inner)
    }
    const markers = this.markedList(node, items, styles, inner)
    return markers ?? this.table(this.flow(items, styles, { ...inner, open: place.open }))
  }
  /** Elements one below the other, and text that runs on, as on a page. */
  private flow(items: readonly Item[], styles: ComputedMailStyles, place: Place): TableRow[] {
    const rows: TableRow[] = []
    // Margins that meet count once, the larger of the two.
    let above = { desktop: 0, mobile: 0 }
    let run: Item[] = []
    const collapsed = (margins: Sides, before: number): Sides => [Math.max(0, margins[0] - before), margins[1], margins[2], margins[3]]
    const margins = (item: Item, on: keyof ComputedMailStyles): Sides => {
      const all: Sides = [...this.margins(item, on)]
      if (place.open && item === items[0] && isOpen(styles[on], 'Top')) all[0] = 0
      if (place.open && item === items[items.length - 1] && isOpen(styles[on], 'Bottom')) all[2] = 0
      return all
    }
    const add = (item: Item, at: Place) => {
      const desktop = margins(item, 'desktop')
      const mobile = margins(item, 'mobile')
      rows.push(this.row(item, { ...at, open: !item.inline }, collapsed(desktop, above.desktop), collapsed(mobile, above.mobile)))
      above = item.inline ? { desktop: 0, mobile: 0 } : { desktop: desktop[2], mobile: mobile[2] }
    }
    const flush = () => {
      const line = run.filter((item, at) => !isBlank(item) || (at > 0 && at < run.length - 1))
      run = []
      if (line.every(isBlank)) return
      const align = (styles.desktop.textAlign ?? 'left') as Align
      const alignPhone = (styles.mobile.textAlign ?? 'left') as Align
      if (line.length === 1 && isBoxed(line[0])) {
        above = { desktop: 0, mobile: 0 }
        return add(line[0], { ...place, fit: true, align, alignPhone })
      }
      above = { desktop: 0, mobile: 0 }
      const boxes = line.filter((item) => !isBlank(item))
      const block = boxes.every(isBoxed) ? this.chips(boxes, align, alignPhone, 0, 0, 'middle', place) : this.paragraph(line, styles, place)
      rows.push({ ...block, desktop: NONE, mobile: NONE, align: 'left', alignPhone: 'left', styles: NO_STYLES })
    }
    for (const item of items) {
      if (item.inline) run.push(item)
      else {
        flush()
        add(item, place)
      }
    }
    flush()
    return rows
  }

  // ─── One element ─────────────────────────────────────────────────────────

  /** An element as a block: its content, in its box, as wide as it is. */
  protected block(item: Item, place: Place): Block {
    const { node, styles } = item
    if (node.moduleId === 'base.image') return this.image(item, place)
    if (node.moduleId === 'base.button' || (node.moduleId === 'base.link' && node.children.length === 0)) return this.anchorBox(item, place)
    const width = this.widthOf(styles, place)
    const content = this.content(item, { ...place, ...width })
    const fits = place.fit && !width.limited
    const tall = Math.max(px(styles.desktop, 'height'), px(styles.desktop, 'minHeight'))
    const box = this.box(styles)
    const tallPhone = Math.max(px(styles.mobile, 'height'), px(styles.mobile, 'minHeight'))
    const changes = tall === tallPhone ? '' : this.onPhone(`height:${tallPhone > 0 ? `${tallPhone}px` : 'auto'};`)
    if (!box.needed && tall === 0 && !changes) {
      const shrunk = fits && place.align !== 'left' && content.html !== ''
      return { ...content, html: this.limit(shrunk ? `${TABLE}${alignment(place.align)}><tr><td>${content.html}</td></tr></table>` : content.html, styles, place, width) }
    }
    const empty = content.html === ''
    const center = /flex/.test(styles.desktop.display ?? '')
      ? valignOf(styles.desktop.flexDirection?.startsWith('column') ? styles.desktop.justifyContent : styles.desktop.alignItems) : 'top'
    const cell =
      `<td${box.attributes}${tall > 0 ? ` height="${tall}" valign="${center}"` : ''}${this.attr(box.names, changes)} style="${box.css}` +
      `${tall > 0 ? `height:${tall}px;` : ''}${empty ? 'font-size:0;line-height:0;' : ''}">${empty ? '&nbsp;' : content.html}</td>`
    const html = `${TABLE}${fits ? alignment(place.align) : ' width="100%"'} style="${fits ? '' : 'width:100%;'}border-collapse:separate;"><tr>${cell}</tr></table>`
    return { html: this.limit(html, styles, place, width), text: content.text }
  }

  /** What is in an element, without its box. */
  protected content(item: Item, place: Place): Block {
    const { node, styles } = item
    if (node.moduleId === 'base.text') return this.text(item, place)
    if (node.moduleId === 'base.list') return this.list(item, place)
    const link = node.moduleId === 'base.link' ? this.address(node, node.props.href, 'A link') : place.link
    const content = this.layout(node, styles, { ...place, link })
    if (content.html === '' && content.text === '' && borderCss(styles.desktop) !== '') return { html: '', text: '---' }
    if (node.moduleId !== 'base.link') return content
    if (content.html === '') this.issue('error', node, 'A link has no words.')
    if (!link) return content
    return { html: content.html, text: [content.text, `(${link.text})`].filter(Boolean).join(' ') }
  }

  private widthOf({ desktop, mobile }: ComputedMailStyles, place: Place): { width: number; phone: number; limited: boolean } {
    if (place.measured) return { width: place.width, phone: place.phone, limited: false }
    const on = (styles: MailStyles, room: number) => {
      const wanted = length(styles.width, room)
      const most = length(styles.maxWidth, room)
      return { set: wanted !== null || most !== null, width: Math.max(1, Math.round(Math.min(room, wanted ?? room, most ?? room))) }
    }
    const wide = on(desktop, place.width)
    return { width: wide.width, phone: on(mobile, place.phone).width, limited: wide.set && wide.width < place.width }
  }

  /** The width something has on a phone, when it is another one there. */
  private widthClass({ desktop, mobile }: ComputedMailStyles, auto = '100%'): string {
    if (desktop.width === mobile.width && desktop.maxWidth === mobile.maxWidth) return ''
    const set = (value: string | undefined, otherwise: string) => (value === undefined || value === 'auto' || value === 'none' ? otherwise : value)
    return this.onPhone(`width:${set(mobile.width, auto)};max-width:${set(mobile.maxWidth, '100%')};`)
  }

  /** Keeps something to its own width, in Outlook too, which knows no `max-width`. */
  private limit(html: string, styles: ComputedMailStyles, place: Place, width: { width: number; limited: boolean }): string {
    const changes = place.measuredPhone ? '' : this.widthClass(styles)
    if (!width.limited && !changes) return html
    const share = styles.desktop.width?.endsWith('%') ? styles.desktop.width : '100%'
    const most = !width.limited ? '100%' : share === '100%' ? `${width.width}px` : mailPixels(styles.desktop.maxWidth) === null ? '100%' : styles.desktop.maxWidth
    return (
      `<!--[if mso]>${TABLE} width="${width.width}" align="${place.align}"><tr><td><![endif]-->` +
      `${TABLE} width="100%"${this.attr(changes)} style="width:${share};max-width:${most};margin:${MARGINS_OF_TABLE[place.align]};"><tr><td>${html}</td></tr></table>` +
      '<!--[if mso]></td></tr></table><![endif]-->'
    )
  }

  /** The background, border and padding of an element, for the cell that is its box. */
  protected box(styles: ComputedMailStyles): { needed: boolean; attributes: string; css: string; names: string } {
    const { desktop } = styles
    const color = background(desktop)
    const names = this.changedClass(styles, [...PADDING, ...BORDER, ...CORNERS, 'backgroundColor'])
    return {
      needed: names !== '' || hasBox(desktop),
      attributes: color ? ` bgcolor="${color}"` : '',
      css: `${padding(sides(desktop, 'padding'))}${color ? `background-color:${color};` : ''}${borderCss(desktop)}${roundedCss(desktop)}`,
      names,
    }
  }

  /** Text styles always go on the element that holds the words: Word does not pass them down. */
  private textCss(styles: ComputedMailStyles): string {
    return `${mailCss(styles.desktop, TEXT)}mso-line-height-rule:exactly;`
  }

  private linkAround(html: string, link: Address | null, styles: ComputedMailStyles): string {
    return link && html !== '' ? `<a href="${link.html}" target="_blank" style="color:${styles.desktop.color};text-decoration:${styles.desktop.textDecoration ?? 'none'};">${html}</a>` : html
  }

  /** On a phone a link must follow the colour of the text around it. */
  private textClass(styles: ComputedMailStyles): string {
    const css = this.changed(styles, TEXT)
    if (css === '') return ''
    return this.onPhone(css, styles.mobile.color === styles.desktop.color ? [] : [[' a', `color:${styles.mobile.color};`]])
  }

  private text({ node, styles }: Item, place: Place): Block {
    const words = this.words(textOf(node))
    if (words.text === '') return { html: '', text: '' }
    this.checkReadable(node, styles)
    const tag = /^h[1-6]$/.test(mailTag(node)) ? mailTag(node) : 'p'
    return {
      html: `<${tag}${this.attr(this.textClass(styles))} style="margin:0;${this.textCss(styles)}">${this.linkAround(words.html, place.link, styles)}</${tag}>`,
      text: words.text,
    }
  }

  private list({ node, styles }: Item, place: Place): Block {
    this.checkReadable(node, styles)
    const ordered = node.props.listType === 'ordered'
    const items = String(node.props.items ?? '').split('\n').filter((item) => item.trim() !== '').map((item) => {
      const words = this.words(item)
      return { ...words, html: this.linkAround(words.html, place.link, styles) }
    })
    if (items.length === 0) return { html: '', text: '' }
    const marked = styles.desktop.listStyleType !== 'none'
    const text = items.map((item, at) => `${marked ? (ordered ? `${at + 1}. ` : '- ') : ''}${item.text}`).join('\n')
    const css = `${this.textCss(styles)}`
    const name = this.attr(this.textClass(styles))
    if (!marked) return { html: `<p${name} style="margin:0;${css}">${items.map((item) => item.html).join('<br>')}</p>`, text }
    const tag = ordered ? 'ol' : 'ul'
    return {
      html: `<${tag}${name} style="margin:0;padding:0;list-style-type:${styles.desktop.listStyleType};${css}">${items.map((item) => `<li>${item.html}</li>`).join('')}</${tag}>`,
      text,
    }
  }

  /** A list whose items are elements of their own, when it shows bullets or numbers. */
  private markedList(node: PageNode, items: readonly Item[], styles: ComputedMailStyles, place: Place): Block | null {
    const tag = mailTag(node)
    if ((tag !== 'ul' && tag !== 'ol') || items.length === 0 || items.some((item) => mailTag(item.node) !== 'li' || item.styles.desktop.listStyleType === 'none')) return null
    const blocks = items.map((item, at) => {
      const inner = this.items(item.node, item.styles)
      const room = this.place(innerWidth(item.styles.desktop, place.width), innerWidth(item.styles.mobile, place.phone), place.link)
      const box = this.box(item.styles)
      const hiding = this.hiding(item.styles, 'list-item')
      const block = inner.every((child) => child.inline)
        ? this.runs(inner, item.styles, place)
        : this.table(this.flow(inner, item.styles, room))
      const [top, , bottom] = sides(item.styles.desktop, 'margin')
      return {
        html: `<li${this.attr(this.textClass(item.styles), box.names, hiding.name)} style="${hiding.css}${box.needed ? box.css : ''}margin:${top}px 0 ${bottom}px;${this.textCss(item.styles)}">${block.html}</li>`,
        text: `${tag === 'ol' ? `${at + 1}. ` : '- '}${block.text}`,
      }
    })
    return {
      html: `<${tag} style="margin:0;padding:0;list-style-type:${items[0].styles.desktop.listStyleType};${this.textCss(styles)}">${blocks.map((block) => block.html).join('')}</${tag}>`,
      text: blocks.map((block) => block.text).join('\n'),
    }
  }

  /** A button, or a link that is a block of its own. Its padding is part of what can be clicked. */
  private anchorBox({ node, styles }: Item, place: Place): Block {
    const isButton = node.moduleId === 'base.button'
    const words = this.words(textOf(node))
    const what = isButton ? 'button' : 'link'
    if (words.text === '') this.issue('error', node, isButton ? 'A button has no label.' : 'A link has no words.')
    const address = this.address(node, node.props.href, `The ${what} "${words.text || 'without words'}"`)
    this.checkReadable(node, styles)
    const { desktop } = styles
    const width = this.widthOf(styles, place)
    const full = !place.fit || width.limited
    const color = background(desktop)
    const pads = padding(sides(desktop, 'padding'))
    const mobile = this.changedClass(styles, [...PADDING, ...TEXT])
    const mobileBox = this.changedClass(styles, [...BORDER, ...CORNERS, 'backgroundColor'])
    const link =
      `<a href="${address?.html ?? '#'}" target="_blank"${this.attr(mobile)} style="display:${full ? 'block' : 'inline-block'};${pads}` +
      `${this.textCss(styles)}mso-padding-alt:0;">${words.html}</a>`
    const text = address ? `${words.text} (${address.text})` : words.text
    const table =
      `${TABLE}${full ? ' width="100%"' : alignment(place.align)} style="border-collapse:separate;${full ? 'width:100%;' : ''}"><tr>` +
      `<td align="${desktop.textAlign}"${this.attr(mobileBox)}${color ? ` bgcolor="${color}"` : ''} style="${color ? `background-color:${color};` : ''}` +
      `${borderCss(desktop)}${roundedCss(desktop)}mso-padding-alt:${pads.slice('padding:'.length)}">${link}</td></tr></table>`
    const plain = !hasBox(desktop) && mobileBox === ''
    return { html: this.limit(plain ? link : table, styles, place, width), text }
  }

  private picture(node: PageNode): MailPicture | undefined {
    return this.pictures?.[String(node.props.src ?? '')]
  }

  /** Its description: written on the element, or else the one in the media library. */
  private alt(node: PageNode): string {
    const attributes = node.props.htmlAttributes
    const own = isRecord(attributes) ? attributes.alt : undefined
    return String(own ?? this.picture(node)?.alt ?? '').replace(/\s+/g, ' ')
  }

  /** How wide a picture is before anything holds it back, when that is known. */
  protected pictureWidth({ node, styles }: Item): number | null {
    if (node.moduleId !== 'base.image') return null
    const picture = this.picture(node)
    const height = mailPixels(styles.desktop.height)
    if (height !== null) return picture?.width && picture.height ? Math.round((height * picture.width) / picture.height) : null
    return null
  }

  private image(item: Item, place: Place, line?: Line): Block {
    const { node, styles } = item
    const written = String(node.props.src ?? '').trim()
    if (written === '') {
      this.issue('error', node, 'An image has no picture.')
      return { html: '', text: '' }
    }
    const src = resolveAddress(written, this.filling, false)
    if (src === '#') {
      this.issue('error', node, 'An image has no usable address. Its file must be on this site or start with https://.')
      return { html: '', text: '' }
    }
    if (/\.(svg|avif)(\?|$)/i.test(src)) {
      this.issue('error', node, 'Mail clients do not show SVG or AVIF images. Use a PNG or JPEG.')
    } else if (/\.webp(\?|$)/i.test(src)) {
      this.issue('warning', node, 'Outlook on Windows does not show WebP images. A PNG or JPEG shows everywhere.')
    }
    const picture = this.picture(node)
    const alt = this.words(this.alt(node), line)
    if (alt.text === '' && this.pictures && !isDecorative(node)) {
      this.issue('warning', node, 'An image has no description. Many readers see only that until they load images. Write one in the media library.')
    }
    const { desktop } = styles
    const height = mailPixels(desktop.height)
    const known = this.pictureWidth(item)
    const wanted = place.measured ? place.width : length(desktop.width, place.width)
    const natural = height !== null ? known : (picture?.width ?? null)
    const most = length(desktop.maxWidth, place.width) ?? place.width
    const shown = Math.round(Math.min(place.width, most, wanted ?? (place.stretch ? place.width : (natural ?? place.width))))
    // Only the height is known: the picture finds its own width.
    const byHeight = height !== null && wanted === null
    const share = desktop.width?.endsWith('%') && !place.measured ? desktop.width : '100%'
    const cap = mailPixels(desktop.maxWidth) === null ? '100%' : desktop.maxWidth
    const size = byHeight
      ? `width:auto;height:${height}px;max-width:100%;`
      : `${place.fit ? `width:${shown}px;max-width:100%;` : `width:100%;max-width:${shown}px;`}height:${height !== null ? `${height}px` : 'auto'};`
    // The cap in pixels is the size on a desktop: in a column that is wider on a phone, the picture grows with it.
    const grows = !byHeight && mailPixels(desktop.width) === null && (natural === null || natural > shown || place.stretch)
    const onPhone = (place.measuredPhone ? '' : this.widthClass(styles, 'auto')) || (grows ? this.onPhone(`width:${share};max-width:${cap};`) : '')
    const heightClass = this.changedClass(styles, ['height'])
    // In a table of its own, the table has the width and the picture fills it.
    const alone = place.align !== 'left' && (shown < place.width || byHeight)
    const inside = alone && onPhone ? this.onPhone('width:100%;max-width:100%;') : onPhone
    const img =
      `<img src="${escapeHtml(src)}" alt="${alt.html.replace(/<br>/g, ' ')}"${byHeight && known === null ? '' : ` width="${shown}"`}${height !== null ? ` height="${height}"` : ''}${this.attr(inside, heightClass)} ` +
      `style="display:${line ? 'inline-block' : 'block'};${size}border:0;outline:none;${borderCss(desktop)}${roundedCss(desktop)}${mailCss(desktop, ['fontFamily', 'fontSize', 'color'])}">`
    const linked = place.link ? `<a href="${place.link.html}" target="_blank" style="text-decoration:none;">${img}</a>` : img
    if (!alone) return { html: linked, text: alt.text }
    const html = `${TABLE}${byHeight ? '' : ` width="${shown}"`}${alignment(place.align)}${this.attr(onPhone)} style="${byHeight || place.fit ? '' : `width:100%;max-width:${shown}px;`}margin:${MARGINS_OF_TABLE[place.align]};"><tr><td>${linked}</td></tr></table>`
    return { html, text: alt.text }
  }

  // ─── Lines of text ───────────────────────────────────────────────────────

  private paragraph(items: readonly Item[], styles: ComputedMailStyles, place: Place): Block {
    const { html, text } = this.runs(items, styles, place)
    return { html: `<p${this.attr(this.textClass(styles))} style="margin:0;${this.textCss(styles)}">${html}</p>`, text: text.trim() }
  }

  private runs(items: readonly Item[], styles: ComputedMailStyles, place: Place): Block {
    const line: Line = { flat: items.map((item) => this.written(item)).join(''), at: 0, filled: '' }
    const parts = items.map((item) => this.run(item, styles, line, { ...place, fit: true, align: 'left', alignPhone: 'left' }))
    // The backstop: the whole line, as it will be sent.
    unmark(line.filled)
    return { html: parts.map((part) => part.html).join(''), text: joinText(parts).text }
  }

  /** The words of an element in a line, before values are put in. */
  protected written({ node, styles }: Item): string {
    if (mailTag(node) === 'br') return '\n'
    if (node.moduleId === 'base.image') return setEscapedBracesAside(this.alt(node))
    if (node.moduleId !== 'base.container' && node.children.length === 0) return setEscapedBracesAside(textOf(node))
    return this.items(node, styles).map((child, at, all) => `${breaksBefore(all, at) ? '\n' : ''}${this.written(child)}`).join('')
  }

  private lineBreak(line: Line): Block {
    line.at += 1
    line.filled += '\n'
    return { html: '<br>', text: '\n' }
  }

  private run(item: Item, around: ComputedMailStyles, line: Line, place: Place): Block {
    const { node, styles } = item
    if (mailTag(node) === 'br') return this.lineBreak(line)
    if (node.moduleId === 'base.image') return this.image(item, place, line)
    if (mailTag(node) === 'none') {
      const words = this.words(textOf(node), line)
      return { ...words, html: this.linkAround(words.html, place.link, around) }
    }
    const isAnchor = node.moduleId === 'base.link' || node.moduleId === 'base.button'
    const inner = node.children.length > 0
      ? this.items(node, styles).flatMap((child, at, all) => [...(breaksBefore(all, at) ? [this.lineBreak(line)] : []), this.run(child, styles, line, isAnchor ? { ...place, link: null } : place)])
      : node.moduleId === 'base.container' ? [] : [this.words(textOf(node), line)]
    const words = { html: inner.map((part) => part.html).join(''), ...joinText(inner) }
    const names = TEXT.filter((name) => name !== 'textAlign' && name !== 'lineHeight' && (styles.desktop[name] !== around.desktop[name] || styles.mobile[name] !== around.mobile[name]))
    const [top, right, bottom, left] = sides(styles.desktop, 'margin')
    const color = background(styles.desktop)
    const css =
      mailCss(styles.desktop, isAnchor ? [...new Set([...names, 'color', 'textDecoration'])] : names) +
      (color ? `background-color:${color};` : '') +
      (hasBox(styles.desktop) ? `${styles.desktop.display === 'inline' ? '' : 'display:inline-block;'}${padding(sides(styles.desktop, 'padding'))}${borderCss(styles.desktop)}${roundedCss(styles.desktop)}` : '') +
      (top + right + bottom + left > 0 ? `margin:${top}px ${right}px ${bottom}px ${left}px;` : '')
    const hiding = this.hiding(styles, 'inline')
    const classes = this.attr(this.changedClass(styles, isAnchor ? [...names, 'color'] : names), hiding.name)
    const attributes = `${classes}${hiding.css || css ? ` style="${hiding.css}${css}"` : ''}`
    if (isAnchor) {
      if (words.html === '') this.issue('error', node, 'A link has no words.')
      const address = this.address(node, node.props.href, `The link "${words.text.trim() || 'without words'}"`)
      return { html: `<a href="${address?.html ?? '#'}" target="_blank"${attributes}>${words.html}</a>`, text: address && address.text !== words.text.trim() ? withAddress(words.text, address) : words.text, addressed: address !== null }
    }
    const kept = KEPT_INLINE_TAGS.has(mailTag(node)) ? mailTag(node) : 'span'
    const html = attributes === '' && kept === 'span' ? words.html : `<${kept}${attributes}>${words.html}</${kept}>`
    // A link around several elements is around each of them already.
    return { ...words, html: node.children.length > 0 || words.html === '' ? html : this.linkAround(html, place.link, styles) }
  }

  // ─── The whole email ─────────────────────────────────────────────────────

  compile(subject: string, preheader: string): { html: string; text: string; preheader: string } {
    const root = this.design.tree.nodes[this.design.tree.rootNodeId]
    const styles = computeMailStyles(this.design, root, null, this.dropped)
    const body = this.layout(root, styles, this.place(MAIL_DESKTOP_WIDTH, MAIL_PHONE_WIDTH, null))
    if (root.children.length === 0) this.issue('error', root, 'This email is empty.')
    const color = background(styles.desktop) ?? '#ffffff'
    const mobile = this.changedClass(styles, PADDING)
    const hidden = this.words(preheader)
    if (this.dropped.size > 0) {
      this.issue('warning', root, `Some styles do not work in email and were left out: ${[...this.dropped].sort().join(', ')}.`)
    }
    const html =
      '<!doctype html><html xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office"><head>' +
      '<meta charset="utf-8"><meta http-equiv="X-UA-Compatible" content="IE=edge">' +
      '<meta name="viewport" content="width=device-width,initial-scale=1">' +
      '<meta name="x-apple-disable-message-reformatting">' +
      '<meta name="format-detection" content="telephone=no,date=no,address=no,email=no,url=no">' +
      '<meta name="color-scheme" content="light only"><meta name="supported-color-schemes" content="light only">' +
      `<title>${escapeHtml(unmark(subject))}</title>` +
      '<!--[if mso]><xml><o:OfficeDocumentSettings><o:AllowPNG/><o:PixelsPerInch>96</o:PixelsPerInch></o:OfficeDocumentSettings></xml><![endif]-->' +
      '<style>:root{color-scheme:light only;}body{margin:0;padding:0;-webkit-text-size-adjust:100%;-ms-text-size-adjust:100%;}' +
      'table,td{mso-table-lspace:0pt;mso-table-rspace:0pt;}img{-ms-interpolation-mode:bicubic;}</style>' +
      // On its own, so nothing an author styled can take the block above down with it.
      `<style>@media ${MAIL_MOBILE_QUERY}{${this.phoneRules()}}</style>` +
      `</head><body style="margin:0;padding:0;background-color:${color};">` +
      (hidden.text === ''
        ? ''
        : `<div style="display:none;max-height:0;max-width:0;overflow:hidden;opacity:0;font-size:1px;line-height:1px;color:${color};mso-hide:all;">` +
          `${hidden.html}${'&nbsp;&#8204;'.repeat(Math.max(0, 100 - hidden.text.length))}</div>`) +
      `${TABLE} width="100%" bgcolor="${color}" style="width:100%;background-color:${color};"><tr>` +
      `<td${this.attr(mobile)} style="${padding(sides(styles.desktop, 'padding'))}${this.textCss(styles)}">${body.html}</td></tr></table></body></html>`
    return { html, text: body.text, preheader: hidden.text }
  }
}

function tidy(text: string): string {
  return text.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim()
}

/** Gmail cuts an email off at about 102 KB. */
export const MAIL_CLIP_BYTES = 102_000
const MAIL_CLIP_WARNING_BYTES = 85_000

/** Render a design with values: the same result a text email gives, and what its author should know. */
export function renderMailDesign(
  content: { key?: string; subject: string; preheader: string; design: MailDesign; variables?: readonly MailTemplateVariable[]; pictures?: MailPictures },
  variables: MailVariables,
  track?: (address: string) => string,
): RenderedMailDesign {
  const filling = createFilling({ variables: content.variables, strict: isPluginMailTemplateKey(content.key), ownAddresses: true }, variables, track)
  const subject = singleLine(unmark(fill(singleLine(setEscapedBracesAside(content.subject)), filling)))
  const compiler = new Compiler(content.design, filling, content.pictures)
  const { html, text, preheader } = compiler.compile(subject, singleLine(content.preheader))
  const issues = compiler.issues
  const bytes = new TextEncoder().encode(html).length
  if (bytes > MAIL_CLIP_WARNING_BYTES) {
    issues.push({
      level: 'warning',
      nodeId: null,
      message:
        bytes > MAIL_CLIP_BYTES
          ? `This email is ${Math.round(bytes / 1000)} KB. Gmail cuts emails off at 102 KB, and the unsubscribe link may be in the part that is cut.`
          : `This email is ${Math.round(bytes / 1000)} KB. Gmail cuts emails off at 102 KB.`,
    })
  }
  return {
    subject: restoreEscapedBraces(subject),
    preheader: restoreEscapedBraces(preheader),
    html: restoreEscapedBraces(html),
    text: restoreEscapedBraces(tidy(text)),
    refused: [...filling.refused],
    missing: [...filling.missing],
    unknown: [...(filling.unknown ?? [])],
    issues,
  }
}
