import type { StaticDeploySettings } from '@core/staticDeploy'
import { publishedSnapshot } from './snapshot'

// A full publish flips slots, but a single-row publish can replace files
// within the current slot. Wait for a stable inventory in either case.
export function watchPublishedSite(
  uploadsDir: string,
  settings: StaticDeploySettings,
  busy: () => boolean,
  run: (signature: string) => Promise<boolean>,
  onError: (error: unknown) => void,
) {
  let stopped = false
  let timer: ReturnType<typeof setTimeout>
  let observed = ''
  let applied = ''
  let stableAt = 0
  let retryAt = 0
  const interval = settings.poll_seconds * 1000

  async function poll() {
    let delay = interval
    try {
      if (busy()) return
      const signature = await publishedSnapshot(uploadsDir)
      if (stopped || busy()) return
      const now = performance.now()
      if (signature !== observed) {
        observed = signature
        stableAt = now + settings.settle_seconds * 1000
        retryAt = 0
      }
      if (signature === applied) return
      const wait = Math.max(stableAt, retryAt) - now
      if (wait > 0) delay = Math.min(interval, wait)
      else if (await run(signature)) applied = signature
      else {
        retryAt = performance.now() + 60_000
        delay = Math.min(interval, 60_000)
      }
    } catch (error) {
      if (!stopped && !busy()) onError(error)
      observed = ''
    } finally {
      if (!stopped) timer = setTimeout(poll, delay)
    }
  }

  timer = setTimeout(poll, 0)
  return () => {
    stopped = true
    clearTimeout(timer)
  }
}
