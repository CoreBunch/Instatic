import type { ReactNode } from 'react'
import { DatabaseSolidIcon } from 'pixel-art-icons/icons/database-solid'
import type { CmsPublicSite } from '@core/persistence/auth'
import panelStyles from '../AdminEntry.module.css'
import styles from './PreAuthPanel.module.css'

interface PreAuthPanelProps {
  publicSite: CmsPublicSite
  title: string
  children: ReactNode
}

/**
 * The centred panel every signed-out admin screen sits in: brand row, title,
 * then the screen's own form.
 *
 * Brand row: when the install has picked a favicon, it replaces the default
 * icon and the site name replaces "Instatic". When neither is set, the
 * default mark and product name stay, so a fresh clone still looks like
 * itself.
 */
export function PreAuthPanel({ publicSite, title, children }: PreAuthPanelProps) {
  return (
    <main className={panelStyles.page}>
      <section className={panelStyles.panel} aria-labelledby="admin-entry-title">
        <div className={styles.brandRow}>
          {publicSite.faviconUrl ? (
            <img
              className={styles.brandFavicon}
              src={publicSite.faviconUrl}
              alt=""
              aria-hidden="true"
              draggable={false}
            />
          ) : (
            <div className={styles.brandIcon} aria-hidden="true">
              <DatabaseSolidIcon size={16} />
            </div>
          )}
          <span>{publicSite.name ?? 'Instatic'}</span>
        </div>

        <h1 id="admin-entry-title" className={panelStyles.title}>{title}</h1>

        {children}
      </section>
    </main>
  )
}
