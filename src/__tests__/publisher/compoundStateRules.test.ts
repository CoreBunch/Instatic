/**
 * Compound state rules at publish (`.drawer.is-open`).
 *
 * The importer binds a compound selector to its rightmost class, so
 * `.drawer.is-open` is a class rule named `is-open`. No node carries that
 * class: a script adds it at runtime. The rule reaches the published
 * stylesheet because `collectUsedStyleRuleIds` counts a class a site script
 * names as used, and the descendant rule that depends on it follows.
 */
import { describe, expect, it } from 'bun:test'
import { registry } from '@core/module-engine'
import { collectClassCSS } from '@core/publisher'
import { cssToStyleRules } from '@core/siteImport'
import type { SiteDocument, StyleRule } from '@core/page-tree'
import { makeNode, makePage, makeSite } from '../fixtures'

const CSS = `
.drawer { opacity: 0 }
.drawer.is-open { opacity: 1 }
.drawer.is-open .drawer-panel { transform: none }
.drawer-panel { transform: translateX(100%) }
.tooltip.is-shown { color: red }
`

function siteWithScripts(...sources: string[]): SiteDocument {
  const rules = cssToStyleRules(CSS).rules.map((rule, index): StyleRule => ({
    ...rule,
    id: `rule-${index}`,
    order: index,
    createdAt: 0,
    updatedAt: 0,
  }))
  const idOf = (selector: string) => rules.find((rule) => rule.selector === selector)!.id
  const root = makeNode({ id: 'root', moduleId: 'base.body', children: ['drawer'] })
  const drawer = makeNode({ id: 'drawer', moduleId: 'base.container', children: ['panel'], classIds: [idOf('.drawer')] })
  const panel = makeNode({ id: 'panel', moduleId: 'base.container', classIds: [idOf('.drawer-panel')] })
  return makeSite({
    pages: [makePage({ nodes: { root, drawer, panel } })],
    styleRules: Object.fromEntries(rules.map((rule) => [rule.id, rule])),
    files: sources.map((content, index) => ({
      id: `script-${index}`,
      path: `scripts/drawer-${index}.js`,
      type: 'script',
      content,
    }) as SiteDocument['files'][number]),
  })
}

describe('compound state rules at publish', () => {
  it('keeps a state rule, and the rules that depend on it, when a site script adds the class', () => {
    const css = collectClassCSS(
      siteWithScripts("openButton.addEventListener('click', () => drawer.classList.add('is-open'))"),
      registry,
    )
    expect(css).toContain('.drawer.is-open {')
    expect(css).toContain('.drawer.is-open .drawer-panel {')
    // A state class the script never names is still pruned.
    expect(css).not.toContain('.tooltip')
  })

  it('prunes the state rule when nothing the publisher can read names the class', () => {
    const css = collectClassCSS(siteWithScripts("console.warn('no drawer code here')"), registry)
    expect(css).toContain('.drawer {')
    expect(css).toContain('.drawer-panel {')
    expect(css).not.toContain('is-open')
  })
})
