/**
 * CanvasModeToggle — Design / Live switch and the "Run scripts" control for
 * the canvas surface.
 *
 * - Design mode: the multi-breakpoint editing canvas (pan/zoom, every frame
 *   side-by-side). Its tab shows the active canvas tool (Select or Hand) and
 *   opens a flyout with both; see `DesignTab`.
 * - Live mode: a single real-size editable frame that scrolls normally (see
 *   CanvasLiveSurface). When live is active this toggle also surfaces a row of
 *   breakpoint icon buttons inline so the author can clamp the frame width to a
 *   device without leaving the canvas chrome.
 *
 * Both modes render the editable node tree. The "Run scripts" toggle is
 * orthogonal: it injects the site's bundled runtime scripts into the editable
 * iframes (both modes), so authored behaviour runs in-place while editing. Its
 * build status + a manual Refresh live next to the toggle — Refresh re-runs the
 * scripts after edits that React reconciled away.
 */
import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type SyntheticEvent } from 'react'
import { useEditorStore } from '@site/store/store'
import type { Breakpoint } from '@core/page-tree'
import type { RuntimeScriptStatus } from './useRuntimeScriptBuild'
import { CursorMinimalSolidIcon } from 'pixel-art-icons/icons/cursor-minimal-solid'
import { EyeSolidIcon } from 'pixel-art-icons/icons/eye-solid'
import { CodeIcon } from 'pixel-art-icons/icons/code'
import { HandGrabSolidIcon } from 'pixel-art-icons/icons/hand-grab-solid'
import { formatShortcut, getKeybindingForCommand } from '@admin/spotlight/keybindings'
import { ReloadIcon } from 'pixel-art-icons/icons/reload'
import { SmartphoneSolidIcon } from 'pixel-art-icons/icons/smartphone-solid'
import { TabletSolidIcon } from 'pixel-art-icons/icons/tablet-solid'
import { MonitorSolidIcon } from 'pixel-art-icons/icons/monitor-solid'
import { LaptopSolidIcon } from 'pixel-art-icons/icons/laptop-solid'
import { TvSolidIcon } from 'pixel-art-icons/icons/tv-solid'
import { cn } from '@ui/cn'
import type { PreviewScale } from './CanvasLiveSurface'
import { Select } from '@ui/components/Select'
import { ContextMenu, ContextMenuItem } from '@ui/components/ContextMenu'
import { ShortcutKeys } from '@ui/components/Kbd'
import { Tooltip } from '@ui/components/Tooltip'
import styles from './CanvasModeToggle.module.css'

const SCALE_OPTIONS = [
  { value: 'fit', label: 'Fit' },
  ...[0.25, 0.5, 0.75, 1].map(value => ({ value, label: value * 100 + '%' })),
]

const EMPTY_BREAKPOINTS: Breakpoint[] = []

interface CanvasModeToggleProps {
  /** Build status of the runtime scripts (idle while the toggle is off). */
  scriptStatus: RuntimeScriptStatus
  /** Force a rebuild + re-run of the runtime scripts. */
  onRefreshScripts: () => void
  /**
   * Auto-hide the switcher until hovered/focused, rolling it down from the top
   * edge. Used in live mode, where the frame is flush with the top of the
   * surface and a pinned switcher would overlay the page's header. A slim
   * handle stays visible as the hover affordance. Mirrors `CanvasNotch`'s peek.
   */
  scaleControl?: { value: PreviewScale; onChange: (scale: PreviewScale) => void }
  peek?: boolean
}

export function CanvasModeToggle({ scriptStatus, onRefreshScripts, scaleControl, peek = false }: CanvasModeToggleProps) {
  const view = useEditorStore((s) => s.canvasView)
  const setView = useEditorStore((s) => s.setCanvasView)
  const breakpoints = useEditorStore((s) => s.site?.breakpoints ?? EMPTY_BREAKPOINTS)
  const activeBreakpointId = useEditorStore((s) => s.activeBreakpointId)
  const setActiveBreakpoint = useEditorStore((s) => s.setActiveBreakpoint)
  const runScripts = useEditorStore((s) => s.runScripts)
  const setRunScripts = useEditorStore((s) => s.setRunScripts)

  // The toggle lives inside the canvas surface, which has its own click /
  // keyboard handlers (deselect, shortcuts, etc.). Stop propagation so the
  // buttons feel like chrome, not "clicks on empty canvas".
  const stopCanvasInteraction = (event: SyntheticEvent) => {
    event.stopPropagation()
  }

  return (
    <div className={cn(styles.shell, peek && styles.shellPeek)}>
      {peek && <div aria-hidden="true" className={styles.peekHandle} />}
      <div className={styles.roller}>
        <div
          className={styles.pill}
          role="toolbar"
          aria-label="Canvas mode"
          data-testid="canvas-mode-toggle"
          data-canvas-mode-pill=""
          onClick={stopCanvasInteraction}
        >
      {!scaleControl && <>
      <div role="tablist" aria-label="Canvas view" className={styles.tablist}>
        <DesignTab />
        <Tooltip content="Live mode (single real-size editable frame)">
          <button
            type="button"
            role="tab"
            aria-selected={view === 'live'}
            aria-label="Live"
            data-testid="canvas-mode-toggle-live"
            className={cn(styles.tab, view === 'live' && styles.tabActive)}
            onClick={() => setView('live')}
          >
            <EyeSolidIcon size={14} aria-hidden="true" />
          </button>
        </Tooltip>
      </div>

      {/* Run scripts toggle — injects the site's bundled runtime scripts into
          the editable frames so authored behaviour runs while editing. */}
      <span className={styles.divider} aria-hidden="true" />
      <Tooltip content="Run site scripts inside the editable frames">
        <button
          type="button"
          aria-pressed={runScripts}
          aria-label="Run scripts"
          data-testid="canvas-run-scripts-toggle"
          className={cn(styles.tab, runScripts && styles.tabActive)}
          data-script-status={runScripts ? scriptStatus : undefined}
          onClick={() => setRunScripts(!runScripts)}
        >
          <CodeIcon size={14} aria-hidden="true" />
        </button>
      </Tooltip>
      {runScripts && (
        <Tooltip content="Re-run scripts from current site state">
          <button
            type="button"
            aria-label="Refresh scripts"
            data-testid="canvas-run-scripts-refresh"
            className={styles.tab}
            disabled={scriptStatus === 'building'}
            onClick={() => onRefreshScripts()}
          >
            <ReloadIcon size={14} aria-hidden="true" />
          </button>
        </Tooltip>
      )}

      {/* Breakpoint switcher — only in live mode. Design mode keeps its own
          breakpoint context selector elsewhere on the canvas chrome. */}
      </>}
      {(scaleControl || view === 'live') && breakpoints.length > 0 && (
        <>
          {!scaleControl && <span className={styles.divider} aria-hidden="true" />}
          <div
            role="radiogroup"
            aria-label="Live frame width"
            className={styles.breakpointGroup}
            data-testid="canvas-live-breakpoints"
          >
            {breakpoints.map((breakpoint) => {
              const active = breakpoint.id === activeBreakpointId
              return (
                <Tooltip
                  key={breakpoint.id}
                  content={`${breakpoint.label} · ${breakpoint.width}px`}
                >
                  <button
                    type="button"
                    role="radio"
                    aria-checked={active}
                    aria-label={`Frame width: ${breakpoint.label} (${breakpoint.width}px)`}
                    data-testid={`canvas-live-breakpoint-${breakpoint.id}`}
                    className={cn(styles.tab, active && styles.tabActive)}
                    onClick={() => setActiveBreakpoint(breakpoint.id)}
                  >
                    <BreakpointIcon name={breakpoint.icon} />
                  </button>
                </Tooltip>
              )
            })}
          </div>
          {scaleControl && (
            <>
              <span className={styles.divider} aria-hidden="true" />
              <Select aria-label="Preview scale" fieldSize="xs" value={scaleControl.value}
                className={styles.scaleSelect} options={SCALE_OPTIONS} menuMinWidth={96}
                onChange={event => {
                  const option = SCALE_OPTIONS.find(item => String(item.value) === event.target.value)
                  if (option) scaleControl.onChange(typeof option.value === 'number' ? option.value : 'fit')
                }} />
            </>
          )}
        </>
      )}
        </div>
      </div>
    </div>
  )
}

const CANVAS_TOOLS = [
  { mode: 'select', label: 'Select', icon: CursorMinimalSolidIcon, commandId: 'preview.selectTool' },
  { mode: 'pan', label: 'Hand', icon: HandGrabSolidIcon, commandId: 'preview.toggleHandTool' },
] as const

const FLYOUT_OPEN_DELAY_MS = 120
const FLYOUT_CLOSE_DELAY_MS = 220

/**
 * The Design tab doubles as the canvas tool picker: its icon is the active
 * tool, and hovering it (or pressing it while already in design view, or
 * ArrowDown) opens a flyout with Select and Hand. In live view there is no
 * tool to pick, so it is a plain tab.
 */
function DesignTab() {
  const isDesign = useEditorStore((s) => s.canvasView === 'design')
  const setView = useEditorStore((s) => s.setCanvasView)
  const mode = useEditorStore((s) => s.canvasMode)
  const setCanvasMode = useEditorStore((s) => s.setCanvasMode)
  const [open, setOpen] = useState(false)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const focusMenuOnOpen = useRef(false)
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  const tool = CANVAS_TOOLS.find((item) => item.mode === mode) ?? CANVAS_TOOLS[0]
  const Icon = isDesign ? tool.icon : CursorMinimalSolidIcon

  function scheduleOpen(next: boolean) {
    if (hoverTimer.current) clearTimeout(hoverTimer.current)
    hoverTimer.current = setTimeout(() => setOpen(next), next ? FLYOUT_OPEN_DELAY_MS : FLYOUT_CLOSE_DELAY_MS)
  }

  function show(focusMenu: boolean) {
    if (hoverTimer.current) clearTimeout(hoverTimer.current)
    focusMenuOnOpen.current = focusMenu
    setOpen(true)
  }

  function close() {
    if (hoverTimer.current) clearTimeout(hoverTimer.current)
    setOpen(false)
    // Keep focus inside the canvas so H, V and Escape work right away.
    triggerRef.current?.focus({ preventScroll: true })
  }

  useEffect(() => () => {
    if (hoverTimer.current) clearTimeout(hoverTimer.current)
  }, [])

  useEffect(() => {
    if (!open || !focusMenuOnOpen.current) return
    focusMenuOnOpen.current = false
    // The anchored menu is hidden until its first measurement completes.
    const frame = requestAnimationFrame(() => {
      menuRef.current?.querySelector<HTMLElement>('[aria-checked="true"]')?.focus({ preventScroll: true })
    })
    return () => cancelAnimationFrame(frame)
  }, [open])

  // Touch has no hover: its press opens the flyout through `onClick`.
  const onPointerEnter = (event: PointerEvent) => {
    if (isDesign && event.pointerType !== 'touch') scheduleOpen(true)
  }
  const onPointerLeave = (event: PointerEvent) => {
    if (event.pointerType !== 'touch') scheduleOpen(false)
  }

  const onTriggerKeyDown = (event: KeyboardEvent) => {
    if (!isDesign || event.key !== 'ArrowDown') return
    event.preventDefault()
    show(true)
  }

  const onMenuKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      // Only close the flyout; the canvas would also put the Hand tool down.
      event.stopPropagation()
      return
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
    event.preventDefault()
    const items = [...event.currentTarget.querySelectorAll<HTMLElement>('[role="menuitemradio"]')]
    const step = event.key === 'ArrowDown' ? 1 : -1
    const index = items.findIndex((item) => item === document.activeElement)
    items[(index + step + items.length) % items.length]?.focus()
  }

  const trigger = (
    <button
      ref={triggerRef}
      type="button"
      role="tab"
      aria-selected={isDesign}
      aria-label={isDesign && mode === 'pan' ? 'Design, Hand tool' : 'Design'}
      aria-haspopup={isDesign ? 'menu' : undefined}
      aria-expanded={isDesign ? open : undefined}
      data-testid="canvas-mode-toggle-design"
      data-canvas-tool={isDesign ? mode : undefined}
      className={cn(styles.tab, isDesign && styles.tabActive, isDesign && styles.tabWithFlyout)}
      onClick={() => {
        if (isDesign) show(false)
        else setView('design')
      }}
      onKeyDown={onTriggerKeyDown}
    >
      <Icon size={14} aria-hidden="true" />
    </button>
  )

  if (!isDesign) return <Tooltip content="Design mode (multi-breakpoint canvas)">{trigger}</Tooltip>

  return (
    // The flyout is portaled but stays inside this span in the React tree, so
    // moving onto it does not count as leaving.
    <span className={styles.toolPicker} onPointerEnter={onPointerEnter} onPointerLeave={onPointerLeave}>
      {trigger}
      {open && (
        <ContextMenu
          ref={menuRef}
          ariaLabel="Canvas tool"
          anchorRef={triggerRef}
          triggerRef={triggerRef}
          side="bottom"
          align="start"
          minWidth={148}
          onClose={close}
          onKeyDown={onMenuKeyDown}
        >
          {CANVAS_TOOLS.map(({ mode: itemMode, label, icon: ToolIcon, commandId }) => {
            const binding = getKeybindingForCommand(commandId)
            return (
              <ContextMenuItem
                key={itemMode}
                role="menuitemradio"
                aria-checked={mode === itemMode}
                aria-keyshortcuts={binding?.ariaKeyshortcuts}
                active={mode === itemMode}
                data-testid={`canvas-tool-${itemMode}`}
                onClick={() => {
                  setCanvasMode(itemMode)
                  close()
                }}
              >
                <span aria-hidden="true"><ToolIcon size={14} /></span>
                <span className={styles.toolLabel}>{label}</span>
                {binding && <ShortcutKeys label={formatShortcut(binding.shortcut)} />}
              </ContextMenuItem>
            )
          })}
        </ContextMenu>
      )}
    </span>
  )
}

function BreakpointIcon({ name }: { name: string }) {
  switch (name) {
    case 'smartphone':
      return <SmartphoneSolidIcon size={14} aria-hidden="true" />
    case 'tablet':
      return <TabletSolidIcon size={14} aria-hidden="true" />
    case 'laptop':
      return <LaptopSolidIcon size={14} aria-hidden="true" />
    case 'tv':
      return <TvSolidIcon size={14} aria-hidden="true" />
    case 'monitor':
    default:
      return <MonitorSolidIcon size={14} aria-hidden="true" />
  }
}
