import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test'
import '@modules/base'
import '@modules/email'
import { mailStarters, siteMailClass } from '@core/mail'
import type { StyleRule } from '@core/page-tree'
import { borrowEditorWorkspace } from '@admin/pages/email/builder/editorWorkspace'
import { mailDesignFromSite, siteFromMailDesign } from '@admin/pages/email/builder/mailSite'
import { useEditorStore } from '@site/store/store'

let count = 0
const design = () => mailStarters('broadcast', '', () => `n${(count += 1)}`).find((starter) => starter.id === 'newsletter')!.design

describe('an email in the editor store', () => {
  const store = () => useEditorStore.getState()
  const nodes = () => store().site!.pages[0].nodes
  beforeEach(() => store().loadSite(siteFromMailDesign(design(), 'Northlight', 'broadcast', []), 'email'))
  afterEach(() => store().clearSite())

  it('comes out as it went in', () => {
    const own = design()
    expect(mailDesignFromSite(siteFromMailDesign(own, 'Northlight', 'broadcast', []))).toEqual(own)
  })

  it('offers the classes of the site, and keeps only those it uses', () => {
    const rule = (name: string): StyleRule => ({ id: name, name, kind: 'class', selector: `.${name}`, order: 3, styles: {}, contextStyles: {}, createdAt: 0, updatedAt: 0 })
    const cta = siteMailClass(rule('cta'), 0, { color: 'rgb(18, 52, 86)', paddingTop: '14px', width: 'auto' }, { color: 'rgb(18, 52, 86)', paddingTop: '10px' })!
    expect([cta.styles, cta.contextStyles]).toEqual([{ color: '#123456', paddingTop: '14px' }, { mobile: { paddingTop: '10px' } }])
    expect(siteMailClass(rule('grid'), 1, { width: 'auto' }, {})).toBeNull()
    // The email's own class of that name stays what it is.
    const clash = siteMailClass(rule('email-button'), 2, { color: 'rgb(0, 0, 0)' }, {})!
    const own = design()
    const site = siteFromMailDesign(own, 'Northlight', 'broadcast', [cta, clash])
    expect([cta.id in site.styleRules, clash.id in site.styleRules]).toEqual([true, false])
    expect(mailDesignFromSite(site)).toEqual(own)

    store().loadSite(site, 'email')
    store().addNodeClass(store().site!.pages[0].rootNodeId, cta.id)
    const kept = mailDesignFromSite(store().site!)
    expect(kept.styleRules[cta.id]).toEqual(cta)
    // Opened again after the site changed: the email looks as it did.
    const changed = { ...cta, styles: { color: '#ffffff' } }
    expect(siteFromMailDesign(kept, 'Northlight', 'broadcast', [changed]).styleRules[cta.id].styles).toEqual(cta.styles)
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
    const giveBack = borrowEditorWorkspace(() => false, () => store().loadSite(siteFromMailDesign(design(), 'Northlight', 'broadcast', []), 'email'))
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
