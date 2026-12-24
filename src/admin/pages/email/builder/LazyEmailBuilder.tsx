/** The builder carries the whole site editor's canvas, so it loads when it is first opened. */
import { createPortal } from 'react-dom'
import { LazyChunkBoundary } from '@admin/lib/LazyChunkBoundary'
import { prewarmedLazy } from '@admin/lib/prewarmedLazy'
import type { EmailBuilderProps } from './EmailBuilder'
import styles from './EmailBuilder.module.css'

const EmailBuilder = prewarmedLazy(() => import('./EmailBuilder').then((module) => ({ default: module.EmailBuilder })))

export function LazyEmailBuilder(props: EmailBuilderProps) {
  return createPortal(
    // The overlay is here, not in the builder, so that a chunk that fails to load says so on top of the page.
    <div className={styles.overlay}>
      <LazyChunkBoundary location="email-builder" fallback={<p className={styles.loading} role="status">Opening the builder…</p>}>
        <EmailBuilder {...props} />
      </LazyChunkBoundary>
    </div>,
    document.body,
  )
}
