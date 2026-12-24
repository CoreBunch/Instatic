/** The built-in panels of the left dock: which are open, and which make way for each other. */
import type { EditorStore } from '@site/store/types'
import type { PanelMode } from '@admin/state/workspaceLayoutStorage'

export type LeftSidebarPanelId =
  | 'explorer'
  | 'selectors'
  | 'framework'
  | 'dependencies'
  | 'agent'
export type LeftPanelModes = Record<LeftSidebarPanelId, PanelMode>

export const DEFAULT_LEFT_PANEL_MODES: LeftPanelModes = {
  explorer: 'docked',
  selectors: 'docked',
  framework: 'docked',
  dependencies: 'docked',
  agent: 'docked',
}

export function setBuiltInPanelOpen(
  state: EditorStore,
  panel: LeftSidebarPanelId,
  open: boolean,
): void {
  if (panel === 'agent') {
    state.isAgentOpen = open
    return
  }
  state.explorerPanelOpen = panel === 'explorer' ? open : state.explorerPanelOpen
  state.selectorsPanelOpen = panel === 'selectors' ? open : state.selectorsPanelOpen
  state.frameworkPanelOpen = panel === 'framework' ? open : state.frameworkPanelOpen
  state.dependenciesPanelOpen = panel === 'dependencies' ? open : state.dependenciesPanelOpen
}

/** The panel open in the left dock, or null. */
export function openDockedLeftPanel(state: EditorStore): LeftSidebarPanelId | null {
  const ids = Object.keys(DEFAULT_LEFT_PANEL_MODES) as LeftSidebarPanelId[]
  return ids.find((id) => state.leftPanelModes[id] === 'docked' && isBuiltInPanelOpen(state, id)) ?? null
}

export function isBuiltInPanelOpen(state: EditorStore, panel: LeftSidebarPanelId): boolean {
  if (panel === 'agent') return state.isAgentOpen
  if (panel === 'explorer') return state.explorerPanelOpen
  if (panel === 'selectors') return state.selectorsPanelOpen
  if (panel === 'framework') return state.frameworkPanelOpen
  return state.dependenciesPanelOpen
}

export function closeDockedBuiltInPanels(state: EditorStore, except: LeftSidebarPanelId): void {
  for (const panel of Object.keys(DEFAULT_LEFT_PANEL_MODES) as LeftSidebarPanelId[]) {
    if (panel !== except && state.leftPanelModes[panel] === 'docked') {
      setBuiltInPanelOpen(state, panel, false)
    }
  }
}
