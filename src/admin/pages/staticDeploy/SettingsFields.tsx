import { useId, useState } from 'react'
import ws from '@admin/shared/SettingsWorkspace/SettingsWorkspace.module.css'
import type { StaticDeploySettings } from '@core/staticDeploy'
import { Button } from '@ui/components/Button'
import { Input, Textarea } from '@ui/components/Input'
import { Select } from '@ui/components/Select'
import { Switch } from '@ui/components/Switch'
import styles from './StaticDeployPage.module.css'

// null keeps a saved credential. An empty string explicitly removes it.
// The API's mask never enters the editable value, even while typing a
// password that begins with three asterisks.
export type SettingsDraft = Omit<StaticDeploySettings, 'password' | 'sshKey'> & {
  password: string | null
  sshKey: string | null
}

interface SettingsProps {
  draft: SettingsDraft
  saved: StaticDeploySettings
  disabled: boolean
  onChange: (changes: Partial<SettingsDraft>) => void
}

// Same password-manager exclusions as the Email and AI connector forms.
const credentialProps = {
  'data-1p-ignore': 'true',
  'data-lpignore': 'true',
  'data-bwignore': 'true',
  'data-form-type': 'other',
  spellCheck: false,
} as const

type SwitchName = {
  [K in keyof StaticDeploySettings]: StaticDeploySettings[K] extends boolean ? K : never
}[keyof StaticDeploySettings]

export function SettingsFields({ draft, saved, disabled, onChange }: SettingsProps) {
  const id = useId()
  const ssh = draft.protocol === 'sftp'
  const [editingKey, setEditingKey] = useState(false)

  function toggle(key: SwitchName, label: string, hint?: string) {
    return (
      <div>
        <Switch disabled={disabled} checked={draft[key]} aria-describedby={hint ? `${id}-${key}-hint` : undefined}
          onCheckedChange={(checked) => onChange({ [key]: checked })}>{label}</Switch>
        {hint && <p id={`${id}-${key}-hint`}>{hint}</p>}
      </div>
    )
  }

  function number(key: 'pollSeconds' | 'settleSeconds' | 'port', label: string, min: number, max: number, hint: string) {
    return (
      <div className={ws.providerSetupField}>
        <label htmlFor={`${id}-${key}`}>{label}</label>
        <div>
          <Input id={`${id}-${key}`} type="number" aria-describedby={`${id}-${key}-hint`} disabled={disabled} min={min} max={max} required
            value={Number.isNaN(draft[key]) ? '' : draft[key]} onChange={(event) => onChange({ [key]: event.currentTarget.valueAsNumber })} />
          <p id={`${id}-${key}-hint`}>{hint}</p>
        </div>
      </div>
    )
  }

  function secret(key: 'password' | 'sshKey', label: string) {
    const value = draft[key]
    const hideKey = key === 'sshKey' && !editingKey && !!value
    const hint = value === '***' ? 'Three asterisks alone are reserved for a saved credential.'
      : value === null ? 'Saved. Type to replace.'
      : value === '' && saved[key] ? 'Will be cleared on save.'
      : hideKey ? 'New key entered. Paste again to replace.'
      : key === 'sshKey' ? 'Optional. Visible while editing.' : ''
    const props = {
      ...credentialProps,
      id: `${id}-${key}`,
      disabled,
      invalid: value === '***',
      'aria-describedby': hint ? `${id}-${key}-hint` : undefined,
      value: hideKey ? '' : value ?? '',
      onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
        if (key === 'sshKey') setEditingKey(true)
        onChange({ [key]: event.currentTarget.value || (saved[key] ? null : '') })
      },
    }
    return (
      <div className={ws.providerSetupField}>
        <label htmlFor={props.id}>{label}</label>
        <div>
          {key === 'password'
            ? <Input {...props} type="password" maxLength={4096} autoComplete="new-password" />
            : <Textarea {...props} rows={4} maxLength={32768} autoComplete="off" monospace
                onBlur={() => setEditingKey(false)} />}
          {hint && <p id={`${id}-${key}-hint`} role={props.invalid ? 'alert' : 'status'}>{hint}</p>}
          {(saved[key] || value) && (
            <div className={styles.actions}>
              {value !== '' && (
                <Button variant="secondary" size="xs" disabled={disabled} onClick={() => onChange({ [key]: '' })}>
                  Clear {key === 'password' ? 'password' : 'SSH key'} on save
                </Button>
              )}
              {saved[key] && value !== null && (
                <Button variant="ghost" size="xs" disabled={disabled} onClick={() => onChange({ [key]: null })}>
                  Use saved {key === 'password' ? 'password' : 'SSH key'}
                </Button>
              )}
            </div>
          )}
        </div>
      </div>
    )
  }

  return (
    <>
      <section className={styles.panel} aria-labelledby={`${id}-export`}>
        <h2 id={`${id}-export`}>Static export</h2>
        {toggle('automatic', 'Automatic export', 'Export after a new publish or a change to these settings.')}
        <div className={ws.providerSetupField}>
          <label htmlFor={`${id}-origin`}>Public site origin</label>
          <div>
            <Input id={`${id}-origin`} aria-describedby={`${id}-origin-hint`} disabled={disabled} type="url" required maxLength={2048} placeholder="https://example.com"
              value={draft.publicOrigin} onChange={(event) => onChange({ publicOrigin: event.currentTarget.value })} />
            <p id={`${id}-origin-hint`}>Use the address visitors will see, without a path.</p>
          </div>
        </div>
        {number('pollSeconds', 'Check interval', 2, 86400, 'Check for published changes every 2–86400 seconds.')}
        {number('settleSeconds', 'Wait after changes', 5, 86400, 'Wait 5–86400 seconds after the last change before exporting.')}
        {toggle('provideRobots', 'Include robots.txt')}
        {draft.provideRobots && (
          <div className={ws.providerSetupField}>
            <label htmlFor={`${id}-robots`}>Fallback rules</label>
            <div>
              <Textarea id={`${id}-robots`} aria-describedby={`${id}-robots-hint`} rows={3} disabled={disabled} maxLength={32768} spellCheck={false} monospace
                value={draft.robotsRules} onChange={(event) => onChange({ robotsRules: event.currentTarget.value })} />
              <p id={`${id}-robots-hint`}>Used when the site has no valid robots.txt.</p>
            </div>
          </div>
        )}
        {toggle('provideSitemap', 'Include sitemap.xml')}
        {toggle('provideFavicon', 'Include favicon.ico')}
      </section>

      <section className={styles.panel} aria-labelledby={`${id}-hosting`}>
        <h2 id={`${id}-hosting`}>Hosting and credentials</h2>
        <p>Use an existing, dedicated directory. Instatic encrypts credentials before saving. Replace or clear them when changing destinations.</p>
        <div className={ws.providerSetupField}>
          <label htmlFor={`${id}-protocol`}>Transfer protocol</label>
          <Select id={`${id}-protocol`} value={draft.protocol} disabled={disabled} onChange={(event) => {
            const protocol = event.currentTarget.value
            if (protocol === 'ftp' || protocol === 'ftps' || protocol === 'sftp') onChange({ protocol, allowInsecureFtp: false })
          }}>
            <option value="ftps">Explicit FTPS (TLS)</option>
            <option value="sftp">SFTP (SSH)</option>
            <option value="ftp">FTP (unencrypted)</option>
          </Select>
        </div>
        <div className={ws.providerSetupField}>
          <label htmlFor={`${id}-host`}>Server hostname</label>
          <Input id={`${id}-host`} maxLength={253} disabled={disabled} placeholder="ftp.example.com" value={draft.host}
            onChange={(event) => onChange({ host: event.currentTarget.value })} />
        </div>
        {number('port', 'Server port', 0, 65535, `Use 0 for the default port (${ssh ? 22 : 21}).`)}
        <div className={ws.providerSetupField}>
          <label htmlFor={`${id}-root`}>Remote directory</label>
          <Input id={`${id}-root`} maxLength={2048} disabled={disabled} placeholder="/html" value={draft.remoteRoot}
            onChange={(event) => onChange({ remoteRoot: event.currentTarget.value })} />
        </div>
        <div className={ws.providerSetupField}>
          <label htmlFor={`${id}-username`}>Username</label>
          <Input id={`${id}-username`} {...credentialProps} maxLength={512} disabled={disabled} value={draft.username}
            onChange={(event) => onChange({ username: event.currentTarget.value })} />
        </div>
        {secret('password', ssh ? 'Password or key passphrase' : 'Password')}
        {ssh && (
          <div className={ws.providerSetupField}>
            <label htmlFor={`${id}-known`}>Verified known_hosts entry</label>
            <div>
              <Textarea id={`${id}-known`} aria-describedby={`${id}-known-hint`} rows={3} maxLength={32768} disabled={disabled} monospace spellCheck={false}
                value={draft.knownHosts} onChange={(event) => onChange({ knownHosts: event.currentTarget.value })} />
              <p id={`${id}-known-hint`}>Verify the host key with your hosting provider before connecting.</p>
            </div>
          </div>
        )}
        {(ssh || saved.sshKey || draft.sshKey) && secret('sshKey', 'SSH private key')}
        {!ssh && toggle('passive', 'Passive mode')}
        {draft.protocol === 'ftp' && toggle('allowInsecureFtp', 'Allow unencrypted FTP', 'Anyone on the network may read your credentials and data.')}
      </section>

      <section className={styles.panel} aria-labelledby={`${id}-deployment`}>
        <h2 id={`${id}-deployment`}>Deployment</h2>
        {toggle('remoteEnabled', 'Enable remote uploads', draft.automatic
          ? 'Uploads run after every automatic export. Saving may immediately overwrite remote files.'
          : 'Use Deploy now to upload manually after saving.')}
        {toggle('deleteManaged', 'Delete obsolete files', 'Delete only files previously uploaded to this destination that are missing from the new export.')}
      </section>
    </>
  )
}
