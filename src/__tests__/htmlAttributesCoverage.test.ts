/**
 * The Properties panel offers an Attributes view on every node, so every base
 * module that renders its own element must declare `htmlAttributes` and emit
 * it. A module that forgets drops whatever the author types there without a
 * word (#834 for svg, then list, video and form message).
 *
 * Modules listed in EMITS_ELSEWHERE take attributes through another path; the
 * rest of the exceptions render no element of their own to put them on.
 */
import { describe, expect, it } from 'bun:test'
import { registry } from '@core/module-engine'
import '@modules/base'

const EMITS_ELSEWHERE: Record<string, string> = {
  'base.body': 'the page shell writes them on <body> (bodyHtmlAttributes in the publisher)',
  'base.loop': 'renderLoop writes them on the loop root',
}

const NO_ELEMENT_OF_ITS_OWN: Record<string, string> = {
  'base.outlet': 'on page routes the composer splices the matched page in its place, so attributes would show on the canvas and vanish when published',
  'base.slot-instance': 'a slot fill is replaced by its children at publish',
  'base.slot-outlet': 'replaced by the slot fill at publish',
  'base.visual-component-ref': 'replaced by the component tree at publish',
}

describe('every base module honours the Attributes view', () => {
  const baseModules = registry.list().filter((def) => def.id.startsWith('base.'))

  for (const def of baseModules) {
    if (def.id in EMITS_ELSEWHERE || def.id in NO_ELEMENT_OF_ITS_OWN) continue
    it(`${def.id} declares htmlAttributes`, () => {
      expect(Object.keys(def.schema)).toContain('htmlAttributes')
    })
  }

  it('lists no exception that is not a registered module', () => {
    const ids = new Set(baseModules.map((def) => def.id))
    for (const id of [...Object.keys(EMITS_ELSEWHERE), ...Object.keys(NO_ELEMENT_OF_ITS_OWN)]) {
      expect(ids.has(id)).toBe(true)
    }
  })
})
