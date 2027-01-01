/**
 * Table cells of the content editor ↔ the inside of a GFM table cell.
 *
 * An editor cell holds blocks (paragraphs, lists, images, code), while a
 * markdown cell is one line of inline text. A cell with a single paragraph is
 * written as that text. Anything else is written as plain HTML tags with
 * markdown text inside them (`<ul><li>**one**</li></ul>`), which GFM allows in
 * a cell, so the publisher renders it with no extra rule.
 *
 * Only the exact tags written here are read back as blocks. HTML with other
 * attributes, or with tags that do not match up, stays source text like the
 * rest of an author's raw HTML.
 */

import type { Token } from 'marked'
import { escapeHtml } from '@core/html-sanitize'
import { inlineToMarkdown } from './inlineMarkdown'
import { decodeEntities, htmlTokenIs, inlineTokensToBlocks, inlineTokensToNodes, mediaNode } from './inlineTokens'
import { startWithParagraph, type JSONNode } from './proseMirrorJson'

// ---------------------------------------------------------------------------
// Blocks → markdown
// ---------------------------------------------------------------------------

export function cellToMarkdown(cell: JSONNode): string {
  return escapeCellPipes(blocksToMarkdown(cell.content ?? []).replace(/\s*\n\s*/g, ' '))
}

function blocksToMarkdown(nodes: JSONNode[]): string {
  const blocks = nodes.filter((node) => node.type !== 'paragraph' || node.content?.length)
  return blocks
    .map((block, index) => {
      if (block.type !== 'paragraph') return blockToMarkdown(block)
      // Text on its own needs no tag; two paragraphs need one to stay apart.
      const text = inlineToMarkdown(block.content ?? [])
      return index === 0 && blocks[1]?.type !== 'paragraph' ? text : `<p>${text}</p>`
    })
    .join('')
}

function blockToMarkdown(node: JSONNode): string {
  const children = node.content ?? []
  const attrs = node.attrs ?? {}
  switch (node.type) {
    case 'bulletList':
      return `<ul>${children.map(blockToMarkdown).join('')}</ul>`
    case 'orderedList': {
      const start = typeof attrs.start === 'number' && attrs.start !== 1 ? ` start="${attrs.start}"` : ''
      return `<ol${start}>${children.map(blockToMarkdown).join('')}</ol>`
    }
    case 'listItem':
      return `<li>${blocksToMarkdown(children)}</li>`
    case 'blockquote':
      return `<blockquote>${blocksToMarkdown(children)}</blockquote>`
    case 'heading':
      return `<h${attrs.level}>${inlineToMarkdown(children)}</h${attrs.level}>`
    case 'horizontalRule':
      return '<hr>'
    case 'codeBlock': {
      const language = attrs.language ? ` class="language-${escapeHtml(String(attrs.language))}"` : ''
      return `<pre><code${language}>${encodeCode(children.map((child) => child.text ?? '').join(''))}</code></pre>`
    }
    case 'media':
      if (!attrs.src) return ''
      return attrs.mediaType === 'video'
        ? `<video src="${escapeHtml(String(attrs.src))}"></video>`
        : `![${attrs.alt ?? ''}](${attrs.src})`
    case 'table':
      return `<table>${children.map(blockToMarkdown).join('')}</table>`
    case 'tableRow':
      return `<tr>${children.map(blockToMarkdown).join('')}</tr>`
    case 'tableHeader':
      return `<th>${blocksToMarkdown(children)}</th>`
    case 'tableCell':
      return `<td>${blocksToMarkdown(children)}</td>`
    default:
      return ''
  }
}

/**
 * Code between tags is still read as markdown, and a cell cannot hold a line
 * break, so punctuation and line breaks are written as character references.
 */
function encodeCode(code: string): string {
  return code.replace(/[\n\t!-/:-@[-`{-~]/g, (char) => `&#${char.charCodeAt(0)};`)
}

/**
 * A bare `|` ends the cell, also inside code. The parser takes one backslash
 * off each escaped pipe before it reads the cell, so `\\|` stays a backslash
 * and a pipe. Code that already holds `\|` cannot be written in a table with
 * its backslash: it is left alone, which keeps the cells and loses only that.
 */
function escapeCellPipes(cell: string): string {
  return cell.replace(/(\\*)\|/g, (pipe, slashes: string) => (slashes.length % 2 === 0 ? `${slashes}\\|` : pipe))
}

// ---------------------------------------------------------------------------
// Markdown → blocks
// ---------------------------------------------------------------------------

export function cellTokensToBlocks(tokens: Token[]): JSONNode[] {
  const blocks: JSONNode[] = []
  let text: Token[] = []
  let index = 0
  while (index < tokens.length) {
    const element = elementAt(tokens, index)
    const nodes = element && elementToBlocks(element)
    if (!nodes) {
      text.push(tokens[index])
      index++
      continue
    }
    blocks.push(...inlineTokensToBlocks(text), ...nodes)
    text = []
    index = element.end
  }
  blocks.push(...inlineTokensToBlocks(text))
  return blocks.length > 0 ? blocks : [{ type: 'paragraph' }]
}

interface Element {
  tag: string
  /** Value of the one attribute the writer gives this tag, if it has one. */
  attribute: string | undefined
  inner: Token[]
  /** Index of the first token after the element. */
  end: number
}

const OPEN_TAG =
  /^<(?:(p|ul|li|blockquote|h[2-4]|hr|pre|table|tr|th|td)|(ol)(?: start="(\d{1,9})")?|(code)(?: class="language-([^"]*)")?|(video) src="([^"]*)")>$/

function elementAt(tokens: Token[], start: number): Element | null {
  const open = tokens[start].type === 'html' ? OPEN_TAG.exec(tokens[start].raw) : null
  if (!open) return null
  const tag = open[1] ?? open[2] ?? open[4] ?? open[6]
  const attribute = open[3] ?? open[5] ?? open[7]
  if (tag === 'hr') return { tag, attribute, inner: [], end: start + 1 }
  let depth = 1
  for (let index = start + 1; index < tokens.length; index++) {
    if (htmlTokenIs(tokens[index], `</${tag}>`)) depth--
    else if (tokens[index].type === 'html' && OPEN_TAG.exec(tokens[index].raw)?.slice(1).includes(tag)) depth++
    if (depth === 0) return { tag, attribute, inner: tokens.slice(start + 1, index), end: index + 1 }
  }
  return null
}

/**
 * The elements directly inside another one, or null when there is anything
 * else between them. Checked before any of their content is read, so markup
 * that turns out not to be ours is never walked twice.
 */
function childElements(parent: Element, tags: string[]): Element[] | null {
  const children: Element[] = []
  let index = 0
  while (index < parent.inner.length) {
    const child = elementAt(parent.inner, index)
    if (child && tags.includes(child.tag)) {
      children.push(child)
      index = child.end
    } else if (parent.inner[index].raw.trim() === '') {
      index++
    } else {
      return null
    }
  }
  return children.length > 0 ? children : null
}

function elementToBlocks(element: Element): JSONNode[] | null {
  const { tag, attribute, inner } = element
  switch (tag) {
    case 'p':
      return inlineTokensToBlocks(inner)
    case 'ul':
    case 'ol': {
      const items = childElements(element, ['li'])
      if (!items) return null
      const list: JSONNode = {
        type: tag === 'ul' ? 'bulletList' : 'orderedList',
        content: items.map((item) => ({ type: 'listItem', content: startWithParagraph(cellTokensToBlocks(item.inner)) })),
      }
      if (attribute !== undefined && attribute !== '1') list.attrs = { start: Number(attribute) }
      return [list]
    }
    case 'blockquote':
      return [{ type: 'blockquote', content: cellTokensToBlocks(inner) }]
    case 'h2':
    case 'h3':
    case 'h4': {
      const content = inlineTokensToNodes(inner)
      return [{ type: 'heading', attrs: { level: Number(tag[1]) }, content: content.length > 0 ? content : undefined }]
    }
    case 'hr':
      return [{ type: 'horizontalRule' }]
    case 'pre': {
      const code = childElements(element, ['code'])
      if (code?.length !== 1) return null
      const text = decodeCode(code[0].inner.map((token) => token.raw).join(''))
      return [{
        type: 'codeBlock',
        attrs: code[0].attribute ? { language: decodeEntities(code[0].attribute) } : undefined,
        content: text ? [{ type: 'text', text }] : undefined,
      }]
    }
    case 'video':
      return inner.length === 0 ? [mediaNode('video', decodeEntities(attribute ?? ''), '')] : null
    case 'table': {
      const rows = childElements(element, ['tr'])?.map((row) => childElements(row, ['th', 'td']))
      if (!rows?.every((row) => row !== null)) return null
      return [{
        type: 'table',
        content: rows.map((cells) => ({
          type: 'tableRow',
          content: cells.map((cell) => ({
            type: cell.tag === 'th' ? 'tableHeader' : 'tableCell',
            content: cellTokensToBlocks(cell.inner),
          })),
        })),
      }]
    }
    default:
      // `li`, `tr`, `th`, `td` and `code` only mean something in their parent.
      return null
  }
}

/** One pass, so `&#38;lt;` reads back as `&lt;` and not as `<`. */
function decodeCode(html: string): string {
  return html.replace(/&(?:#(\d{1,3})|lt|gt|quot|amp);/g, (reference, code?: string) =>
    code ? String.fromCharCode(Number(code)) : decodeEntities(reference))
}
