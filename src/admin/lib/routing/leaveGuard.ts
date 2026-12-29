/**
 * Asking before unsaved work is left behind.
 *
 * A form with changes puts up a guard (`useLeaveGuard`). Whatever would take
 * the person away from it (a link or `navigate`, the browser's back button, a
 * tab or a list on the same page) goes through `askBeforeLeaving`, and the
 * guard decides when, or whether, to carry on. Closing the window shows the
 * browser's own question, the only one it allows.
 */
import { useEffect, useEffectEvent } from 'react'

/** Call `leave` once it is fine to go. Not calling it stays. */
export type LeaveGuard = (leave: () => void) => void

const guards = new Set<LeaveGuard>()

/** One question covers the page: with several forms changed, the last one asks for all of them. */
export function askBeforeLeaving(leave: () => void): void {
  const asking = [...guards].at(-1)
  if (!asking) return leave()
  asking(() => {
    // Answered: whatever `leave` does next is not asked about again.
    guards.clear()
    leave()
  })
}

/** Guard this form for as long as `active`. */
export function useLeaveGuard(active: boolean, onLeave: LeaveGuard): void {
  const ask = useEffectEvent(onLeave)
  useEffect(() => {
    if (!active) return
    const own: LeaveGuard = (leave) => ask(leave)
    guards.add(own)
    const here = window.location.href
    const onUnload = (event: BeforeUnloadEvent) => event.preventDefault()
    // By now the browser has gone back. Return, ask, and go again when the answer is yes.
    const onBack = (event: PopStateEvent) => {
      if (!guards.has(own)) return
      event.stopImmediatePropagation()
      window.history.pushState(null, '', here)
      askBeforeLeaving(() => window.history.back())
    }
    window.addEventListener('beforeunload', onUnload)
    window.addEventListener('popstate', onBack, { capture: true })
    return () => {
      guards.delete(own)
      window.removeEventListener('beforeunload', onUnload)
      window.removeEventListener('popstate', onBack, { capture: true })
    }
  }, [active])
}
