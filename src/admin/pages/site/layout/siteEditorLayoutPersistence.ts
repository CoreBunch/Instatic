import { rawReturn } from 'mutative'
import type { StoreApi, UseBoundStore } from 'zustand'
import type { EditorStore } from '@site/store/types'
import type { LeftPanelModes, LeftSidebarPanelId } from '@site/store/slices/leftDock'
import type { ExplorerPanelTab } from '@site/store/slices/uiSlice'
import {
  readWorkspaceLayout,
  writeWorkspaceLayout,
  type PanelMode,
  type StoredWorkspaceLayout,
} from '@admin/state/workspaceLayoutStorage'
import {
  LEFT_SIDEBAR_DEFAULT_WIDTH,
  clampBottomDrawerHeight,
  clampSidebarWidth,
} from '@admin/state/workspaceLayout'

type EditorStoreApi = UseBoundStore<StoreApi<EditorStore>>

export type SiteLayoutSelection = readonly [
  explorerOpen: boolean,
  propertiesOpen: boolean,
  selectorsOpen: boolean,
  frameworkOpen: boolean,
  dependenciesOpen: boolean,
  codeEditorOpen: boolean,
  agentOpen: boolean,
  explorerTab: ExplorerPanelTab,
  propertiesMode: PanelMode,
  leftPanelModes: LeftPanelModes,
  leftSidebarWidth: number,
  propertiesWidth: number,
  activeEditorFileId: string | null,
  openBottomPanelIds: string[],
  bottomDrawerHeight: number,
  bottomPanelWeights: Record<string, number>,
]

function boolOrCurrent(value: unknown, current: boolean): boolean {
  return typeof value === 'boolean' ? value : current
}

function finiteNumberOrCurrent(value: unknown, current: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : current
}

function explorerTab(
  value: unknown,
  current: ExplorerPanelTab,
): ExplorerPanelTab {
  return value === 'layers' || value === 'site' || value === 'code' || value === 'media'
    ? value
    : current
}

function propertiesMode(
  layout: StoredWorkspaceLayout,
  currentMode: PanelMode,
): PanelMode {
  const mode = layout.propertiesPanelMode
  return mode === 'floating' || mode === 'docked' ? mode : currentMode
}

function storedPanelMode(value: unknown, currentMode: PanelMode): PanelMode {
  return value === 'floating' || value === 'docked' ? value : currentMode
}

const LEFT_PANEL_IDS: LeftSidebarPanelId[] = [
  'explorer',
  'selectors',
  'framework',
  'dependencies',
  'agent',
]

function storedLeftPanelModes(
  value: Record<string, PanelMode> | undefined,
  currentModes: LeftPanelModes,
): LeftPanelModes {
  return Object.fromEntries(LEFT_PANEL_IDS.map((panel) => [
    panel,
    storedPanelMode(value?.[panel], currentModes[panel]),
  ])) as LeftPanelModes
}

function leftSidebarWidth(layout: StoredWorkspaceLayout, currentWidth: number): number {
  return clampSidebarWidth(finiteNumberOrCurrent(
    layout.leftWidth,
    currentWidth || LEFT_SIDEBAR_DEFAULT_WIDTH,
  ))
}

export function selectSiteLayoutState(s: EditorStore): SiteLayoutSelection {
  return [
    s.explorerPanelOpen,
    !s.propertiesPanel.collapsed,
    s.selectorsPanelOpen,
    s.frameworkPanelOpen,
    s.dependenciesPanelOpen,
    s.codeEditorPanelOpen,
    s.isAgentOpen,
    s.explorerPanelTab,
    s.propertiesPanelMode,
    s.leftPanelModes,
    s.leftSidebarWidth,
    s.propertiesPanel.width,
    s.activeEditorFileId,
    s.openBottomPanelIds,
    s.bottomDrawerHeight,
    s.bottomPanelWeights,
  ] as const
}

export function sameLayoutSelection<T extends readonly unknown[]>(a: T, b: T): boolean {
  return a.length === b.length && a.every((value, index) => Object.is(value, b[index]))
}

function deriveSiteActiveLeftPanel(selection: SiteLayoutSelection): string | null {
  const [
    explorerOpen,
    ,
    selectorsOpen,
    frameworkOpen,
    dependenciesOpen,
  ] = selection

  const modes = selection[9]
  if (explorerOpen && modes.explorer === 'docked') return 'explorer'
  if (selectorsOpen && modes.selectors === 'docked') return 'selectors'
  if (frameworkOpen && modes.framework === 'docked') return 'framework'
  if (dependenciesOpen && modes.dependencies === 'docked') return 'dependencies'
  if (selection[6] && modes.agent === 'docked') return 'agent'
  return null
}

function deriveOpenLeftPanels(selection: SiteLayoutSelection): LeftSidebarPanelId[] {
  const [explorer, , selectors, framework, dependencies, , agent] = selection
  return LEFT_PANEL_IDS.filter((panel) => ({
    explorer,
    selectors,
    framework,
    dependencies,
    agent,
  })[panel])
}

export function siteLayoutFromSelection(
  selection: SiteLayoutSelection,
): StoredWorkspaceLayout {
  const [
    ,
    propertiesOpen,
    ,
    ,
    ,
    codeEditorOpen,
    ,
    explorerTab,
    propertiesMode,
    leftPanelModes,
    leftSidebarWidth,
    propertiesWidth,
    activeEditorFileId,
    openBottomPanelIds,
    bottomDrawerHeight,
    bottomPanelWeights,
  ] = selection

  return {
    leftWidth: clampSidebarWidth(leftSidebarWidth),
    rightWidth: propertiesWidth,
    leftOpen: deriveSiteActiveLeftPanel(selection) !== null,
    rightOpen: propertiesOpen,
    activeLeftPanel: deriveSiteActiveLeftPanel(selection),
    explorerPanelTab: explorerTab,
    activeEditorFileId,
    codeEditorPanelOpen: codeEditorOpen,
    propertiesPanelMode: propertiesMode,
    leftPanelModes,
    openLeftPanels: deriveOpenLeftPanels(selection),
    openBottomPanels: openBottomPanelIds,
    bottomHeight: bottomDrawerHeight,
    bottomPanelWeights,
  }
}

export function restoreStoredSiteEditorLayout(
  api: EditorStoreApi,
  layout: StoredWorkspaceLayout,
): void {
  api.setState((state) => {
    const propertiesOpen = boolOrCurrent(layout.rightOpen, !state.propertiesPanel.collapsed)
    const storedActivePanel = layout.activeLeftPanel
    const applyLeftPanel = storedActivePanel !== undefined
    const openLeftPanels = layout.openLeftPanels
    const isStoredOpen = (panel: LeftSidebarPanelId, current: boolean) => (
      openLeftPanels ? openLeftPanels.includes(panel) : current
    )

    const leftPanelPatch = applyLeftPanel
      ? {
          explorerPanelOpen: isStoredOpen('explorer', storedActivePanel === 'explorer'),
          selectorsPanelOpen: isStoredOpen('selectors', storedActivePanel === 'selectors'),
          frameworkPanelOpen: isStoredOpen('framework', storedActivePanel === 'framework'),
          dependenciesPanelOpen: isStoredOpen('dependencies', storedActivePanel === 'dependencies'),
        }
      : {}

    return rawReturn({
      propertiesPanel: {
        ...state.propertiesPanel,
        collapsed: !propertiesOpen,
        width: finiteNumberOrCurrent(layout.rightWidth, state.propertiesPanel.width),
      },
      propertiesPanelMode: propertiesMode(layout, state.propertiesPanelMode),
      leftPanelModes: storedLeftPanelModes(layout.leftPanelModes, state.leftPanelModes),
      leftSidebarWidth: leftSidebarWidth(layout, state.leftSidebarWidth),
      explorerPanelTab: explorerTab(layout.explorerPanelTab, state.explorerPanelTab),
      codeEditorPanelOpen: boolOrCurrent(layout.codeEditorPanelOpen, state.codeEditorPanelOpen),
      isAgentOpen: isStoredOpen('agent', state.isAgentOpen),
      activeEditorFileId: layout.activeEditorFileId !== undefined
        ? layout.activeEditorFileId
        : state.activeEditorFileId,
      // Copied: `state` is a draft, and a raw return must not carry its objects.
      openBottomPanelIds: [...(layout.openBottomPanels ?? state.openBottomPanelIds)],
      bottomPanelWeights: { ...(layout.bottomPanelWeights ?? state.bottomPanelWeights) },
      bottomDrawerHeight: clampBottomDrawerHeight(
        finiteNumberOrCurrent(layout.bottomHeight, state.bottomDrawerHeight),
      ),
      ...leftPanelPatch,
    } satisfies Partial<EditorStore>)
  })
}

export function restorePersistedSiteEditorLayout(api: EditorStoreApi): void {
  restoreStoredSiteEditorLayout(api, readWorkspaceLayout('site'))
}

export function writeSiteEditorLayout(selection: SiteLayoutSelection): void {
  writeWorkspaceLayout('site', siteLayoutFromSelection(selection))
}
