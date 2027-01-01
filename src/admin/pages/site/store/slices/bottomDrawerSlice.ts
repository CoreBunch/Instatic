/**
 * Bottom drawer — which plugin panels with `placement: 'bottom'` are open
 * below the canvas, how tall the drawer is and how its panels share the width.
 * Independent of the left sidebar, which `uiSlice` owns. Persisted with the
 * site layout.
 */
import type { EditorStoreSliceCreator } from '@site/store/types'
import { BOTTOM_DRAWER_DEFAULT_HEIGHT, clampBottomDrawerHeight } from '@admin/state/workspaceLayout'

interface BottomDrawerSlice {
  openBottomPanelIds: string[]
  bottomDrawerHeight: number
  /** Each panel's share of the drawer's width, by panel id; absent means 1. */
  bottomPanelWeights: Record<string, number>
  setBottomPanelOpen: (panelId: string, open: boolean) => void
  setBottomDrawerHeight: (height: number) => void
  /** Merges into the current weights. */
  setBottomPanelWeights: (weights: Record<string, number>) => void
}

declare module '@site/store/types' {
  interface EditorStore extends BottomDrawerSlice {}
}

export const createBottomDrawerSlice: EditorStoreSliceCreator<BottomDrawerSlice> = (set, get) => ({
  openBottomPanelIds: [],
  bottomDrawerHeight: BOTTOM_DRAWER_DEFAULT_HEIGHT,
  bottomPanelWeights: {},

  setBottomPanelOpen: (panelId, open) => {
    if (get().openBottomPanelIds.includes(panelId) === open) return
    set((state) => {
      state.openBottomPanelIds = open
        ? [...state.openBottomPanelIds, panelId]
        : state.openBottomPanelIds.filter((id) => id !== panelId)
    })
  },

  setBottomDrawerHeight: (height) => {
    const nextHeight = clampBottomDrawerHeight(height)
    if (Object.is(get().bottomDrawerHeight, nextHeight)) return
    set({ bottomDrawerHeight: nextHeight })
  },

  setBottomPanelWeights: (weights) => {
    const current = get().bottomPanelWeights
    if (Object.entries(weights).every(([id, weight]) => (current[id] ?? 1) === weight)) return
    set({ bottomPanelWeights: { ...current, ...weights } })
  },
})
