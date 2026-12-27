/** A broadcast that is on its way or has gone: how far it is, what became of it, and who got it. */
import { useEffect, useState } from 'react'
import { useAsyncResource } from '@admin/lib/useAsyncResource'
import { StepUpCancelledMessage, useStepUp } from '@admin/shared/StepUp'
import { useConfirmDelete } from '@admin/shared/dialogs/ConfirmDeleteDialog'
import directory from '@admin/shared/Directory/Directory.module.css'
import { Alert } from '@ui/components/Alert'
import { Button } from '@ui/components/Button'
import { DataTable, DataTableBody, DataTableCell, DataTableHead, DataTableHeader, DataTableRow } from '@ui/components/DataTable'
import { Dialog } from '@ui/components/Dialog'
import { EmptyState } from '@ui/components/EmptyState'
import { SegmentedControl } from '@ui/components/SegmentedControl'
import { pushToast } from '@ui/components/Toast'
import { Tooltip } from '@ui/components/Tooltip'
import { Copy2SolidIcon } from 'pixel-art-icons/icons/copy-2-solid'
import { EyeSolidIcon } from 'pixel-art-icons/icons/eye-solid'
import { SendSolidIcon } from 'pixel-art-icons/icons/send-solid'
import { UsersSolidIcon } from 'pixel-art-icons/icons/users-solid'
import type { BroadcastReport, CampaignOverview, Delivery, TimingTier } from '@core/mail'
import { getCmsBroadcast, getCmsBroadcastReport, runCmsBroadcastAction, type CmsBroadcast, type CmsBroadcastAction } from '@core/persistence'
import { getErrorMessage } from '@core/utils/errorMessage'
import { WorkspaceSection } from '@admin/shared/SettingsWorkspace/WorkspaceSection'
import { DetailHeader, Mark } from '../DetailHeader'
import { broadcastMark } from '../marks'
import { MailPreview } from '../editor/MailPreview'
import { useCampaignMail } from './campaignMail'
import { audienceSentence, broadcastEveryone, broadcastStatus, DELIVERY_STATUS, formatHour, formatWhen, plural, purposeSentence, share, timingSentence, type AudienceNames, type Tone } from './labels'
import { Meter, StatTiles } from './StatTiles'
import { useNow } from './useNow'
import styles from './Campaigns.module.css'

const REFRESH_MS = 4000
const PAGE_SIZE = 50

type Show = 'all' | 'waiting' | 'sent' | 'clicked' | 'unsubscribed' | 'problems'

const TIER_LABELS: Record<TimingTier, string> = { personal: 'Their usual hour', site: 'Busiest hour', fixed: 'Set time' }

export function BroadcastReportView({ broadcast, overview, names, onBack, onChanged, onOpenOther }: {
  broadcast: CmsBroadcast
  overview: CampaignOverview
  names: AudienceNames
  onBack: () => void
  onChanged: (broadcast: CmsBroadcast) => void
  /** Open the copy or follow-up that was just made. */
  onOpenOther: (id: string) => void
}) {
  const { runStepUp } = useStepUp()
  const confirmDelete = useConfirmDelete()
  const [busy, setBusy] = useState<CmsBroadcastAction | null>(null)
  const [previewing, setPreviewing] = useState(false)
  const [show, setShow] = useState<Show>('all')
  const [offset, setOffset] = useState(0)
  const { status, stats } = broadcast
  const moving = status === 'scheduled' || status === 'sending'
  const now = useNow(1000, status === 'scheduled')
  const { data: report, error, refresh } = useAsyncResource(
    (signal) => getCmsBroadcastReport(broadcast.id, show, offset, signal),
    [broadcast.id, show, offset, status],
    { fallbackError: 'Could not load the report.' },
  )

  // While it is on its way the numbers move by themselves.
  useEffect(() => {
    if (!moving) return
    let stopped = false
    const timer = window.setInterval(() => {
      if (document.hidden) return
      getCmsBroadcast(broadcast.id).then((next) => {
        if (stopped) return
        onChanged(next)
        refresh()
      }).catch((err: unknown) => console.error('[BroadcastReportView] refresh failed:', err))
    }, REFRESH_MS)
    return () => {
      stopped = true
      window.clearInterval(timer)
    }
  }, [broadcast.id, moving, onChanged, refresh])

  async function run(action: CmsBroadcastAction, failed: string) {
    setBusy(action)
    try {
      const next = await runStepUp(() => runCmsBroadcastAction(broadcast.id, action))
      if (next.id === broadcast.id) onChanged(next)
      else onOpenOther(next.id)
    } catch (err) {
      if (err instanceof Error && err.message === StepUpCancelledMessage) return
      console.error(`[BroadcastReportView] ${action} failed:`, err)
      pushToast({ kind: 'error', title: failed, body: getErrorMessage(err, 'Unknown error') })
    } finally {
      setBusy(null)
    }
  }

  const mail = useCampaignMail(overview, broadcast.purpose, [broadcast.content])
  const startsIn = status === 'scheduled' && broadcast.sendAt ? Date.parse(broadcast.sendAt) - now : null
  const undoing = startsIn !== null && startsIn < 11_000
  const note = undoing
    ? `Starts in ${Math.max(0, Math.ceil(startsIn / 1000))} s`
    : status === 'scheduled' && broadcast.sendAt
      ? `Starts ${formatWhen(broadcast.sendAt)}`
      : broadcast.finishedAt
        ? `Finished ${formatWhen(broadcast.finishedAt)}`
        : status === 'sending' || status === 'paused'
          ? `${stats.sent.toLocaleString()} of ${stats.recipients.toLocaleString()} sent`
          : undefined

  const facts = (
    <section className={styles.tile} aria-label="About this broadcast">
      <dl className={styles.reviewFacts}>
        <div><dt>For</dt><dd>{purposeSentence(broadcast.purpose)}</dd></div>
        <div><dt>Who gets it</dt><dd>{audienceSentence(broadcast.audience, names, broadcastEveryone(broadcast.purpose))}{status === 'scheduled' && <small>Who that is gets worked out when it starts.</small>}</dd></div>
        <div><dt>Timing</dt><dd>{timingSentence(broadcast.timing, broadcast.startedAt)}</dd></div>
      </dl>
    </section>
  )

  return (
    <WorkspaceSection title="Broadcasts" onBack={onBack}>
      <div className={styles.campaign} data-testid="broadcast-report">
        <DetailHeader mark={<Mark mark={broadcastMark(broadcast.content.format)} size="lg" />} name={broadcast.name} description={broadcast.content.subject} status={broadcastStatus(broadcast)} note={note}>
          <Button type="button" variant="ghost" size="md" onClick={() => setPreviewing(true)}>
            <EyeSolidIcon size={14} aria-hidden="true" />
            <span>View email</span>
          </Button>
          <Button type="button" variant="ghost" size="md" busy={busy === 'duplicate'} disabled={busy !== null} onClick={() => void run('duplicate', 'Could not make a copy')}>
            <Copy2SolidIcon size={14} aria-hidden="true" />
            <span>Duplicate</span>
          </Button>
          {status === 'sent' && (
            <Button
              type="button"
              variant="secondary"
              size="md"
              busy={busy === 'follow-up'}
              disabled={busy !== null || stats.sent === 0}
              onClick={() => void run('follow-up', 'Could not make a follow-up')}
            >
              <SendSolidIcon size={14} aria-hidden="true" />
              <span>Write to those who did not click</span>
            </Button>
          )}
          {(status === 'sending' || status === 'paused') && (
            <Button
              type="button"
              variant="ghost"
              tone="danger"
              size="md"
              disabled={busy !== null}
              onClick={() => confirmDelete({
                title: 'Stop this broadcast?',
                description: `The ${plural(stats.waiting, 'member')} still waiting will never get it. To carry on later, pause it instead.`,
                confirmLabel: 'Stop for good',
                alwaysConfirm: true,
                commit: () => void run('stop', 'Could not stop the broadcast'),
              })}
            >
              Stop
            </Button>
          )}
          {status === 'sending' && (
            <Button type="button" variant="primary" size="md" busy={busy === 'pause'} disabled={busy !== null} onClick={() => void run('pause', 'Could not pause the broadcast')}>Pause</Button>
          )}
          {status === 'paused' && (
            <Button type="button" variant="primary" size="md" busy={busy === 'resume'} disabled={busy !== null} onClick={() => void run('resume', 'Could not resume the broadcast')}>Resume</Button>
          )}
          {status === 'scheduled' && (
            <Button type="button" variant="primary" size="md" busy={busy === 'unschedule'} disabled={busy !== null} onClick={() => void run('unschedule', 'It has already started')}>
              {undoing ? 'Undo' : 'Back to draft'}
            </Button>
          )}
        </DetailHeader>

        {broadcast.lastError && (
          <Alert tone={status === 'paused' ? 'danger' : 'warning'} role="status">
            {status === 'paused' && <strong>Paused by itself. </strong>}{broadcast.lastError}
          </Alert>
        )}
        {error && <Alert tone="danger">{error}</Alert>}

        {status === 'scheduled' && facts}
        {status !== 'scheduled' && (
          <>
            <div className={styles.main}>
              <Results broadcast={broadcast} report={report} />
              {facts}
              {report && <Hours report={report} />}
              {report && report.links.length > 0 && <Links report={report} sent={stats.sent} />}
            </div>
            <section className={directory.list}>
              <div className={directory.toolbar}>
                <SegmentedControl<Show>
                  size="sm"
                  aria-label="Which members"
                  value={show}
                  onChange={(next) => {
                    setShow(next)
                    setOffset(0)
                  }}
                  options={[
                    { value: 'all', label: `Everyone ${stats.recipients.toLocaleString()}` },
                    ...(stats.waiting > 0 || show === 'waiting' ? [{ value: 'waiting' as const, label: `Waiting ${stats.waiting.toLocaleString()}` }] : []),
                    { value: 'clicked', label: `Clicked ${stats.clicked.toLocaleString()}` },
                    { value: 'unsubscribed', label: `Unsubscribed ${stats.unsubscribed.toLocaleString()}` },
                    { value: 'problems', label: `Problems ${stats.problems.toLocaleString()}` },
                  ]}
                />
              </div>
              {report && <Deliveries report={report} smart={broadcast.timing.mode === 'smart'} />}
              {report && report.matching > PAGE_SIZE && (
                <div className={directory.pagination}>
                  <Button variant="secondary" size="sm" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}>Previous</Button>
                  <span>{(offset + 1).toLocaleString()}–{Math.min(offset + PAGE_SIZE, report.matching).toLocaleString()} of {report.matching.toLocaleString()}</span>
                  <Button variant="secondary" size="sm" disabled={offset + PAGE_SIZE >= report.matching} onClick={() => setOffset(offset + PAGE_SIZE)}>Next</Button>
                </div>
              )}
            </section>
          </>
        )}

        {previewing && (
          <Dialog open size="2xl" title={broadcast.name} onClose={() => setPreviewing(false)}>
            <MailPreview rendered={mail.render(broadcast.content)} from={mail.from(broadcast.content)} />
          </Dialog>
        )}
      </div>
    </WorkspaceSection>
  )
}

function Results({ broadcast, report }: { broadcast: CmsBroadcast; report: BroadcastReport | null }) {
  const { stats } = broadcast
  const known = report?.providerReports ?? true
  // A provider that reports nothing back leaves these unknown, which is not the same as zero.
  const reported = (count: number) => (known || count > 0 ? count.toLocaleString() : '–')
  return (
    <StatTiles
      label="Results"
      tiles={[
        { label: 'Sent', value: stats.sent.toLocaleString(), hint: stats.waiting > 0 ? `${stats.waiting.toLocaleString()} still waiting` : `of ${plural(stats.recipients, 'member')}`, chart: <Meter part={stats.sent} whole={stats.recipients} tint="var(--accent-3)" /> },
        { label: 'Clicked', value: share(stats.clicked, stats), hint: plural(stats.clicked, 'member'), chart: <Meter part={stats.clicked} whole={stats.sent} tint="var(--accent-4)" /> },
        { label: 'Unsubscribed', value: share(stats.unsubscribed, stats), hint: plural(stats.unsubscribed, 'member'), chart: <Meter part={stats.unsubscribed} whole={stats.sent} tint="var(--accent-5)" /> },
        { label: 'Bounced', value: reported(stats.bounced), hint: known ? share(stats.bounced, stats) : 'SMTP does not report this', ...(stats.bounced > 0 ? { tone: 'warning' as const } : {}) },
        { label: 'Marked as spam', value: reported(stats.complained), hint: known ? share(stats.complained, stats) : 'SMTP does not report this', ...(stats.complained > 0 ? { tone: 'danger' as const } : {}) },
        ...(stats.failed + stats.skipped > 0
          ? [{ label: 'Not sent', value: (stats.failed + stats.skipped).toLocaleString(), hint: 'See Problems below', tone: 'warning' as const }]
          : []),
      ]}
    />
  )
}

/** When the emails went out and still will, by the hour. Left out when it all went in one go. */
function Hours({ report }: { report: BroadcastReport }) {
  const { hours } = report
  if (hours.length < 2) return null
  const HOUR = 60 * 60 * 1000
  const first = Date.parse(hours[0].at)
  const count = Math.min(72, Math.round((Date.parse(hours[hours.length - 1].at) - first) / HOUR) + 1)
  const byHour = new Map(hours.map((hour) => [Date.parse(hour.at), hour]))
  const columns = Array.from({ length: count }, (_, index) => {
    const at = first + index * HOUR
    return byHour.get(at) ?? { at: new Date(at).toISOString(), planned: 0, sent: 0 }
  })
  const busiest = columns.reduce((best, column) => (column.planned + column.sent > best.planned + best.sent ? column : best))
  const most = Math.max(1, busiest.planned + busiest.sent)
  return (
    <section className={styles.tile} aria-label="Emails by the hour">
      <header className={styles.stepHeader}>
        <h2>By the hour</h2>
        <p className={styles.hint}>Busiest: {formatWhen(busiest.at)}, {plural(busiest.planned + busiest.sent, 'email')}</p>
      </header>
      <ol className={styles.hours}>
        {columns.map((column) => {
          const summary = `${formatWhen(column.at)}: ${column.sent.toLocaleString()} sent, ${column.planned.toLocaleString()} waiting`
          return (
            <Tooltip key={column.at} content={summary}>
              <li style={{ '--sent': column.sent / most, '--planned': column.planned / most } as React.CSSProperties}>
                <span className={styles.visuallyHidden}>{summary}</span>
                <span className={styles.hourPlanned} />
                <span className={styles.hourSent} />
                <HourTick at={new Date(column.at)} first={column === columns[0]} />
              </li>
            </Tooltip>
          )
        })}
      </ol>
      <p className={styles.legend}><i data-kind="sent" /> Sent <i data-kind="planned" /> Waiting</p>
    </section>
  )
}

/** Under the chart: where it starts, each midnight with its day, and each midday. */
function HourTick({ at, first }: { at: Date; first: boolean }) {
  const hour = at.getHours()
  if (hour === 0) return <span className={styles.hourTick} aria-hidden="true">{at.toLocaleDateString(undefined, { weekday: 'short' })}</span>
  // Too close to the next tick, the two would run into each other.
  if (first && (hour % 12 < 9 || hour === 12)) return <span className={styles.hourTick} aria-hidden="true">{formatHour(hour)}</span>
  if (hour === 12 && !first) return <span className={styles.hourTick} data-midday="" aria-hidden="true">{formatHour(hour)}</span>
  return null
}

function Links({ report, sent }: { report: BroadcastReport; sent: number }) {
  return (
    <section className={styles.tile} aria-label="Clicked links">
      <h2>Links</h2>
      <ul className={styles.links}>
        {report.links.map((link) => (
          <li key={link.url} style={{ '--share': sent > 0 ? link.members / sent : 0 } as React.CSSProperties}>
            <span>{link.url.replace(/^https?:\/\//, '')}</span>
            <b>{plural(link.members, 'member')}</b>
          </li>
        ))}
      </ul>
    </section>
  )
}

function outcome(delivery: Delivery): { label: string; tone: Tone } {
  if (delivery.complainedAt) return { label: 'Marked as spam', tone: 'danger' }
  if (delivery.bouncedAt) return { label: 'Bounced', tone: 'danger' }
  if (delivery.unsubscribedAt) return { label: 'Unsubscribed', tone: 'warning' }
  if (delivery.clickedAt) return { label: 'Clicked', tone: 'success' }
  return DELIVERY_STATUS[delivery.status]
}

function Deliveries({ report, smart }: { report: BroadcastReport; smart: boolean }) {
  if (report.deliveries.length === 0) return <EmptyState variant="centered" icon={<UsersSolidIcon size={28} />} title="Nobody here" />
  return (
    <DataTable className={directory.table} density="compact" aria-label="Members">
      <DataTableHead>
        <DataTableRow>
          <DataTableHeader>Member</DataTableHeader>
          {smart && <DataTableHeader className={directory.accessColumn}>Time chosen by</DataTableHeader>}
          <DataTableHeader className={directory.statusColumn}>Status</DataTableHeader>
          <DataTableHeader className={directory.loginColumn}>Time</DataTableHeader>
        </DataTableRow>
      </DataTableHead>
      <DataTableBody>
        {report.deliveries.map((delivery) => {
          const { label, tone } = outcome(delivery)
          return (
            <DataTableRow key={delivery.id}>
              <DataTableCell>
                {delivery.email}
                {delivery.reason && <small className={styles.reason}>{delivery.reason}</small>}
              </DataTableCell>
              {smart && <DataTableCell className={directory.accessColumn}>{TIER_LABELS[delivery.tier]}</DataTableCell>}
              <DataTableCell className={directory.statusColumn}><span className={directory.status} data-tone={tone}>{label}</span></DataTableCell>
              <DataTableCell className={directory.loginColumn}>{formatWhen(delivery.sentAt ?? delivery.sendAt)}</DataTableCell>
            </DataTableRow>
          )
        })}
      </DataTableBody>
    </DataTable>
  )
}
