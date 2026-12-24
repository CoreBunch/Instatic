/**
 * The editor store serves the site editor and the email builder in turn. What
 * is open, how the canvas stands and which width or condition is being styled
 * belong to the one that set them: `borrowEditorWorkspace` starts the email
 * from a known state and gives the site editor its own back.
 */
import { DEFAULT_LEFT_PANEL_MODES } from '@site/store/slices/leftDock'
import { useEditorStore } from '@site/store/store'
import type { EditorStore } from '@site/store/types'

const BORROWED = [
  'activeBreakpointId', 'activeConditionId', 'collapsedBreakpointIds', 'canvasMode', 'canvasView', 'runScripts', 'zoom', 'panX', 'panY',
  'propertiesPanel', 'propertiesPanelMode', 'leftSidebarWidth', 'leftPanelModes',
  'explorerPanelOpen', 'explorerPanelTab', 'selectorsPanelOpen', 'frameworkPanelOpen', 'dependenciesPanelOpen', 'isAgentOpen', 'activePluginPanelId',
] as const satisfies ReadonlyArray<keyof EditorStore>

/** Set the store up for an email. `narrow`: one side panel fits, so the layers come first and selecting something brings its properties. */
export function borrowEditorWorkspace(narrow: () => boolean, load: () => void): () => void {
  const store = useEditorStore.getState()
  const before = Object.fromEntries(BORROWED.map((key) => [key, store[key]])) as Pick<EditorStore, (typeof BORROWED)[number]>
  store.clearSite()
  load()
  useEditorStore.setState({
    // Styles go to the email's own base unless its phone frame is picked.
    activeBreakpointId: 'desktop',
    activeConditionId: null,
    collapsedBreakpointIds: [],
    canvasMode: 'select',
    canvasView: 'design',
    runScripts: false,
    leftPanelModes: { ...DEFAULT_LEFT_PANEL_MODES },
    propertiesPanelMode: 'docked',
    propertiesPanel: { ...store.propertiesPanel, collapsed: narrow() },
    activePluginPanelId: null,
  })
  store.setLeftSidebarPanel('explorer')
  store.setExplorerPanelTab('layers')
  return () => {
    useEditorStore.getState().clearSite()
    useEditorStore.setState(before)
  }
}
