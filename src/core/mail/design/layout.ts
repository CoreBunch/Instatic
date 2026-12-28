/**
 * Works out where a flex row or a grid puts its elements, in pixels. A
 * browser does this on the canvas; an email needs the answer, because its
 * tables are written with widths.
 */
import { cssWords, mailPixels, type MailStyles } from './styles'

/** One element of a row: where its content starts and how wide it is. */
export interface Cell {
  index: number
  left: number
  width: number
}
export interface Row {
  cells: Cell[]
  /** How many columns the row is divided into, empty ones included. */
  columns: number
  /** The columns an element covers, from the first to the last. */
  spans: Array<[number, number]>
}

const MAX_COLUMNS = 24

/** The widths of a grid's columns, or null when there is one column at most. */
export function gridTracks(styles: MailStyles, width: number, gap: number): number[] | null {
  const written = (styles.gridTemplateColumns ?? 'none').replace(
    /repeat\(\s*(\d+|auto-fit|auto-fill)\s*,((?:[^()]|\([^()]*\))*)\)/g,
    (_whole, times: string, tracks: string) => {
      const least = trackSize(tracks.trim(), width).least
      const count = /^\d/.test(times) ? Number(times) : Math.max(1, Math.floor((width + gap) / (least + gap || width)))
      return Array.from({ length: Math.min(MAX_COLUMNS, count) }, () => tracks).join(' ')
    },
  )
  const tracks = written === 'none' ? [] : cssWords(written).slice(0, MAX_COLUMNS).map((track) => trackSize(track, width))
  if (tracks.length < 2) return null
  const free = width - gap * (tracks.length - 1) - tracks.reduce((sum, track) => sum + (track.share > 0 ? 0 : track.least), 0)
  const shares = tracks.reduce((sum, track) => sum + track.share, 0)
  return tracks.map((track) => (track.share > 0 ? Math.max(0, (free * track.share) / shares) : track.least))
}

function trackSize(track: string, width: number): { least: number; share: number } {
  const range = /^minmax\((.*),([^,]*)\)$/.exec(track)
  if (range) return { least: length(range[1].trim(), width) ?? 0, share: trackSize(range[2].trim(), width).share || (length(range[2].trim(), width) === null ? 1 : 0) }
  if (/fr$/.test(track)) return { least: 0, share: parseFloat(track) || 0 }
  const fixed = length(track, width)
  return fixed === null ? { least: 0, share: 1 } : { least: fixed, share: 0 }
}

/** A length or share as pixels, or null when it is neither. */
export function length(value: string | undefined, width: number): number | null {
  if (value !== undefined && /^[\d.]+%$/.test(value)) return (width * parseFloat(value)) / 100
  return mailPixels(value)
}

/** The elements of a grid, row by row. */
export function gridRows(items: readonly MailStyles[], tracks: readonly number[], gap: number): Row[] {
  const starts = tracks.map((_track, at) => tracks.slice(0, at).reduce((sum, track) => sum + track + gap, 0))
  const rows: Row[] = []
  let row: Row = { cells: [], columns: tracks.length, spans: [] }
  let next = 0
  items.forEach((styles, index) => {
    const from = Number(styles.gridColumnStart)
    const to = Number(styles.gridColumnEnd)
    const wide = /span (\d+)/.exec(`${styles.gridColumnStart ?? ''} ${styles.gridColumnEnd ?? ''}`)
    const start = from > 0 ? Math.min(from, tracks.length) - 1 : null
    const end = to > 0 ? to - 1 : to < 0 ? tracks.length + 1 + to : null
    const span = Math.min(tracks.length, Math.max(1, wide ? Number(wide[1]) : start !== null && end !== null ? end - start : 1))
    if ((start ?? next) < next || (start ?? next) + span > tracks.length) {
      rows.push(row)
      row = { cells: [], columns: tracks.length, spans: [] }
      next = 0
    }
    const first = Math.min(start ?? next, tracks.length - span)
    const last = first + span - 1
    row.cells.push({ index, left: starts[first], width: starts[last] + tracks[last] - starts[first] })
    row.spans.push([first, last])
    next = last + 1
  })
  rows.push(row)
  return rows.filter(({ cells }) => cells.length > 0)
}

/** What a flex element starts from: a width, or null when only its content says. */
export function flexBasis(styles: MailStyles, width: number): number | null {
  const basis = styles.flexBasis === undefined || styles.flexBasis === 'auto' ? styles.width : styles.flexBasis
  return length(basis, width) ?? (Number(styles.flexGrow ?? 0) > 0 ? 0 : null)
}

/** How many of the elements fit side by side before the rest wraps. */
export function fitting(bases: readonly number[], width: number, gap: number): number {
  let used = 0
  for (const [at, basis] of bases.entries()) {
    used += basis + (at > 0 ? gap : 0)
    if (at > 0 && used > width + 0.5) return at
  }
  return bases.length
}

/** The elements of a flex row whose widths are known, on as many lines as they need. */
export function flexRows(items: readonly MailStyles[], bases: readonly number[], container: MailStyles, width: number, gap: number): Row[] {
  const rows: Row[] = []
  for (let from = 0; from < items.length; ) {
    const count = container.flexWrap === 'wrap' ? fitting(bases.slice(from), width, gap) : items.length
    const line = items.slice(from, from + count)
    const own = bases.slice(from, from + count)
    const free = width - gap * (count - 1) - own.reduce((sum, basis) => sum + basis, 0)
    const weights = line.map((styles, at) => (free >= 0 ? Number(styles.flexGrow ?? 0) : Number(styles.flexShrink ?? 1) * own[at]))
    const total = weights.reduce((sum, weight) => sum + weight, 0)
    const widths = own.map((basis, at) => {
      const most = length(items[from + at].maxWidth, width) ?? Infinity
      return Math.max(1, Math.min(most, basis + (total > 0 ? (free * weights[at]) / total : 0)))
    })
    const left = Math.max(0, width - gap * (count - 1) - widths.reduce((sum, own) => sum + own, 0))
    const { before, between } = spread(container.justifyContent, left, count)
    let at = before
    rows.push({
      columns: count,
      spans: line.map((_styles, index) => [index, index]),
      cells: widths.map((own, index) => {
        const cell = { index: from + index, left: at, width: own }
        at += own + gap + between
        return cell
      }),
    })
    from += count
  }
  return rows
}

/** Where the room that is left goes. */
function spread(justify: string | undefined, left: number, count: number): { before: number; between: number } {
  switch (justify) {
    case 'center': return { before: left / 2, between: 0 }
    case 'flex-end': case 'end': case 'right': return { before: left, between: 0 }
    case 'space-between': return { before: 0, between: count > 1 ? left / (count - 1) : 0 }
    case 'space-around': return { before: left / count / 2, between: left / count }
    case 'space-evenly': return { before: left / (count + 1), between: left / (count + 1) }
    default: return { before: 0, between: 0 }
  }
}
