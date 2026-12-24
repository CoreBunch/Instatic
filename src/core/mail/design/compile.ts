/**
 * Turns an email drawn in the canvas builder into the HTML and plain text
 * that are sent.
 *
 * Mail clients are not browsers: Outlook on Windows lays out with Word, and
 * many clients drop `<style>`. So the output is nested tables with every
 * style inline, columns are the "fluid hybrid" kind (they wrap on a phone
 * even without media queries, with a fixed table for Outlook), and the one
 * `<style>` block only refines it. No flex, grid, variables or relative
 * units ever reach the output.
 *
 * Values are put in by `filling.ts`, block by block, so the rules about
 * where a value may go are the same as for a text email.
 */
import { escapeHtml } from '@core/publisher'
import { renderMarkdownToHtml } from '@core/markdown/renderMarkdown'
import { sanitizeToFragment } from '@core/sanitize'
import type { PageNode } from '@core/page-tree'
import {
  createFilling,
  fill,
  fillPieces,
  isPluginMailTemplateKey,
  MAIL_BODY_CONFIG,
  MailRendererUnavailableError,
  readTree,
  resolveAddress,
  restoreEscapedBraces,
  setEscapedBracesAside,
  singleLine,
  trackedAddress,
  unmark,
  type Filling,
  type MailVariables,
} from '../filling'
import type { MailTemplateVariable } from '../schemas'
import type { RenderedMail } from '../templates'
import type { MailDesign } from './schema'
import {
  computeMailStyles,
  MAIL_CONTENT_WIDTH,
  MAIL_MOBILE_QUERY,
  mailCss,
  mailPixels,
  type ComputedMailStyles,
  type MailStyles,
} from './styles'

/** Something about a design worth telling its author. An `error` stops it from being sent. */
export interface MailDesignIssue {
  level: 'error' | 'warning'
  message: string
  /** The element it is about, so the builder can select it. */
  nodeId: string | null
}

export interface RenderedMailDesign extends RenderedMail {
  issues: MailDesignIssue[]
}

const TEXT = [
  'font-family', 'font-size', 'font-weight', 'font-style', 'line-height', 'letter-spacing',
  'text-align', 'text-decoration', 'text-transform', 'color',
].map(camel)
const PADDING = ['paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft']
const SIDES = ['Top', 'Right', 'Bottom', 'Left'] as const
const BORDER = SIDES.flatMap((side) => [`border${side}Width`, `border${side}Style`, `border${side}Color`])
const CORNERS = ['borderTopLeftRadius', 'borderTopRightRadius', 'borderBottomLeftRadius', 'borderBottomRightRadius']
const TABLE = '<table role="presentation" cellspacing="0" cellpadding="0" border="0"'

function camel(name: string): string {
  return name.replace(/-([a-z])/g, (_whole, letter: string) => letter.toUpperCase())
}

const px = (styles: MailStyles, name: string) => mailPixels(styles[name]) ?? 0

/** The border of an element as inline CSS: only sides that are drawn. */
function borderCss(styles: MailStyles): string {
  let css = ''
  for (const side of SIDES) {
    const width = px(styles, `border${side}Width`)
    const line = styles[`border${side}Style`]
    if (width > 0 && line && line !== 'none') {
      css += `border-${side.toLowerCase()}:${width}px ${line} ${styles[`border${side}Color`] ?? styles.color ?? '#000000'};`
    }
  }
  return css
}

function borderWidth(styles: MailStyles, side: 'Left' | 'Right'): number {
  const line = styles[`border${side}Style`]
  return line && line !== 'none' ? px(styles, `border${side}Width`) : 0
}

const background = (styles: MailStyles) =>
  styles.backgroundColor && styles.backgroundColor !== 'transparent' ? styles.backgroundColor : null

interface Block {
  /** Rows of the table the block sits in. */
  html: string
  text: string
}

class Compiler {
  readonly issues: MailDesignIssue[] = []
  readonly filling: Filling
  private readonly design: MailDesign
  private readonly dropped = new Set<string>()
  private readonly mobileRules: string[] = []
  private classCount = 0

  constructor(design: MailDesign, filling: Filling) {
    this.design = design
    this.filling = filling
  }

  private issue(level: MailDesignIssue['level'], node: PageNode, message: string): void {
    this.issues.push({ level, message, nodeId: node.id })
  }

  /** A class carrying what differs on a phone for these properties, or no attribute at all. */
  private mobileClass(styles: ComputedMailStyles, names: readonly string[], rename: Record<string, string> = {}): string {
    let css = ''
    for (const name of names) {
      const value = styles.mobile[name]
      if (value !== undefined && value !== styles.desktop[name]) {
        css += mailCss({ [rename[name] ?? name]: value }, [rename[name] ?? name]).replace(/;$/, ' !important;')
      }
    }
    return css === '' ? '' : this.addMobileRule(css)
  }

  /** The same for an element that holds words: links have a colour of their own, which must follow. */
  private mobileText(styles: ComputedMailStyles): string {
    const name = this.mobileClass(styles, TEXT)
    if (styles.mobile.color && styles.mobile.color !== styles.desktop.color) {
      this.mobileRules.push(`.${name} a{color:${styles.mobile.color} !important;}`)
    }
    return name
  }

  private addMobileRule(css: string): string {
    this.classCount += 1
    const name = `m${this.classCount}`
    this.mobileRules.push(`.${name}{${css}}`)
    return name
  }

  private attr(...classes: string[]): string {
    const names = classes.filter(Boolean)
    return names.length > 0 ? ` class="${names.join(' ')}"` : ''
  }

  /** A plain text with its values in, for the HTML (escaped) and the text part. */
  private words(value: unknown): { html: string; text: string } {
    const text = unmark(fill(setEscapedBracesAside(String(value ?? '')).trim(), this.filling))
    return { html: escapeHtml(text).replace(/\r?\n/g, '<br>'), text }
  }

  /** A link's address for the HTML and for the text part, or null (with an issue) when it is not one. */
  private address(node: PageNode, written: unknown, what: string): { html: string; text: string } | null {
    const raw = String(written ?? '').trim()
    if (raw === '') {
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

  /**
   * One row holding `inner`. An element's margins become the padding of this
   * outer cell (mail clients agree on padding, never on margins); its own
   * box, when it has one, is a table inside.
   */
  private row(node: PageNode, styles: ComputedMailStyles, inner: string, align?: string): string {
    const { desktop } = styles
    const hidden = node.props.hideOnPhone === true ? this.addMobileRule('display:none !important;') : ''
    const spacing = this.mobileClass(styles, ['marginTop', 'marginBottom'], { marginTop: 'paddingTop', marginBottom: 'paddingBottom' })
    const css = `padding:${px(desktop, 'marginTop')}px 0 ${px(desktop, 'marginBottom')}px;`
    return `<tr${this.attr(hidden)}><td${this.attr(spacing)}${align ? ` align="${align}"` : ''} style="${css}">${inner}</td></tr>`
  }

  /** The element's own box, when it has a background, border or padding. */
  private box(styles: ComputedMailStyles, inner: string, extraCss = ''): string {
    const { desktop } = styles
    const fillColor = background(desktop)
    const padding = PADDING.map((name) => px(desktop, name))
    const border = borderCss(desktop)
    const mobile = this.mobileClass(styles, [...PADDING, ...BORDER, ...CORNERS, 'backgroundColor'])
    const rounded = CORNERS.some((corner) => px(desktop, corner) > 0)
    const css =
      `padding:${padding.map((value) => `${value}px`).join(' ')};` +
      (fillColor ? `background-color:${fillColor};` : '') +
      border +
      (rounded ? mailCss(desktop, CORNERS) : '') +
      extraCss
    if (!mobile && !fillColor && !border && padding.every((value) => value === 0)) return inner
    return (
      `${TABLE} width="100%" style="width:100%;border-collapse:separate;"><tr>` +
      `<td${this.attr(mobile)}${fillColor ? ` bgcolor="${fillColor}"` : ''} style="${css}">${inner}</td></tr></table>`
    )
  }

  private innerWidth(styles: MailStyles, width: number): number {
    return Math.max(
      40,
      width - px(styles, 'paddingLeft') - px(styles, 'paddingRight') - borderWidth(styles, 'Left') - borderWidth(styles, 'Right'),
    )
  }

  private children(node: PageNode, styles: ComputedMailStyles, width: number): Block {
    const blocks = node.children
      .map((id) => this.design.tree.nodes[id])
      .filter((child) => !child.hidden)
      .map((child) => this.block(child, styles, width))
    return { html: blocks.map((block) => block.html).join(''), text: blocks.map((block) => block.text).filter(Boolean).join('\n\n') }
  }

  private block(node: PageNode, parent: ComputedMailStyles, width: number): Block {
    const styles = computeMailStyles(this.design, node, parent, this.dropped)
    switch (node.moduleId) {
      case 'email.section': return this.section(node, styles, width)
      case 'email.columns': return this.columns(node, styles, width)
      case 'email.heading': return this.heading(node, styles)
      case 'email.text': return this.text(node, styles)
      case 'email.button': return this.button(node, styles)
      case 'email.image': return this.image(node, styles, width)
      case 'email.divider': return this.divider(node, styles)
      case 'email.spacer': return this.spacer(node, styles)
      case 'email.links': return this.links(node, styles)
      default: return this.children(node, styles, width)
    }
  }

  private section(node: PageNode, styles: ComputedMailStyles, width: number): Block {
    const own = Math.min(width, mailPixels(styles.desktop.maxWidth) ?? MAIL_CONTENT_WIDTH)
    const body = this.children(node, styles, this.innerWidth(styles.desktop, own))
    if (node.children.length === 0) this.issue('warning', node, 'A section is empty.')
    const inner =
      `<!--[if mso]>${TABLE} width="${own}" align="center"><tr><td><![endif]-->` +
      `${TABLE} width="100%" align="center" style="width:100%;max-width:${own}px;margin:0 auto;"><tr><td>` +
      this.box(styles, `${TABLE} width="100%" style="width:100%;">${body.html || '<tr><td></td></tr>'}</table>`) +
      '</td></tr></table><!--[if mso]></td></tr></table><![endif]-->'
    return { html: this.row(node, styles, inner, 'center'), text: body.text }
  }

  private columns(node: PageNode, styles: ComputedMailStyles, width: number): Block {
    const cells = node.children.map((id) => this.design.tree.nodes[id]).filter((child) => !child.hidden)
    if (cells.length === 0) {
      this.issue('warning', node, 'A row of columns is empty.')
      return { html: '', text: '' }
    }
    const shares = columnShares(String(node.props.layout ?? ''), cells.length)
    const gap = Math.min(80, Math.max(0, Number(node.props.gap ?? 24) || 0))
    const stack = node.props.stack !== false
    const valign = node.props.align === 'middle' || node.props.align === 'bottom' ? node.props.align : 'top'
    const inner = this.innerWidth(styles.desktop, width)
    const free = inner - gap * (cells.length - 1)
    const total = shares.reduce((sum, share) => sum + share, 0)
    let used = 0
    const parts = cells.map((cell, index) => {
      const last = index === cells.length - 1
      const content = last ? inner - used : Math.floor((free * shares[index]) / total) + (index > 0 ? gap : 0)
      used += content
      const cellStyles = computeMailStyles(this.design, cell, styles, this.dropped)
      const contentWidth = this.innerWidth(cellStyles.desktop, content - (index > 0 ? gap : 0))
      const body = this.children(cell, cellStyles, contentWidth)
      const table = this.box(cellStyles, `${TABLE} width="100%" style="width:100%;">${body.html || '<tr><td></td></tr>'}</table>`)
      return { width: content, left: index > 0 ? gap : 0, html: table, text: body.text }
    })
    const html = stack
      ? `<!--[if mso]>${TABLE} width="${inner}"><tr><![endif]-->` +
        parts
          .map(
            (part) =>
              `<!--[if mso]><td width="${part.width}" valign="${valign}"><![endif]-->` +
              `<div class="col" style="display:inline-block;width:100%;max-width:${part.width}px;vertical-align:${valign};font-size:16px;">` +
              `${TABLE} width="100%" style="width:100%;"><tr><td${part.left > 0 ? ' class="gap"' : ''} style="padding:0 0 0 ${part.left}px;">${part.html}</td></tr></table>` +
              '</div><!--[if mso]></td><![endif]-->',
          )
          .join('') +
        '<!--[if mso]></tr></table><![endif]-->'
      : `${TABLE} width="100%" style="width:100%;"><tr>` +
        parts
          .map((part) => `<td width="${part.width}" valign="${valign}" style="width:${Math.round((part.width / inner) * 100)}%;padding:0 0 0 ${part.left}px;">${part.html}</td>`)
          .join('') +
        '</tr></table>'
    // The spaces between inline-block columns would push the last one down: no font size, no space.
    const holder = stack ? `<div style="font-size:0;text-align:left;">${html}</div>` : html
    return { html: this.row(node, styles, this.box(styles, holder)), text: parts.map((part) => part.text).filter(Boolean).join('\n\n') }
  }

  /** Text styles always go on the element that holds the words: Word does not pass them down. */
  private textCss(styles: ComputedMailStyles): string {
    return `${mailCss(styles.desktop, TEXT)}mso-line-height-rule:exactly;`
  }

  private checkReadable(node: PageNode, styles: ComputedMailStyles): void {
    if (px(styles.mobile, 'fontSize') < 12) this.issue('warning', node, 'Text smaller than 12px is hard to read on a phone.')
  }

  private heading(node: PageNode, styles: ComputedMailStyles): Block {
    const words = this.words(node.props.text)
    if (words.text === '') {
      this.issue('warning', node, 'A heading is empty.')
      return { html: '', text: '' }
    }
    const level = /^h[1-3]$/.test(String(node.props.level)) ? String(node.props.level) : 'h2'
    const mobile = this.mobileText(styles)
    const tag = `<${level}${this.attr(mobile)} style="margin:0;${this.textCss(styles)}">${words.html}</${level}>`
    return { html: this.row(node, styles, this.box(styles, tag)), text: words.text }
  }

  private text(node: PageNode, styles: ComputedMailStyles): Block {
    const source = String(node.props.text ?? '')
    if (source.trim() === '') {
      this.issue('warning', node, 'A text block is empty.')
      return { html: '', text: '' }
    }
    this.checkReadable(node, styles)
    const body = sanitizeToFragment(renderMarkdownToHtml(setEscapedBracesAside(source)), MAIL_BODY_CONFIG)
    if (!body) throw new MailRendererUnavailableError()
    const text = fillPieces(readTree(body, this.filling), this.filling)
    for (const link of Array.from(body.querySelectorAll('a[href="#"]'))) {
      this.issue('error', node, `The link "${(link.textContent ?? '').trim() || 'without words'}" has no usable address.`)
    }
    const holder = body.ownerDocument.createElement('div')
    holder.appendChild(body)
    styleRichText(holder, styles.desktop)
    const mobile = this.mobileText(styles)
    const inner =
      `${TABLE} width="100%" style="width:100%;"><tr><td${this.attr(mobile)} style="${this.textCss(styles)}">` +
      `${holder.innerHTML}</td></tr></table>`
    return { html: this.row(node, styles, this.box(styles, inner)), text: tidy(text) }
  }

  private button(node: PageNode, styles: ComputedMailStyles): Block {
    const words = this.words(node.props.label)
    if (words.text === '') this.issue('error', node, 'A button has no label.')
    const address = this.address(node, node.props.href, `The button "${words.text || 'without a label'}"`)
    const { desktop } = styles
    const color = background(desktop)
    const align = node.props.align === 'center' || node.props.align === 'right' ? node.props.align : 'left'
    const full = node.props.align === 'full'
    const padding = PADDING.map((name) => `${px(desktop, name)}px`).join(' ')
    const mobile = this.mobileClass(styles, [...PADDING, ...TEXT])
    const mobileBox = this.mobileClass(styles, [...BORDER, ...CORNERS, 'backgroundColor'])
    const link =
      `<a href="${address?.html ?? '#'}" target="_blank"${this.attr(mobile)} style="display:${full ? 'block' : 'inline-block'};padding:${padding};` +
      `${this.textCss(styles)}${desktop.textDecoration ? '' : 'text-decoration:none;'}mso-padding-alt:0;">${words.html}</a>`
    const html =
      `${TABLE}${full ? ' width="100%"' : ''} align="${full ? 'center' : align}" style="border-collapse:separate;${full ? 'width:100%;' : ''}"><tr>` +
      `<td align="center"${this.attr(mobileBox)}${color ? ` bgcolor="${color}"` : ''} style="${color ? `background-color:${color};` : ''}` +
      `${borderCss(desktop)}${mailCss(desktop, CORNERS)}mso-padding-alt:${padding};">${link}</td></tr></table>`
    return { html: this.row(node, styles, html, full ? 'center' : align), text: address ? `${words.text} (${address.text})` : words.text }
  }

  private image(node: PageNode, styles: ComputedMailStyles, width: number): Block {
    const written = String(node.props.src ?? '').trim()
    if (written === '') {
      this.issue('error', node, 'An image block has no image.')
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
    const alt = this.words(node.props.decorative === true ? '' : node.props.alt)
    if (alt.text === '' && node.props.decorative !== true) {
      this.issue('warning', node, 'An image has no description. Many readers see only that until they load images.')
    }
    const wanted = styles.desktop.width ?? '100%'
    const shown = Math.min(width, wanted.endsWith('%') ? Math.round((width * parseFloat(wanted)) / 100) : (mailPixels(wanted) ?? width))
    const align = node.props.align === 'left' || node.props.align === 'right' ? node.props.align : 'center'
    // The cap in pixels is the size on a desktop: on a phone the share counts again, of a column that may be wider there.
    const wantedOnPhone = styles.mobile.width ?? '100%'
    const mobile = this.addMobileRule(`max-width:${wantedOnPhone} !important;`)
    const img =
      `<img src="${escapeHtml(src)}" alt="${alt.html.replace(/<br>/g, ' ')}" width="${shown}" class="img" ` +
      `style="display:block;width:100%;max-width:${shown}px;height:auto;border:0;outline:none;${borderCss(styles.desktop)}${mailCss(styles.desktop, CORNERS)}` +
      `${mailCss(styles.desktop, ['fontFamily', 'fontSize', 'color'])}">`
    const href = String(node.props.href ?? '').trim()
    const address = href === '' ? null : this.address(node, href, 'An image link')
    const inner = address ? `<a href="${address.html}" target="_blank" style="text-decoration:none;">${img}</a>` : img
    const html = `${TABLE} align="${align}" width="${shown}"${this.attr(mobile)} style="width:100%;max-width:${shown}px;"><tr><td>${inner}</td></tr></table>`
    return { html: this.row(node, styles, html, align), text: address ? `${alt.text || 'Image'} (${address.text})` : alt.text }
  }

  private divider(node: PageNode, styles: ComputedMailStyles): Block {
    const line = borderCss(styles.desktop) || 'border-top:1px solid #e4e4e7;'
    const mobile = this.mobileClass(styles, BORDER)
    const html = `${TABLE} width="100%" style="width:100%;"><tr><td${this.attr(mobile)} style="${line}font-size:0;line-height:0;">&nbsp;</td></tr></table>`
    return { html: this.row(node, styles, html), text: '---' }
  }

  private spacer(node: PageNode, styles: ComputedMailStyles): Block {
    const height = Math.min(400, px(styles.desktop, 'height'))
    const mobile = this.mobileClass(styles, ['height', 'backgroundColor'])
    const color = background(styles.desktop)
    const cell =
      `${TABLE} width="100%" style="width:100%;"><tr><td${this.attr(mobile)} height="${height}"${color ? ` bgcolor="${color}"` : ''} ` +
      `style="height:${height}px;font-size:0;line-height:0;${color ? `background-color:${color};` : ''}">&nbsp;</td></tr></table>`
    return { html: this.row(node, styles, cell), text: '' }
  }

  private links(node: PageNode, styles: ComputedMailStyles): Block {
    this.checkReadable(node, styles)
    const items = parseMailLinks(String(node.props.items ?? ''))
    if (items.length === 0) this.issue('warning', node, 'A row of links is empty.')
    const shown = items.flatMap((item) => {
      const words = this.words(item.label)
      const address = this.address(node, item.href, `The link "${words.text}"`)
      return address ? [{ words, address }] : []
    })
    const { desktop } = styles
    const separator = node.props.separator === 'dot' ? '&nbsp;&nbsp;&middot;&nbsp; ' : '&nbsp;&nbsp;&nbsp; '
    const html = shown
      .map(({ words, address }) => `<a href="${address.html}" target="_blank" style="${mailCss(desktop, ['color'])}text-decoration:${desktop.textDecoration ?? 'underline'};">${words.html}</a>`)
      .join(separator)
    const mobile = this.mobileText(styles)
    const inner =
      `${TABLE} width="100%" style="width:100%;"><tr><td align="${desktop.textAlign ?? 'center'}"${this.attr(mobile)} style="${this.textCss(styles)}">${html}</td></tr></table>`
    return {
      html: this.row(node, styles, this.box(styles, inner)),
      text: shown.map(({ words, address }) => `${words.text} (${address.text})`).join('\n'),
    }
  }

  compile(subject: string, preheader: string): { html: string; text: string; preheader: string } {
    const root = this.design.tree.nodes[this.design.tree.rootNodeId]
    const styles = computeMailStyles(this.design, root, null, this.dropped)
    const body = this.children(root, styles, MAIL_CONTENT_WIDTH + 400)
    if (root.children.length === 0) this.issue('error', root, 'This email is empty.')
    // Blocks put straight on the body, outside any section, still need the content width.
    const color = background(styles.desktop) ?? '#ffffff'
    const mobile = this.mobileClass(styles, PADDING)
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
      `<style>@media ${MAIL_MOBILE_QUERY}{.col{display:block !important;max-width:100% !important;}.gap{padding:16px 0 0 0 !important;}.img{max-width:100% !important;}${this.mobileRules.join('')}}</style>` +
      `</head><body style="margin:0;padding:0;background-color:${color};">` +
      (hidden.text === ''
        ? ''
        : `<div style="display:none;max-height:0;max-width:0;overflow:hidden;opacity:0;font-size:1px;line-height:1px;color:${color};mso-hide:all;">` +
          `${hidden.html}${'&nbsp;&#8204;'.repeat(Math.max(0, 100 - hidden.text.length))}</div>`) +
      `${TABLE} width="100%" bgcolor="${color}" style="width:100%;background-color:${color};"><tr>` +
      `<td align="center"${this.attr(mobile)} style="padding:${PADDING.map((name) => `${px(styles.desktop, name)}px`).join(' ')};${this.textCss(styles)}">` +
      `${TABLE} width="100%" style="width:100%;">${body.html || '<tr><td></td></tr>'}</table></td></tr></table></body></html>`
    return { html, text: body.text, preheader: hidden.text }
  }
}

function tidy(text: string): string {
  return text.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim()
}

/** How wide each column is, relative to the others. A preset that does not fit the count means equal columns. */
export function columnShares(layout: string, count: number): number[] {
  const shares = layout.split('-').map(Number)
  return shares.length === count && shares.every((share) => Number.isInteger(share) && share > 0 && share <= 12)
    ? shares
    : Array.from({ length: count }, () => 1)
}

/** `Label | https://address`, one to a line. */
export function parseMailLinks(source: string): Array<{ label: string; href: string }> {
  return source
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      // The first bar outside braces: `{name|fallback}` holds one of its own.
      const at = line.replace(/\{[^{}]*\}/g, (variable) => 'x'.repeat(variable.length)).indexOf('|')
      return at < 0 ? { label: line, href: '' } : { label: line.slice(0, at).trim(), href: line.slice(at + 1).trim() }
    })
}

/** Inline styles for what Markdown produced inside a text block. */
function styleRichText(holder: Element, styles: MailStyles): void {
  const color = styles.color ?? '#000000'
  const css: Record<string, string> = {
    p: 'margin:0 0 12px;', ul: 'margin:0 0 12px;padding:0 0 0 24px;', ol: 'margin:0 0 12px;padding:0 0 0 24px;', li: 'margin:0 0 4px;',
    a: `color:${color};text-decoration:underline;`, h1: 'margin:0 0 12px;font-size:30px;line-height:1.25;', h2: 'margin:0 0 12px;font-size:22px;line-height:1.25;',
    h3: 'margin:0 0 12px;font-size:18px;line-height:1.25;', blockquote: 'margin:0 0 12px;padding:0 0 0 16px;border-left:3px solid #d4d4d8;',
    hr: 'border:0;border-top:1px solid #e4e4e7;margin:16px 0;', img: 'max-width:100%;height:auto;border:0;',
    code: 'font-family:Menlo,Consolas,monospace;font-size:14px;', pre: 'margin:0 0 12px;font-family:Menlo,Consolas,monospace;font-size:14px;white-space:pre-wrap;',
  }
  for (const [tag, value] of Object.entries(css)) for (const element of Array.from(holder.querySelectorAll(tag))) element.setAttribute('style', value)
  const last = holder.lastElementChild
  if (last) last.setAttribute('style', (last.getAttribute('style') ?? '').replace(/margin:0 0 12px;/, 'margin:0;'))
}

/** Gmail cuts an email off at about 102 KB. */
export const MAIL_CLIP_BYTES = 102_000
const MAIL_CLIP_WARNING_BYTES = 85_000

/** Render a design with values: the same result a text email gives, and what its author should know. */
export function renderMailDesign(
  content: { key?: string; subject: string; preheader: string; design: MailDesign; variables?: readonly MailTemplateVariable[] },
  variables: MailVariables,
  track?: (address: string) => string,
): RenderedMailDesign {
  const filling = createFilling({ variables: content.variables, strict: isPluginMailTemplateKey(content.key), ownAddresses: true }, variables, track)
  const subject = singleLine(unmark(fill(singleLine(setEscapedBracesAside(content.subject)), filling)))
  const compiler = new Compiler(content.design, filling)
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
