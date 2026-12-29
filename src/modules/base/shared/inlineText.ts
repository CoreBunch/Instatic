/**
 * Shared helpers for text modules that support hard line breaks (`base.text`,
 * `base.button`, `base.link`).
 *
 * The stored value keeps newlines as `\n`. Text elements that own a semantic
 * tag turn each `\n` into a `<br>` so a hard break shows live in the canvas AND
 * survives publish (the publisher's DOMPurify pass allows `<br>`). No-wrapper
 * mixed-content text bypasses these helpers and preserves literal whitespace.
 * This is what makes inline editing's Enter-key behaviour faithful: a break the
 * author types in an editable text element is a break everywhere.
 *
 * Two entry points because the two surfaces escape differently:
 *   - `textToBreakHtml` — for the publisher, whose `escapeProps` has ALREADY
 *     HTML-escaped the prop value, so we only insert the `<br>`s.
 *   - `rawTextToBreakHtml` — for the canvas (`dangerouslySetInnerHTML`), which
 *     receives the RAW stored value, so we escape first, then insert `<br>`s.
 */
import type { InlineEditBinding } from '@core/module-engine'
import { escapeHtml } from '@modules/base/utils/escape'

/** `\n` → `<br>` on an already-escaped string (publisher render path). */
export function textToBreakHtml(escapedText: string): string {
  return escapedText.replace(/\n/g, '<br>')
}

/** Escape a raw stored value, then `\n` → `<br>` (canvas render path). */
export function rawTextToBreakHtml(rawText: string): string {
  return escapeHtml(rawText).replace(/\n/g, '<br>')
}

const TEXT_NODE = 3

/**
 * Read the edited text back out of a `contentEditable` element: the text
 * nodes as they are stored in the DOM, with each `<br>` as `\n`.
 *
 * This walks the DOM instead of reading `innerText`, because `innerText`
 * returns the text as RENDERED: under `text-transform: uppercase` it hands
 * back upper-case characters, and storing those would overwrite what the
 * author typed with what a style made it look like. (`textContent` is not an
 * option either: it drops `<br>` breaks entirely.)
 */
export function readInlineEditableText(el: Node): string {
  let text = ''
  for (const child of Array.from(el.childNodes)) {
    if (child.nodeType === TEXT_NODE) text += (child as Text).data
    else if (child.nodeName === 'BR') text += '\n'
    else text += readInlineEditableText(child)
  }
  return text
}

/**
 * Props a text module spreads onto its element to BECOME the inline editor.
 * The element is `contentEditable` (plaintext-only — no rich formatting or
 * pasted markup) and carries the live-edit handlers + ref.
 *
 * Critically it provides NEITHER `dangerouslySetInnerHTML` NOR children: React
 * must not own the element's content while it is being edited. React 19
 * re-applies `dangerouslySetInnerHTML` on EVERY commit of an element (it does
 * not skip on an unchanged `__html`), and the live-commit re-renders fire one
 * commit per keystroke — so a React-owned content prop would overwrite the
 * user's typing and collapse the caret to the start every keystroke. Instead
 * the canvas seeds the element's content imperatively once (see
 * `seedInlineEditableContent`) and React leaves the contentEditable DOM alone.
 *
 * The module must render NO children alongside these props.
 */
export function inlineEditableElementProps(binding: InlineEditBinding) {
  return {
    ref: binding.ref,
    // `plaintext-only` keeps the surface a pure text field — Cmd+B, pasted
    // HTML, etc. can't introduce formatting. React's DOM types accept it.
    contentEditable: 'plaintext-only' as const,
    suppressContentEditableWarning: true,
    spellCheck: false,
    onInput: binding.onInput,
    onKeyDown: binding.onKeyDown,
    onBlur: binding.onBlur,
  }
}

/**
 * Seed the inline-editor element's content from the session's initial value,
 * imperatively (NOT through React). The value is HTML-escaped, so the only
 * markup is the `<br>`s we insert from newlines — never user HTML. Call once,
 * when the session opens, before placing the caret.
 */
export function seedInlineEditableContent(el: HTMLElement, initialValue: string): void {
  el.innerHTML = rawTextToBreakHtml(initialValue)
}
