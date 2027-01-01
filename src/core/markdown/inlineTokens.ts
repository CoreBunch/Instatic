/**
 * Inline parser for the content editor: turns the inline tokens `marked`
 * finds in a block into ProseMirror text runs with marks, hard breaks and,
 * for images, block-level media nodes.
 */

import type { Token, Tokens } from 'marked'
import { sameMark, type JSONMark, type JSONNode } from './proseMirrorJson'

/**
 * The blocks an inline run stands for. Media is a block in the editor, so the
 * run is split at every image and the text around it becomes paragraphs.
 */
export function inlineTokensToBlocks(tokens: Token[]): JSONNode[] {
  const blocks: JSONNode[] = []
  let text: Token[] = []
  const flush = () => {
    const content = inlineTokensToNodes(text, [])
    text = []
    if (content.some((node) => node.type !== 'text' || node.marks || node.text?.trim())) blocks.push({ type: 'paragraph', content })
  }
  for (const token of unwrapTextTokens(tokens)) {
    if (token.type === 'image') {
      flush()
      const image = token as Tokens.Image
      blocks.push(mediaNode('image', image.href, image.text))
    } else {
      text.push(token)
    }
  }
  flush()
  return blocks
}

/** A tight list item holds its inline tokens inside one `text` token. */
function unwrapTextTokens(tokens: Token[]): Token[] {
  return tokens.flatMap((token) => (token.type === 'text' && token.tokens?.length ? unwrapTextTokens(token.tokens) : [token]))
}

/** Accumulates marks down the recursion stack. */
export function inlineTokensToNodes(tokens: Token[], marks: JSONMark[] = []): JSONNode[] {
  const out: JSONNode[] = []
  pushInlineGroup(out, tokens, marks)
  return mergeAdjacentText(out)
}

/**
 * Expand inline `<u>` … `</u>` HTML pairs into synthetic `instaticUnderline`
 * tokens, then walk each resulting token with the given mark stack.
 * Called at the entry point AND whenever the walker recurses into a
 * marked child group (em / strong / del / link / instaticUnderline), so nested
 * underlines inside bold / italic / etc. survive the round-trip.
 *
 * Markdown has no native underline syntax — we round-trip it as inline
 * HTML, which is the only stable way to keep underline marks across
 * save + reload cycles.
 */
function pushInlineGroup(out: JSONNode[], tokens: Token[], marks: JSONMark[]): void {
  const expanded = expandInlineHtmlMarkPairs(tokens, '<u>', '</u>', 'instaticUnderline')
  for (const token of expanded) pushInline(out, token, marks)
}

function expandInlineHtmlMarkPairs(
  tokens: Token[],
  openTag: string,
  closeTag: string,
  syntheticType: string,
): Token[] {
  const out: Token[] = []
  let i = 0
  while (i < tokens.length) {
    const t = tokens[i]
    if (t.type === 'html' && htmlTokenIs(t, openTag)) {
      // Scan ahead for the matching close tag at the same nesting level.
      let depth = 1
      let j = i + 1
      while (j < tokens.length && depth > 0) {
        const candidate = tokens[j]
        if (candidate.type === 'html') {
          if (htmlTokenIs(candidate, openTag)) depth++
          else if (htmlTokenIs(candidate, closeTag)) depth--
        }
        if (depth === 0) break
        j++
      }
      if (j < tokens.length && depth === 0) {
        const inner = tokens.slice(i + 1, j)
        out.push({
          type: syntheticType,
          raw: '',
          tokens: expandInlineHtmlMarkPairs(inner, openTag, closeTag, syntheticType),
        } as unknown as Token)
        i = j + 1
        continue
      }
    }
    out.push(t)
    i++
  }
  return out
}

export function htmlTokenIs(token: Token, tag: string): boolean {
  if (token.type !== 'html') return false
  const text = ((token as Tokens.HTML).text ?? '').trim().toLowerCase()
  return text === tag.toLowerCase()
}

function pushInline(out: JSONNode[], token: Token, marks: JSONMark[]): void {
  switch (token.type) {
    case 'text': {
      const t = token as Tokens.Text
      // Marked nests inline tokens inside `text` when it contains parsed
      // children (e.g. links inside a text span). Honour that.
      if (t.tokens && t.tokens.length > 0) {
        for (const inner of t.tokens) pushInline(out, inner, marks)
      } else if (t.text) {
        out.push(textNode(decodeEntities(t.text), marks))
      }
      return
    }
    case 'escape': {
      out.push(textNode((token as Tokens.Escape).text, marks))
      return
    }
    case 'em': {
      pushInlineGroup(out, (token as Tokens.Em).tokens ?? [], addMark(marks, { type: 'italic' }))
      return
    }
    case 'strong': {
      pushInlineGroup(out, (token as Tokens.Strong).tokens ?? [], addMark(marks, { type: 'bold' }))
      return
    }
    case 'del': {
      pushInlineGroup(out, (token as Tokens.Del).tokens ?? [], addMark(marks, { type: 'strike' }))
      return
    }
    case 'codespan': {
      out.push(textNode(decodeEntities((token as Tokens.Codespan).text), addMark(marks, { type: 'code' })))
      return
    }
    case 'link': {
      const link = token as Tokens.Link
      // The title is only set when the markdown has one, so a link without
      // a title keeps the same attrs it always had.
      const linkMark: JSONMark = {
        type: 'link',
        attrs: link.title ? { href: link.href, title: link.title } : { href: link.href },
      }
      pushInlineGroup(out, link.tokens ?? [], addMark(marks, linkMark))
      return
    }
    case 'image': {
      // Only an image nested in a mark (a linked image) gets here: a media
      // node is a block and cannot sit inside text, so its alt text stays.
      const img = token as Tokens.Image
      if (img.text) out.push(textNode(img.text, marks))
      return
    }
    case 'br':
      out.push({ type: 'hardBreak' })
      return
    case 'html': {
      // The serialiser writes a hard break as inline `<br>`.
      if (htmlTokenIs(token, '<br>')) {
        out.push({ type: 'hardBreak' })
        return
      }
      const raw = (token as Tokens.HTML).text
      if (raw) out.push(textNode(raw, marks))
      return
    }
    case 'instaticUnderline': {
      const inner = (token as unknown as { tokens?: Token[] }).tokens ?? []
      pushInlineGroup(out, inner, addMark(marks, { type: 'underline' }))
      return
    }
    default: {
      const text = (token as { text?: string }).text
      if (typeof text === 'string') out.push(textNode(decodeEntities(text), marks))
    }
  }
}

function textNode(text: string, marks: JSONMark[]): JSONNode {
  return marks.length > 0
    ? { type: 'text', text, marks: marks.map(cloneMark) }
    : { type: 'text', text }
}

function addMark(marks: JSONMark[], mark: JSONMark): JSONMark[] {
  if (marks.some((m) => sameMark(m, mark))) return marks
  return [...marks, mark]
}

function cloneMark(mark: JSONMark): JSONMark {
  return mark.attrs ? { type: mark.type, attrs: { ...mark.attrs } } : { type: mark.type }
}

function mergeAdjacentText(nodes: JSONNode[]): JSONNode[] {
  const out: JSONNode[] = []
  for (const node of nodes) {
    const previous = out[out.length - 1]
    if (
      node.type === 'text' &&
      previous &&
      previous.type === 'text' &&
      sameMarks(previous.marks, node.marks)
    ) {
      previous.text = (previous.text ?? '') + (node.text ?? '')
    } else {
      out.push(node)
    }
  }
  return out
}

function sameMarks(a: JSONMark[] | undefined, b: JSONMark[] | undefined): boolean {
  const aArr = a ?? []
  const bArr = b ?? []
  if (aArr.length !== bArr.length) return false
  return aArr.every((mark, index) => sameMark(mark, bArr[index]))
}

export function mediaNode(mediaType: 'image' | 'video', src: string, alt: string): JSONNode {
  return {
    type: 'media',
    attrs: { mediaType, src, alt },
  }
}

export function decodeEntities(text: string): string {
  // Marked HTML-encodes `&`, `<`, `>`, `"`, `'`; decode the fixed set back.
  // `&amp;` MUST be last, else `&amp;lt;`→`<` double-unescapes (js/double-escaping).
  return text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
}
