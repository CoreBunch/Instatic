/**
 * A broadcast while it is written. Changes save themselves shortly after the
 * author pauses, one save at a time, each naming the version it was made from:
 * a save from a stale copy is refused by the server and the author is told,
 * rather than one of two people losing their work. From then on nothing is
 * saved until they have chosen.
 */
import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { useLeaveGuard } from '@admin/lib/routing'
import { useConfirmAction } from '@admin/shared/dialogs/ConfirmDeleteDialog'
import { ApiError } from '@core/http'
import type { Audience, BroadcastTiming, CampaignPurpose, MailContent } from '@core/mail'
import { saveCmsBroadcast, type CmsBroadcast } from '@core/persistence'
import { getErrorMessage } from '@core/utils/errorMessage'

export interface BroadcastDraft {
  name: string
  content: MailContent
  audience: Audience
  purpose: CampaignPurpose
  timing: BroadcastTiming
}

export type SaveState = { status: 'saved' | 'unsaved' | 'saving' } | { status: 'failed' | 'conflict'; message: string }

const SAVE_DELAY_MS = 900

export function useBroadcastDraft(broadcast: CmsBroadcast) {
  const [draft, setDraft] = useState<BroadcastDraft>({
    name: broadcast.name, content: broadcast.content, audience: broadcast.audience, purpose: broadcast.purpose, timing: broadcast.timing,
  })
  const [save, setSave] = useState<SaveState>({ status: 'saved' })
  const confirmAction = useConfirmAction()
  const latest = useRef(draft)
  const revision = useRef(broadcast.revision)
  const dirty = useRef(false)
  const refused = useRef(false)
  const running = useRef<Promise<boolean> | null>(null)
  const timer = useRef<number | undefined>(undefined)

  async function saveAll(): Promise<boolean> {
    while (dirty.current) {
      dirty.current = false
      setSave({ status: 'saving' })
      try {
        const { name, ...rest } = latest.current
        const saved = await saveCmsBroadcast(broadcast.id, { ...rest, name: name.trim() || 'Untitled broadcast', revision: revision.current })
        revision.current = saved.revision
      } catch (err) {
        dirty.current = true
        refused.current = err instanceof ApiError && err.status === 409
        console.error('[useBroadcastDraft] save failed:', err)
        setSave({
          status: refused.current ? 'conflict' : 'failed',
          message: getErrorMessage(err, 'The broadcast could not be saved'),
        })
        return false
      }
    }
    setSave({ status: 'saved' })
    return true
  }

  /** Save what is unsaved now. Resolves to the saved revision, or null when it could not be saved. */
  async function flush(): Promise<number | null> {
    window.clearTimeout(timer.current)
    if (refused.current) return null
    running.current ??= saveAll().finally(() => { running.current = null })
    return (await running.current) && !dirty.current ? revision.current : null
  }

  function change(patch: Partial<BroadcastDraft>) {
    latest.current = { ...latest.current, ...patch }
    dirty.current = true
    setDraft(latest.current)
    if (refused.current) return
    setSave({ status: 'unsaved' })
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => void flush(), SAVE_DELAY_MS)
  }

  // Leaving waits for the last second's typing to be saved, and asks when it cannot be.
  useLeaveGuard(save.status !== 'saved', (leave) => {
    void flush().then((saved) => {
      if (saved !== null) return leave()
      confirmAction({ title: 'Leave without saving?', description: 'Your last changes could not be saved and are lost if you leave.', confirmLabel: 'Leave', commit: leave })
    })
  })

  // Taken away without being asked, a last try is still worth it.
  const leave = useEffectEvent(() => {
    if (dirty.current) void flush()
  })
  useEffect(() => () => leave(), [])

  return { draft, change, flush, save }
}
