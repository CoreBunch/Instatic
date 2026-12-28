/** Writing a broadcast: the email, who it is for, when it goes, and a last look before it does. */
import { useState } from 'react'
import { askBeforeLeaving } from '@admin/lib/routing'
import { useConfirmAction } from '@admin/shared/dialogs/ConfirmDeleteDialog'
import { StepUpCancelledMessage, useStepUp } from '@admin/shared/StepUp'
import { Alert } from '@ui/components/Alert'
import { Button } from '@ui/components/Button'
import { SegmentedControl } from '@ui/components/SegmentedControl'
import { pushToast } from '@ui/components/Toast'
import { CalendarSolidIcon } from 'pixel-art-icons/icons/calendar-solid'
import { EyeSolidIcon } from 'pixel-art-icons/icons/eye-solid'
import { MailSolidIcon } from 'pixel-art-icons/icons/mail-solid'
import { SendSolidIcon } from 'pixel-art-icons/icons/send-solid'
import { UsersSolidIcon } from 'pixel-art-icons/icons/users-solid'
import { audienceProblem, blockersFor, offersUnsubscribe, type AudienceCount, type CampaignBlocker, type CampaignOverview, type CampaignPurpose, type MailContent } from '@core/mail'
import { scheduleCmsBroadcast, sendCmsMailContentTest, type CmsBroadcast } from '@core/persistence'
import { getErrorMessage } from '@core/utils/errorMessage'
import { WorkspaceSection } from '@admin/shared/SettingsWorkspace/WorkspaceSection'
import { DetailHeader, Mark } from '../DetailHeader'
import { broadcastMark } from '../marks'
import { MailContentEditor } from '../editor/MailContentEditor'
import { MailPreview } from '../editor/MailPreview'
import { SendTestDialog } from '../editor/SendTestDialog'
import { AudienceCountTile } from './AudienceCountTile'
import { AudienceEditor, type AudienceOptions } from './AudienceEditor'
import { Blockers, type SetupSection } from './Blockers'
import { useCampaignMail } from './campaignMail'
import { audienceSentence, broadcastEveryone, broadcastStatus, plural, purposeSentence, timingSentence } from './labels'
import { StepTile, type RailStep } from './StepRail'
import { smartSentence, timingProblem } from './timing'
import { SubscribeMembersButton } from './SubscribeMembersButton'
import { TimingEditor } from './TimingEditor'
import { unaskedIn, useAudienceCount } from './useAudienceCount'
import { useBroadcastDraft, type BroadcastDraft, type SaveState } from './useBroadcastDraft'
import styles from './Campaigns.module.css'

type Step = 'email' | 'audience' | 'timing' | 'review'

function saveNote(save: SaveState): string {
  switch (save.status) {
    case 'saved': return 'Saved'
    case 'unsaved':
    case 'saving': return 'Saving…'
    default: return 'Not saved'
  }
}

export function BroadcastComposer({ broadcast, overview, options, onBack, onChanged, onReload, onOpenSetup, onConsentChanged }: {
  broadcast: CmsBroadcast
  overview: CampaignOverview
  options: AudienceOptions
  onBack: () => void
  /** The broadcast was sent or scheduled. */
  onChanged: (broadcast: CmsBroadcast) => void
  onReload: () => void
  onOpenSetup: (section: SetupSection) => void
  /** Members were subscribed. */
  onConsentChanged: () => void
}) {
  const { runStepUp } = useStepUp()
  const confirmAction = useConfirmAction()
  const { draft, change, flush, save } = useBroadcastDraft(broadcast)
  const [step, setStep] = useState<Step>('email')
  const [testing, setTesting] = useState(false)
  const [sending, setSending] = useState(false)
  const { count, counting, error: countError, refresh: recount } = useAudienceCount(draft.audience, draft.purpose, draft.timing)

  const mail = useCampaignMail(overview, draft.purpose, [draft.content])
  const names = { profile: options.profile, broadcasts: options.broadcasts }
  const mailProblems = mail.render(draft.content).issues.filter((issue) => issue.level === 'error').map((issue) => issue.message)
  const whenProblem = timingProblem(draft.timing)
  const nobody = count?.eligible === 0 && draft.timing.mode === 'now'
  const audienceText = audienceSentence(draft.audience, names, broadcastEveryone(draft.purpose))
  const blockers = blockersFor(overview.blockers, draft.purpose, [draft.content])
  // Counting again helps only when it was the counting that failed.
  const countAgain = countError && !audienceProblem(draft.audience) ? recount : undefined

  const steps: RailStep[] = [
    { id: 'email', icon: <MailSolidIcon size={16} />, title: 'Email', summary: draft.content.subject || 'No subject yet', state: mailProblems.length > 0 ? 'problem' : 'done', accent: 'var(--accent-3)' },
    {
      id: 'audience', icon: <UsersSolidIcon size={16} />, title: 'Audience',
      summary: count && !countError ? `${plural(count.eligible, 'member')}. ${audienceText}` : audienceText,
      state: countError || nobody ? 'problem' : 'done', accent: 'var(--accent-1)',
    },
    { id: 'timing', icon: <CalendarSolidIcon size={16} />, title: 'Timing', summary: timingSentence(draft.timing), state: whenProblem ? 'problem' : 'done', accent: 'var(--accent-4)' },
    { id: 'review', icon: <EyeSolidIcon size={16} />, title: 'Review', summary: 'A last look, then send', accent: 'var(--accent-2)' },
  ]
  const problems = [
    ...mailProblems,
    ...(countError ? [countError] : nobody ? ['Nobody would receive this broadcast. Change who it is for.'] : []),
    ...(whenProblem ? [whenProblem] : []),
  ]
  const canSend = blockers.length === 0 && problems.length === 0 && count !== null && !counting

  async function handleSend() {
    setSending(true)
    try {
      const revision = await flush()
      if (revision === null) return
      onChanged(await runStepUp(() => scheduleCmsBroadcast(broadcast.id, revision)))
    } catch (err) {
      if (err instanceof Error && err.message === StepUpCancelledMessage) return
      console.error('[BroadcastComposer] send failed:', err)
      pushToast({ kind: 'error', title: 'The broadcast was not sent', body: getErrorMessage(err, 'Unknown error') })
    } finally {
      setSending(false)
    }
  }

  return (
    <WorkspaceSection title="Broadcasts" onBack={() => askBeforeLeaving(onBack)}>
      <div className={styles.campaign} data-testid="broadcast-composer">
        {/* What was reviewed is what goes out: nothing changes under it. */}
        <div className={styles.layout} inert={sending}>
          <DetailHeader
            mark={<Mark mark={broadcastMark(draft.content.format)} size="lg" />}
            name={draft.name}
            rename={{ label: 'Name, for your own list', onChange: (name) => change({ name }) }}
            description={draft.content.subject || 'No subject yet'}
            status={broadcastStatus(broadcast)}
            note={saveNote(save)}
            announceNote
          >
            <Button type="button" variant="secondary" size="md" onClick={() => setTesting(true)}>
              <EyeSolidIcon size={14} aria-hidden="true" />
              <span>Preview and test</span>
            </Button>
            {step !== 'review' && (
              <Button type="button" variant="primary" size="md" onClick={() => setStep('review')}>
                <span>Review and send</span>
              </Button>
            )}
          </DetailHeader>
          <nav className={styles.rail} aria-label="Steps">
            {steps.map((item) => (
              <StepTile key={item.id} step={item} active={item.id === step} onOpen={() => setStep(item.id as Step)} />
            ))}
          </nav>
          <div className={styles.detail}>
            {(save.status === 'conflict' || save.status === 'failed') && (
              <Alert
                tone="danger"
                action={save.status === 'conflict'
                  ? <Button variant="secondary" size="sm" onClick={() => confirmAction({ title: 'Load the latest version?', description: 'It replaces what you have here, with the changes that could not be saved.', confirmLabel: 'Load it', commit: onReload })}>Load the latest version</Button>
                  : <Button variant="secondary" size="sm" onClick={() => void flush()}>Try again</Button>}
              >
                <strong>Your last changes are not saved.</strong> {save.message}
              </Alert>
            )}
            {broadcast.lastError && <Alert tone="danger" role="status">{broadcast.lastError}</Alert>}
            <div className={styles.main}>
              {step === 'email' && (
                <MailContentEditor
                  name={draft.name || 'Broadcast'}
                  purpose="broadcast"
                  content={draft.content}
                  onChange={(content) => change({ content })}
                  variables={mail.variables}
                  render={mail.render}
                  footer={draft.purpose === 'marketing' ? <BroadcastFooter overview={overview} /> : <p>{overview.siteName}</p>}
                  sender={mail.sender}
                  test={{ send: sendCmsMailContentTest, blocked: (content) => testBlocked(content, overview) }}
                  status={saveNote(save)}
                />
              )}
              {step === 'audience' && (
                <div className={styles.split}>
                  <section className={styles.tile}>
                    <h2>Who is it for?</h2>
                    <SegmentedControl<CampaignPurpose>
                      aria-label="Who may get it"
                      value={draft.purpose}
                      onChange={(purpose) => change({ purpose })}
                      options={[{ value: 'marketing', label: 'Subscribers' }, { value: 'service', label: 'All members' }]}
                    />
                    <p className={styles.hint}>
                      {draft.purpose === 'marketing'
                        ? 'For news and offers. Goes to members who agreed to receive email from you, with your postal address and a link to unsubscribe.'
                        : 'For news every member needs, such as a change to your service, prices or terms. It also goes to members who unsubscribed or were never asked, so keep offers out of it.'}
                    </p>
                    {draft.purpose === 'service' && offersUnsubscribe(draft.content) && (
                      <Alert tone="info">Your design ends with the small print of a news email, with a link to unsubscribe. Change its footer to suit an email that everyone gets.</Alert>
                    )}
                    <AudienceEditor
                      audience={draft.audience}
                      onChange={(audience) => change({ audience })}
                      options={options}
                      everyone={`${broadcastEveryone(draft.purpose)}.`}
                    />
                  </section>
                  <AudienceCountTile
                    count={count}
                    counting={counting}
                    error={countError}
                    retry={countAgain}
                    action={count && !counting && !countError && <SubscribeMembersButton count={unaskedIn(count)} audience={draft.audience} onDone={() => { recount(); onConsentChanged() }} />}
                  />
                </div>
              )}
              {step === 'timing' && (
                <TimingEditor timing={draft.timing} onChange={(timing) => change({ timing })} count={counting ? null : count} settings={overview.settings} />
              )}
              {step === 'review' && (
                <Review
                  draft={draft}
                  blockers={blockers}
                  count={count}
                  audience={audienceText}
                  problems={problems}
                  countAgain={countAgain}
                  from={mail.from(draft.content)}
                  preview={<MailPreview rendered={mail.render(draft.content)} from={mail.from(draft.content)} />}
                  sending={sending}
                  canSend={canSend}
                  onSend={() => void handleSend()}
                  onOpenSetup={onOpenSetup}
                />
              )}
            </div>
          </div>
        </div>

        {testing && (
          <SendTestDialog
            rendered={mail.render(draft.content)}
            from={mail.from(draft.content)}
            send={(to) => sendCmsMailContentTest(to, draft.content)}
            blocked={testBlocked(draft.content, overview)}
            onClose={() => setTesting(false)}
          />
        )}
      </div>
    </WorkspaceSection>
  )
}

function testBlocked(content: MailContent, overview: CampaignOverview): string | null {
  if (overview.blockers.includes('sender')) return 'Email is not set up yet, so no test can be sent.'
  if (content.subject.trim() === '') return 'Write a subject first.'
  if (content.format === 'text' ? content.body.trim() === '' : content.design === null) return 'Write the email first.'
  return null
}

/** What a text broadcast ends with, as `renderMailContent` adds it. */
export function BroadcastFooter({ overview }: { overview: CampaignOverview }) {
  return (
    <>
      <p>{overview.siteName}</p>
      <p>{overview.settings.postalAddress || 'Your postal address goes here.'}</p>
      <p>Unsubscribe</p>
    </>
  )
}

function Review({ draft, blockers, count, audience, problems, countAgain, from, preview, sending, canSend, onSend, onOpenSetup }: {
  draft: BroadcastDraft
  blockers: readonly CampaignBlocker[]
  count: AudienceCount | null
  audience: string
  problems: readonly string[]
  /** Set when the members could not be counted. */
  countAgain?: () => void
  /** Who it comes from. */
  from: string
  preview: React.ReactNode
  sending: boolean
  canSend: boolean
  onSend: () => void
  onOpenSetup: (section: SetupSection) => void
}) {
  const later = draft.timing.mode === 'at' || (draft.timing.mode === 'smart' && draft.timing.at !== null)
  const members = count ? plural(count.eligible, 'member') : 'the audience'
  return (
    <div className={styles.review}>
      <section className={styles.tile}>
        <dl className={styles.reviewFacts}>
          <div><dt>From</dt><dd>{from}</dd></div>
          <div>
            <dt>Subject</dt>
            <dd>{draft.content.subject || '–'}<small>{draft.content.preheader || 'No preview text. Inboxes show the first words of the email instead.'}</small></dd>
          </div>
          <div><dt>For</dt><dd>{purposeSentence(draft.purpose)}</dd></div>
          <div><dt>Who gets it</dt><dd>{count ? `${members}. ${audience}.` : 'Counting…'}</dd></div>
          <div>
            <dt>When</dt>
            <dd>
              {timingSentence(draft.timing)}.
              {draft.timing.mode === 'smart' && count && <small>{smartSentence(count)}</small>}
            </dd>
          </div>
        </dl>
        <Blockers blockers={blockers} onOpen={onOpenSetup} />
        {problems.length > 0 && (
          <Alert tone="warning" role="status" action={countAgain && <Button type="button" variant="secondary" size="sm" onClick={countAgain}>Count again</Button>}>
            <strong>To fix before it can be sent</strong>
            <ul className={styles.blockers}>{[...new Set(problems)].map((problem) => <li key={problem}>{problem}</li>)}</ul>
          </Alert>
        )}
        <div className={styles.sendRow}>
          <p className={styles.hint}>
            {later ? 'You can change or cancel it until it starts.' : 'You have ten seconds to undo after you press send.'}
          </p>
          <Button type="button" variant="primary" size="md" disabled={!canSend} busy={sending} onClick={onSend} data-testid="broadcast-send">
            <SendSolidIcon size={14} aria-hidden="true" />
            <span>{later ? `Schedule for ${members}` : `Send to ${members}`}</span>
          </Button>
        </div>
      </section>
      <section className={styles.tile}>{preview}</section>
    </div>
  )
}
