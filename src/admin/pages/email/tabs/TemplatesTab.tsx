/**
 * Templates: the wording of each email the site sends by itself. A template
 * is written as text or drawn in the builder, with `{variables}` filled in at
 * send time, and checked by the same code the server sends with.
 */
import { Alert } from '@ui/components/Alert'
import { useState } from 'react'
import { useAsyncResource } from '@admin/lib/useAsyncResource'
import { canChangeMailDelivery } from '@admin/access'
import { askBeforeLeaving, useLeaveGuard } from '@admin/lib/routing'
import { useConfirmAction } from '@admin/shared/dialogs/ConfirmDeleteDialog'
import { useCurrentAdminUser } from '@admin/sessionContext'
import { StepUpCancelledMessage, useStepUp } from '@admin/shared/StepUp'
import { TemplateNavigation } from './TemplateNavigation'
import { WorkspaceSection } from '@admin/shared/SettingsWorkspace/WorkspaceSection'
import ws from '@admin/shared/SettingsWorkspace/SettingsWorkspace.module.css'
import { Switch } from '@ui/components/Switch'
import { Button } from '@ui/components/Button'
import { pushToast } from '@ui/components/Toast'
import { EyeSolidIcon } from 'pixel-art-icons/icons/eye-solid'
import { ADMIN_MAIL_GROUP, resolveMailSender, sampleMailVariables, type MailContent, type MailSender, type MailTemplate } from '@core/mail'
import {
  listCmsMailTemplates,
  readMailContent,
  resetCmsMailTemplate,
  saveCmsMailTemplate,
  setCmsMailTemplateSending,
  testCmsMailTemplate,
} from '@core/persistence'
import { getErrorMessage } from '@core/utils/errorMessage'
import { DetailHeader, Mark } from '../DetailHeader'
import { templateMark } from '../marks'
import { MailContentEditor } from '../editor/MailContentEditor'
import { SendTestDialog } from '../editor/SendTestDialog'
import { renderPreview } from '../editor/previewRender'
import { useMailPictures } from '../editor/useMailPictures'
import { senderLine } from '../editor/senderLine'
import styles from '../EmailPage.module.css'

export function TemplatesTab({ initialKey, sender }: { initialKey: string | null; sender: MailSender }) {
  const { data, loading, error, refresh } = useAsyncResource(
    (signal) => listCmsMailTemplates(signal),
    [],
    { fallbackError: 'Could not load the email templates.' },
  )
  const [selectedKey, setSelectedKey] = useState<string | null>(initialKey)
  // A save or reset returns the fresh template; keep it so the list and the
  // editor agree without waiting for a reload.
  const [updated, setUpdated] = useState<Record<string, MailTemplate>>({})
  const [versions, setVersions] = useState<Record<string, number>>({})

  const templates = (data ?? []).map((template) => updated[template.key] ?? template)
  const selected = templates.find((template) => template.key === selectedKey) ?? templates[0]

  return (
    <WorkspaceSection title="Templates">
      {error && <Alert tone="danger">{error}</Alert>}
      {loading && templates.length === 0 && <p className={ws.emptyState}>Loading templates…</p>}
      {selected && (
        <div className={styles.templatesLayout}>
          <TemplateNavigation templates={templates} selectedKey={selected.key} onSelect={(key) => key !== selected.key && askBeforeLeaving(() => setSelectedKey(key))} />
          <TemplateEditor
            // A reset replaces the wording: start again from it.
            key={`${selected.key}:${versions[selected.key] ?? 0}`}
            template={selected}
            sender={sender}
            onSaved={(template, startOver) => {
              setUpdated((current) => ({ ...current, [template.key]: template }))
              if (startOver) setVersions((current) => ({ ...current, [template.key]: (current[template.key] ?? 0) + 1 }))
              refresh()
            }}
          />
        </div>
      )}
    </WorkspaceSection>
  )
}

const contentOf = ({ format, subject, preheader, body, design, fromAddress, fromName, replyTo }: MailTemplate): MailContent => readMailContent({ format, subject, preheader, body, design, fromAddress, fromName, replyTo })

function TemplateEditor({ template, sender, onSaved }: {
  template: MailTemplate
  /** The site's own. */
  sender: MailSender
  /** `startOver`: the wording was replaced, so what is written here is no longer it. */
  onSaved: (template: MailTemplate, startOver: boolean) => void
}) {
  const user = useCurrentAdminUser()
  const { runStepUp } = useStepUp()
  const confirmAction = useConfirmAction()
  const [saved, setSaved] = useState<MailContent>(() => contentOf(template))
  const [content, setContent] = useState(saved)
  const [testing, setTesting] = useState(false)
  const [busy, setBusy] = useState<'save' | 'reset' | 'sending' | null>(null)

  const samples = sampleMailVariables(template.variables)
  const pictures = useMailPictures([content])
  const render = (draft: MailContent) => renderPreview(draft, { key: template.key, variables: template.variables, values: samples, pictures, marketing: false })
  const dirty = (Object.keys(saved) as Array<keyof MailContent>).some((key) => content[key] !== saved[key])
  useLeaveGuard(dirty, (leave) => confirmAction({ title: 'Leave without saving?', description: `Your changes to “${template.label}” are lost.`, confirmLabel: 'Leave', commit: leave }))
  const problem = render(content).issues.find((issue) => issue.level === 'error')
  const locked = template.group === ADMIN_MAIL_GROUP && !canChangeMailDelivery(user)
  const saveProblem = locked ? 'Only the owner can change this email.' : !dirty ? 'No changes to save.' : (problem?.message ?? null)

  const testBlocked = dirty
    ? 'Save the template first: a test sends the saved version.'
    : template.sendingEnabled ? null : 'Sending is switched off for this email.'

  async function run(what: 'save' | 'reset' | 'sending', change: () => Promise<MailTemplate>, failed: string, done?: string) {
    setBusy(what)
    try {
      const next = await runStepUp(change)
      if (what === 'save') {
        const now = contentOf(next)
        setSaved(now)
        // What was written while it was being saved stays, as a change not saved yet.
        setContent((current) => (current === content ? now : current))
      }
      onSaved(next, what === 'reset')
      if (done) pushToast({ kind: 'success', title: done })
    } catch (err) {
      if (err instanceof Error && err.message === StepUpCancelledMessage) return
      console.error(`[TemplatesTab] ${what} failed:`, err)
      pushToast({ kind: 'error', title: failed, body: getErrorMessage(err, 'Unknown error') })
    } finally {
      setBusy(null)
    }
  }

  return (
    <article className={styles.templateEditor} aria-label={template.label}>
      <DetailHeader mark={<Mark mark={templateMark(template.group)} size="lg" />} name={template.label} description={template.description}>
        <Switch
          className={styles.sendingSwitch}
          checked={template.sendingEnabled}
          onCheckedChange={(enabled) => void run('sending', () => setCmsMailTemplateSending(template.key, enabled), 'Could not change template sending')}
          disabled={locked || busy !== null || dirty}
        >
          Sending
        </Switch>
        {template.customised && (
          <Button
            type="button"
            variant="ghost"
            size="md"
            onClick={() => confirmAction({
              title: 'Reset to the built-in wording?',
              description: `Your version of “${template.label}”, written or designed, is lost.`,
              confirmLabel: 'Reset',
              commit: () => void run('reset', () => resetCmsMailTemplate(template.key), 'Could not reset the template', `${template.label} is back to the built-in wording`),
            })}
            disabled={locked || busy !== null}
            busy={busy === 'reset'}
          >
            Reset to built-in
          </Button>
        )}
        <Button type="button" variant="secondary" size="md" onClick={() => setTesting(true)} disabled={busy !== null}>
          <EyeSolidIcon size={14} aria-hidden="true" />
          <span>Preview and test</span>
        </Button>
        <Button
          type="button"
          variant="primary"
          size="md"
          onClick={() => void run('save', () => saveCmsMailTemplate(template.key, { ...content, subject: content.subject.trim() }), 'Could not save the template', `${template.label} saved`)}
          disabled={saveProblem !== null || busy !== null}
          busy={busy === 'save'}
          tooltip={saveProblem ?? undefined}
        >
          Save template
        </Button>
      </DetailHeader>

      {locked && (
        <Alert tone="info" role="status">
          Only the owner can change this email, because its link opens an admin account.
        </Alert>
      )}

      {template.wordingProblem !== null && !dirty && (
        <Alert tone="warning">
          Your wording is not used: {template.wordingProblem} Until you change it, this email is sent with the built-in wording.
        </Alert>
      )}

      <MailContentEditor
        name={template.label}
        purpose="account"
        content={content}
        onChange={setContent}
        variables={template.variables}
        render={render}
        footer={<p>{samples['site.name']}</p>}
        sender={sender}
        test={{ send: (to) => testCmsMailTemplate(template.key, to), blocked: () => testBlocked }}
        status={dirty ? 'Not saved yet. Save the template when you are back.' : undefined}
      />

      {testing && (
        <SendTestDialog
          rendered={render(content)}
          from={senderLine(resolveMailSender(sender, content))}
          send={(to) => testCmsMailTemplate(template.key, to)}
          blocked={testBlocked}
          onClose={() => setTesting(false)}
        />
      )}
    </article>
  )
}
