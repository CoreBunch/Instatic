/**
 * OnboardingPanel: five-step setup checklist rendered above the widget
 * grid. Step state comes from `useOnboardingState` (live CMS lookups),
 * so steps tick to "done" as the user actually completes them.
 *
 * Layout
 * ------
 * Two-column grid (collapses to a single column on narrow viewports):
 *
 *   ┌──────────────────────┬───────────────────────────────────┐
 *   │                      │  step 1 — full-width row          │
 *   │   (big progress      ├───────────────────────────────────┤
 *   │    ring)             │  step 2 — full-width row          │
 *   │                      ├───────────────────────────────────┤
 *   │   Finish setting     │  step 3                           │
 *   │   up your site       ├───────────────────────────────────┤
 *   │   (large headline    │  …                                │
 *   │    below the ring)   │                                   │
 *   │                      │                                   │
 *   │   short description  │                                   │
 *   │                      │                                   │
 *   │   [Dismiss]          │                                   │
 *   └──────────────────────┴───────────────────────────────────┘
 *
 * The panel stays visible at all times until the user dismisses it
 * (there is no collapsed state). Dismissal is saved with the user's dashboard
 * layout preference, and customize mode offers "Show setup guide" to bring it
 * back. Only the first step still open carries the primary button.
 */
import { useState } from 'react'
import { CheckIcon } from 'pixel-art-icons/icons/check'
import { ChevronRightIcon } from 'pixel-art-icons/icons/chevron-right'
import { FileTextSolidIcon } from 'pixel-art-icons/icons/file-text-solid'
import { MailSolidIcon } from 'pixel-art-icons/icons/mail-solid'
import { PackageSolidIcon } from 'pixel-art-icons/icons/package-solid'
import { UsersSolidIcon } from 'pixel-art-icons/icons/users-solid'
import { CodeIcon } from 'pixel-art-icons/icons/code'
import { StarSolidIcon } from 'pixel-art-icons/icons/star-solid'
import { SparklesSolidIcon } from 'pixel-art-icons/icons/sparkles-solid'
import { useAdminNavigate } from '@admin/lib/useAdminNavigate'
import { requestCmsSiteReload } from '@admin/state/adminEvents'
import { Button } from '@ui/components/Button'
import type { PixelArtIconComponent } from '@core/dashboard'
import type { OnboardingFacts, OnboardingStepId } from '../hooks/useOnboardingState'
import { LiquidProgressRing } from './LiquidProgressRing'
import {
  FrameworkManagerDialog,
  type FrameworkManagerApplier,
} from '@admin/shared/dialogs/FrameworkManagerDialog'
import { cmsAdapter } from '@core/persistence/cms'
import { applyFrameworkPreset } from '@core/framework'
import { reconcileFrameworkClasses } from '@site/store/slices/site/framework/reconcile'
import styles from './OnboardingPanel.module.css'

interface StepDef {
  id: OnboardingStepId
  title: string
  desc: string
  cta: string
  icon: PixelArtIconComponent
  action:
    | { kind: 'navigate'; to: string }
    | { kind: 'framework-import' }
}

const STEPS: readonly StepDef[] = [
  {
    id: 'framework',
    title: 'Choose your styling base',
    desc: 'Start from Core Framework’s variables or its full set of utility classes, or leave it out and write your own CSS.',
    cta: 'Choose',
    icon: CodeIcon,
    action: { kind: 'framework-import' },
  },
  {
    id: 'homePage',
    title: 'Build and publish your home page',
    desc: 'It starts empty. Add content in the site editor, then publish to put it live.',
    cta: 'Open editor',
    icon: FileTextSolidIcon,
    action: { kind: 'navigate', to: '/admin/site' },
  },
  {
    id: 'email',
    title: 'Set up email',
    desc: 'Connect a mail provider so password resets and invitations can be sent.',
    cta: 'Set up email',
    icon: MailSolidIcon,
    action: { kind: 'navigate', to: '/admin/email' },
  },
  {
    id: 'team',
    title: 'Invite your team',
    desc: 'Add the people who work on this site and choose what each of them can do.',
    cta: 'Invite a user',
    icon: UsersSolidIcon,
    action: { kind: 'navigate', to: '/admin/users?invite' },
  },
  {
    id: 'plugin',
    title: 'Install a plugin',
    desc: 'Upload a plugin to add features such as forms, analytics or commerce.',
    cta: 'Open plugins',
    icon: PackageSolidIcon,
    action: { kind: 'navigate', to: '/admin/plugins' },
  },
]

type StepState = 'done' | 'next' | 'todo'

const GITHUB_URL = 'https://github.com/CoreBunch/Instatic'
const PRO_URL = 'https://instatic.com/pro'

interface OnboardingPanelProps {
  facts: OnboardingFacts
  onDismiss: () => void
  /** Called after the Core Framework import saved — refresh the onboarding facts. */
  onFrameworkImported: () => void
}

function stateLabel(state: StepState): string {
  if (state === 'done') return 'Completed'
  if (state === 'next') return 'Up next'
  return 'Not started'
}

export function OnboardingPanel({ facts, onDismiss, onFrameworkImported }: OnboardingPanelProps) {
  const navigate = useAdminNavigate()
  const [frameworkImportOpen, setFrameworkImportOpen] = useState(false)

  // Same dialog, same behaviour as the in-editor Manage Framework host: the
  // full Full / Variables only / None state picker, reconciled the same way
  // (merge add-missing + flip utilities). Onboarding just persists through the
  // cmsAdapter instead of the live editor store.
  const onboardingApplier: FrameworkManagerApplier = {
    capabilities: { canRemove: true },
    apply: async (target) => {
      const loaded = await cmsAdapter.loadSite('default')
      if (!loaded) throw new Error('Site is not ready yet — finish setup first.')
      const { site, shellSeq } = loaded
      const next = applyFrameworkPreset(site.settings, target)
      site.settings.framework = next.framework
      site.settings.fonts = next.fonts
      // Regenerate / prune the generated `framework:` utility classes (and strip
      // stale classIds off nodes) to match the new settings — the same reconcile
      // the in-editor store runs. Without it, removing the framework here would
      // leave its `.text-primary` / `.bg-primary` classes lingering in the saved
      // styleRules, so the Site editor keeps showing them until a hard refresh.
      reconcileFrameworkClasses(site)
      // Shell-only incremental save: framework settings live on the shell,
      // no rows changed and nothing was deleted. The shell base seq comes
      // from the load above — a concurrent shell change 409s instead of
      // being silently overwritten.
      await cmsAdapter.saveSite(site, {
        dirty: {
          all: false,
          pageIds: new Set(),
          componentIds: new Set(),
          layoutIds: new Set(),
          deletedPageIds: new Set(),
          deletedComponentIds: new Set(),
          deletedLayoutIds: new Set(),
        },
        baseSeqs: {},
        shellBaseSeq: shellSeq,
      })
      // The framework settings were written to storage outside the editor. If
      // the Site editor's store was hydrated earlier this session, its in-memory
      // `site` is now stale and `usePersistence`'s mount-load early-returns
      // without refetching — so the editor would keep showing the pre-import
      // framework ("stuck on variables only"). Signal a reload, matching every
      // other out-of-editor site mutation (bundle import, plugin install, data
      // edits). The in-editor applier doesn't need this — it mutates the store
      // directly.
      requestCmsSiteReload()
    },
  }

  // The first step still open is the one the guide points at; it gets the
  // primary button so there is a single obvious next action.
  const nextStepId = STEPS.find((step) => !facts[step.id])?.id
  const states = STEPS.map((step): { step: StepDef; state: StepState } => ({
    step,
    state: facts[step.id] ? 'done' : step.id === nextStepId ? 'next' : 'todo',
  }))
  const done = states.filter((s) => s.state === 'done').length
  const total = STEPS.length
  const allDone = done === total

  function runStep(step: StepDef) {
    if (step.action.kind === 'navigate') {
      navigate(step.action.to)
    } else {
      setFrameworkImportOpen(true)
    }
  }

  return (
    <section className={styles.onboarding}>
      <header className={styles.head}>
        <div className={styles.headBlock}>
          <LiquidProgressRing value={done} total={total} />
          <h2 className={styles.headTitle}>
            {allDone ? 'You’re all set' : 'Finish setting up your site'}
          </h2>
          <p className={styles.headDesc}>
            {allDone
              ? `${done} of ${total} steps complete. If Instatic is useful to you, a star helps others find it.`
              : `${done} of ${total} steps complete. Take them in any order. Your site is live the moment you publish a page.`}
          </p>
        </div>
        <div className={styles.headFoot}>
          {/* Not setup steps: nothing here counts toward progress. */}
          <nav className={styles.headLinks} aria-label="Instatic links">
            <a className={styles.headLink} href={GITHUB_URL} target="_blank" rel="noopener noreferrer">
              <StarSolidIcon size={12} aria-hidden="true" />
              Star on GitHub
            </a>
            <a className={styles.headLink} href={PRO_URL} target="_blank" rel="noopener noreferrer">
              <SparklesSolidIcon size={12} aria-hidden="true" />
              Explore Instatic Pro
            </a>
          </nav>
          <div className={styles.headActions}>
            <Button variant="ghost" size="sm" onClick={onDismiss}>
              Dismiss
            </Button>
          </div>
        </div>
      </header>
      <ol className={styles.steps}>
        {states.map(({ step, state }, i) => {
          const StepIcon = step.icon
          const variant: 'ghost' | 'secondary' | 'primary' =
            state === 'done' ? 'ghost' : state === 'next' ? 'primary' : 'secondary'
          return (
            <li className={styles.step} data-state={state} key={step.id}>
              <span className={styles.stepCheck} aria-hidden="true">
                {state === 'done' ? (
                  <CheckIcon size={11} />
                ) : (
                  String(i + 1).padStart(2, '0')
                )}
              </span>
              <span className={styles.stepIcon} aria-hidden="true">
                <StepIcon size={14} />
              </span>
              <div className={styles.stepBody}>
                <div className={styles.stepTitle}>
                  <span className={styles.stepIndex}>STEP {String(i + 1).padStart(2, '0')}</span>
                  <span>{step.title}</span>
                </div>
                <div className={styles.stepDesc}>{step.desc}</div>
              </div>
              <div className={styles.stepCta}>
                <span className={styles.stepHint} data-state={state}>
                  {stateLabel(state)}
                </span>
                <Button
                  variant={variant}
                  size="sm"
                  onClick={() => runStep(step)}
                >
                  {step.cta}
                  <ChevronRightIcon size={10} aria-hidden="true" />
                </Button>
              </div>
            </li>
          )
        })}
      </ol>

      <FrameworkManagerDialog
        open={frameworkImportOpen}
        onClose={() => setFrameworkImportOpen(false)}
        applier={onboardingApplier}
        currentState={facts.framework ? 'full' : 'none'}
        // The onboarding step's intent is "import the framework" — open with
        // Full pre-selected so the primary button reads "Import framework" and
        // one click imports, rather than landing on the no-op current state.
        initialTarget="full"
        onApplied={onFrameworkImported}
      />
    </section>
  )
}
