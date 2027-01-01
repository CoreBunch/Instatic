/**
 * Markdown ↔ ProseMirror document round-trip for the content editor.
 *
 * The content body cell stores plain markdown text. Tiptap edits a
 * ProseMirror JSON document. This module is the bridge: feed it markdown,
 * get back a doc tree the editor accepts; feed it the editor's doc tree,
 * get back markdown that re-parses to the same tree.
 *
 * The grammar matches the publisher's `renderMarkdownToHtml` (GFM via
 * `marked`) plus two CMS extensions:
 *   - `@[video](url)` — a video media node (parsed by a custom marked
 *     tokenizer; serialised back as the same raw line)
 *   - Images on their own line are promoted to a block-level `media` node
 *     rather than wrapped in a paragraph
 *
 * Headings are clamped to h2-h4. The title of a post owns h1, so anything
 * shallower is normalised up to h2 and anything deeper is normalised down
 * to h4 — same rule the old block-list editor enforced.
 *
 * Round-trip property: for any input `md`,
 *   `proseMirrorDocToMarkdown(markdownToProseMirrorDoc(md))`
 * yields a stable string that re-parses to the same JSON. The reverse
 * (`markdown -> doc -> markdown`) is **canonical** — extra whitespace,
 * trailing blank lines, and trivial syntactic variations are normalised
 * away on the way through.
 */

import { Marked, type Tokens, type Token } from 'marked'
import { isRawHtmlBlock } from './htmlPassthrough'
import { inlineToMarkdown } from './inlineMarkdown'
import { htmlTokenIs, inlineTokensToBlocks, inlineTokensToNodes, mediaNode } from './inlineTokens'
import { startWithParagraph, type JSONNode } from './proseMirrorJson'
import { cellToMarkdown, cellTokensToBlocks } from './tableCells'

type DocNode = JSONNode & { type: 'doc' }

// ---------------------------------------------------------------------------
// Marked configuration — single instance, no globals.
// ---------------------------------------------------------------------------

const VIDEO_RE = /^@\[video\]\(([^)\s]+)\)\s*$/

/** A longer list number reads back as plain text. */
const MAX_LIST_NUMBER = 999_999_999

const marked = new Marked({ gfm: true })

// Register a block-level tokenizer for `@[video](url)`. Marked treats the
// line as an HTML token by default; this lifts it out to its own typed
// token so the walker can map it to a media node.
marked.use({
  extensions: [
    {
      name: 'instaticVideo',
      level: 'block',
      start(src: string) {
        return src.indexOf('@[video](')
      },
      tokenizer(src: string) {
        const match = src.match(/^@\[video\]\(([^)\s]+)\)\s*(?:\n|$)/)
        if (!match) return undefined
        return { type: 'instaticVideo', raw: match[0], href: match[1].trim() }
      },
      renderer() {
        // We never use marked to render — only to lex. Return empty.
        return ''
      },
    },
  ],
})

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Parse a markdown string into a ProseMirror `doc` node. Always returns a
 * doc with at least one child (an empty paragraph) so Tiptap can mount.
 */
export function markdownToProseMirrorDoc(markdown: string): DocNode {
  const tokens = marked.lexer(markdown ?? '')
  const content = tokensToBlockNodes(tokens)
  if (content.length === 0) {
    content.push(emptyParagraph())
  }
  return { type: 'doc', content }
}

/**
 * Serialise a ProseMirror `doc` node back to markdown. Output is canonical:
 * blocks separated by single blank lines, marks emitted in a stable order,
 * trailing whitespace stripped.
 */
export function proseMirrorDocToMarkdown(doc: JSONNode): string {
  if (!doc || doc.type !== 'doc' || !doc.content) return ''
  return blockNodesToMarkdown(doc.content).trim()
}

// ---------------------------------------------------------------------------
// markdown → JSON: token walker
// ---------------------------------------------------------------------------

function tokensToBlockNodes(tokens: Token[]): JSONNode[] {
  const out: JSONNode[] = []
  for (const token of tokens) {
    const node = tokenToBlockNode(token)
    if (Array.isArray(node)) out.push(...node)
    else if (node) out.push(node)
  }
  return out
}

function tokenToBlockNode(token: Token): JSONNode | JSONNode[] | null {
  switch (token.type) {
    case 'paragraph':
      return inlineTokensToBlocks((token as Tokens.Paragraph).tokens)
    case 'heading':
      return headingTokenToNode(token as Tokens.Heading)
    case 'blockquote':
      return {
        type: 'blockquote',
        content: tokensToBlockNodes((token as Tokens.Blockquote).tokens),
      }
    case 'list':
      return listTokenToNode(token as Tokens.List)
    case 'code':
      return codeBlockTokenToNode(token as Tokens.Code)
    case 'hr':
      return { type: 'horizontalRule' }
    case 'table':
      return tableTokenToNode(token as Tokens.Table)
    case 'space':
      return null
    case 'html': {
      // Block HTML — preserve the raw source as a paragraph so authors don't
      // lose content. Sanitisation happens at publish time.
      const raw = (token as Tokens.HTML).raw.trim()
      if (!raw) return null
      // A paragraph holding only a line break is saved as a lone `<br>`,
      // which markdown reads as an HTML block.
      if (htmlTokenIs(token, '<br>')) return { type: 'paragraph', content: [{ type: 'hardBreak' }] }
      return { type: 'paragraph', content: [{ type: 'text', text: raw }] }
    }
    default:
      // Custom tokens (e.g. instaticVideo)
      if (token.type === 'instaticVideo') {
        const href = (token as unknown as { href?: unknown }).href
        if (typeof href === 'string') {
          return mediaNode('video', href, '')
        }
      }
      return null
  }
}

function headingTokenToNode(token: Tokens.Heading): JSONNode {
  const level = clampHeadingLevel(token.depth)
  const content = inlineTokensToNodes(token.tokens)
  return {
    type: 'heading',
    attrs: { level },
    content: content.length > 0 ? content : undefined,
  }
}

function listTokenToNode(token: Tokens.List): JSONNode {
  const items: JSONNode[] = token.items.map((item) => {
    // A list item's `tokens` may be a flat list of inline tokens (tight
    // list) or a sequence of block tokens (loose list). Normalise by
    // wrapping any leading inline run in a paragraph.
    return { type: 'listItem', content: startWithParagraph(listItemTokensToBlocks(item.tokens)) }
  })

  if (token.ordered) {
    const start = typeof token.start === 'number' ? token.start : 1
    return {
      type: 'orderedList',
      attrs: start === 1 ? undefined : { start },
      content: items,
    }
  }
  return { type: 'bulletList', content: items }
}

function listItemTokensToBlocks(tokens: Token[]): JSONNode[] {
  const blocks: JSONNode[] = []
  let inlineBuffer: Token[] = []
  const flushInline = () => {
    blocks.push(...inlineTokensToBlocks(inlineBuffer))
    inlineBuffer = []
  }
  for (const token of tokens) {
    if (isInlineTokenType(token.type)) {
      inlineBuffer.push(token)
      continue
    }
    flushInline()
    const block = tokenToBlockNode(token)
    if (Array.isArray(block)) blocks.push(...block)
    else if (block) blocks.push(block)
  }
  flushInline()
  return blocks
}

function codeBlockTokenToNode(token: Tokens.Code): JSONNode {
  const text = token.text ?? ''
  return {
    type: 'codeBlock',
    attrs: token.lang ? { language: token.lang } : undefined,
    content: text.length > 0 ? [{ type: 'text', text }] : undefined,
  }
}

function tableTokenToNode(token: Tokens.Table): JSONNode {
  const headerRow: JSONNode = {
    type: 'tableRow',
    content: token.header.map((cell) => ({
      type: 'tableHeader',
      content: cellTokensToBlocks(cell.tokens),
    })),
  }
  const bodyRows: JSONNode[] = token.rows.map((row) => ({
    type: 'tableRow',
    content: row.map((cell) => ({
      type: 'tableCell',
      content: cellTokensToBlocks(cell.tokens),
    })),
  }))
  return { type: 'table', content: [headerRow, ...bodyRows] }
}

// ---------------------------------------------------------------------------
// JSON → markdown
// ---------------------------------------------------------------------------

function blockNodesToMarkdown(nodes: JSONNode[]): string {
  return nodes.map(blockNodeToMarkdown).filter((line) => line.length > 0).join('\n\n')
}

function blockNodeToMarkdown(node: JSONNode): string {
  switch (node.type) {
    case 'paragraph': {
      const content = node.content ?? []
      const raw = content.every((child) => child.type === 'text' && !child.marks?.length)
        ? content.map((child) => child.text ?? '').join('') : ''
      return isRawHtmlBlock(raw) ? raw : escapeBlockStarts(inlineToMarkdown(content))
    }
    case 'heading': {
      const level = clampHeadingLevel(numberAttr(node, 'level', 2))
      // A heading ends at a loose run of `#`, which markdown reads as decoration.
      const text = inlineToMarkdown(node.content ?? []).replace(/(^|\s)(#+\s*)$/, '$1\\$2')
      return `${'#'.repeat(level)} ${text}`
    }
    case 'blockquote':
      return blockNodesToMarkdown(node.content ?? [])
        .split('\n')
        .map((line) => (line.length > 0 ? `> ${line}` : '>'))
        .join('\n')
    case 'bulletList':
      return listToMarkdown(node, () => '-')
    case 'orderedList': {
      const start = numberAttr(node, 'start', 1)
      return listToMarkdown(node, (index) => `${Math.min(start + index, MAX_LIST_NUMBER)}.`)
    }
    case 'codeBlock': {
      const language = stringAttr(node, 'language', '')
      const text = (node.content ?? []).map((child) => child.text ?? '').join('')
      return `\`\`\`${language}\n${text}\n\`\`\``
    }
    case 'horizontalRule':
      return '---'
    case 'table':
      return tableToMarkdown(node)
    case 'media': {
      const src = stringAttr(node, 'src', '')
      if (!src) return ''
      const mediaType = stringAttr(node, 'mediaType', 'image')
      if (mediaType === 'video') return `@[video](${src})`
      const alt = stringAttr(node, 'alt', '')
      return `![${alt}](${src})`
    }
    default:
      return ''
  }
}

function listToMarkdown(node: JSONNode, marker: (index: number) => string): string {
  const items = node.content ?? []
  return items
    .map((item, itemIndex) => {
      const inner = blockNodesToMarkdown(item.content ?? [])
      const prefix = marker(itemIndex)
      const indent = ' '.repeat(prefix.length + 1)
      const lines = inner.split('\n')
      return lines.map((line, index) => (index === 0 ? `${prefix} ${line}` : line.length > 0 ? `${indent}${line}` : '')).join('\n')
    })
    .join('\n')
}

function tableToMarkdown(node: JSONNode): string {
  const rows = node.content ?? []
  if (rows.length === 0) return ''
  const headerRow = rows[0]
  const headerCells = (headerRow.content ?? []).map(cellToMarkdown)
  const bodyRows = rows.slice(1).map((row) => (row.content ?? []).map(cellToMarkdown))
  const columnCount = Math.max(headerCells.length, ...bodyRows.map((row) => row.length))
  if (columnCount === 0) return ''
  const pad = (cells: string[]) => {
    const padded = cells.slice()
    while (padded.length < columnCount) padded.push('')
    return padded
  }
  const header = `| ${pad(headerCells).join(' | ')} |`
  const separator = `| ${Array.from({ length: columnCount }, () => '---').join(' | ')} |`
  const body = bodyRows.map((row) => `| ${pad(row).join(' | ')} |`).join('\n')
  return body.length > 0 ? `${header}\n${separator}\n${body}` : `${header}\n${separator}`
}

/**
 * Escape what would turn a line of a paragraph into another block: list
 * markers, `#`, `>`, rules, table separators and, under another line, the
 * `=` underline of a heading. Spaces at the start go too, since markdown
 * ignores up to three and reads four as code. A later line that is indented
 * by four or more cannot start a block, so it is left as it is.
 */
function escapeBlockStarts(paragraph: string): string {
  return paragraph
    .replace(/^[ \t]+/, '')
    .replace(/^( {0,3})(?=[-+](?:[ \t]|$)|[-:|][-:| \t]*$|#{1,6}(?:[ \t]|$)|>)/gm, '$1\\')
    .replace(/^( {0,3}\d{1,9})(?=[.)](?:[ \t]|$))/gm, '$1\\')
    .replace(/(\n {0,3})(?==+[ \t]*(?:\n|$))/g, '$1\\')
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function clampHeadingLevel(level: number): 2 | 3 | 4 {
  if (level <= 2) return 2
  if (level >= 4) return 4
  return 3
}

function emptyParagraph(): JSONNode {
  return { type: 'paragraph' }
}

function isInlineTokenType(type: string): boolean {
  return (
    type === 'text' ||
    type === 'em' ||
    type === 'strong' ||
    type === 'del' ||
    type === 'codespan' ||
    type === 'link' ||
    type === 'image' ||
    type === 'br' ||
    type === 'escape' ||
    type === 'html'
  )
}

function numberAttr(node: JSONNode, key: string, fallback: number): number {
  const value = node.attrs?.[key]
  return typeof value === 'number' ? value : fallback
}

function stringAttr(node: JSONNode, key: string, fallback: string): string {
  const value = node.attrs?.[key]
  return typeof value === 'string' ? value : fallback
}

/**
 * Extract the URL of the first image / video in a markdown document, or
 * `null` if there isn't one. Used by `firstImagePathFromMarkdown` in the
 * publisher to expose a representative image without requiring a separate
 * featured-media field.
 */
export function firstMediaPathFromMarkdown(markdown: string): string | null {
  if (!markdown) return null
  // Cheap line scan — avoids a full parse for this read-only path.
  for (const rawLine of markdown.split(/\r?\n/)) {
    const trimmed = rawLine.trim()
    const image = trimmed.match(/^!\[[^\]]*\]\(([^)\s]+)\)/)
    if (image) return image[1].trim()
    const video = trimmed.match(VIDEO_RE)
    if (video) return video[1].trim()
  }
  return null
}
