/**
 * PanelDivider — the line between two neighbouring drawer panels. Dragging it
 * (or the arrow keys) gives one panel more room than the other; double-click
 * shares their space equally again. Other panels keep their width.
 *
 * A drag changes only the two panels' `--panel-weight` on the page; the store
 * (and the persisted layout) get the final weights when the drag ends.
 */
import { useRef, type KeyboardEvent, type PointerEvent } from 'react'
import { useEditorStore } from '@site/store/store'
import styles from './BottomDrawer.module.css'

const KEYBOARD_STEP = 24

interface PanelDividerProps {
  beforeId: string
  afterId: string
  label: string
}

interface Pair {
  before: HTMLElement
  after: HTMLElement
  beforeWidth: number
  totalWidth: number
  /** Narrowest either panel may get: the panels' CSS `min-width`. */
  minWidth: number
}

function measurePair(divider: HTMLElement): Pair | null {
  const before = divider.previousElementSibling
  const after = divider.nextElementSibling
  if (!(before instanceof HTMLElement) || !(after instanceof HTMLElement)) return null
  const beforeWidth = before.getBoundingClientRect().width
  const totalWidth = beforeWidth + after.getBoundingClientRect().width
  if (totalWidth === 0) return null
  const minWidth = Math.min(parseFloat(getComputedStyle(before).minWidth) || 0, totalWidth / 2)
  return { before, after, beforeWidth, totalWidth, minWidth }
}

export function PanelDivider({ beforeId, afterId, label }: PanelDividerProps) {
  const beforeWeight = useEditorStore((s) => s.bottomPanelWeights[beforeId] ?? 1)
  const afterWeight = useEditorStore((s) => s.bottomPanelWeights[afterId] ?? 1)
  const setWeights = useEditorStore((s) => s.setBottomPanelWeights)
  const totalWeight = beforeWeight + afterWeight
  const dragRef = useRef<{ startX: number; pair: Pair; weights: [number, number] | null } | null>(null)

  const weightsAt = (pair: Pair, beforeWidth: number): [number, number] => {
    const width = Math.max(pair.minWidth, Math.min(pair.totalWidth - pair.minWidth, beforeWidth))
    const before = (width / pair.totalWidth) * totalWeight
    return [before, totalWeight - before]
  }

  const commit = ([before, after]: [number, number]) => setWeights({ [beforeId]: before, [afterId]: after })

  const handlePointerDown = (event: PointerEvent<HTMLDivElement>) => {
    const pair = measurePair(event.currentTarget)
    if (!pair) return
    dragRef.current = { startX: event.clientX, pair, weights: null }
    event.currentTarget.setPointerCapture(event.pointerId)
    event.preventDefault()
  }

  const handlePointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current
    if (!drag) return
    drag.weights = weightsAt(drag.pair, drag.pair.beforeWidth + event.clientX - drag.startX)
    drag.pair.before.style.setProperty('--panel-weight', String(drag.weights[0]))
    drag.pair.after.style.setProperty('--panel-weight', String(drag.weights[1]))
  }

  // Fires after a release and after a cancelled drag alike.
  const handleLostPointerCapture = () => {
    const weights = dragRef.current?.weights
    dragRef.current = null
    if (weights) commit(weights)
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = { ArrowLeft: -KEYBOARD_STEP, ArrowRight: KEYBOARD_STEP }[event.key]
    const pair = step && measurePair(event.currentTarget)
    if (!pair) return
    event.preventDefault()
    commit(weightsAt(pair, pair.beforeWidth + step))
  }

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuenow={Math.round((beforeWeight / totalWeight) * 100)}
      aria-valuemin={0}
      aria-valuemax={100}
      tabIndex={0}
      className={styles.divider}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onLostPointerCapture={handleLostPointerCapture}
      onKeyDown={handleKeyDown}
      onDoubleClick={() => commit([totalWeight / 2, totalWeight / 2])}
    />
  )
}
