/**
 * Native CSS nesting in an imported stylesheet (#656). Nested rules used to
 * be dropped without a warning; they are now flattened before conversion.
 */
import { describe, it, expect } from 'bun:test'
import { cssToStyleRules } from '@core/siteImport'
import { flattenCssNesting } from '../../core/siteImport/cssNesting'

function convert(css: string) {
  const result = cssToStyleRules(css)
  return {
    result,
    bySelector: (selector: string) => result.rules.find((rule) => rule.selector === selector),
  }
}

describe('cssToStyleRules: nested rules', () => {
  it('keeps a nested pseudo-class rule', () => {
    const { bySelector } = convert('.card { color: red; &:hover { color: blue; } }')
    expect(bySelector('.card')?.styles.color).toBe('red')
    expect(bySelector('.card:hover')?.styles.color).toBe('blue')
  })

  it('keeps a nested descendant and child rule', () => {
    const { bySelector } = convert('.card { .title { margin: 0; } > .body { padding: 4px; } }')
    expect(bySelector('.card .title')?.styles.marginTop).toBe('0px')
    expect(bySelector('.card > .body')?.styles.paddingTop).toBe('4px')
  })

  it('resolves & in the middle of a selector and under a selector list', () => {
    const { bySelector } = convert('.a, .b { .dark & { color: white; } &.on { color: green; } }')
    expect(bySelector('.dark .a')?.styles.color).toBe('white')
    expect(bySelector('.dark .b')?.styles.color).toBe('white')
    expect(bySelector('.a.on, .b.on')?.styles.color).toBe('green')
  })

  it('flattens several levels', () => {
    const { bySelector } = convert('.nav { .item { &:hover { color: red; } } }')
    expect(bySelector('.nav .item:hover')?.styles.color).toBe('red')
  })

  it('keeps declarations written after a nested rule', () => {
    const { result } = convert('.card { color: red; &:hover { color: blue; } padding: 2px; }')
    const card = result.rules.filter((rule) => rule.selector === '.card')
    expect(card.some((rule) => rule.styles.color === 'red')).toBe(true)
    expect(card.some((rule) => rule.styles.paddingTop === '2px')).toBe(true)
  })

  it('moves a nested media query out with the parent selector inside', () => {
    const { result } = convert('.card { color: red; @media (min-width: 700px) { color: blue; } }')
    const serialized = JSON.stringify(result)
    expect(serialized).toContain('blue')
    expect(result.rules.some((rule) => rule.selector === '.card')).toBe(true)
  })

  it('does not treat braces in strings or custom properties as nesting', () => {
    // Asserted on the flattened text: the test DOM's own parser misreads a
    // brace inside a string, with or without nesting.
    expect(flattenCssNesting('.q { --shape: { a: b }; &::before { content: "{"; } &:hover { color: red; } }')).toBe(
      '.q { --shape: { a: b }; }\n.q::before { content: "{"; }\n.q:hover { color: red; }',
    )
  })

  it('stops multiplying selectors in a deep nest of long lists', () => {
    const list = Array.from({ length: 10 }, (_, i) => `.c${i}`).join(', ')
    const depth = 12
    const css = `${`${list} { `.repeat(depth)}color: red;${' }'.repeat(depth)}`
    const flat = flattenCssNesting(css)
    expect(flat.length).toBeLessThan(20_000)
    expect(flat).toContain(':is(')
  })

  it('gives up on runaway & repetition instead of growing without bound', () => {
    const depth = 30
    const css = `.a { ${'& & { '.repeat(depth)}color: red;${' }'.repeat(depth)} }`
    expect(flattenCssNesting(css)).toBe(css)
  })

  it('leaves a stylesheet without nesting untouched', () => {
    const flat = '.card { color: red; }\n.card:hover { color: blue; }'
    const { result, bySelector } = convert(flat)
    expect(result.rules).toHaveLength(2)
    expect(bySelector('.card:hover')?.styles.color).toBe('blue')
  })

  it('leaves the text alone when many long selectors would outgrow the size budget', () => {
    const parent = `.${'a'.repeat(3000)}`
    const css = `${parent} { ${Array(2000).fill('&').join(',')} { color: red } }`
    expect(flattenCssNesting(css)).toBe(css)
  })
})
