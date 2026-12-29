/**
 * Shared failed-read state for dashboard widgets: one muted sentence in the
 * body and a Retry action in the header. Every first-party widget uses this
 * pair so a failed endpoint reads the same on each tile.
 */
import { Button } from '@ui/components/Button'
import styles from './widgets.module.css'

export function WidgetLoadError({ message }: { message: string | null }) {
  if (!message) return null
  return <p className={styles.widgetHint} role="status">{message}</p>
}

/** Header action for a widget whose read failed. Renders nothing otherwise, and in customize mode. */
export function WidgetRetry({ error, editing, onRetry }: {
  error: string | null
  editing: boolean
  onRetry: () => void
}) {
  if (!error || editing) return null
  return <Button variant="ghost" size="sm" onClick={onRetry}>Retry</Button>
}
