import { useEffect, useState } from 'react'
import { AdminPageLayout } from '@admin/layouts/AdminPageLayout'
import { useLeaveGuard } from '@admin/lib/routing'
import { useAsyncResource } from '@admin/lib/useAsyncResource'
import { useStepUp, StepUpCancelledMessage } from '@admin/shared/StepUp'
import { useConfirmAction } from '@admin/shared/dialogs/ConfirmDeleteDialog'
import { apiRequest } from '@core/http'
import {
  StaticDeployConfigSchema, StaticDeployStatusSchema,
  type StaticDeployConfig, type StaticDeploySettings, type StaticDeployStatus,
} from '@core/staticDeploy'
import { getErrorMessage } from '@core/utils/errorMessage'
import { Type } from '@core/utils/typeboxHelpers'
import { Alert } from '@ui/components/Alert'
import { Button } from '@ui/components/Button'
import { Switch } from '@ui/components/Switch'
import { pushToast } from '@ui/components/Toast'
import { ExternalLinkSolidIcon } from 'pixel-art-icons/icons/external-link-solid'
import { SettingsFields, type SettingsDraft } from './SettingsFields'
import { openStaticPreview, STATIC_DEPLOY_API } from './preview'
import styles from './StaticDeployPage.module.css'

const SETTINGS = `${STATIC_DEPLOY_API}/settings`
const ConnectionSchema = Type.Object({ ok: Type.Literal(true) })

export function StaticDeployPage() {
  const config = useAsyncResource((signal) => apiRequest(SETTINGS, { schema: StaticDeployConfigSchema, signal }), [])

  return (
    <AdminPageLayout
      workspace="staticDeploy"
      title="Static Deploy"
      description="Export the published site for static hosting. Drafts stay in Instatic."
      loading={config.loading}
      actions={(
        <Button variant="secondary" onClick={openStaticPreview}>
          <ExternalLinkSolidIcon size={14} aria-hidden="true" />
          Open local static preview
        </Button>
      )}
    >
      {config.error && <Alert tone="danger" action={<Button variant="secondary" onClick={config.refresh}>Retry</Button>}>{config.error}</Alert>}
      {config.data && <StaticDeployForm initial={config.data} />}
    </AdminPageLayout>
  )
}

const operationErrors = {
  test: 'Connection test failed',
  save: 'Could not save settings',
  export: 'Could not start export',
  deploy: 'Could not start deployment',
}

function makeDraft(settings: StaticDeployConfig['settings']): SettingsDraft {
  return { ...settings, password: settings.password ? null : '', sshKey: settings.sshKey ? null : '' }
}

export function StaticDeployForm({ initial }: { initial: StaticDeployConfig }) {
  const [{ settings, revision }, setConfig] = useState(initial)
  const [draft, setDraft] = useState(() => makeDraft(settings))
  const [busy, setBusy] = useState<keyof typeof operationErrors | null>(null)
  const [force, setForce] = useState(false)
  const dirty = JSON.stringify(draft) !== JSON.stringify(makeDraft(settings))
  const confirmAction = useConfirmAction()
  const { runStepUp } = useStepUp()
  useLeaveGuard(dirty, (leave) => confirmAction({
    title: 'Leave without saving?', description: 'You’ll lose your changes to Static Deploy.', confirmLabel: 'Leave', commit: leave,
  }))

  // Refresh only the run status. A background export must never reset a draft
  // or replace the revision that protects it against edits from another tab.
  const { data: status, error, loading, refresh } = useAsyncResource((signal) =>
    apiRequest(`${STATIC_DEPLOY_API}/status`, { schema: StaticDeployStatusSchema, signal }), [])
  const running = status?.state === 'queued' || status?.state === 'exporting' || status?.state === 'uploading'
  useEffect(() => {
    if (loading) return
    const timer = window.setInterval(() => {
      if (!document.hidden) refresh()
    }, running ? 1500 : 10000)
    window.addEventListener('focus', refresh)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('focus', refresh)
    }
  }, [loading, running, refresh])

  const secure = window.location.protocol === 'https:' ||
    (window.location.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(window.location.hostname))
  const invalidMask = draft.password === '***' || draft.sshKey === '***'
  const disableForm = !!busy || !secure || invalidMask
  const automaticUpload = draft.automatic && draft.remoteEnabled

  async function perform(action: keyof typeof operationErrors) {
    if (disableForm) return
    setBusy(action)
    try {
      if (action === 'test' || action === 'save') {
        const input: StaticDeploySettings = {
          ...draft, password: draft.password ?? settings.password, sshKey: draft.sshKey ?? settings.sshKey,
        }
        if (action === 'test') {
          await runStepUp(() => apiRequest(`${STATIC_DEPLOY_API}/test`, {
            method: 'POST', schema: ConnectionSchema, body: { settings: input, revision },
          }))
          pushToast({ kind: 'success', title: 'Connected', body: 'Login and directory access verified. Write access was not tested.' })
        } else {
          const saved = await runStepUp(() => apiRequest(SETTINGS, {
            method: 'PUT', schema: StaticDeployConfigSchema, body: { settings: input, revision, confirmUpload: automaticUpload },
          }))
          setConfig(saved)
          setDraft(makeDraft(saved.settings))
          setForce(false)
          pushToast({ kind: 'success', title: 'Static Deploy settings saved' })
          refresh()
        }
      } else {
        const upload = action === 'deploy'
        await runStepUp(() => apiRequest(`${STATIC_DEPLOY_API}/run`, {
          method: 'POST', schema: StaticDeployStatusSchema, body: { revision, upload, force: upload && force, confirmUpload: upload },
        }))
        setForce(false)
        refresh()
      }
    } catch (err) {
      if (err instanceof Error && err.message === StepUpCancelledMessage) return
      pushToast({ kind: 'error', title: operationErrors[action], body: getErrorMessage(err, 'Unknown error') })
    } finally {
      setBusy(null)
    }
  }

  function confirmUpload(action: 'save' | 'deploy') {
    const target = action === 'save' ? draft : settings
    confirmAction({
      title: action === 'save' ? 'Save and enable automatic uploads?' : 'Deploy the published site?',
      description: (action === 'save' ? 'Saving can immediately overwrite' : 'This can overwrite') +
        ` files on ${target.host} in ${target.remoteRoot}.` +
        (target.deleteManaged ? ' Previously managed files missing from this export will be deleted.' : ''),
      tone: 'danger',
      confirmLabel: action === 'save' ? 'Save settings' : 'Deploy now',
      commit: () => void perform(action),
    })
  }

  const disableRun = dirty || disableForm || running
  return (
    <div className={styles.layout}>
      <aside className={styles.panel} aria-label="Export status">
        <h2>Published site</h2>
        {error && <Alert tone="danger">{error}</Alert>}
        {status && <RunStatus status={status} />}
        {!status && loading && <p>Loading status…</p>}
        <div className={styles.actions}>
          <Button variant="secondary" disabled={disableRun} busy={busy === 'export'} onClick={() => void perform('export')}>Export now</Button>
          {settings.remoteEnabled && (
            <Button variant="primary" disabled={disableRun} busy={busy === 'deploy'} onClick={() => confirmUpload('deploy')}>Deploy now</Button>
          )}
        </div>
        {settings.remoteEnabled && (
          <Switch checked={force} disabled={disableRun} onCheckedChange={setForce}>Upload unchanged files too</Switch>
        )}
        <p>{dirty ? 'Save or reset changes before running an export.' : 'Export now updates the local copy only.'}</p>
        <p>Open the preview on the computer running Instatic after the first successful export.</p>
      </aside>

      <form className={styles.form} aria-label="Static Deploy settings" onSubmit={(event) => {
        event.preventDefault()
        if (!dirty || disableForm) return
        if (automaticUpload) confirmUpload('save')
        else void perform('save')
      }}>
        {!secure && <Alert tone="warning">Open Instatic on localhost or over HTTPS to configure and run Static Deploy.</Alert>}
        <SettingsFields draft={draft} saved={settings} disabled={!!busy || !secure} onChange={(changes) => setDraft({ ...draft, ...changes })} />
        <div className={styles.panel}>
          <p>Test the current login and directory without saving, uploading or deleting files.</p>
          <div className={styles.actions}>
            <Button variant="secondary" disabled={disableForm} busy={busy === 'test'} onClick={() => void perform('test')}>Test connection</Button>
            <Button variant="ghost" disabled={!!busy || !dirty} onClick={() => setDraft(makeDraft(settings))}>Reset to saved values</Button>
            <Button type="submit" variant="primary" disabled={!dirty || disableForm} busy={busy === 'save'}>Save settings</Button>
          </div>
        </div>
      </form>
    </div>
  )
}

function RunStatus({ status }: { status: StaticDeployStatus }) {
  const { state, message, transfer, time, files, warnings, optional } = status
  return (
    <>
      <div>
        {state === 'error' ? <Alert tone="danger" role="status">{message}</Alert> : <strong role="status">{message || state}</strong>}
        {time > 0 && <p>{new Date(time).toLocaleString()}</p>}
      </div>
      {files > 0 && <p>{files} files exported</p>}
      {transfer && <p>{transfer.uploaded} uploaded · {transfer.unchanged} unchanged · {transfer.deleted} deleted · {transfer.retained} retained</p>}
      {Object.entries(optional).map(([name, source]) => <p key={name}>{name} · {source}</p>)}
      {warnings.length > 0 && <Alert tone="warning" role="status">{warnings.map((text, index) => <div key={index}>{text}</div>)}</Alert>}
    </>
  )
}
