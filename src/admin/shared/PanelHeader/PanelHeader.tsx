/**
 * PanelHeader — shared header for all floating editor panels.
 *
 * Features:
 * - Consistent 36px height, title, close button (Guideline #357).
 * - Draggable: spread `dragHandleProps` onto this element so the user can
 *   reposition the panel by dragging the header (cursor: grab).
 * - Children slot: extra action buttons (e.g. AgentPanel's "clear" button)
 *   are rendered between the title and the close button.
 * - Accessibility: close button has aria-label; drag area has cursor: grab.
 *   When used, the panel root should have aria-label describing the panel.
 *
 * Constraints:
 * - CSS Modules only — no Tailwind, no !important (Constraints #402, #403).
 * - Icons from pixel-art-icons (Guideline #350).
 * - No inline styles (only CSS-var injection is permitted).
 *
 * @see Guideline #357 — Editor UI Density (Compact Mode) — 36px header
 * @see Constraint #402 — No Tailwind / no inline styles
 * @see Constraint #403 — No !important
 */
import { ArrowLeftIcon } from 'pixel-art-icons/icons/arrow-left'
import { CloseIcon } from 'pixel-art-icons/icons/close'
import { Button } from '@ui/components/Button'
import styles from './PanelHeader.module.css'

export interface PanelDragHandleProps {
  onPointerDown: (event: React.PointerEvent<HTMLDivElement>) => void
  onPointerMove: (event: React.PointerEvent<HTMLDivElement>) => void
  onPointerUp: (event: React.PointerEvent<HTMLDivElement>) => void
  onPointerCancel: (event: React.PointerEvent<HTMLDivElement>) => void
}

interface PanelHeaderProps {
  /** Panel title displayed in the header. */
  title: string
  /** Optional custom title content. The string title remains the semantic panel name. */
  titleContent?: React.ReactNode
  /**
   * Stable identifier for this panel instance — used to generate stable
   * `data-testid` attributes for the close button and for Playwright targeting.
   *
   * Examples: "dom", "properties", "agent", "site"
   * → produces: data-testid="panel-close-dom", etc.
   */
  panelId: string
  /** Optional visible return destination for a full-width inspector. */
  closeLabel?: string
  /** Called when the panel is dismissed. */
  onClose: () => void
  /**
   * Spread onto the header div to enable drag-to-reposition.
   * Provided by the `useDraggablePanel` hook via its `headerDragProps` field.
   */
  dragHandleProps?: PanelDragHandleProps
  /**
   * Rendered right after the title, taking the rest of the row (e.g. a
   * plugin panel's header controls). Scrolls sideways when it doesn't fit.
   */
  titleAccessory?: React.ReactNode
  /**
   * Optional extra action buttons rendered between the title and the close button.
   * Example: AgentPanel's "clear conversation" button.
   */
  children?: React.ReactNode
}

export function PanelHeader({ title, titleContent, titleAccessory, panelId, closeLabel, onClose, dragHandleProps, children }: PanelHeaderProps) {
  return (
    <div
      {...dragHandleProps}
      className={styles.header}
      data-draggable={dragHandleProps ? 'true' : 'false'}
      role="toolbar"
      aria-label={`${title} panel header`}
    >
      <div className={styles.title} data-accessory={titleAccessory ? 'true' : undefined}>
        {titleContent ?? title}
      </div>
      {titleAccessory && (
        // Stop pointer presses here from starting a header drag.
        <div className={styles.accessory} onPointerDown={(event) => event.stopPropagation()}>
          {titleAccessory}
        </div>
      )}

      {/* Optional extra actions slot */}
      {children && (
        <div className={styles.actions}>
          {children}
        </div>
      )}

      {/* Close button — closes the panel completely (toolbar button reopens) */}
      <Button
        variant={closeLabel ? 'secondary' : 'ghost'}
        size={closeLabel ? 'md' : 'xs'}
        iconOnly={!closeLabel}
        onClick={onClose}
        aria-label={closeLabel ?? `Close ${title} panel`}
        tooltip={closeLabel ? undefined : `Close ${title} panel`}
        data-testid={`panel-close-${panelId}`}
      >
        {closeLabel ? (
          <>
            <ArrowLeftIcon size={14} aria-hidden="true" />
            {closeLabel}
          </>
        ) : (
          <CloseIcon size={12} aria-hidden="true" />
        )}
      </Button>
    </div>
  )
}
