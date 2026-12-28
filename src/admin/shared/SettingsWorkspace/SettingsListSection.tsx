import type { ReactNode } from 'react'
import styles from './SettingsWorkspace.module.css'

/** One labelled group of rows in a settings workspace browser column. */
export function SettingsListSection({
  label,
  icon,
  children,
}: {
  label: string
  /** Decorative, before the label. */
  icon?: ReactNode
  children: ReactNode
}) {
  return (
    <section className={styles.settingsListSection}>
      <h3>{icon}{label}</h3>
      <div className={styles.settingsList}>{children}</div>
    </section>
  )
}
