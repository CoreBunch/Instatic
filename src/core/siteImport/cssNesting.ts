/**
 * cssNesting — rewrite native CSS nesting as flat rules.
 *
 * The converter models a stylesheet as a flat list of rules, each with one
 * selector and optional conditions. A rule nested inside another rule
 * (`.card { &:hover { … } .title { … } @media (…) { … } }`) has no place in
 * that model, and the converter only ever read a style rule's own
 * declarations, so nested rules were lost without a warning (#656).
 *
 * `flattenCssNesting` rewrites the text before it is parsed:
 *
 *   .card { color: red; &:hover { color: blue } @media (min-width: 40rem) { padding: 1px } }
 *   →
 *   .card { color: red; }
 *   .card:hover { color: blue }
 *   @media (min-width: 40rem) { .card { padding: 1px } }
 *
 * Working on text keeps the result independent of how far a CSS engine
 * supports nesting. Source order is kept, so the cascade is unchanged.
 *
 * One deliberate difference from the specification: a nested selector under a
 * selector LIST is expanded per parent (`.a, .b { &:hover {} }` becomes
 * `.a:hover, .b:hover`) instead of `:is(.a, .b):hover`. The expanded form keeps
 * each selector's own specificity and stays a plain class selector the
 * registry can bind, which is what an author who wrote the list expects.
 *
 * Past 64 selectors the expansion stops and the lists are wrapped in `:is()`,
 * so a deep nest of long lists cannot multiply without bound.
 *
 * Text with no nested rule is returned unchanged, as is text whose braces do
 * not balance (the parser downstream reports that case), whose selectors grow
 * past a sane length, or whose flat form would outgrow a fixed size budget.
 */

/** At-rules whose block holds rules, so nesting inside them is flattened too. */
const RULE_CONTAINER_AT_RULES = new Set(['media', 'supports', 'container', 'layer', 'scope', 'starting-style'])

interface Block {
  /** Text before the `{`, trimmed. */
  prelude: string
  /** Text between the braces. */
  body: string
}

type Item = { kind: 'declaration'; text: string } | { kind: 'block'; block: Block } | { kind: 'statement'; text: string }

/**
 * Expanding a nested list per parent multiplies the selector count at every
 * level. Past this many selectors the parent list is wrapped in `:is()`
 * instead, as the specification does, so the output grows linearly.
 */
const MAX_EXPANDED_SELECTORS = 64

/** The same limit by size: every selector of a level repeats its whole parent list. */
const MAX_EXPANDED_CHARS = 2000

/** A resolved selector longer than this means runaway `&` repetition: give up. */
const MAX_SELECTOR_LENGTH = 4000

/**
 * Total characters the flattener may produce, selectors and rules together:
 * this much plus four times the input. Bounds memory whatever the nesting.
 */
const OUTPUT_BUDGET_BASE = 2_000_000

/** The text cannot be flattened safely; the caller keeps the original. */
class FlattenAbort extends Error {}

interface FlattenState {
  nested: boolean
  /** Characters still allowed; see `OUTPUT_BUDGET_BASE`. */
  budget: number
}

function charge(state: FlattenState, text: string): string {
  state.budget -= text.length
  if (state.budget < 0) throw new FlattenAbort()
  return text
}

export function flattenCssNesting(cssText: string): string {
  if (!cssText.includes('{')) return cssText
  const state: FlattenState = { nested: false, budget: OUTPUT_BUDGET_BASE + cssText.length * 4 }
  let flat: string
  try {
    flat = flattenRuleList(stripComments(cssText), null, state)
  } catch (err) {
    if (err instanceof FlattenAbort) return cssText
    throw err
  }
  return state.nested ? flat : cssText
}

/** Flatten a list of rules: a stylesheet, or the block of a rule-container at-rule. */
function flattenRuleList(text: string, parents: string[] | null, state: FlattenState): string {
  const out: string[] = []
  const declarations: string[] = []
  const flushDeclarations = () => {
    if (declarations.length === 0 || !parents) return
    out.push(charge(state, `${parents.join(', ')} { ${declarations.join('; ')}; }`))
    declarations.length = 0
  }

  for (const item of splitItems(text)) {
    if (item.kind === 'declaration') {
      // Bare declarations only mean something inside a style rule.
      if (parents) declarations.push(item.text)
      continue
    }
    if (item.kind === 'statement') {
      flushDeclarations()
      out.push(charge(state, `${item.text};`))
      continue
    }
    flushDeclarations()
    const { prelude, body } = item.block
    if (prelude.startsWith('@')) {
      const name = /^@([\w-]+)/.exec(prelude)?.[1]?.toLowerCase() ?? ''
      if (!RULE_CONTAINER_AT_RULES.has(name)) {
        out.push(charge(state, `${prelude} {${body}}`))
        continue
      }
      if (parents) state.nested = true
      out.push(`${charge(state, prelude)} { ${flattenRuleList(body, parents, state)} }`)
      continue
    }
    if (parents) state.nested = true
    out.push(flattenRuleList(body, resolveSelectors(prelude, parents, state), state))
  }
  flushDeclarations()
  return out.join('\n')
}

/** Resolve a nested rule's selector list against its parent's. */
function resolveSelectors(prelude: string, parents: string[] | null, state: FlattenState): string[] {
  const selectors = splitTopLevel(prelude, ',').map((s) => s.trim()).filter(Boolean)
  if (!parents) return selectors
  const parentChars = parents.reduce((sum, parent) => sum + parent.length, 0)
  const overLimit =
    parents.length * selectors.length > MAX_EXPANDED_SELECTORS ||
    parentChars * selectors.length > MAX_EXPANDED_CHARS
  // Plain descendant selectors fold into one `:is()` of their own, so a level
  // adds one selector, not one per pair. `&`, a leading combinator and a
  // pseudo-element cannot sit inside `:is()`; those keep one selector each and
  // rely on the length limit below.
  if (overLimit && selectors.every(canSitInsideIs)) {
    return [charge(state, `:is(${parents.join(', ')}) :is(${selectors.join(', ')})`)]
  }
  const parentRefs = overLimit ? [charge(state, `:is(${parents.join(', ')})`)] : parents
  const resolved: string[] = []
  for (const parent of parentRefs) {
    for (const selector of selectors) {
      const full = hasNestingSelector(selector)
        ? replaceNestingSelector(selector, parent)
        // A relative selector: `> .x` hangs off the parent, `.x` is a descendant.
        : `${parent} ${selector}`
      if (full.length > MAX_SELECTOR_LENGTH) throw new FlattenAbort()
      resolved.push(charge(state, full))
    }
  }
  return resolved
}

function canSitInsideIs(selector: string): boolean {
  return !hasNestingSelector(selector) && !/^[>+~]/.test(selector) && !selector.includes('::')
}

function hasNestingSelector(selector: string): boolean {
  return scan(selector, (char) => char === '&') !== -1
}

function replaceNestingSelector(selector: string, parent: string): string {
  let out = ''
  let rest = selector
  for (;;) {
    const at = scan(rest, (char) => char === '&')
    if (at === -1) return out + rest
    out += rest.slice(0, at) + parent
    rest = rest.slice(at + 1)
  }
}

/** Split a rule list or a rule body into declarations, statements and blocks. */
function splitItems(text: string): Item[] {
  const items: Item[] = []
  let rest = text
  for (;;) {
    rest = rest.replace(/^[\s;]+/, '')
    if (!rest) return items
    const custom = /^--[\w-]+\s*:/.test(rest)
    // A custom property's value may hold braces, so it runs to its `;`.
    const end = scan(rest, (char) => char === ';' || (!custom && char === '{'), custom)
    if (end === -1) {
      items.push(itemFromText(rest.trim()))
      return items
    }
    if (rest[end] === ';') {
      items.push(itemFromText(rest.slice(0, end).trim()))
      rest = rest.slice(end + 1)
      continue
    }
    const close = matchingBrace(rest, end)
    items.push({ kind: 'block', block: { prelude: rest.slice(0, end).trim(), body: rest.slice(end + 1, close) } })
    rest = rest.slice(close + 1)
  }
}

function itemFromText(text: string): Item {
  return text.startsWith('@') ? { kind: 'statement', text } : { kind: 'declaration', text }
}

function matchingBrace(text: string, open: number): number {
  let depth = 0
  for (let i = open; i < text.length; i++) {
    const skipped = skipString(text, i)
    if (skipped !== i) {
      i = skipped
      continue
    }
    if (text[i] === '{') depth++
    else if (text[i] === '}' && --depth === 0) return i
  }
  throw new FlattenAbort()
}

function splitTopLevel(text: string, separator: string): string[] {
  const parts: string[] = []
  let rest = text
  for (;;) {
    const at = scan(rest, (char) => char === separator)
    if (at === -1) {
      parts.push(rest)
      return parts
    }
    parts.push(rest.slice(0, at))
    rest = rest.slice(at + 1)
  }
}

/**
 * Index of the first character matching `test` outside strings, parentheses
 * and brackets (and outside braces when `skipBraces` is set), or -1.
 */
function scan(text: string, test: (char: string) => boolean, skipBraces = false): number {
  let depth = 0
  for (let i = 0; i < text.length; i++) {
    const skipped = skipString(text, i)
    if (skipped !== i) {
      i = skipped
      continue
    }
    const char = text[i]
    if (char === '(' || char === '[' || (skipBraces && char === '{')) depth++
    else if (char === ')' || char === ']' || (skipBraces && char === '}')) depth--
    else if (depth === 0 && test(char)) return i
  }
  return -1
}

/** When `text[i]` opens a string, the index of its closing quote; otherwise `i`. */
function skipString(text: string, i: number): number {
  const quote = text[i]
  if (quote !== '"' && quote !== "'") return i
  for (let j = i + 1; j < text.length; j++) {
    if (text[j] === '\\') j++
    else if (text[j] === quote) return j
  }
  return text.length
}

function stripComments(text: string): string {
  let out = ''
  for (let i = 0; i < text.length; i++) {
    const skipped = skipString(text, i)
    if (skipped !== i) {
      out += text.slice(i, skipped + 1)
      i = skipped
      continue
    }
    if (text[i] === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2)
      if (end === -1) return out
      i = end + 1
      continue
    }
    out += text[i]
  }
  return out
}
