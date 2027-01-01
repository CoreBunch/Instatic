import { VersionHistoryDialog } from '@admin/shared/VersionHistoryDialog'
import { Suspense, useEffect, useRef, useState } from 'react'
import type { SiteDocument } from '@core/page-tree'
import { selectActivePage, useEditorStore } from '@site/store/store'
import { whenCollabWritable } from '@site/store/slices/site/collabWriteGate'
import { getCmsPublishStatus, publishCmsDraft } from '@core/persistence'
import { requestLoopSourcesRefresh } from '@site/canvas/loopSourceEvents'
import { reportPublishWarnings } from '@site/toolbar/reportPublishWarnings'
import { LoaderIcon } from 'pixel-art-icons/icons/loader'
import { CalendarSolidIcon } from 'pixel-art-icons/icons/calendar-solid'
import { CheckIcon } from 'pixel-art-icons/icons/check'
import { CircleAlertSolidIcon } from 'pixel-art-icons/icons/circle-alert-solid'
import { CloudUploadSolidIcon } from 'pixel-art-icons/icons/cloud-upload-solid'
import { EyeSolidIcon } from 'pixel-art-icons/icons/eye-solid'
import { ArchiveRestoreSolidIcon } from 'pixel-art-icons/icons/archive-restore-solid'
import { StepUpCancelledMessage, useStepUp } from '@admin/shared/StepUp'
import { useBranchPublishGate } from '@admin/state/branchStore'
import { SchedulePublishDialog } from '@admin/modals/SchedulePublishDialog'
import type { PersistenceSaveStatus } from '@site/hooks/usePersistence'
import { pushToast } from '@ui/components/Toast'
import { summarizeRuntimeDiagnostics } from '@core/site-runtime'
import { SiteDiagnosticsList } from '@site/diagnostics'
import { PublishActionGroup, type PublishActionMenuItem } from './PublishActionGroup'
import { getErrorMessage } from '@core/utils/errorMessage'
import type { SiteRuntimeDiagnostic } from '@core/site-runtime'

type PublishState = 'idle' | 'publishing' | 'published' | 'error'


interface PublishButtonProps {
  enabled?: boolean
  saveStatus?: PersistenceSaveStatus
  runtimeDiagnostics?: SiteRuntimeDiagnostic[]
  runtimeValidationPending?: boolean
}

const EMPTY_RUNTIME_DIAGNOSTICS: SiteRuntimeDiagnostic[] = []

export function PublishButton({
  enabled = true,
  saveStatus,
  runtimeDiagnostics = EMPTY_RUNTIME_DIAGNOSTICS,
  runtimeValidationPending = false,
}: PublishButtonProps) {
  const site = useEditorStore((s) => s.site)
  const siteId = useEditorStore((s) => s.site?.id ?? null)
  const activePage = useEditorStore(selectActivePage)
  const openPreview = useEditorStore((s) => s.openPreview)
  const { runStepUp } = useStepUp()
  // Publishing only exists on main: on a branch the control stays visible
  // but disabled, and the status chip carries the reason inline.
  const branchGate = useBranchPublishGate()
  const [state, setState] = useState<PublishState>('idle')
  const [scheduleDialogOpen, setScheduleDialogOpen] = useState(false)
  const [historyOpen, setHistoryOpen] = useState(false)
  const statusTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  /**
   * The `site` reference captured when the button entered the "published"
   * state. Every store mutation (local or a remote peer's) produces a new
   * reference, so `site !== publishedSiteRef.current` is the exact "the
   * draft moved on since publish" signal that returns the button to idle.
   */
  const publishedSiteRef = useRef<SiteDocument | null>(null)
  /** Whether the server already answered for the site that is open now. */
  const statusAskedRef = useRef(false)
  // Block publish until the client is synced: local edits live only in this
  // client's Y docs until they reach the server, and the server-side publish
  // flush can only bake what it has received. Offline/connecting/error → the
  // status chip states the reason inline (never available-then-blocked). An
  // absent saveStatus (collab info unavailable) doesn't gate.
  const notSynced = saveStatus ? saveStatus.state !== 'synced' : false
  const syncError = saveStatus?.state === 'error' ? saveStatus.message ?? 'Sync failed' : null
  const diagnosticsSummary = summarizeRuntimeDiagnostics(runtimeDiagnostics)
  const runtimeErrorCount = diagnosticsSummary.errors
  const runtimeErrorLabel = `${runtimeErrorCount} code error${runtimeErrorCount === 1 ? '' : 's'}`
  // A count alone is not actionable. The same breakdown hangs off both the
  // status text and the publish button, because a blocked publish disables
  // the button and the status is then the only thing left to hover.
  const diagnosticsDetail = (
    <SiteDiagnosticsList
      files={diagnosticsSummary.files}
      siteWide={diagnosticsSummary.siteWide}
      errors={diagnosticsSummary.errors}
      warnings={diagnosticsSummary.warnings}
    />
  )

  useEffect(() => {
    const timer = statusTimerRef
    return () => {
      if (timer.current) clearTimeout(timer.current)
    }
  }, [])

  // Ask once per opened site whether the draft is what visitors already see.
  useEffect(() => {
    if (!enabled || !siteId || branchGate.onBranch) {
      statusAskedRef.current = false
      return
    }
    if (notSynced || statusAskedRef.current) return
    let cancelled = false

    async function loadPublishStatus() {
      // The first sync replaces `site` without an edit, so an answer held
      // against an earlier reference would be dropped as soon as it ends.
      while (!await whenCollabWritable()) {
        if (cancelled) return
      }
      if (cancelled) return
      const askedAbout = useEditorStore.getState().site
      try {
        const status = await getCmsPublishStatus()
        if (cancelled) return
        statusAskedRef.current = true
        // An edit made while waiting is not part of the answer.
        if (useEditorStore.getState().site !== askedAbout) return
        if (status.draftMatchesPublished) {
          publishedSiteRef.current = askedAbout
          setState((current) => (current === 'idle' ? 'published' : current))
        }
      } catch (err) {
        console.warn('[toolbar] Failed to load publish status:', err)
      }
    }

    void loadPublishStatus()
    return () => { cancelled = true }
  }, [enabled, siteId, branchGate.onBranch, notSynced])

  useEffect(() => {
    if (state !== 'published' || site === publishedSiteRef.current) return
    if (statusTimerRef.current) clearTimeout(statusTimerRef.current)
    statusTimerRef.current = null
    const resetTimer = setTimeout(() => {
      setState('idle')
    }, 0)
    return () => clearTimeout(resetTimer)
  }, [site, state])

  const resetErrorLater = () => {
    if (statusTimerRef.current) clearTimeout(statusTimerRef.current)
    statusTimerRef.current = setTimeout(() => {
      setState('idle')
      statusTimerRef.current = null
    }, 5000)
  }

  const handlePublish = async () => {
    if (
      !site ||
      !enabled ||
      branchGate.onBranch ||
      state === 'publishing' ||
      runtimeErrorCount > 0 ||
      runtimeValidationPending
    ) return

    if (statusTimerRef.current) {
      clearTimeout(statusTimerRef.current)
      statusTimerRef.current = null
    }

    setState('publishing')
    // A plugin may have been disabled since this editor last looked. The
    // publish does not wait for the answer; the canvas catches up.
    requestLoopSourcesRefresh()

    try {
      // No client-side flush needed: edits stream to the server live, and
      // the publish endpoint flushes the relay's debounced persist itself.
      // Wrap the publish call in `runStepUp` so the StepUpProvider can
      // intercept the server's `step_up_required` 401, prompt the user
      // to re-enter their password, then retry. Publish is the highest-
      // blast-radius site action (one click replaces every public page),
      // which is why the server gates it behind a fresh step-up window
      // in addition to the `pages.publish` capability check.
      let sent: SiteDocument | null = null
      const result = await runStepUp(() => {
        // An edit made while the server publishes is not in this publish.
        sent = useEditorStore.getState().site
        return publishCmsDraft()
      })
      publishedSiteRef.current = sent
      setState('published')
      void reportPublishWarnings(result)
    } catch (err) {
      if (err instanceof Error && err.message === StepUpCancelledMessage) {
        // User dismissed the step-up dialog — return the button to its
        // resting state without surfacing an error message; this is the
        // same UX every other step-up-gated action uses.
        setState('idle')
        return
      }
      console.error('[toolbar] Publish failed:', err)
      setState('error')
      pushToast({
        kind: 'error',
        title: 'Publish failed',
        body: getErrorMessage(err, 'Unknown publish error'),
        location: 'site-editor',
      })
      resetErrorLater()
    }
  }

  const isPublishing = state === 'publishing'
  const disabled = (
    !site ||
    !enabled ||
    branchGate.onBranch ||
    isPublishing ||
    notSynced ||
    runtimeErrorCount > 0 ||
    runtimeValidationPending
  )
  const label =
    isPublishing ? 'Publishing' :
    state === 'published' ? 'Published' :
    state === 'error' ? 'Retry publish' :
    'Publish'

  // No branch entry here: the strip names the branch and the disabled Publish
  // carries the reason, so the status pill stays about sync and code health.
  const status =
    syncError ? {
      label: 'Sync failed',
      tone: 'danger' as const,
      ariaLabel: syncError,
    } :
    saveStatus?.state === 'offline' ? {
      label: 'Offline — reconnecting',
      tone: 'warning' as const,
    } :
    saveStatus?.state === 'connecting' || saveStatus?.state === 'loading' ? {
      label: 'Connecting',
      tone: 'neutral' as const,
    } :
    runtimeErrorCount > 0 ? {
      label: runtimeErrorLabel,
      tone: 'danger' as const,
      ariaLabel: `${runtimeErrorLabel}. Resolve the highlighted script errors before publishing.`,
    } :
    runtimeValidationPending ? {
      label: 'Checking code',
      tone: 'neutral' as const,
      ariaLabel: 'Checking runtime scripts before publishing.',
    } :
    {
      label: 'Draft synced',
      tone: 'success' as const,
    }

  const PublishIcon =
    isPublishing ? LoaderIcon :
    state === 'published' ? CheckIcon :
    state === 'error' ? CircleAlertSolidIcon :
    CloudUploadSolidIcon

  const menuItems: PublishActionMenuItem[] = [
    // The main button is off while the draft is published. A plugin change or
    // an Instatic update still reaches the baked pages only with a publish.
    ...(state === 'published' ? [{
      id: 'publish-again',
      label: 'Publish again',
      icon: CloudUploadSolidIcon,
      disabled,
      onSelect: () => void handlePublish(),
      testId: 'toolbar-publish-again-action',
    }] : []),
    {
      // Per-page scheduling. The Site editor's primary Publish button
      // still publishes ALL draft pages at once (existing behaviour);
      // the schedule action targets the currently-active page only —
      // matching what the user sees in the editor when they make the
      // decision.
      id: 'schedule-publish',
      label: 'Schedule publish…',
      icon: CalendarSolidIcon,
      disabled: !activePage || !enabled || branchGate.onBranch || runtimeErrorCount > 0 || runtimeValidationPending,
      onSelect: () => setScheduleDialogOpen(true),
      testId: 'toolbar-schedule-publish-action',
    },
    {
      id: 'preview',
      label: 'Preview page',
      icon: EyeSolidIcon,
      disabled: !site,
      onSelect: () => openPreview(),
      testId: 'toolbar-preview-action',
    },
    {
      // Published versions of the active page; restoring rewrites its draft
      // on the active branch and the relay reloads the canvas.
      id: 'version-history',
      label: 'Version history…',
      icon: ArchiveRestoreSolidIcon,
      disabled: !activePage,
      onSelect: () => setHistoryOpen(true),
      testId: 'toolbar-version-history-action',
    },
    // "Open live page" used to live here. It now has a dedicated
    // toolbar icon button (`OpenLivePageButton`) next to the avatar so
    // it's reachable on every admin route — not just the Site editor.
  ]

  return (
    <>
      <PublishActionGroup
        statusLabel={state === 'published' ? null : status.label}
        statusTone={status.tone}
        statusAriaLabel={status.ariaLabel}
        statusTooltip={runtimeErrorCount > 0 ? diagnosticsDetail : undefined}
        publishLabel={label}
        publishAriaLabel={
          branchGate.reason
            ? `Cannot publish: ${branchGate.reason}`
            : state === 'published'
              ? 'Published'
              : runtimeErrorCount > 0
                ? `Cannot publish: ${runtimeErrorLabel}`
                : 'Publish site'
        }
        publishTitle={
          branchGate.reason
            ?? (state === 'published'
              ? 'Published'
              : runtimeErrorCount > 0
                ? diagnosticsDetail
                : 'Publish site')
        }
        publishState={state === 'publishing' ? 'busy' : state === 'published' ? 'success' : state}
        publishBusy={isPublishing}
        publishDisabled={disabled || state === 'published'}
        publishIcon={PublishIcon}
        onPublish={handlePublish}
        menuItems={menuItems}
      />
      {activePage && historyOpen && (
        <Suspense fallback={null}>
          <VersionHistoryDialog
            rowId={activePage.id}
            entityLabel="page"
            title={activePage.title}
            onClose={() => setHistoryOpen(false)}
            siteDocument
          />
        </Suspense>
      )}
      {activePage && (
        <SchedulePublishDialog
          open={scheduleDialogOpen}
          onClose={() => setScheduleDialogOpen(false)}
          rowId={activePage.id}
          // The editor's in-memory Page shape doesn't carry the row's
          // scheduledPublishAt — that lives on the CMS row, not in the
          // site document. Future enhancement: read it from a
          // useCmsPageStatus(activePage.id) hook so re-opening the
          // dialog pre-fills with the current schedule. For now we
          // start fresh on every open.
          currentScheduledAt={null}
          entityLabel="page"
          onScheduled={() => {
            // Re-fetch publish status so the toolbar can transition out
            // of "Draft saved" / "Unsaved" into the published state if
            // the row picked up. Cheap call — the same endpoint the
            // mount-time useEffect uses.
            void getCmsPublishStatus().catch(() => undefined)
          }}
        />
      )}
    </>
  )
}
