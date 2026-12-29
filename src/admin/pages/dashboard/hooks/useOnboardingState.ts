/**
 * useOnboardingState: the five facts the dashboard's setup guide is built on.
 *
 *   - Framework: done once `site.settings.framework` is populated.
 *   - Home page: setup seeds one empty, unpublished Home page. Done once at
 *     least one page is published (the dashboard `pages` stats `published`
 *     count). Publishing is the signal because it is what puts the site on
 *     the frontend, and it completes for a one-page site as well as for an
 *     imported one.
 *   - Email: done once mail is really being sent (`mode === 'send'`: a default
 *     connector and a sender address). Password reset and invitations need it.
 *   - Team: done when more than the owner is in the users list.
 *   - Plugin: done when any plugin is installed.
 *
 * The guide is for whoever sets the site up, so the lookups only run for a
 * user who can act on every step (`canRunOnboarding`).
 *
 * Reads run concurrently in `Promise.allSettled`, so the panel's first paint
 * costs one round trip, and each soft-fails on its own: a broken endpoint
 * leaves its step undone instead of bricking the dashboard.
 */
import type { Static } from '@core/utils/typeboxHelpers'
import type { SiteDocument } from '@core/page-tree'
import type { CmsCurrentUser } from '@core/persistence'
import type { MailDeliveryMode } from '@core/mail'
import { canChangeMailDelivery, hasCapability } from '@admin/access'
import { useAsyncResource } from '@admin/lib/useAsyncResource'
import { cmsAdapter } from '@core/persistence/cms'
import { getCmsMailOverview } from '@core/persistence/cmsMail'
import { listCmsPlugins } from '@core/persistence/cmsPlugins'
import { listCmsUsers } from '@core/persistence/cmsUsers'
import { DashboardPagesStatsSchema, fetchDashboardEndpoint } from './useDashboardStats'

/** The setup steps, in the order the guide lists them. */
export const ONBOARDING_STEP_IDS = ['framework', 'homePage', 'email', 'team', 'plugin'] as const
export type OnboardingStepId = typeof ONBOARDING_STEP_IDS[number]

export type OnboardingFacts = { loading: boolean } & Record<OnboardingStepId, boolean>

const INITIAL: OnboardingFacts = {
  loading: true,
  framework: false,
  homePage: false,
  email: false,
  team: false,
  plugin: false,
}

/**
 * Whether the setup guide applies to this user: every step must be something
 * they can do, so the guide never points at something closed to them. Setting
 * up email is the owner's, so the guide is too.
 */
export function canRunOnboarding(user: CmsCurrentUser): boolean {
  return hasCapability(user, 'site.structure.edit')
    && canChangeMailDelivery(user)
    && hasCapability(user, 'users.manage')
    && hasCapability(user, 'plugins.install')
}

/** The raw lookups `deriveOnboardingFacts` turns into step facts. Each is `undefined` when its read failed. */
export interface OnboardingLookups {
  site: SiteDocument | undefined
  pagesStats: Static<typeof DashboardPagesStatsSchema> | undefined
  mailMode: MailDeliveryMode | undefined
  userCount: number | undefined
  pluginCount: number | undefined
}

/** Pure mapping from lookups to step facts, so the rules are testable without the network. */
export function deriveOnboardingFacts(lookups: OnboardingLookups): OnboardingFacts {
  const { site, pagesStats, mailMode, userCount, pluginCount } = lookups
  return {
    loading: false,
    framework: Boolean(site?.settings?.framework),
    homePage: (pagesStats?.published ?? 0) >= 1,
    email: mailMode === 'send',
    team: (userCount ?? 0) > 1,
    plugin: (pluginCount ?? 0) > 0,
  }
}

export interface OnboardingStateResult {
  facts: OnboardingFacts
  /** Re-run the live CMS lookups (e.g. after importing the framework). */
  refresh: () => void
}

/** @param enabled false for a user the guide does not apply to: nothing is fetched. */
export function useOnboardingState(enabled: boolean): OnboardingStateResult {
  // `Promise.allSettled` never rejects: each individual failure soft-fails to
  // `undefined` so a broken endpoint doesn't brick the dashboard.
  const { data, refresh } = useAsyncResource<OnboardingFacts>(async (signal) => {
    if (!enabled) return INITIAL
    const [siteResult, pagesResult, mailResult, usersResult, pluginsResult] = await Promise.allSettled([
      cmsAdapter.loadSite('default'),
      fetchDashboardEndpoint('pages', DashboardPagesStatsSchema, signal),
      getCmsMailOverview(signal),
      listCmsUsers({ signal }),
      listCmsPlugins(),
    ])

    return deriveOnboardingFacts({
      site: siteResult.status === 'fulfilled' ? siteResult.value?.site : undefined,
      pagesStats: pagesResult.status === 'fulfilled' ? pagesResult.value : undefined,
      mailMode: mailResult.status === 'fulfilled' ? mailResult.value.mode : undefined,
      userCount: usersResult.status === 'fulfilled' ? usersResult.value.matching : undefined,
      pluginCount: pluginsResult.status === 'fulfilled' ? pluginsResult.value.plugins.length : undefined,
    })
  }, [enabled])

  return { facts: data ?? INITIAL, refresh }
}
