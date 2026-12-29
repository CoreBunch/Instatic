interface WheelPanEvent {
  deltaX: number
  deltaY: number
  shiftKey: boolean
}

interface PointerPanEvent {
  button: number
}

interface PointerPanState {
  buttons: number
}

interface PointerPanOptions {
  /**
   * The primary button pans from the press itself: Space is held, or the Hand
   * tool (`canvasMode === 'pan'`) is active. With the Select tool a press only
   * becomes a pan once it moves; see `canBecomeSelectToolPan`.
   */
  primaryButtonPans: boolean
}

type CanvasSpacePanSource = 'parentDocument' | 'iframe'

const CANVAS_SPACE_PAN_DATA_KEYS: Record<CanvasSpacePanSource, string> = {
  parentDocument: 'instaticCanvasParentSpacePan',
  iframe: 'instaticCanvasIframeSpacePan',
}

const PRIMARY_MOUSE_BUTTON = 0
const MIDDLE_MOUSE_BUTTON = 1
const PRIMARY_MOUSE_BUTTON_MASK = 1
const MIDDLE_MOUSE_BUTTON_MASK = 4

export const CANVAS_DRAG_PAN_BUTTONS = [
  PRIMARY_MOUSE_BUTTON_MASK,
  MIDDLE_MOUSE_BUTTON_MASK,
] as const

export function panDeltaFromWheel(event: WheelPanEvent): { dx: number; dy: number } {
  const wheelX = event.shiftKey && event.deltaX === 0 ? event.deltaY : event.deltaX
  const wheelY = event.shiftKey ? 0 : event.deltaY
  return { dx: invertWheelDelta(wheelX), dy: invertWheelDelta(wheelY) }
}

export function shouldStartCanvasPointerPan(
  event: PointerPanEvent,
  { primaryButtonPans }: PointerPanOptions,
): boolean {
  return event.button === MIDDLE_MOUSE_BUTTON || (primaryButtonPans && event.button === PRIMARY_MOUSE_BUTTON)
}

export function isCanvasPointerPanActive(
  event: PointerPanState,
  { primaryButtonPans }: PointerPanOptions,
): boolean {
  return (
    (event.buttons & MIDDLE_MOUSE_BUTTON_MASK) !== 0 ||
    (primaryButtonPans && (event.buttons & PRIMARY_MOUSE_BUTTON_MASK) !== 0)
  )
}

/**
 * How far a Select tool press must travel before it stops being a click and
 * pans the canvas. Wide enough to absorb the wobble of a pen tap.
 */
const SELECT_TOOL_PAN_THRESHOLD_PX = 6

/**
 * Whether a Select tool press may turn into a pan by being dragged. Touch is
 * left out: a finger on the canvas belongs to the pinch gesture.
 */
export function canBecomeSelectToolPan(event: { button: number; pointerType: string }): boolean {
  return event.button === PRIMARY_MOUSE_BUTTON && event.pointerType !== 'touch'
}

export function exceedsSelectToolPanThreshold(
  start: { x: number; y: number },
  current: { x: number; y: number },
): boolean {
  return Math.hypot(current.x - start.x, current.y - start.y) >= SELECT_TOOL_PAN_THRESHOLD_PX
}

/**
 * Marks the canvas elements a plain left-drag may pan from: the transform
 * layer, the frame wrappers and the frames. Toolbars, handles, menus and plugin
 * overlays sit inside the canvas root too and keep their own drags.
 */
export const CANVAS_PAN_SURFACE_PROPS = { 'data-canvas-pan-surface': '' } as const

export function isCanvasPanSurface(target: EventTarget | null, canvasRoot: Element | null): boolean {
  if (!(target instanceof Element)) return false
  return target === canvasRoot || target.hasAttribute('data-canvas-pan-surface')
}

export function isMiddleMousePointerPan(event: PointerPanState): boolean {
  return (event.buttons & MIDDLE_MOUSE_BUTTON_MASK) !== 0
}

export function setCanvasSpacePanActive(
  doc: Document,
  source: CanvasSpacePanSource,
  active: boolean,
): void {
  const key = CANVAS_SPACE_PAN_DATA_KEYS[source]
  if (active) {
    doc.documentElement.dataset[key] = '1'
    return
  }
  delete doc.documentElement.dataset[key]
}

export function isCanvasSpacePanActive(doc: Document): boolean {
  const { dataset } = doc.documentElement
  return (
    dataset[CANVAS_SPACE_PAN_DATA_KEYS.parentDocument] === '1' ||
    dataset[CANVAS_SPACE_PAN_DATA_KEYS.iframe] === '1'
  )
}

function invertWheelDelta(delta: number): number {
  return delta === 0 ? 0 : -delta
}
