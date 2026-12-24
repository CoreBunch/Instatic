import { useAsyncResource } from '@admin/lib/useAsyncResource'
import { useDebouncedValue } from '@admin/lib/useDebouncedValue'
import { audienceProblem, type Audience, type AutomationPurpose, type BroadcastTiming } from '@core/mail'
import { countCmsAudience } from '@core/persistence'

/** Count an audience as it is edited. `count` stays the last known one while a new one is on its way. */
export function useAudienceCount(audience: Audience, purpose: AutomationPurpose, timing?: BroadcastTiming) {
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
  return { count: data, counting: loading || key !== JSON.stringify(wanted), error: problem ?? error, retry: !problem && error ? refresh : undefined }
}
