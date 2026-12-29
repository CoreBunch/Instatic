/**
 * The top of whatever is open in the Email workspace, a template, a
 * broadcast, an automation or a connector: what it is, its name, where it stands and what can be
 * done with it.
 */
import type { CSSProperties, ReactNode } from 'react'
import directory from '@admin/shared/Directory/Directory.module.css'
import ws from '@admin/shared/SettingsWorkspace/SettingsWorkspace.module.css'
import { Input } from '@ui/components/Input'
import { EditSolidIcon } from 'pixel-art-icons/icons/edit-solid'
import type { StatusLabel } from './campaigns/labels'
import type { MailMark } from './marks'
import styles from './DetailHeader.module.css'

export function DetailHeader({ mark, name, rename, description, status, note, announceNote = false, children }: {
  /** Its icon: a `Mark`, or the logo of a provider. */
  mark: ReactNode
  name: string
  /** Leave out for a name that cannot be changed. */
  rename?: { label: string; onChange: (name: string) => void }
  description: string
  status?: StatusLabel
  /** Beside the status, such as whether changes are saved. */
  note?: ReactNode
  /** Read the note out when it changes. Not for one that counts. */
  announceNote?: boolean
  children: ReactNode
}) {
  return (
    <header className={styles.header}>
      <div className={styles.identity}>
        {mark}
        <div className={styles.text}>
          {rename
            ? (
              <label className={styles.rename}>
                <h2 className={styles.visuallyHidden}>{name || rename.label}</h2>
                <Input className={styles.nameInput} aria-label={rename.label} value={name} maxLength={120} placeholder={rename.label} onChange={(event) => rename.onChange(event.currentTarget.value)} />
                <EditSolidIcon size={14} aria-hidden="true" />
              </label>
            )
            : <h2>{name}</h2>}
          <p>{description}</p>
        </div>
      </div>
      <div className={styles.side}>
        {status && (
          <p className={styles.state}>
            <span className={directory.status} data-tone={status.tone}>{status.label}</span>
            {(note || announceNote) && <span role={announceNote ? 'status' : undefined}>{note}</span>}
          </p>
        )}
        {children}
      </div>
    </header>
  )
}

/** The icon something in this workspace is known by, in the list and when it is open. */
export function Mark({ mark: { Icon, accent }, size }: { mark: MailMark; size: 'sm' | 'lg' }) {
  return (
    <span className={ws.providerMark} data-size={size} style={{ '--provider-accent': accent } as CSSProperties} aria-hidden="true">
      <Icon size={size === 'lg' ? 24 : 16} />
    </span>
  )
}
