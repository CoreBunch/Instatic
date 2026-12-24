/** When a broadcast goes, checked and in words. */
import type { AudienceCount, BroadcastTiming } from '@core/mail'

/** Who is written to when, in one sentence. */
export function smartSentence(count: AudienceCount): string {
  const { personal, site, fixed } = count.timing
  const parts = [
    personal > 0 ? `${personal.toLocaleString()} at their own usual hour` : null,
    site > 0 ? `${site.toLocaleString()} at your site’s busiest hour, as they have not visited enough to have their own` : null,
    fixed > 0 ? `${fixed.toLocaleString()} at the start, as too little is known yet` : null,
  ].filter((part) => part !== null)
  return parts.length === 0 ? 'Nobody to send to yet.' : `${parts.join('. ')}.`
}

export function timingProblem(timing: BroadcastTiming): string | null {
  const at = timing.mode === 'now' ? null : timing.at
  return at !== null && Date.parse(at) < Date.now() ? 'The chosen time has passed. Pick a later one.' : null
}
