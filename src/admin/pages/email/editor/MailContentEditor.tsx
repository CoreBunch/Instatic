/**
 * Writing an email: its subject, the line inboxes show after it, and the
 * email itself, either as text in the post editor or drawn in the canvas
 * builder. Templates, broadcasts and the emails of an automation are all
 * written here. Both forms are kept, so trying the other one loses nothing.
 *
 * It owns no data: every change goes to `onChange`, and saving is the host's.
 */
import { useId, useRef, useState, type ReactNode } from 'react'
import { useDebouncedValue } from '@admin/lib/useDebouncedValue'
import { useConfirmAction } from '@admin/shared/dialogs/ConfirmDeleteDialog'
import { ContentModeToggle } from '@admin/pages/content/components/ContentModeToggle/ContentModeToggle'
import { TiptapBodyEditor, type TiptapBodyEditorHandle } from '@admin/pages/content/TiptapBodyEditor'
import {
  mailSenderProblem,
  resolveMailSender,
  type MailActivityStatus,
  type MailContent,
  type MailDesign,
  type MailDesignPurpose,
  type MailSender,
  type MailTemplateVariable,
  type RenderedMailContent,
} from '@core/mail'
import { InsertVariableButton } from '@site/property-controls/InsertVariableButton'
import { VariableMenu } from '@site/property-controls/VariableMenu'
import { Button } from '@ui/components/Button'
import { Input } from '@ui/components/Input'
import { SegmentedControl } from '@ui/components/SegmentedControl'
import { BracesIcon } from 'pixel-art-icons/icons/braces'
import { EditSolidIcon } from 'pixel-art-icons/icons/edit-solid'
import { FileTextSolidIcon } from 'pixel-art-icons/icons/file-text-solid'
import { LayoutSolidIcon } from 'pixel-art-icons/icons/layout-solid'
import { SaveSolidIcon } from 'pixel-art-icons/icons/save-solid'
import { LazyEmailBuilder } from '../builder/LazyEmailBuilder'
import { MailIssues } from './MailIssues'
import { SaveDesignDialog } from './SaveDesignDialog'
import { SenderEditor } from './SenderEditor'
import { senderLine } from './senderLine'
import { StarterPicker } from './StarterPicker'
import { MailFrame } from './MailFrame'
import styles from './MailContentEditor.module.css'

export interface MailTest {
  send: (to: string, content: MailContent) => Promise<MailActivityStatus>
  blocked: (content: MailContent) => string | null
}

interface MailContentEditorProps {
  /** What is being written, shown in the builder. */
  name: string
  purpose: MailDesignPurpose
  content: MailContent
  onChange: (content: MailContent) => void
  variables: readonly MailTemplateVariable[]
  /** The email as it would be sent, with sample values, and what is wrong with it. */
  render: (content: MailContent) => RenderedMailContent
  /** Printed under a text email. */
  footer: ReactNode
  /** Say what is missing even before anything was written. */
  showAllIssues?: boolean
  /** Who it is from unless it says otherwise itself. */
  sender: MailSender
  /** Trying it out: send it to one address, unless something is in the way. */
  test: MailTest
  /** What the host says about saving, repeated in the builder. */
  status?: ReactNode
}

export function MailContentEditor({ name, purpose, content, onChange, variables, render, footer, showAllIssues = false, sender, test, status }: MailContentEditorProps) {
  const confirmAction = useConfirmAction()
  const subjectId = useId()
  const preheaderId = useId()
  const [building, setBuilding] = useState(false)
  // Checked once the author pauses: a warning that flickers at every keystroke helps nobody.
  const checked = useDebouncedValue(content, 400)
  const { issues } = render(checked)
  const started = checked.format === 'design' ? checked.design !== null : checked.body.trim() !== ''
  // What is wrong with the sender is said beside it.
  const senderProblem = mailSenderProblem(checked)
  const shown = issues.filter((issue) => issue.message !== senderProblem && (issue.level === 'error' ? showAllIssues || started : started))

  const set = (patch: Partial<MailContent>) => onChange({ ...content, ...patch })
  const design = (next: MailDesign) => set({ design: next, format: 'design' })

  return (
    <div className={styles.editor}>
      <div className={styles.fields}>
        <SenderEditor
          own={{ fromAddress: content.fromAddress, fromName: content.fromName, replyTo: content.replyTo }}
          inherited={sender}
          onChange={set}
        />
        <div className={styles.field}>
          <label htmlFor={subjectId}>Subject</label>
          <div className={styles.fieldRow}>
            <Input id={subjectId} value={content.subject} maxLength={200} placeholder="What the inbox shows first" onChange={(event) => set({ subject: event.currentTarget.value })} />
            <InsertVariableButton fieldId={subjectId} variables={variables.map((variable) => ({ ...variable, isAddress: false }))} value={content.subject} onChange={(subject) => set({ subject })} />
          </div>
        </div>
        <div className={styles.field}>
          <label htmlFor={preheaderId}>Preview text</label>
          <div className={styles.fieldRow}>
            <Input id={preheaderId} value={content.preheader} maxLength={200} placeholder="The line after the subject" onChange={(event) => set({ preheader: event.currentTarget.value })} />
            <InsertVariableButton fieldId={preheaderId} variables={variables.map((variable) => ({ ...variable, isAddress: false }))} value={content.preheader} onChange={(preheader) => set({ preheader })} />
          </div>
        </div>
        <div className={styles.field}>
          <span>Write as</span>
          <div className={styles.formats}>
            <SegmentedControl<MailContent['format']>
              size="sm"
              aria-label="Write as"
              value={content.format}
              onChange={(format) => set({ format })}
              options={[
                { value: 'text', label: 'Text', icon: <FileTextSolidIcon size={13} aria-hidden="true" /> },
                { value: 'design', label: 'Design', icon: <LayoutSolidIcon size={13} aria-hidden="true" /> },
              ]}
            />
            <p className={styles.hint}>
              {content.format === 'text' ? 'Looks like a personal email. Quick to write, easy to read.' : 'Your own layout, colours and pictures, drawn on a canvas.'}
            </p>
          </div>
        </div>
      </div>

      {content.format === 'text' && (
        <TextCanvas body={content.body} onChange={(body) => set({ body })} variables={variables} footer={footer} />
      )}
      {content.format === 'design' && content.design === null && (
        <StarterPicker
          purpose={purpose}
          body={content.body}
          render={(starter) => render({ ...content, format: 'design', design: starter })}
          onPick={(starter) => {
            design(starter)
            setBuilding(true)
          }}
        />
      )}
      {content.format === 'design' && content.design !== null && (
        <DesignTile
          html={render(checked.design ? checked : content).html}
          design={content.design}
          purpose={purpose}
          name={name}
          onOpen={() => setBuilding(true)}
          onReset={() => confirmAction({ title: 'Start again?', description: 'You choose another starting point, and the design you have now is dropped.', confirmLabel: 'Drop this design', tone: 'danger', commit: () => set({ design: null }) })}
        />
      )}

      <MailIssues issues={shown} />

      {building && content.design !== null && (
        <LazyEmailBuilder
          design={content.design}
          name={name}
          purpose={purpose}
          variables={variables}
          render={(next) => render({ ...content, format: 'design', design: next })}
          from={senderLine(resolveMailSender(sender, content))}
          test={{
            send: (to, next) => test.send(to, { ...content, format: 'design', design: next }),
            blocked: (next) => test.blocked({ ...content, format: 'design', design: next }),
          }}
          onChange={design}
          onClose={() => setBuilding(false)}
          status={status}
        />
      )}
    </div>
  )
}

type Mode = 'write' | 'live'

function TextCanvas({ body, onChange, variables, footer }: {
  body: string
  onChange: (body: string) => void
  variables: readonly MailTemplateVariable[]
  footer: ReactNode
}) {
  const editorRef = useRef<TiptapBodyEditorHandle>(null)
  const canvasRef = useRef<HTMLDivElement>(null)
  // The editor is remounted when the mode changes, from the text as it is then.
  const [mounted, setMounted] = useState<{ mode: Mode; markdown: string; version: number }>({ mode: 'live', markdown: body, version: 0 })
  // What was last written here. Any other text came from outside (changes undone, a newer version loaded).
  const [written, setWritten] = useState(body)
  if (body !== written) {
    setWritten(body)
    setMounted({ ...mounted, markdown: body, version: mounted.version + 1 })
  }
  const [menu, setMenu] = useState<DOMRect | null>(null)
  const { mode } = mounted
  const editor = (
    <TiptapBodyEditor
      key={`${mode}:${mounted.version}`}
      markdown={mounted.markdown}
      editorRef={editorRef}
      onChange={(markdown) => {
        setWritten(markdown)
        onChange(markdown)
      }}
      onInsertDataToken={() => setMenu(canvasRef.current?.querySelector('[data-variable-anchor]')?.getBoundingClientRect() ?? null)}
      ariaLabel="Email body"
    />
  )
  return (
    <div className={styles.canvas} data-mode={mode} ref={canvasRef}>
      <ContentModeToggle mode={mode} onChange={(next) => setMounted({ ...mounted, mode: next, markdown: body })} />
      <div className={styles.canvasTools}>
        <Button type="button" variant="ghost" size="xs" data-variable-anchor="" onClick={(event) => setMenu(event.currentTarget.getBoundingClientRect())}>
          <BracesIcon size={13} aria-hidden="true" />
          <span>Insert variable</span>
        </Button>
      </div>
      {mode === 'live' ? (
        <div className={styles.emailStage}>
          <div className={styles.emailCard}>{editor}</div>
          <div className={styles.emailFooter}>{footer}</div>
        </div>
      ) : (
        <div className={styles.writeStage}>{editor}</div>
      )}
      {menu && (
        <VariableMenu
          rect={menu}
          variables={variables}
          onClose={() => setMenu(null)}
          onPick={(token) => {
            editorRef.current?.insertText(token)
            setMenu(null)
          }}
        />
      )}
    </div>
  )
}

function DesignTile({ html, design, purpose, name, onOpen, onReset }: {
  html: string
  design: MailDesign
  purpose: MailDesignPurpose
  name: string
  onOpen: () => void
  onReset: () => void
}) {
  const [saving, setSaving] = useState(false)
  return (
    <div className={styles.designTile}>
      <MailFrame className={styles.designFrame} title="The email as designed" html={html} decorative />
      <div className={styles.designActions}>
        <Button type="button" variant="ghost" size="sm" onClick={onReset}>
          Start again
        </Button>
        <Button type="button" variant="ghost" size="sm" onClick={() => setSaving(true)} data-testid="save-mail-design">
          <SaveSolidIcon size={14} aria-hidden="true" />
          <span>Save as starting point</span>
        </Button>
        <Button type="button" variant="primary" size="sm" onClick={onOpen} data-testid="open-email-builder">
          <EditSolidIcon size={14} aria-hidden="true" />
          <span>Edit design</span>
        </Button>
      </div>
      {saving && <SaveDesignDialog design={design} purpose={purpose} suggestedName={name} onClose={() => setSaving(false)} />}
    </div>
  )
}
