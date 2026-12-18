/**
 * BottomDrawer — plugin panels with `placement: 'bottom'`, side by side below
 * the canvas. The rail opens and closes each panel; with none open the drawer
 * is not rendered and the canvas keeps its full height.
 *
 * Dragging the top edge changes only `--bottom-drawer-height`; the store (and
 * the persisted layout) get the final height when the drag ends.
 */
import { Fragment, useRef, useSyncExternalStore, type CSSProperties, type KeyboardEvent, type PointerEvent, type RefObject } from 'react'
import { pluginRuntime } from '@core/plugins/runtime'
import { PluginEditorPanel } from '@site/panels/PluginEditorPanel'
import { useEditorStore } from '@site/store/store'
import {
  BOTTOM_DRAWER_MAX_HEIGHT,
  BOTTOM_DRAWER_MIN_HEIGHT,
  clampBottomDrawerHeight,
} from '@admin/state/workspaceLayout'
import { PanelDivider } from './PanelDivider'
import styles from './BottomDrawer.module.css'

const KEYBOARD_STEP = 10

const subscribePluginRuntime = (cb: () => void) => pluginRuntime.subscribe(cb)
const getPluginPanels = () => pluginRuntime.getPanels()

export function BottomDrawer() {
  const panels = useSyncExternalStore(subscribePluginRuntime, getPluginPanels)
  const openIds = useEditorStore((s) => s.openBottomPanelIds)
  const setBottomPanelOpen = useEditorStore((s) => s.setBottomPanelOpen)
  const height = useEditorStore((s) => s.bottomDrawerHeight)
  const weights = useEditorStore((s) => s.bottomPanelWeights)
  const drawerRef = useRef<HTMLElement | null>(null)

  // An open id can outlive its plugin: the layout is restored before plugins
  // register, and a plugin can be disabled or removed later.
  const openPanels = panels.filter((panel) => panel.placement === 'bottom' && openIds.includes(panel.id))
  if (openPanels.length === 0) return null

  return (
    <section
      ref={drawerRef}
      className={styles.drawer}
      aria-label="Bottom drawer"
      data-testid="bottom-drawer"
      style={{ '--bottom-drawer-height': `${height}px` } as CSSProperties}
    >
      <DrawerResizeHandle drawerRef={drawerRef} height={height} />
      <div className={styles.panels}>
        {openPanels.map((panel, index) => {
          const previous = openPanels[index - 1]
          return (
            <Fragment key={panel.id}>
              {previous && (
                <PanelDivider
                  beforeId={previous.id}
                  afterId={panel.id}
                  label={`Resize ${previous.label} and ${panel.label}`}
                />
              )}
              <div className={styles.panel} style={{ '--panel-weight': weights[panel.id] ?? 1 } as CSSProperties}>
                <PluginEditorPanel panelId={panel.id} onClose={() => setBottomPanelOpen(panel.id, false)} />
              </div>
            </Fragment>
          )
        })}
      </div>
    </section>
  )
}

function DrawerResizeHandle({
  drawerRef,
  height,
}: {
  drawerRef: RefObject<HTMLElement | null>
  height: number
}) {
  const setHeight = useEditorStore((s) => s.setBottomDrawerHeight)
  const dragRef = useRef<{ startY: number; startHeight: number; height: number } | null>(null)

  const handlePointerDown = (event: PointerEvent<HTMLDivElement>) => {
    // The rendered height, which a short window caps below the stored one.
    const startHeight = drawerRef.current?.offsetHeight ?? height
    dragRef.current = { startY: event.clientY, startHeight, height: startHeight }
    event.currentTarget.setPointerCapture(event.pointerId)
    event.preventDefault()
  }

  const handlePointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current
    if (!drag) return
    drag.height = clampBottomDrawerHeight(drag.startHeight + drag.startY - event.clientY)
    drawerRef.current?.style.setProperty('--bottom-drawer-height', `${drag.height}px`)
    event.currentTarget.setAttribute('aria-valuenow', String(drag.height))
  }

  // Fires after a release and after a cancelled drag alike.
  const handleLostPointerCapture = () => {
    const drag = dragRef.current
    dragRef.current = null
    if (drag) setHeight(drag.height)
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const next = {
      ArrowUp: height + KEYBOARD_STEP,
      ArrowDown: height - KEYBOARD_STEP,
      Home: BOTTOM_DRAWER_MIN_HEIGHT,
      End: BOTTOM_DRAWER_MAX_HEIGHT,
    }[event.key]
    if (next === undefined) return
    event.preventDefault()
    setHeight(next)
  }

  return (
    <div
      role="separator"
      aria-orientation="horizontal"
      aria-label="Resize bottom drawer"
      aria-valuenow={height}
      aria-valuemin={BOTTOM_DRAWER_MIN_HEIGHT}
      aria-valuemax={BOTTOM_DRAWER_MAX_HEIGHT}
      tabIndex={0}
      className={styles.handle}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onLostPointerCapture={handleLostPointerCapture}
      onKeyDown={handleKeyDown}
    />
  )
}
