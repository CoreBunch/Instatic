import { createContext, type MouseEvent, type RefObject } from 'react'
import type { TemplateRenderDataContext } from '@core/templates/dynamicBindings'

interface CanvasSelectionContextValue {
  onNodeClick: (nodeId: string, e: MouseEvent, breakpointId?: string) => void
  onNodeHover: (nodeId: string | null, breakpointId?: string) => void
  onNodeContextMenu: (nodeId: string, e: MouseEvent, breakpointId?: string) => void
  onNodeDoubleClick: (nodeId: string, e: MouseEvent, breakpointId?: string) => void
}

export const CanvasSelectionContext = createContext<CanvasSelectionContextValue>({
  onNodeClick: () => {},
  onNodeHover: () => {},
  onNodeContextMenu: () => {},
  onNodeDoubleClick: () => {},
})

interface CanvasViewportActionsContextValue {
  canvasRootRef: RefObject<HTMLElement | null>
  panBy: (dx: number, dy: number) => void
}

export const CanvasViewportActionsContext =
  createContext<CanvasViewportActionsContextValue | null>(null)

export const CanvasBreakpointContext = createContext<string | undefined>(undefined)
export const CanvasTemplateContext = createContext<TemplateRenderDataContext | undefined>(undefined)
/**
 * What the variables in an email stand for, by name. Null on a page, whose
 * tokens are filled from the template context instead.
 */
export const CanvasMailValuesContext = createContext<Readonly<Record<string, string>> | null>(null)
/** Final srcDoc document owned by the nearest IframeFrameSurface. */
export const CanvasDocumentContext = createContext<Document | null>(null)
/** Host iframe element owned by the nearest IframeFrameSurface. */
export const CanvasFrameElementContext = createContext<HTMLIFrameElement | null>(null)
