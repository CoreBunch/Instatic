/**
 * Flex rows and grids as tables. One that turns into a column on a phone is
 * of the "fluid hybrid" kind, which wraps there even without media queries
 * and has a fixed table for Outlook.
 */
import {
  hasBox, isBlank, marginAlign, MARGINS_OF_TABLE, NONE, NO_STYLES, own, padding, placing, px, shownDisplay, sides, TABLE, valignOf,
  type Align, type Block, type Gap, type Item, type Place, type Sides, type TableRow,
} from './box'
import { fitting, flexBasis, flexRows, gridRows, gridTracks, type Row } from './layout'
import type { ComputedMailStyles, MailStyles } from './styles'
import { MailWriter } from './writer'

export abstract class RowWriter extends MailWriter {
  /** What is in an element, without its box. */
  protected abstract content(item: Item, place: Place): Block
  /** The words of an element in a line, before values are put in. */
  protected abstract written(item: Item): string
  protected abstract box(styles: ComputedMailStyles): { needed: boolean; attributes: string; css: string; names: string }
  /** How wide a picture is before anything holds it back, when that is known. */
  protected abstract pictureWidth(item: Item): number | null

  protected flexible(all: readonly Item[], styles: ComputedMailStyles, place: Place): Block {
    const items = all.filter((item) => !isBlank(item) && item.styles.desktop.display !== 'none')
    const phoneOnly = all.filter((item) => item.styles.desktop.display === 'none')
    if (phoneOnly.length === 0) return items.length === 0 ? { html: '', text: '' } : this.arranged(items, styles, place)
    // What only a phone shows has no part in the columns of a desktop: it goes above or below them.
    const alone = (item: Item) => this.row(item, place, NONE, sides(item.styles.mobile, 'margin'))
    const first = all.findIndex((item) => items.includes(item))
    const rows = phoneOnly.map(alone)
    if (items.length === 0) return this.table(rows)
    const main: TableRow = { ...this.arranged(items, styles, place), desktop: NONE, mobile: NONE, align: 'left', alignPhone: 'left', styles: NO_STYLES }
    const above = phoneOnly.filter((item) => all.indexOf(item) < first).length
    return this.table([...rows.slice(0, above), main, ...rows.slice(above)])
  }

  private arranged(items: readonly Item[], styles: ComputedMailStyles, place: Place): Block {
    const { desktop, mobile } = styles
    const isGrid = shownDisplay(styles).endsWith('grid')
    const gap = { across: px(desktop, 'columnGap'), down: px(desktop, 'rowGap'), acrossPhone: px(mobile, 'columnGap'), downPhone: px(mobile, 'rowGap') }
    const each = items.map((item) => item.styles.desktop)
    const direction = desktop.flexDirection ?? 'row'
    const tracks = isGrid ? gridTracks(desktop, place.width, gap.across) : null
    if (isGrid ? tracks === null : direction.startsWith('column')) {
      return this.stack(direction === 'column-reverse' && !isGrid ? items.toReversed() : items, styles, gap, place)
    }
    const bases = each.map((own, at) => flexBasis(own, place.width) ?? this.pictureWidth(items[at]))
    const phone = this.onOnePhoneRow(items, styles, gap.acrossPhone, place.phone)
    const measured = bases.filter((basis): basis is number => basis !== null)
    if (!tracks && measured.length < bases.length) return this.contentRow(items, styles, gap, phone === 1, place)
    const rows = tracks ? gridRows(each, tracks, gap.across) : flexRows(each, measured, desktop, place.width, gap.across)
    const widest = Math.max(...rows.map((row) => row.columns))
    const phoneRows = this.phoneRows(items, mobile, gap.acrossPhone, place.phone)
    return this.columns(items, rows, phoneRows, styles, gap, phone ?? widest, place, isGrid)
  }

  /** How many elements share a row on a phone, or null when that is all of them. */
  private onOnePhoneRow(items: readonly Item[], { mobile }: ComputedMailStyles, gap: number, width: number): number | null {
    const display = mobile.display ?? 'block'
    if (display.endsWith('grid')) return gridTracks(mobile, width, gap)?.length ?? 1
    if (!display.endsWith('flex') || (mobile.flexDirection ?? 'row').startsWith('column')) return 1
    if (mobile.flexWrap !== 'wrap') return null
    const bases = items.map((item) => flexBasis(item.styles.mobile, width) ?? 0)
    const fit = fitting(bases, width, gap)
    return fit === items.length ? null : fit
  }

  /** The rows as a phone would lay them out, or none when it stacks them. */
  private phoneRows(items: readonly Item[], mobile: MailStyles, gap: number, width: number): Row[] {
    const each = items.map((item) => item.styles.mobile)
    if (mobile.display?.endsWith('grid')) {
      const tracks = gridTracks(mobile, width, gap)
      return tracks ? gridRows(each, tracks, gap) : []
    }
    return mobile.display?.endsWith('flex') ? flexRows(each, each.map((own) => flexBasis(own, width) ?? 0), mobile, width, gap) : []
  }

  /** One below the other: a flex column, or a grid with one column. */
  private stack(items: readonly Item[], { desktop, mobile }: ComputedMailStyles, gap: Gap, place: Place): Block {
    const isGrid = shownDisplay({ desktop, mobile }).endsWith('grid')
    const across = isGrid ? desktop.justifyItems : desktop.alignItems
    return this.table(items.map((item, at) => {
      const self = isGrid ? item.styles.desktop.justifySelf : item.styles.desktop.alignSelf
      const align = placing(own(self, across))
      const selfPhone = isGrid ? item.styles.mobile.justifySelf : item.styles.mobile.alignSelf
      const alignPhone = placing(own(selfPhone, isGrid ? mobile.justifyItems : mobile.alignItems))
      const margins = { desktop: sides(item.styles.desktop, 'margin'), mobile: sides(item.styles.mobile, 'margin') }
      if (at > 0) {
        margins.desktop[0] += gap.down
        margins.mobile[0] += gap.downPhone
      }
      const alone = align !== null || marginAlign(item.styles.desktop) !== null
      return this.row(item, { ...place, fit: alone, stretch: !alone && !isGrid, align: align ?? 'left', alignPhone: alignPhone ?? 'left' }, margins.desktop, margins.mobile)
    }))
  }

  /** Side by side, each as wide as what is in it. */
  private contentRow(items: readonly Item[], styles: ComputedMailStyles, gap: Gap, stacks: boolean, place: Place): Block {
    const { desktop, mobile } = styles
    const reversed = desktop.flexDirection === 'row-reverse'
    const justify = desktop.justifyContent ?? 'flex-start'
    const apart = justify.startsWith('space-') && items.length > 1
    const start = apart || justify === 'normal' ? 'left' : (placing(justify) ?? 'left')
    const align: Align = !reversed || start === 'center' ? start : start === 'left' ? 'right' : 'left'
    const valign = valignOf(desktop.alignItems)
    if (desktop.flexWrap === 'wrap' && !apart) return this.chips(items, align, align, gap.across, gap.down, valign, place)
    const grows = items.map((item) => Number(item.styles.desktop.flexGrow ?? 0) > 0)
    const wide = apart || grows.includes(true)
    const onPhone = placing(mobile.alignItems)
    // Outlook squeezes short words into narrow columns; where all of them fit on one line, they stay on it.
    const room = (stacks ? place.width : place.phone) - gap.across * (items.length - 1)
    const short = items.reduce((sum, item) => sum + this.lineWidth(item), 0) <= room
    const cells = items.map((item, at) => {
      const position: Align = !apart || at === 0 ? 'left' : at === items.length - 1 ? 'right' : 'center'
      const margins = { desktop: sides(item.styles.desktop, 'margin'), mobile: sides(item.styles.mobile, 'margin') }
      if (at > 0) {
        margins.desktop[3] += gap.across
        if (stacks) margins.mobile[0] += gap.downPhone
        else margins.mobile[3] += gap.acrossPhone
      }
      const basis = flexBasis(item.styles.desktop, place.width)
      const block = this.block(item, { ...place, fit: !grows[at] && basis === null, align: position, alignPhone: stacks ? (onPhone ?? 'left') : position, measured: false, measuredPhone: false })
      const stacked = stacks
        ? this.onPhone(`display:block;width:auto;${padding(margins.mobile)}text-align:${onPhone ?? 'left'};`,
            onPhone === null ? [['>table', 'width:100%;']] : [['>table', `float:none;margin:${MARGINS_OF_TABLE[onPhone]};`]])
        : this.paddingClass(margins.desktop, margins.mobile)
      const hiding = this.hiding(item.styles, stacks ? 'block' : 'table-cell')
      return {
        text: block.text,
        html: `<td${reversed ? ' dir="ltr"' : ''} valign="${valignOf(own(item.styles.desktop.alignSelf, desktop.alignItems))}"${position === 'left' ? '' : ` align="${position}"`}${grows[at] ? ' width="100%"' : ''}` +
          `${this.attr(stacked, hiding.name)} style="${hiding.css}${grows[at] ? 'width:100%;' : ''}${short && !grows[at] ? 'white-space:nowrap;' : ''}${padding(margins.desktop)}">${block.html}</td>`,
      }
    })
    const html =
      `${TABLE}${wide ? ' width="100%"' : ''}${reversed ? ' dir="rtl"' : ''}${align === 'left' ? '' : ` align="${align}"`}${this.attr(stacks ? this.onPhone('width:100%;') : '')}` +
      `${wide ? ' style="width:100%;"' : align === 'center' ? ' style="margin:0 auto;"' : ''}><tr>${cells.map((cell) => cell.html).join('')}</tr></table>`
    return { html, text: cells.map((cell) => cell.text).filter(Boolean).join('\n') }
  }

  /** About how wide an element is on one line. */
  private lineWidth(item: Item): number {
    const longest = Math.max(...this.written(item).split('\n').map((line) => line.length))
    const { desktop } = item.styles
    return (this.pictureWidth(item) ?? longest * px(desktop, 'fontSize') * 0.6) + px(desktop, 'paddingLeft') + px(desktop, 'paddingRight')
  }

  /** Boxes in a line that wraps where the room ends, like words. */
  protected chips(items: readonly Item[], align: Align, alignPhone: Align, across: number, down: number, valign: string, place: Place): Block {
    const blocks = items.map((item, at) => {
      const margins = sides(item.styles.desktop, 'margin')
      if (at < items.length - 1) margins[1] += across
      margins[2] += down
      const block = this.block(item, { ...place, fit: true })
      const hiding = this.hiding(item.styles, 'inline-block')
      return {
        text: block.text,
        html: `<!--[if mso]><td valign="${valign}"><![endif]--><div${this.attr(hiding.name)} style="${hiding.css || 'display:inline-block;'}vertical-align:${valign};max-width:100%;${padding(margins)}">${block.html}</div><!--[if mso]></td><![endif]-->`,
      }
    })
    return {
      html: `<div${this.attr(align === alignPhone ? '' : this.onPhone(`text-align:${alignPhone};`))} style="font-size:0;text-align:${align};${down > 0 ? `margin-bottom:-${down}px;` : ''}"><!--[if mso]>${TABLE} align="${align}"><tr><![endif]-->${blocks.map((block) => block.html).join('')}<!--[if mso]></tr></table><![endif]--></div>`,
      text: blocks.map((block) => block.text).filter(Boolean).join('\n'),
    }
  }

  /** Side by side, in columns whose widths are known. `perPhoneRow` of them share a row on a phone, laid out as `phoneRows` when that is all of them. */
  private columns(
    items: readonly Item[], rows: readonly Row[], phoneRows: readonly Row[], styles: ComputedMailStyles, gap: Gap, perPhoneRow: number, place: Place, isGrid: boolean,
  ): Block {
    const { desktop } = styles
    const reversed = !isGrid && desktop.flexDirection === 'row-reverse'
    const same = rows.every((row) => row.columns === perPhoneRow)
    // Boxes side by side are as tall as each other only as cells of one table.
    const evenly = perPhoneRow === 1 && rows.some((row) => row.cells.length > 1) && items.some((item) => item.node.moduleId === 'base.container' && hasBox(item.styles.desktop)) &&
      items.every((item) => placing(own(item.styles.desktop.alignSelf, desktop.alignItems)) === null)
    const phoneWidth = Math.max(1, Math.floor((place.phone - gap.acrossPhone * (perPhoneRow - 1)) / perPhoneRow))
    const texts: string[] = []

    const lines = rows.map((row, line) => {
      const cells = rowCells(row, gap.across)
      const alike = phoneRows[line]?.cells.length === row.cells.length ? rowCells(phoneRows[line], gap.acrossPhone) : cells
      const start = row.cells[0].left
      const edge = cells[0].from
      const end = cells[cells.length - 1].to
      const align: Align = Math.abs(start - (place.width - end)) <= 2 && start > 2 ? 'center' : start > 2 && place.width - end <= 2 && row.spans[0][0] === 0 ? 'right' : 'left'
      const whole = cells.map((cell, index) => {
        const item = items[cell.index]
        const at = rows.slice(0, line).reduce((sum, before) => sum + before.cells.length, 0) + index
        const margins = { desktop: sides(item.styles.desktop, 'margin'), mobile: sides(item.styles.mobile, 'margin') }
        const around = ({ before, after }: { before: number; after: number }, own: Sides, top: number): Sides =>
          [top + own[0], (reversed ? before : after) + own[1], own[2], (reversed ? after : before) + own[3]]
        const pads = around(cell, margins.desktop, line > 0 ? gap.down : 0)
        const column = at % perPhoneRow
        const padsPhone = same
          ? around(alike[index], margins.mobile, line > 0 ? gap.downPhone : 0)
          : around({
              before: Math.round((gap.acrossPhone * column) / perPhoneRow), after: Math.round((gap.acrossPhone * (perPhoneRow - 1 - column)) / perPhoneRow),
            }, margins.mobile, at >= perPhoneRow ? gap.downPhone : 0)
        const width = cell.to - cell.from
        const align = isGrid ? placing(own(item.styles.desktop.justifySelf, desktop.justifyItems)) : null
        const alone = align !== null || (isGrid && marginAlign(item.styles.desktop) !== null)
        const inside: Place = {
          ...place, width: Math.max(1, width - pads[1] - pads[3]), phone: same ? Math.max(1, alike[index].to - alike[index].from - padsPhone[1] - padsPhone[3]) : phoneWidth,
          fit: alone, stretch: !alone && !isGrid, measured: !isGrid, measuredPhone: !isGrid && (same || perPhoneRow > 1), open: false, align: marginAlign(item.styles.desktop) ?? align ?? 'left', alignPhone: marginAlign(item.styles.desktop) ?? align ?? 'left',
        }
        const share = percent(width, end - edge)
        const sharePhone = percent(alike[index].to - alike[index].from, alike[alike.length - 1].to - alike[0].from)
        return { item, at, width, share, sharePhone, pads, padsPhone, inside, valign: valignOf(own(item.styles.desktop.alignSelf, desktop.alignItems)) }
      })
      return { cells: whole, width: end - edge, offset: row.spans[0][0] > 0 ? edge : 0, align }
    })

    if (same || evenly) {
      const html = lines.map((line, at) => {
        const full = Math.abs(line.width - place.width) <= 1
        const cells = line.cells.map((cell) => {
          const hiding = this.hiding(cell.item.styles, evenly ? 'block' : 'table-cell')
          const stacked = evenly ? this.onPhone('display:block;width:auto;') : ''
          if (!evenly) {
            const block = this.block(cell.item, cell.inside)
            texts.push(block.text)
            return `<td width="${cell.width}" valign="${cell.valign}"${reversed ? ' dir="ltr"' : ''}${cell.inside.align === 'left' ? '' : ` align="${cell.inside.align}"`}${this.attr(this.paddingClass(cell.pads, cell.padsPhone), cell.share === cell.sharePhone ? '' : this.onPhone(`width:${cell.sharePhone};`), hiding.name)} style="${hiding.css}width:${cell.share};${padding(cell.pads)}">${block.html}</td>`
          }
          // The box is the cell itself, and the gaps are cells of their own.
          const { item, inside } = cell
          const boxed = item.node.moduleId === 'base.container'
          const block = boxed ? this.content(item, inside) : this.block(item, inside)
          texts.push(block.text)
          const box = boxed ? this.box(item.styles) : { attributes: '', css: padding(NONE), names: '' }
          const gapCell = (width: number, name: string) => `<td width="${width}"${this.attr(name)} style="width:${width}px;font-size:0;line-height:0;">&nbsp;</td>`
          const [left, right] = reversed ? [cell.pads[1], cell.pads[3]] : [cell.pads[3], cell.pads[1]]
          const before = left > 0 ? gapCell(left, this.onPhone('display:none;')) : ''
          const after = right > 0 ? gapCell(right, this.onPhone('display:none;')) : ''
          const above = cell.at > 0 && cell.padsPhone[0] > 0 && cell.item.styles.mobile.display !== 'none' ? this.onPhone(`display:block;height:${cell.padsPhone[0]}px;`) : ''
          // Shown on a phone only, where the gap to the element above is a row of its own.
          const gapAbove = above ? `<td${this.attr(above)} style="display:none;font-size:0;line-height:0;mso-hide:all;">&nbsp;</td>` : ''
          return `${before}${gapAbove}<td width="${inside.width}" valign="${cell.valign}"${reversed ? ' dir="ltr"' : ''}${box.attributes}${this.attr(stacked, box.names, hiding.name)} style="${hiding.css}box-sizing:border-box;${box.css}">${block.html}</td>${after}`
        })
        const table = `${TABLE} width="${full ? '100%' : line.width}"${reversed ? ' dir="rtl"' : ''} style="${full ? 'width:100%' : `width:${line.width}px;max-width:100%`};${evenly ? 'border-collapse:separate;' : ''}"${this.attr(evenly ? this.onPhone('width:100%;') : '')}><tr>${cells.join('')}</tr></table>`
        const top = evenly && at > 0 ? gap.down : 0
        const desktopPads: Sides = [top, 0, 0, line.offset]
        return { html: table, text: '', desktop: desktopPads, mobile: NONE, align: reversed && !full ? 'right' : line.align, alignPhone: reversed && !full ? 'right' : line.align, styles: NO_STYLES } satisfies TableRow
      })
      return { html: this.table(html).html, text: texts.filter(Boolean).join('\n\n') }
    }

    const share = percent(1, perPhoneRow)
    const phoneCell = this.onPhone(`display:${perPhoneRow === 1 ? 'block' : 'inline-block'};width:${share};max-width:${share};`)
    const html = lines.map((line, at) => {
      const cells = line.cells.map((cell) => {
        const block = this.block(cell.item, cell.inside)
        texts.push(block.text)
        const hiding = this.hiding(cell.item.styles, 'inline-block')
        return (
          `<!--[if mso]><td width="${cell.width}" valign="${cell.valign}"${reversed ? ' dir="ltr"' : ''}><![endif]-->` +
          `<div${reversed ? ' dir="ltr"' : ''}${this.attr(phoneCell, hiding.name)} style="${hiding.css || 'display:inline-block;'}width:100%;max-width:${cell.width}px;vertical-align:${cell.valign};">` +
          `${TABLE} width="100%" style="width:100%;"><tr><td align="${cell.inside.align}"${this.attr(this.paddingClass(cell.pads, cell.padsPhone))} style="${padding(cell.pads)}">${block.html}</td></tr></table>` +
          '</div><!--[if mso]></td><![endif]-->'
        )
      })
      return `<!--[if mso]>${at > 0 ? '</tr></table>' : ''}${TABLE} width="${line.width}"${reversed ? ' dir="rtl"' : ''} align="${line.align}"><tr><![endif]-->${cells.join('')}`
    })
    return {
      // The spaces between inline-block columns would push the last one down: no font size, no space.
      html: `<div${reversed ? ' dir="rtl"' : ''} style="font-size:0;text-align:${reversed ? 'right' : lines[0].align};">${html.join('')}<!--[if mso]></tr></table><![endif]--></div>`,
      text: texts.filter(Boolean).join('\n\n'),
    }
  }
}

const percent = (part: number, whole: number) => `${Math.floor((part / Math.max(1, whole)) * 1000) / 10}%`

/** The cells of the table a row becomes. The gap is shared out, so that every column with its part of it is a cell. */
function rowCells(row: Row, gap: number): Array<{ index: number; from: number; to: number; before: number; after: number }> {
  const { cells, spans, columns } = row
  const between = cells.length > 1 && spans[1][0] === spans[0][1] + 1 ? Math.max(0, cells[1].left - cells[0].left - cells[0].width) : gap
  const table = cells.map((cell, at) => {
    const [first, last] = spans[at]
    const from = Math.round(cell.left - (between * first) / columns)
    const to = Math.round(cell.left + cell.width + (between * (columns - 1 - last)) / columns)
    return { index: cell.index, from, to, before: Math.round(cell.left) - from, after: to - Math.round(cell.left + cell.width) }
  })
  // A column nothing is in belongs to the cell before it.
  for (let at = 0; at < table.length - 1; at += 1) {
    if (spans[at + 1][0] === spans[at][1] + 1) continue
    table[at].after += table[at + 1].from - table[at].to
    table[at].to = table[at + 1].from
  }
  return table
}
