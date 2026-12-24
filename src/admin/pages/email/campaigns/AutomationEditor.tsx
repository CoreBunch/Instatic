/**
 * One automation: its steps from top to bottom on the left, and the one that
 * is selected on the right. Saving is a deliberate act here, not automatic as
 * in a broadcast: what is saved is what a running automation sends next.
 */
import { useId, useRef, useState } from 'react'
import { nanoid } from 'nanoid'
import { hasCapability } from '@admin/access'
import { useCurrentAdminUser } from '@admin/sessionContext'
import { askBeforeLeaving, useLeaveGuard } from '@admin/lib/routing'
import { StepUpCancelledMessage, useStepUp } from '@admin/shared/StepUp'
import { useConfirmAction } from '@admin/shared/dialogs/ConfirmDeleteDialog'
import { MemberTagsInput, tagSuggestions } from '@admin/shared/AccessRuleEditor'
import { Alert } from '@ui/components/Alert'
import { Button } from '@ui/components/Button'
import { ContextMenu, ContextMenuItem } from '@ui/components/ContextMenu'
import { SegmentedControl } from '@ui/components/SegmentedControl'
import { Select } from '@ui/components/Select'
import { Switch } from '@ui/components/Switch'
import { pushToast } from '@ui/components/Toast'
import { ArrowDownIcon } from 'pixel-art-icons/icons/arrow-down'
import { ArrowUpIcon } from 'pixel-art-icons/icons/arrow-up'
import { CalendarSolidIcon } from 'pixel-art-icons/icons/calendar-solid'
import { EyeSolidIcon } from 'pixel-art-icons/icons/eye-solid'
import { MailSolidIcon } from 'pixel-art-icons/icons/mail-solid'
import { PlusIcon } from 'pixel-art-icons/icons/plus'
import { StarSolidIcon } from 'pixel-art-icons/icons/star-solid'
import { TargetSolidIcon } from 'pixel-art-icons/icons/target-solid'
import { TrashSolidIcon } from 'pixel-art-icons/icons/trash-solid'
import { ZapSolidIcon } from 'pixel-art-icons/icons/zap-solid'
import { ApiError } from '@core/http'
import { audienceProblem, changesMemberTags, EVERYONE, TAG_STEPS_NEED_MEMBERS, type AutomationTrigger, type CampaignOverview } from '@core/mail'
import { activateCmsAutomation, pauseCmsAutomation, saveCmsAutomation, sendCmsMailContentTest, type CmsAutomation, type CmsAutomationDraft, type CmsAutomationStep } from '@core/persistence'
import { getErrorMessage } from '@core/utils/errorMessage'
import { WorkspaceSection } from '@admin/shared/SettingsWorkspace/WorkspaceSection'
import { DetailHeader, Mark } from '../DetailHeader'
import { automationMark } from '../marks'
import { MailContentEditor } from '../editor/MailContentEditor'
import { SendTestDialog } from '../editor/SendTestDialog'
import { AudienceEditor, DaysInput, type AudienceOptions } from './AudienceEditor'
import { emailStep, waitStep } from './automationRecipes'
import { Blockers, type SetupSection } from './Blockers'
import { BroadcastFooter } from './BroadcastComposer'
import { campaignMail, type CampaignMail } from './campaignMail'
import { automationStatus, audienceSentence, plural, share, triggerSentence, type AudienceNames } from './labels'
import { StatTiles } from './StatTiles'
import { StepTile, type RailStep } from './StepRail'
import styles from './Campaigns.module.css'

const TRIGGER = 'trigger'
type StepType = CmsAutomationStep['type']

const STEP_KINDS: Record<StepType, { title: string; text: string; accent: string; Icon: typeof MailSolidIcon; create: () => CmsAutomationStep }> = {
  email: { title: 'Send an email', text: 'Text or a designed email', accent: 'var(--accent-3)', Icon: MailSolidIcon, create: () => emailStep() },
  wait: { title: 'Wait', text: 'Hours or days before the next step', accent: 'var(--accent-4)', Icon: CalendarSolidIcon, create: () => waitStep(2) },
  check: { title: 'Only continue if', text: 'Members who do not match leave here', accent: 'var(--accent-2)', Icon: TargetSolidIcon, create: () => ({ id: nanoid(10), type: 'check', audience: EVERYONE }) },
  tag: { title: 'Change a tag', text: 'Give or take away a member tag', accent: 'var(--accent-6)', Icon: StarSolidIcon, create: () => ({ id: nanoid(10), type: 'tag', op: 'add', tag: '' }) },
}

const TRIGGER_KINDS: ReadonlyArray<{ on: AutomationTrigger['on']; label: string }> = [
  { on: 'joined', label: 'A member joins' },
  { on: 'subscribed', label: 'A member agrees to receive email' },
  { on: 'tagged', label: 'A member gets a tag' },
  { on: 'inactive', label: 'A member stops signing in' },
]

function newTrigger(on: AutomationTrigger['on'], options: AudienceOptions): AutomationTrigger {
  if (on === 'tagged') return { on, tag: options.tags[0]?.tag ?? '' }
  if (on === 'inactive') return { on, days: 60 }
  return { on }
}

/** Why a step cannot run as it is, or null. */
function stepProblem(step: CmsAutomationStep, mail: CampaignMail): string | null {
  switch (step.type) {
    case 'email': return mail.render(step.content).issues.find((issue) => issue.level === 'error')?.message ?? null
    case 'tag': return step.tag === '' ? 'Choose a tag.' : null
    case 'check': return step.audience.conditions.length === 0 ? 'Add a condition.' : audienceProblem(step.audience)
    case 'wait': return null
  }
}

function stepSummary(step: CmsAutomationStep, names: AudienceNames): string {
  switch (step.type) {
    case 'email': return step.content.subject || 'No subject yet'
    case 'wait': return plural(step.amount, step.unit === 'days' ? 'day' : 'hour')
    case 'check': return audienceSentence(step.audience, names, 'No condition yet')
    case 'tag': return step.tag === '' ? 'No tag yet' : `${step.op === 'add' ? 'Give' : 'Take away'} “${step.tag}”`
  }
}

function draftOf(automation: CmsAutomation): CmsAutomationDraft {
  const { name, trigger, audience, steps, exitTag, includeExisting, purpose } = automation
  return { name, trigger, audience, steps, exitTag, includeExisting, purpose }
}

export function AutomationEditor({ automation: loaded, overview, options, onBack, onReload, onOpenSetup }: {
  automation: CmsAutomation
  overview: CampaignOverview
  options: AudienceOptions
  onBack: () => void
  onReload: () => void
  onOpenSetup: (section: SetupSection) => void
}) {
  const { runStepUp } = useStepUp()
  const canChangeTags = hasCapability(useCurrentAdminUser(), 'members.manage')
  const confirmAction = useConfirmAction()
  const [automation, setAutomation] = useState(loaded)
  const [draft, setDraft] = useState(() => draftOf(loaded))
  const [selected, setSelected] = useState<string>(TRIGGER)
  const [busy, setBusy] = useState<'save' | 'switch' | null>(null)
  const [testing, setTesting] = useState(false)
  const [conflict, setConflict] = useState(false)

  const mail = campaignMail(overview, draft.purpose)
  const names = { profile: options.profile, broadcasts: options.broadcasts }
  const change = (patch: Partial<CmsAutomationDraft>) => setDraft((current) => ({ ...current, ...patch }))
  const dirty = JSON.stringify(draft) !== JSON.stringify(draftOf(automation))
  useLeaveGuard(dirty, (leave) => confirmAction({ title: 'Leave without saving?', description: 'Your changes to this automation are lost.', confirmLabel: 'Leave', commit: leave }))
  const running = automation.status === 'active'
  const step = draft.steps.find((item) => item.id === selected) ?? null
  // Emails about the member's own account need no postal address and no way to unsubscribe.
  const blockers = draft.purpose === 'marketing' ? overview.blockers : overview.blockers.filter((blocker) => blocker === 'sender' || blocker === 'public_address')

  const triggerProblem = draft.trigger.on === 'tagged' && draft.trigger.tag === '' ? 'Choose the tag that starts it.' : audienceProblem(draft.audience)
  const problems = new Map(draft.steps.map((item) => [item.id, stepProblem(item, mail)]))
  /** What the server would not even store: an empty tag. */
  const unsavable = triggerProblem ?? draft.steps.map((item) => (item.type === 'email' || (item.type === 'check' && item.audience.conditions.length === 0) ? null : problems.get(item.id) ?? null)).find((found) => found !== null) ?? null
  const problem = triggerProblem ?? (draft.steps.length === 0 ? 'Add at least one step.' : [...problems.values()].find((found) => found !== null) ?? null)
  /** What it saves is what it sends next, so while it runs it has to stay complete. */
  const tagsDenied = !canChangeTags && (changesMemberTags(draft.steps) || changesMemberTags(automation.steps)) ? TAG_STEPS_NEED_MEMBERS : null
  const saveProblem = tagsDenied ?? (running ? problem : unsavable)

  const setStep = (next: CmsAutomationStep) => change({ steps: draft.steps.map((item) => (item.id === next.id ? next : item)) })

  function addStep(type: StepType, at: number) {
    const next = STEP_KINDS[type].create()
    change({ steps: [...draft.steps.slice(0, at), next, ...draft.steps.slice(at)] })
    setSelected(next.id)
  }

  function moveStep(id: string, by: -1 | 1) {
    const from = draft.steps.findIndex((item) => item.id === id)
    const to = from + by
    if (to < 0 || to >= draft.steps.length) return
    const steps = [...draft.steps]
    ;[steps[from], steps[to]] = [steps[to], steps[from]]
    change({ steps })
  }

  function removeStep(id: string) {
    const at = draft.steps.findIndex((item) => item.id === id)
    const steps = draft.steps.filter((item) => item.id !== id)
    change({ steps })
    setSelected(steps[Math.max(0, at - 1)]?.id ?? TRIGGER)
  }

  const testBlocked = (item: CmsAutomationStep) =>
    overview.blockers.includes('sender') ? 'Email is not set up yet, so no test can be sent.' : problems.get(item.id) ?? null

  async function save(): Promise<CmsAutomation> {
    const saved = await runStepUp(() => saveCmsAutomation(automation.id, { ...draft, name: draft.name.trim() || 'Untitled automation', revision: automation.revision }))
    setAutomation(saved)
    // What was changed while it was being saved stays, as a change not saved yet.
    setDraft((current) => (current === draft ? draftOf(saved) : current))
    return saved
  }

  async function run(kind: 'save' | 'switch', failed: string, action: () => Promise<void>) {
    setBusy(kind)
    try {
      await action()
    } catch (err) {
      if (err instanceof Error && err.message === StepUpCancelledMessage) return
      if (err instanceof ApiError && err.status === 409) setConflict(true)
      console.error(`[AutomationEditor] ${kind} failed:`, err)
      pushToast({ kind: 'error', title: failed, body: getErrorMessage(err, 'Unknown error') })
    } finally {
      setBusy(null)
    }
  }

  const handleSave = () => run('save', 'The automation was not saved', async () => {
    await save()
    pushToast({ kind: 'success', title: running ? 'Saved. Members get the new version from their next step on.' : 'Automation saved' })
  })
  const switchOn = () => run('switch', 'The automation was not switched on', async () => {
    const saved = dirty ? await save() : automation
    setAutomation(await runStepUp(() => activateCmsAutomation(saved.id, saved.revision)))
    pushToast({ kind: 'success', title: 'The automation is on' })
  })
  const pause = () => run('switch', 'The automation was not paused', async () => {
    const paused = await pauseCmsAutomation(automation.id)
    if (paused.revision !== automation.revision && dirty) {
      // Somebody saved meanwhile. Keeping the old revision is what stops this draft from overwriting theirs.
      setAutomation({ ...automation, status: paused.status })
      setConflict(true)
      return
    }
    setAutomation(paused)
    setDraft((current) => (current === draft && !dirty ? draftOf(paused) : current))
  })

  const triggerTile: RailStep = {
    id: TRIGGER, icon: <ZapSolidIcon size={16} />, title: 'Starts when',
    summary: draft.trigger.on === 'tagged' && draft.trigger.tag === '' ? 'No tag yet' : triggerSentence(draft.trigger),
    accent: 'var(--accent-7)', ...(triggerProblem ? { state: 'problem' as const } : {}),
  }

  return (
    <WorkspaceSection title="Automations" onBack={() => askBeforeLeaving(onBack)}>
      <div className={styles.campaign} data-testid="automation-editor">
        <div className={styles.layout}>
          <DetailHeader
            mark={<Mark mark={automationMark(draft.trigger)} size="lg" />}
            name={draft.name}
            rename={{ label: 'Name, for your own list', onChange: (name) => change({ name }) }}
            description={`${triggerSentence(draft.trigger)}. ${plural(draft.steps.filter((item) => item.type === 'email').length, 'email')}.`}
            status={automationStatus(automation)}
            note={dirty ? 'Changes not saved' : undefined}
            announceNote
          >
            {dirty && <Button type="button" variant="ghost" size="md" disabled={busy !== null} onClick={() => setDraft(draftOf(automation))}>Undo changes</Button>}
            <Button type="button" variant="secondary" size="md" disabled={!dirty || saveProblem !== null || busy !== null} busy={busy === 'save'} tooltip={saveProblem ?? undefined} onClick={() => void handleSave()}>Save</Button>
            {running
              ? <Button type="button" variant="primary" size="md" disabled={busy !== null} busy={busy === 'switch'} tooltip="Members stay where they are and carry on when you switch it back on." onClick={() => void pause()}>Pause</Button>
              : (
                <Button type="button" variant="primary" size="md" disabled={busy !== null || tagsDenied !== null || problem !== null || blockers.length > 0} busy={busy === 'switch'} onClick={() => void switchOn()} data-testid="automation-switch-on">
                  {automation.status === 'paused' ? 'Switch back on' : 'Switch on'}
                </Button>
              )}
          </DetailHeader>
          <nav className={styles.flow} aria-label="Steps">
            <StepTile step={triggerTile} active={selected === TRIGGER} onOpen={() => setSelected(TRIGGER)} />
            {draft.steps.map((item, index) => {
              const kind = STEP_KINDS[item.type]
              const here = automation.stepStats[item.id]?.here ?? 0
              return (
                <div key={item.id} className={styles.flowItem}>
                  <AddStep canChangeTags={canChangeTags} onAdd={(type) => addStep(type, index)} label={`Add a step before step ${index + 1}`} />
                  <StepTile
                    step={{
                      id: item.id, icon: <kind.Icon size={16} />, title: kind.title, summary: stepSummary(item, names), accent: kind.accent,
                      ...(problems.get(item.id) ? { state: 'problem' as const } : {}),
                      ...(here > 0 ? { note: <span className={styles.here} title={`${plural(here, 'member')} waiting here`}>{here.toLocaleString()}</span> } : {}),
                    }}
                    active={selected === item.id}
                    onOpen={() => setSelected(item.id)}
                  />
                </div>
              )
            })}
            <AddStep canChangeTags={canChangeTags} onAdd={(type) => addStep(type, draft.steps.length)} label="Add a step at the end" last />
          </nav>

          <div className={styles.detail}>

            {conflict && (
              <Alert tone="danger" action={<Button variant="secondary" size="sm" onClick={() => confirmAction({ title: 'Load the latest version?', description: 'It replaces what you have here, with your unsaved changes.', confirmLabel: 'Load it', commit: onReload })}>Load the latest version</Button>}>
                <strong>Someone else changed this automation.</strong> Your changes cannot be saved over theirs.
              </Alert>
            )}
            {automation.lastError && (
              <Alert tone="danger" role="status">{automation.status === 'paused' && <strong>Paused by itself. </strong>}{automation.lastError}</Alert>
            )}
            <Blockers blockers={blockers} onOpen={onOpenSetup} />
            {tagsDenied && <Alert tone="info">{tagsDenied}</Alert>}
            {problem && !tagsDenied && <Alert tone="info">{saveProblem ? 'Before it can be saved' : 'Before it can be switched on'}: {problem}</Alert>}
            <div className={styles.main}>
              {automation.members.active + automation.members.finished + automation.members.left > 0 && selected === TRIGGER && (
                <StatTiles
                  label="Members"
                  tiles={[
                    { label: 'In it now', value: automation.members.active.toLocaleString() },
                    { label: 'Finished', value: automation.members.finished.toLocaleString() },
                    { label: 'Left early', value: automation.members.left.toLocaleString(), hint: 'Did not match, got the leaving tag, or cannot be written to' },
                  ]}
                />
              )}
              {step === null ? (
                <TriggerPanel draft={draft} onChange={change} options={options} started={automation.status !== 'draft'} />
              ) : (
                <StepPanel
                  key={step.id}
                  step={step}
                  onChange={setStep}
                  options={options}
                  stats={automation.stepStats[step.id]?.stats}
                  first={draft.steps[0]?.id === step.id}
                  last={draft.steps[draft.steps.length - 1]?.id === step.id}
                  onMove={(by) => moveStep(step.id, by)}
                  onRemove={() => removeStep(step.id)}
                  onTest={() => setTesting(true)}
                >
                  {step.type === 'email' && (
                    <MailContentEditor
                      name={`${draft.name}: ${step.content.subject || 'email'}`}
                      purpose={draft.purpose === 'marketing' ? 'broadcast' : 'account'}
                      content={step.content}
                      onChange={(content) => setStep({ ...step, content })}
                      variables={mail.variables}
                      render={mail.render}
                      from={mail.from}
                      test={{ send: sendCmsMailContentTest, blocked: () => testBlocked(step) }}
                      status={dirty ? 'Not saved yet. Save the automation when you are back.' : undefined}
                      footer={draft.purpose === 'marketing' ? <BroadcastFooter overview={overview} /> : <p>{overview.siteName}</p>}
                    />
                  )}
                </StepPanel>
              )}
            </div>
          </div>
        </div>

        {testing && step?.type === 'email' && (
          <SendTestDialog
            rendered={mail.render(step.content)}
            from={mail.from}
            send={(to) => sendCmsMailContentTest(to, step.content)}
            blocked={testBlocked(step)}
            onClose={() => setTesting(false)}
          />
        )}
      </div>
    </WorkspaceSection>
  )
}

function AddStep({ onAdd, canChangeTags, label, last = false }: { onAdd: (type: StepType) => void; canChangeTags: boolean; label: string; last?: boolean }) {
  const anchorRef = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  return (
    <div className={styles.addStep} data-last={last || undefined} data-open={open || undefined}>
      <Button
        ref={anchorRef}
        type="button"
        variant={last ? 'secondary' : 'ghost'}
        size="xs"
        iconOnly={!last}
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen(true)}
        data-testid={last ? 'add-step' : undefined}
      >
        <PlusIcon size={12} aria-hidden="true" />
        {last && <span>Add step</span>}
      </Button>
      {open && (
        <ContextMenu ariaLabel="Add a step" anchorRef={anchorRef} onClose={() => setOpen(false)} minWidth={280}>
          {(Object.keys(STEP_KINDS) as StepType[]).map((type) => {
            const { Icon, title, text } = STEP_KINDS[type]
            const denied = type === 'tag' && !canChangeTags
            return (
              <ContextMenuItem
                key={type}
                className={styles.menuItem}
                disabled={denied}
                onClick={() => {
                  onAdd(type)
                  setOpen(false)
                }}
              >
                <Icon size={14} aria-hidden="true" />
                <span className={styles.menuText}>{title}<small>{denied ? 'Needs permission to manage members' : text}</small></span>
              </ContextMenuItem>
            )
          })}
        </ContextMenu>
      )}
    </div>
  )
}

/** One member tag: one of those in use, or a new one. */
function TagField({ value, onChange, label, tags }: { value: string; onChange: (tag: string) => void; label: string; tags: AudienceOptions['tags'] }) {
  return (
    <div className={styles.tagField}>
      <MemberTagsInput
        value={value ? [value] : []}
        onChange={(next) => onChange(next[0] ?? '')}
        maxTags={1}
        ariaLabel={label}
        suggestions={tagSuggestions(tags)}
      />
    </div>
  )
}

function TriggerPanel({ draft, onChange, options, started }: {
  draft: CmsAutomationDraft
  onChange: (patch: Partial<CmsAutomationDraft>) => void
  options: AudienceOptions
  /** It has been on before, so whoever was already there has been taken in or passed over. */
  started: boolean
}) {
  const ids = { trigger: useId(), days: useId(), existing: useId() }
  const { trigger } = draft
  return (
    <>
      <section className={styles.tile}>
        <h2>What starts it</h2>
        <div className={styles.row}>
          <label className={styles.rowLabel} htmlFor={ids.trigger}>Starts when</label>
          <div className={styles.rowBody}>
            <Select
              id={ids.trigger}
              value={trigger.on}
              options={TRIGGER_KINDS.map(({ on, label }) => ({ value: on, label }))}
              onChange={(event) => {
                const kind = TRIGGER_KINDS.find(({ on }) => on === event.currentTarget.value)
                if (kind) onChange({ trigger: newTrigger(kind.on, options) })
              }}
            />
            {trigger.on === 'joined' && <p className={styles.hint}>Once their email address is confirmed.</p>}
          </div>
        </div>
        {trigger.on === 'tagged' && (
          <div className={styles.row}>
            <span className={styles.rowLabel}>Tag</span>
            <div className={styles.rowBody}><TagField value={trigger.tag} onChange={(tag) => onChange({ trigger: { on: 'tagged', tag } })} label="The tag that starts it" tags={options.tags} /></div>
          </div>
        )}
        {trigger.on === 'inactive' && (
          <div className={styles.row}>
            <label className={styles.rowLabel} htmlFor={ids.days}>Not signed in for</label>
            <div className={styles.rowBody}><span className={styles.days}><DaysInput id={ids.days} label="Days without signing in" value={trigger.days} onChange={(days) => onChange({ trigger: { on: 'inactive', days } })} /> days</span></div>
          </div>
        )}
        <div className={styles.row}>
          <label className={styles.rowLabel} htmlFor={ids.existing}>Existing members</label>
          <div className={styles.rowBody}>
            <Switch id={ids.existing} checked={draft.includeExisting} disabled={started} onCheckedChange={(includeExisting) => onChange({ includeExisting })} />
            <p className={styles.hint}>
              {started
                ? 'Decided when it was first switched on.'
                : draft.includeExisting
                  ? 'Everyone this already holds for is taken in when you switch it on. They all get the first step.'
                  : 'Only what happens after you switch it on counts.'}
            </p>
          </div>
        </div>
        <p className={styles.hint}>Each member goes through it once.</p>
      </section>

      <section className={styles.tile}>
        <h2>Who it is for</h2>
        <div className={styles.row}>
          <span className={styles.rowLabel}>Kind of email</span>
          <div className={styles.rowBody}>
            <SegmentedControl<CmsAutomationDraft['purpose']>
              aria-label="Kind of email"
              value={draft.purpose}
              onChange={(purpose) => onChange({ purpose })}
              options={[{ value: 'marketing', label: 'News and offers' }, { value: 'service', label: 'About their account' }]}
            />
            <p className={styles.hint}>
              {draft.purpose === 'marketing'
                ? 'Goes only to members who agreed to receive email. Carries your postal address and a link to unsubscribe.'
                : 'Goes to every member with a confirmed address, with no link to unsubscribe. Use it only for the account itself, such as a welcome. Promotion does not belong here.'}
            </p>
          </div>
        </div>
        <div className={styles.row}>
          <span className={styles.rowLabel}>Members</span>
          <div className={styles.rowBody}>
            <AudienceEditor audience={draft.audience} onChange={(audience) => onChange({ audience })} options={options} everyone="Everyone it starts for." />
          </div>
        </div>
        <div className={styles.row}>
          <span className={styles.rowLabel}>Leave when tagged</span>
          <div className={styles.rowBody}>
            <TagField value={draft.exitTag ?? ''} onChange={(tag) => onChange({ exitTag: tag || null })} label="The tag that ends it" tags={options.tags} />
            <p className={styles.hint}>Optional. A member who gets this tag leaves wherever they are, for example once they bought what the emails were about.</p>
          </div>
        </div>
      </section>
    </>
  )
}

function StepPanel({ step, onChange, options, stats, first, last, onMove, onRemove, onTest, children }: {
  step: CmsAutomationStep
  onChange: (step: CmsAutomationStep) => void
  options: AudienceOptions
  stats: CmsAutomation['stepStats'][string]['stats'] | undefined
  first: boolean
  last: boolean
  onMove: (by: -1 | 1) => void
  onRemove: () => void
  onTest: () => void
  children: React.ReactNode
}) {
  const amountId = useId()
  const kind = STEP_KINDS[step.type]
  return (
    <>
      <section className={styles.tile}>
        <header className={styles.stepHeader}>
          <h2>{kind.title}</h2>
          <div className={styles.inline}>
            {step.type === 'email' && (
              <Button type="button" variant="secondary" size="sm" onClick={onTest}>
                <EyeSolidIcon size={13} aria-hidden="true" />
                <span>Preview and test</span>
              </Button>
            )}
            <Button type="button" variant="ghost" size="sm" iconOnly aria-label="Move up" tooltip="Move up" disabled={first} onClick={() => onMove(-1)}><ArrowUpIcon size={14} aria-hidden="true" /></Button>
            <Button type="button" variant="ghost" size="sm" iconOnly aria-label="Move down" tooltip="Move down" disabled={last} onClick={() => onMove(1)}><ArrowDownIcon size={14} aria-hidden="true" /></Button>
            <Button type="button" variant="ghost" tone="danger" size="sm" iconOnly aria-label="Delete this step" tooltip="Delete this step" onClick={onRemove}><TrashSolidIcon size={14} aria-hidden="true" /></Button>
          </div>
        </header>

        {step.type === 'email' && (
          <div className={styles.row}>
            <span className={styles.rowLabel}>Send</span>
            <div className={styles.rowBody}>
              <SegmentedControl<'now' | 'smart'>
                aria-label="When to send"
                value={step.timing}
                onChange={(timing) => onChange({ ...step, timing })}
                options={[{ value: 'now', label: 'Right away' }, { value: 'smart', label: 'At their usual hour' }]}
              />
              <p className={styles.hint}>
                {step.timing === 'now'
                  ? 'As soon as a member reaches this step. Best for a welcome.'
                  : 'Within a day of reaching this step, at the hour the member is usually on your site.'}
              </p>
            </div>
          </div>
        )}
        {step.type === 'wait' && (
          <div className={styles.row}>
            <label className={styles.rowLabel} htmlFor={amountId}>Wait for</label>
            <div className={styles.rowBody}>
              <div className={styles.inline}>
                <DaysInput id={amountId} label="How long" max={365} value={step.amount} onChange={(amount) => onChange({ ...step, amount })} />
                <SegmentedControl<'hours' | 'days'> aria-label="Unit" value={step.unit} onChange={(unit) => onChange({ ...step, unit })} options={[{ value: 'hours', label: 'Hours' }, { value: 'days', label: 'Days' }]} />
              </div>
            </div>
          </div>
        )}
        {step.type === 'tag' && (
          <>
            <div className={styles.row}>
              <span className={styles.rowLabel}>What to do</span>
              <div className={styles.rowBody}>
                <SegmentedControl<'add' | 'remove'> aria-label="What to do" value={step.op} onChange={(op) => onChange({ ...step, op })} options={[{ value: 'add', label: 'Give' }, { value: 'remove', label: 'Take away' }]} />
              </div>
            </div>
            <div className={styles.row}>
              <span className={styles.rowLabel}>Tag</span>
              <div className={styles.rowBody}><TagField value={step.tag} onChange={(tag) => onChange({ ...step, tag })} label="Tag" tags={options.tags} /></div>
            </div>
          </>
        )}
        {step.type === 'check' && (
          <div className={styles.row}>
            <span className={styles.rowLabel}>Members who</span>
            <div className={styles.rowBody}>
              <AudienceEditor audience={step.audience} onChange={(audience) => onChange({ ...step, audience })} options={options} everyone="Add what a member has to meet to carry on. The others leave here." />
            </div>
          </div>
        )}
      </section>
      {stats && stats.recipients > 0 && (
        <StatTiles
          label="This email"
          tiles={[
            { label: 'Sent', value: stats.sent.toLocaleString(), ...(stats.waiting > 0 ? { hint: `${stats.waiting.toLocaleString()} waiting` } : {}) },
            { label: 'Clicked', value: share(stats.clicked, stats), hint: plural(stats.clicked, 'member') },
            { label: 'Unsubscribed', value: share(stats.unsubscribed, stats), hint: plural(stats.unsubscribed, 'member') },
            ...(stats.failed + stats.skipped > 0 ? [{ label: 'Not sent', value: (stats.failed + stats.skipped).toLocaleString(), tone: 'warning' as const }] : []),
          ]}
        />
      )}
      {children}
    </>
  )
}
