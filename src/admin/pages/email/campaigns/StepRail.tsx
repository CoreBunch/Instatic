/** The steps of a campaign as a column of tiles: what each says so far, and whether it still needs something. */
import type { CSSProperties, ReactNode } from 'react'
import { Button } from '@ui/components/Button'
import { CheckIcon } from 'pixel-art-icons/icons/check'
import { WarningDiamondSolidIcon } from 'pixel-art-icons/icons/warning-diamond-solid'
import styles from './Campaigns.module.css'

export interface RailStep {
  id: string
  icon: ReactNode
  title: string
  summary: string
  /** Done, still needing something, or simply there. */
  state?: 'done' | 'problem'
  accent: string
  /** Shown on the right in place of the state. */
  note?: ReactNode
}

export function StepTile({ step, active, onOpen }: { step: RailStep; active: boolean; onOpen: () => void }) {
  return (
    <Button
      type="button"
      variant="ghost"
      className={styles.step}
      aria-current={active ? 'step' : undefined}
      data-testid={`campaign-step-${step.id}`}
      onClick={onOpen}
    >
      <span className={styles.stepIcon} style={{ '--step-accent': step.accent } as CSSProperties} aria-hidden="true">{step.icon}</span>
      <span className={styles.stepText}>
        <strong>{step.title}</strong>
        <span>{step.summary}</span>
      </span>
      {step.note}
      {step.state === 'done' && <span className={styles.stepDone} role="img" aria-label="Ready"><CheckIcon size={14} aria-hidden="true" /></span>}
      {step.state === 'problem' && <span className={styles.stepProblem} role="img" aria-label="Needs something"><WarningDiamondSolidIcon size={14} aria-hidden="true" /></span>}
    </Button>
  )
}
