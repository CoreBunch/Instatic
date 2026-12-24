import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test'
import '@modules/base'
import '@modules/email'
import { mailStarters } from '@core/mail'
import { borrowEditorWorkspace } from '@admin/pages/email/builder/editorWorkspace'
import { mailDesignFromSite, siteFromMailDesign } from '@admin/pages/email/builder/mailSite'
import { useEditorStore } from '@site/store/store'

let count = 0
const design = () => mailStarters('broadcast', '', () => `n${(count += 1)}`).find((starter) => starter.id === 'newsletter')!.design

describe('an email in the editor store', () => {
  const store = () => useEditorStore.getState()
  const nodes = () => store().site!.pages[0].nodes
  beforeEach(() => store().loadSite(siteFromMailDesign(design(), 'Northlight', 'broadcast'), 'email'))
  afterEach(() => store().clearSite())

  it('comes out as it went in', () => {
    const own = design()
    expect(mailDesignFromSite(siteFromMailDesign(own, 'Northlight', 'broadcast'))).toEqual(own)
  })

  it('refuses what no email can hold, and changes nothing', () => {
    const logged = spyOn(console, 'error').mockImplementation(() => {})
    const before = nodes()
    store().insertNode('base.container', {}, store().site!.pages[0].rootNodeId)
    expect(nodes()).toBe(before)
    logged.mockRestore()
  })

  it('starts from the desktop width with nothing picked, and gives the site editor its own back', () => {
    store().clearSite()
    store().createSite('Site')
    store().setActiveBreakpoint('tablet')
    store().toggleBreakpointCollapsed('mobile')
    store().setPropertiesPanelMode('floating')
    useEditorStore.setState({ selectedSelectorClassIds: ['gone'] })
    const giveBack = borrowEditorWorkspace(() => false, () => store().loadSite(siteFromMailDesign(design(), 'Northlight', 'broadcast'), 'email'))
    expect([store().activeBreakpointId, store().collapsedBreakpointIds, store().selectedSelectorClassIds, store().propertiesPanelMode]).toEqual(['desktop', [], [], 'docked'])
    store().toggleBreakpointCollapsed('mobile')
    store().setActiveBreakpoint('mobile')
    giveBack()
    expect([store().activeBreakpointId, store().collapsedBreakpointIds, store().propertiesPanelMode, store().editorSurface, store().site]).toEqual(['tablet', ['mobile'], 'floating', 'site', null])
  })

  it('wraps a loose element in a section, as one step to undo', () => {
    const body = store().site!.pages[0].rootNodeId
    const before = nodes()[body].children.length
    store().insertNode('email.text', { text: 'New' }, body)
    const last = nodes()[body].children.at(-1)!
    expect([nodes()[body].children.length, nodes()[last].moduleId, nodes()[nodes()[last].children[0]].moduleId]).toEqual([before + 1, 'email.section', 'email.text'])
    store().undo()
    expect(nodes()[body].children.length).toBe(before)
  })
})
