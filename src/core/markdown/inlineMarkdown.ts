/**
 * Inline serialiser for the content editor: turns the inline children of a
 * ProseMirror block (text runs with marks, hard breaks) into markdown,
 * nesting the marks so the text reads back with the same formatting.
 */

import { escapeMarkdownText } from './htmlPassthrough'
import { sameMark, type JSONMark, type JSONNode } from './proseMirrorJson'

interface InlineRun {
  text: string
  marks: JSONMark[]
}

export function inlineToMarkdown(nodes: JSONNode[]): string {
  const runs: InlineRun[] = []
  collectInlineRuns(nodes, runs)
  return runsToMarkdown(runs)
}

function collectInlineRuns(nodes: JSONNode[], runs: InlineRun[]): void {
  for (const node of nodes) {
    if (node.type === 'text') {
      runs.push({ text: node.text ?? '', marks: node.marks ?? [] })
    } else if (node.type === 'hardBreak') {
      // Written as inline `<br>`, not as markdown's `\` + newline: that
      // form cannot end a paragraph or sit in a heading or table cell, and
      // the line after it turns into a list or heading when it starts with
      // `-` or `#`. The parser reads `<br>` back as a hardBreak node.
      runs.push({ text: '<br>', marks: [] })
    }
    // Other inline node types (none today) would slot in here.
  }
}

const MARK_OPEN: Record<string, string> = {
  bold: '**',
  italic: '*',
  strike: '~~',
  code: '`',
}

// Outermost first, for marks that cover exactly the same text. Marks with
// asymmetric open/close (link, underline) are written by `openMark` /
// `closeMark`.
const MARK_ORDER = ['link', 'underline', 'code', 'bold', 'italic', 'strike']

// CommonMark only reads `**`, `*` and `~~` as emphasis when the opening
// delimiter is followed by, and the closing one preceded by, a
// non-whitespace character. `**word **` stays literal asterisks.
const FLANKING_MARKS = ['bold', 'italic', 'strike']

function runsToMarkdown(runs: InlineRun[]): string {
  return piecesToMarkdown(expelEdgeWhitespace(runs))
}

/**
 * Write a list of text pieces as properly nested markdown.
 *
 * Marks in the editor can overlap freely (bold over "one two", a link over
 * "two three"), but markdown delimiters only nest. At each piece the mark
 * that runs furthest is opened outermost and the rest are written inside it,
 * so every span closes before the one around it does. A span is cut short
 * where a mark that outlives it begins: the longer mark is then opened on
 * the outside and the shorter one reopened inside it, which keeps a link in
 * one piece (`**one** [**two** three](url)`). A link itself is never cut
 * short, since two links side by side are two stops for a keyboard or screen
 * reader where the author made one.
 */
function piecesToMarkdown(pieces: InlineRun[]): string {
  let out = ''
  let index = 0
  while (index < pieces.length) {
    const piece = pieces[index]
    if (piece.marks.length === 0) {
      const text = escapeMarkdownText(piece.text)
      // A `!` right before a link would make it an image.
      out += text.endsWith('!') && pieces[index + 1]?.marks.some((mark) => mark.type === 'link') ? `${text.slice(0, -1)}\\!` : text
      index++
      continue
    }
    const mark = outermostMark(pieces, index)
    const end = mark.type === 'code' ? codeSpanEnd(pieces, index) : spanEnd(pieces, index, mark)
    out += wrapInMark(mark, pieces.slice(index, end + 1).map((inner) => withoutMark(inner, mark)))
    index = end + 1
  }
  return out
}

/**
 * The mark to open first at `index`: the one that continues furthest, with
 * `MARK_ORDER` settling ties so identical mark sets always serialise the same
 * way. Code is always innermost, because nothing inside it is markdown.
 */
function outermostMark(pieces: InlineRun[], index: number): JSONMark {
  const candidates = pieces[index].marks.filter((mark) => mark.type !== 'code')
  if (candidates.length === 0) return pieces[index].marks[0]
  return candidates.reduce((best, mark) => {
    const reach = markReach(pieces, index, mark) - markReach(pieces, index, best)
    if (reach !== 0) return reach > 0 ? mark : best
    return MARK_ORDER.indexOf(mark.type) < MARK_ORDER.indexOf(best.type) ? mark : best
  })
}

/** Index of the last consecutive piece from `index` on that carries `mark`. */
function markReach(pieces: InlineRun[], index: number, mark: JSONMark): number {
  let end = index
  while (end + 1 < pieces.length && marksContain(pieces[end + 1].marks, mark)) end++
  return end
}

/**
 * Where the span of `mark` opened at `index` closes: its reach, or earlier,
 * just before a piece that begins a mark which continues past that reach.
 */
function spanEnd(pieces: InlineRun[], index: number, mark: JSONMark): number {
  const reach = markReach(pieces, index, mark)
  if (mark.type === 'link') return reach
  for (let at = index + 1; at <= reach; at++) {
    const outlived = pieces[at].marks.some(
      (other) =>
        other.type !== 'code' &&
        !marksContain(pieces[at - 1].marks, other) &&
        markReach(pieces, at, other) > reach,
    )
    if (outlived) return at - 1
  }
  return reach
}

/** A code span covers only the pieces that carry code and nothing else. */
function codeSpanEnd(pieces: InlineRun[], index: number): number {
  let end = index
  while (end + 1 < pieces.length && pieces[end + 1].marks.length === 1 && pieces[end + 1].marks[0].type === 'code') end++
  return end
}

/** `inner` is the span's pieces with `mark` already taken off them. */
function wrapInMark(mark: JSONMark, inner: InlineRun[]): string {
  if (mark.type === 'code') return `\`${inner.map((piece) => piece.text).join('')}\``
  if (!FLANKING_MARKS.includes(mark.type)) return openMark(mark) + piecesToMarkdown(inner) + closeMark(mark)
  // A span cut short above can end or start on whitespace that the span as
  // a whole did not have at its edge; it moves outside the delimiters too.
  let first = 0
  while (first < inner.length && isWhitespace(inner[first].text)) first++
  let last = inner.length - 1
  while (last >= first && isWhitespace(inner[last].text)) last--
  if (first > last) return piecesToMarkdown(inner)
  return (
    piecesToMarkdown(inner.slice(0, first)) +
    openMark(mark) + piecesToMarkdown(inner.slice(first, last + 1)) + closeMark(mark) +
    piecesToMarkdown(inner.slice(last + 1))
  )
}

/**
 * Move the whitespace at the edges of every bold / italic / strike span
 * out of that span, so a run `word ` marked bold serialises as
 * `**word** ` rather than `**word **`. A span made only of whitespace
 * loses the mark. Whitespace inside a span, including the trailing space
 * of a run the mark continues past, stays marked.
 */
function expelEdgeWhitespace(runs: InlineRun[]): InlineRun[] {
  const pieces = runs.flatMap(splitEdgeWhitespace)
  for (const type of FLANKING_MARKS) {
    let start = 0
    while (start < pieces.length) {
      if (!pieces[start].marks.some((m) => m.type === type)) {
        start++
        continue
      }
      let end = start
      while (end + 1 < pieces.length && pieces[end + 1].marks.some((m) => m.type === type)) end++
      let first = start
      while (first <= end && isWhitespace(pieces[first].text)) {
        pieces[first] = withoutMarkType(pieces[first], type)
        first++
      }
      let last = end
      while (last >= first && isWhitespace(pieces[last].text)) {
        pieces[last] = withoutMarkType(pieces[last], type)
        last--
      }
      start = end + 1
    }
  }
  return pieces
}

function splitEdgeWhitespace(run: InlineRun): InlineRun[] {
  const [, lead = '', core = '', trail = ''] = /^(\s*)([\s\S]*?)(\s*)$/.exec(run.text) ?? []
  return [lead, core, trail].filter((text) => text.length > 0).map((text) => ({ text, marks: run.marks }))
}

function isWhitespace(text: string): boolean {
  return /^\s+$/.test(text)
}

function withoutMarkType(run: InlineRun, type: string): InlineRun {
  return { text: run.text, marks: run.marks.filter((m) => m.type !== type) }
}

function withoutMark(run: InlineRun, mark: JSONMark): InlineRun {
  return { text: run.text, marks: run.marks.filter((m) => !sameMark(m, mark)) }
}

function marksContain(list: JSONMark[], mark: JSONMark): boolean {
  return list.some((m) => sameMark(m, mark))
}

function openMark(mark: JSONMark): string {
  if (mark.type === 'link') return '['
  if (mark.type === 'underline') return '<u>'
  return MARK_OPEN[mark.type] ?? ''
}

function closeMark(mark: JSONMark): string {
  if (mark.type === 'link') {
    const href = typeof mark.attrs?.href === 'string' ? mark.attrs.href : ''
    const title = typeof mark.attrs?.title === 'string' ? mark.attrs.title : ''
    return title
      ? `](${linkDestination(href)} "${title.replace(/[\\"]/g, '\\$&')}")`
      : `](${linkDestination(href)})`
  }
  if (mark.type === 'underline') return '</u>'
  return MARK_OPEN[mark.type] ?? ''
}

/**
 * Write a link URL so the markdown parser reads back exactly the same URL.
 * A bare CommonMark destination cannot contain whitespace, start with `<`,
 * have unbalanced parentheses, or keep a backslash literal before punctuation,
 * so such URLs are written between angle brackets, where only `<`, `>` and `\`
 * need escaping. Every other URL is written bare, as before.
 */
function linkDestination(href: string): string {
  const fitsBare = !/[\s\\]/.test(href) && !href.startsWith('<') && hasBalancedParentheses(href)
  if (fitsBare) return href
  return `<${href.replace(/[\\<>]/g, '\\$&')}>`
}

function hasBalancedParentheses(text: string): boolean {
  let depth = 0
  for (const char of text) {
    if (char === '(') depth++
    else if (char === ')' && --depth < 0) return false
  }
  return depth === 0
}
