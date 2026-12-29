import { useAsyncResource } from '@admin/lib/useAsyncResource'
import { useDebouncedValue } from '@admin/lib/useDebouncedValue'
import { audienceProblem, type Audience, type AudienceCount, type CampaignPurpose, type BroadcastTiming } from '@core/mail'
import { countCmsAudience } from '@core/persistence'

/** How many were left out only because nobody ever asked them. */
export const unaskedIn = (count: AudienceCount) => count.excluded.find((entry) => entry.reason === 'not_asked')?.count ?? 0

/** Count an audience as it is edited. `count` stays the last known one while a new one is on its way. */
export function useAudienceCount(audience: Audience, purpose: CampaignPurpose, timing?: BroadcastTiming) {
  const problem = audienceProblem(audience)
  const wanted: Parameters<typeof countCmsAudience>[0] = {
    audience, purpose, ...(timing?.mode === 'smart' ? { smart: { at: timing.at, windowHours: timing.windowHours } } : {}),
  }
  const settled = useDebouncedValue(wanted, 300)
  const key = JSON.stringify(settled)
  const { data, loading, error, refresh } = useAsyncResource(
    async (signal) => (problem ? null : countCmsAudience(settled, signal)),
    [key, problem],
    { fallbackError: 'Could not count the members.' },
  )
  return { count: data, counting: loading || key !== JSON.stringify(wanted), error: problem ?? error, refresh }
}
