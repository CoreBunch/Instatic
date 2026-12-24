import type { CSSProperties, ReactNode } from 'react'
import { Skeleton } from '@ui/components/Skeleton'
import styles from './Campaigns.module.css'

export interface StatTile {
  label: string
  value: ReactNode
  hint?: ReactNode
  tone?: 'danger' | 'warning'
  /** Drawn under the number. */
  chart?: ReactNode
}

export function StatTiles({ tiles, label }: { tiles: readonly StatTile[]; label: string }) {
  return (
    <dl className={styles.stats} aria-label={label}>
      {tiles.map((tile) => (
        <div key={tile.label} className={styles.stat} data-tone={tile.tone}>
          <dt>{tile.label}</dt>
          <dd>{tile.value}</dd>
          {tile.hint && <dd className={styles.statHint}>{tile.hint}</dd>}
          {tile.chart && <dd className={styles.statChart}>{tile.chart}</dd>}
        </div>
      ))}
    </dl>
  )
}

/** Holds the place of four tiles with charts, so the list under them does not jump. */
export function StatTilesLoading() {
  return (
    <div className={styles.stats} aria-hidden="true">
      {['a', 'b', 'c', 'd'].map((key) => <Skeleton key={key} height={192} radius="var(--card-radius)" />)}
    </div>
  )
}

/** How much of the whole a number is, as a line that fills up. The number itself stands beside it. */
export function Meter({ part, whole, tint = 'var(--accent-1)' }: { part: number; whole: number; tint?: string }) {
  const share = whole > 0 ? Math.min(1, part / whole) : 0
  return <span className={styles.meter} style={{ '--meter-share': share, '--meter-tint': tint } as CSSProperties} aria-hidden="true" />
}
