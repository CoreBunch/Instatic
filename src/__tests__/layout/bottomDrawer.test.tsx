/**
 * Bottom drawer — plugin panels with `placement: 'bottom'`: opened from the
 * rail, side by side below the canvas, independent of the left sidebar, with
 * the open panels, height and width shares kept in the stored site layout.
 */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { activateEditorPlugin, pluginRuntime } from '@core/plugins/runtime'
import type { PluginManifest } from '@core/plugin-sdk'
import { BottomDrawer } from '@site/sidebars/BottomDrawer'
import { PanelRail } from '@site/sidebars/PanelRail'
import {
  restoreStoredSiteEditorLayout,
  selectSiteLayoutState,
  siteLayoutFromSelection,
} from '@site/layout/siteEditorLayoutPersistence'
import { useEditorStore } from '@site/store/store'

const manifest: PluginManifest = {
  id: 'acme.code',
  name: 'Code',
  version: '1.0.0',
  apiVersion: 1,
  permissions: ['editor.panels'],
  grantedPermissions: ['editor.panels'],
  entrypoints: { editor: 'editor/index.js' },
  resources: [],
  adminPages: [],
}

const initial = useEditorStore.getState()

function registerPanels() {
  pluginRuntime.registerPanel(manifest, {
    id: 'acme.code.html', label: 'HTML', iconName: 'code', placement: 'bottom', component: () => <p>html view</p>,
  })
  pluginRuntime.registerPanel(manifest, {
    id: 'acme.code.css', label: 'CSS', iconName: 'code', placement: 'bottom', component: () => <p>css view</p>,
  })
  pluginRuntime.registerPanel(manifest, {
    id: 'acme.code.notes', label: 'Notes', iconName: 'box', component: () => <p>notes</p>,
  })
}

function renderEditorChrome() {
  return render(<><PanelRail /><BottomDrawer /></>)
}

const clickRail = (panelId: string) => fireEvent.click(screen.getByTestId(`panel-rail-plugin:acme.code.${panelId}`))

beforeEach(() => {
  pluginRuntime.reset()
  useEditorStore.setState({
    openBottomPanelIds: [],
    bottomDrawerHeight: initial.bottomDrawerHeight,
    bottomPanelWeights: {},
    activePluginPanelId: null,
    explorerPanelOpen: true,
  })
})

afterEach(() => {
  cleanup()
  pluginRuntime.reset()
})

describe('bottom drawer', () => {
  it('is absent until a bottom panel is opened, then shows open panels side by side', () => {
    registerPanels()
    renderEditorChrome()
    expect(screen.queryByTestId('bottom-drawer')).toBeNull()

    clickRail('html')
    clickRail('css')
    expect(screen.getByText('html view')).toBeDefined()
    expect(screen.getByText('css view')).toBeDefined()

    clickRail('html')
    expect(screen.queryByText('html view')).toBeNull()

    // The panel's own close button closes it too; the last one takes the drawer with it.
    fireEvent.click(screen.getByTestId('panel-close-plugin-acme.code.css'))
    expect(screen.queryByTestId('bottom-drawer')).toBeNull()
  })

  it('leaves the left sidebar alone, and left panels out of the drawer', () => {
    registerPanels()
    renderEditorChrome()

    clickRail('html')
    expect(useEditorStore.getState().explorerPanelOpen).toBe(true)

    clickRail('notes')
    expect(useEditorStore.getState().activePluginPanelId).toBe('acme.code.notes')
    expect(screen.queryByText('notes')).toBeNull()
    expect(screen.getByText('html view')).toBeDefined()
  })

  it('stays put when the selection changes', () => {
    registerPanels()
    renderEditorChrome()
    clickRail('html')
    act(() => useEditorStore.setState({ selectedNodeId: 'a', selectedNodeIds: ['a'] }))
    expect(screen.getByText('html view')).toBeDefined()
    act(() => useEditorStore.setState({ selectedNodeId: null, selectedNodeIds: [] }))
    expect(screen.getByText('html view')).toBeDefined()
  })

  it('shows a stored open panel once its plugin registers, and drops it when the plugin goes', () => {
    useEditorStore.setState({ openBottomPanelIds: ['acme.code.html'] })
    renderEditorChrome()
    expect(screen.queryByTestId('bottom-drawer')).toBeNull()
    act(registerPanels)
    expect(screen.getByText('html view')).toBeDefined()
    act(() => pluginRuntime.reset())
    expect(screen.queryByTestId('bottom-drawer')).toBeNull()
  })

  it('resizes by keyboard and by dragging, within its limits', () => {
    registerPanels()
    useEditorStore.setState({ openBottomPanelIds: ['acme.code.html'] })
    renderEditorChrome()
    const handle = screen.getByRole('separator', { name: 'Resize bottom drawer' })
    fireEvent.keyDown(handle, { key: 'ArrowUp' })
    expect(useEditorStore.getState().bottomDrawerHeight).toBe(290)
    fireEvent.keyDown(handle, { key: 'Home' })
    expect(handle.getAttribute('aria-valuenow')).toBe(handle.getAttribute('aria-valuemin'))

    Object.defineProperty(screen.getByTestId('bottom-drawer'), 'offsetHeight', { value: 300 })
    handle.setPointerCapture = () => {}
    fireEvent.pointerDown(handle, { pointerId: 1, clientY: 500 })
    fireEvent.pointerMove(handle, { pointerId: 1, clientY: 420 })
    expect(useEditorStore.getState().bottomDrawerHeight).not.toBe(380)
    fireEvent.lostPointerCapture(handle, { pointerId: 1 })
    expect(useEditorStore.getState().bottomDrawerHeight).toBe(380)
  })

  it('shares the width between two neighbours by dragging, arrow keys and double-click', () => {
    registerPanels()
    useEditorStore.setState({ openBottomPanelIds: ['acme.code.html', 'acme.code.css'] })
    renderEditorChrome()
    const divider = screen.getByRole('separator', { name: 'Resize HTML and CSS' })
    const panels = [divider.previousElementSibling, divider.nextElementSibling] as HTMLElement[]
    for (const panel of panels) {
      panel.style.minWidth = '120px'
      panel.getBoundingClientRect = () => ({ width: 400 }) as DOMRect
    }
    divider.setPointerCapture = () => {}
    const weights = () => useEditorStore.getState().bottomPanelWeights
    const drag = (dx: number) => {
      fireEvent.pointerDown(divider, { pointerId: 1, clientX: 500 })
      fireEvent.pointerMove(divider, { pointerId: 1, clientX: 500 + dx })
    }

    drag(200)
    expect(weights()).toEqual({})
    expect(panels[0].style.getPropertyValue('--panel-weight')).toBe('1.5')
    fireEvent.lostPointerCapture(divider, { pointerId: 1 })
    expect(weights()).toEqual({ 'acme.code.html': 1.5, 'acme.code.css': 0.5 })

    fireEvent.doubleClick(divider)
    expect(weights()).toEqual({ 'acme.code.html': 1, 'acme.code.css': 1 })

    // Neither panel gets narrower than its minimum.
    drag(-1000)
    fireEvent.lostPointerCapture(divider, { pointerId: 1 })
    expect(weights()['acme.code.html']).toBeCloseTo(0.3)

    fireEvent.doubleClick(divider)
    fireEvent.keyDown(divider, { key: 'ArrowRight' })
    expect(weights()['acme.code.html']).toBeCloseTo(1.06)
  })

  it('round-trips open panels, height and width shares through the stored site layout', () => {
    const bottomPanelWeights = { 'acme.code.css': 1.5 }
    useEditorStore.setState({ openBottomPanelIds: ['acme.code.css'], bottomDrawerHeight: 340, bottomPanelWeights })
    const stored = siteLayoutFromSelection(selectSiteLayoutState(useEditorStore.getState()))
    useEditorStore.setState({ openBottomPanelIds: [], bottomDrawerHeight: 200, bottomPanelWeights: {} })
    restoreStoredSiteEditorLayout(useEditorStore, stored)
    expect(useEditorStore.getState().bottomPanelWeights).toEqual(bottomPanelWeights)
    expect(useEditorStore.getState().openBottomPanelIds).toEqual(['acme.code.css'])
    expect(useEditorStore.getState().bottomDrawerHeight).toBe(340)
  })

  it('keeps the current drawer when a stored layout predates it', () => {
    useEditorStore.setState({ openBottomPanelIds: ['acme.code.css'], bottomDrawerHeight: 340 })
    restoreStoredSiteEditorLayout(useEditorStore, {})
    expect(useEditorStore.getState().openBottomPanelIds).toEqual(['acme.code.css'])
    expect(useEditorStore.getState().bottomDrawerHeight).toBe(340)
  })

  it('opens a panel where it belongs when its plugin asks, and refuses other plugins\' panels', async () => {
    registerPanels()
    renderEditorChrome()
    let reveal: (panelId: string) => void = () => {}
    await activateEditorPlugin(manifest, {
      activate(api) {
        reveal = api.editor.panels.reveal
      },
    })

    act(() => reveal('acme.code.css'))
    act(() => reveal('acme.code.css'))
    expect(useEditorStore.getState().openBottomPanelIds).toEqual(['acme.code.css'])
    expect(useEditorStore.getState().activePluginPanelId).toBeNull()

    act(() => reveal('acme.code.notes'))
    expect(useEditorStore.getState().activePluginPanelId).toBe('acme.code.notes')

    act(() => reveal('acme.code.missing'))
    expect(useEditorStore.getState().openBottomPanelIds).toEqual(['acme.code.css'])
    expect(() => reveal('other.plugin.panel')).toThrow('must start with "acme.code."')
  })

  it('lists the supported placements on the editor API', async () => {
    let placements: readonly string[] = []
    await activateEditorPlugin(manifest, {
      activate(api) {
        placements = api.editor.panels.placements
      },
    })
    expect(placements).toEqual(['left', 'bottom'])
  })
})
