import { useId } from 'react'
import ws from '@admin/shared/SettingsWorkspace/SettingsWorkspace.module.css'
import type { StaticDeploySettings } from '@core/staticDeploy'
import { Button } from '@ui/components/Button'
import { Input, Textarea } from '@ui/components/Input'
import { Select } from '@ui/components/Select'
import { Switch } from '@ui/components/Switch'
import styles from './StaticDeployPage.module.css'

interface SettingsProps {
  draft: StaticDeploySettings
  saved: StaticDeploySettings
  disabled: boolean
  onChange: (changes: Partial<StaticDeploySettings>) => void
}

type SwitchName = {
  [K in keyof StaticDeploySettings]: StaticDeploySettings[K] extends boolean ? K : never
}[keyof StaticDeploySettings]

export function SettingsFields({ draft, saved, disabled, onChange }: SettingsProps) {
  const id = useId()
  const ssh = draft.protocol === 'sftp'

  function toggle(key: SwitchName, label: string, hint?: string) {
    return (
      <div>
        <Switch disabled={disabled} checked={draft[key]} onCheckedChange={(checked) => onChange({ [key]: checked })}>{label}</Switch>
        {hint && <p>{hint}</p>}
      </div>
    )
  }

  function number(key: 'poll_seconds' | 'settle_seconds' | 'port', label: string, min: number, max: number, hint: string) {
    return (
      <div className={ws.providerSetupField}>
        <label htmlFor={`${id}-${key}`}>{label}</label>
        <div>
          <Input id={`${id}-${key}`} type="number" disabled={disabled} min={min} max={max} required
            value={Number.isNaN(draft[key]) ? '' : draft[key]} onChange={(event) => onChange({ [key]: event.currentTarget.valueAsNumber })} />
          <p>{hint}</p>
        </div>
      </div>
    )
  }

  function secret(key: 'password' | 'ssh_key', label: string) {
    // Keep the mask out of the editable value. Typing into a saved field
    // replaces it. Only an explicit clear sends an empty saved credential.
    const previous = saved[key]
    const value = draft[key]
    const props = {
      id: `${id}-${key}`,
      disabled,
      placeholder: value === '***' ? 'Saved · type to replace' : '',
      value: value === '***' ? '' : value,
      onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => onChange({ [key]: event.currentTarget.value || previous }),
    }
    return (
      <div className={ws.providerSetupField}>
        <label htmlFor={props.id}>{label}</label>
        <div>
          {key === 'password'
            ? <Input {...props} type="password" maxLength={4096} autoComplete="new-password" />
            : <Textarea {...props} rows={4} maxLength={32768} spellCheck={false} autoComplete="off" monospace />}
          {previous && (
            <div className={styles.actions}>
              {value && <Button variant="secondary" size="xs" disabled={disabled} onClick={() => onChange({ [key]: '' })}>Clear on save</Button>}
              {value !== previous && <Button variant="ghost" size="xs" disabled={disabled} onClick={() => onChange({ [key]: previous })}>Use saved value</Button>}
              {!value && <p>Will be cleared on save.</p>}
            </div>
          )}
        </div>
      </div>
    )
  }

  return (
    <>
      <section className={styles.panel}>
        <h2>Static export</h2>
        {toggle('automatic', 'Automatic export', 'Export after a new publish or a change to these settings.')}
        <div className={ws.providerSetupField}>
          <label htmlFor={`${id}-origin`}>Public site origin</label>
          <div>
            <Input id={`${id}-origin`} disabled={disabled} type="url" required maxLength={2048} placeholder="https://example.com"
              value={draft.public_origin} onChange={(event) => onChange({ public_origin: event.currentTarget.value })} />
            <p>Use the address visitors will see, without a path.</p>
          </div>
        </div>
        {number('poll_seconds', 'Check interval', 2, 86400, 'Check for published changes every 2–86400 seconds.')}
        {number('settle_seconds', 'Wait after changes', 5, 86400, 'Wait 5–86400 seconds after the last change before exporting.')}
        {toggle('provide_robots', 'Include robots.txt')}
        {draft.provide_robots && (
          <div className={ws.providerSetupField}>
            <label htmlFor={`${id}-robots`}>Fallback rules</label>
            <div>
              <Textarea id={`${id}-robots`} rows={3} disabled={disabled} maxLength={32768} spellCheck={false} monospace
                value={draft.robots_rules} onChange={(event) => onChange({ robots_rules: event.currentTarget.value })} />
              <p>Used when the site has no valid robots.txt.</p>
            </div>
          </div>
        )}
        {toggle('provide_sitemap', 'Include sitemap.xml')}
        {toggle('provide_favicon', 'Include favicon.ico')}
      </section>

      <section className={styles.panel}>
        <h2>Hosting and credentials</h2>
        <p>Use an existing, dedicated directory. When changing destinations, replace or clear saved credentials.</p>
        <div className={ws.providerSetupField}>
          <label htmlFor={`${id}-protocol`}>Transfer protocol</label>
          <Select id={`${id}-protocol`} value={draft.protocol} disabled={disabled} onChange={(event) => {
            const protocol = event.currentTarget.value
            if (protocol === 'ftp' || protocol === 'ftps' || protocol === 'sftp') onChange({ protocol, allow_insecure_ftp: false })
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
          <Input id={`${id}-root`} maxLength={2048} disabled={disabled} placeholder="/html" value={draft.remote_root}
            onChange={(event) => onChange({ remote_root: event.currentTarget.value })} />
        </div>
        <div className={ws.providerSetupField}>
          <label htmlFor={`${id}-username`}>Username</label>
          <Input id={`${id}-username`} maxLength={512} disabled={disabled} value={draft.username}
            onChange={(event) => onChange({ username: event.currentTarget.value })} />
        </div>
        {secret('password', ssh ? 'Password or key passphrase' : 'Password')}
        {ssh && (
          <div className={ws.providerSetupField}>
            <label htmlFor={`${id}-known`}>Verified known_hosts entry</label>
            <div>
              <Textarea id={`${id}-known`} rows={3} maxLength={32768} disabled={disabled} monospace spellCheck={false}
                value={draft.known_hosts} onChange={(event) => onChange({ known_hosts: event.currentTarget.value })} />
              <p>Verify the host key with your hosting provider before connecting.</p>
            </div>
          </div>
        )}
        {(ssh || saved.ssh_key || draft.ssh_key) && secret('ssh_key', 'SSH private key (visible while typing)')}
        {!ssh && toggle('passive', 'Passive mode')}
        {draft.protocol === 'ftp' && toggle('allow_insecure_ftp', 'Allow unencrypted FTP', 'Anyone on the network may read your credentials and data.')}
      </section>

      <section className={styles.panel}>
        <h2>Deployment</h2>
        {toggle('remote_enabled', 'Enable remote uploads', draft.automatic
          ? 'Uploads run after every automatic export. Saving may immediately overwrite remote files.'
          : 'Use Deploy now to upload manually after saving.')}
        {toggle('delete_managed', 'Delete obsolete files', 'Delete only files previously uploaded to this destination that are missing from the new export.')}
      </section>
    </>
  )
}
