import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { act, cleanup, renderHook } from '@testing-library/react'
import type { ReactNode } from 'react'
import { askBeforeLeaving, useLeaveGuard } from '@admin/lib/routing'
import { ConfirmDeleteProvider } from '@admin/shared/dialogs/ConfirmDeleteDialog'
import { useBroadcastDraft } from '@admin/pages/email/campaigns/useBroadcastDraft'
import type { CmsBroadcast } from '@core/persistence'

const BROADCAST: CmsBroadcast = {
  id: 'b1', name: 'News', subject: '', format: 'text', status: 'draft', timing: { mode: 'now' }, sendAt: null, startedAt: null, finishedAt: null,
  lastError: null, updatedAt: '2026-01-01T00:00:00.000Z', revision: 1, audience: { match: 'all', conditions: [] }, purpose: 'marketing',
  stats: { recipients: 0, waiting: 0, sent: 0, failed: 0, skipped: 0, clicked: 0, bounced: 0, complained: 0, unsubscribed: 0, problems: 0 },
  content: { format: 'text', subject: '', preheader: '', body: '', design: null, fromAddress: '', fromName: '', replyTo: '' },
}
const wrapper = ({ children }: { children: ReactNode }) => <ConfirmDeleteProvider>{children}</ConfirmDeleteProvider>
const realFetch = globalThis.fetch

describe('a broadcast draft', () => {
  let answers: number[]
  const calls: number[] = []
  beforeEach(() => {
    calls.length = 0
    const server = mock(async (_url: unknown, init?: RequestInit) => {
      const { revision } = JSON.parse(String(init?.body)) as { revision: number }
      calls.push(revision)
      const status = answers.shift() ?? 200
      const body = status === 200 ? { broadcast: { ...BROADCAST, revision: revision + 1 } } : { error: 'It was changed somewhere else' }
      return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
    })
    globalThis.fetch = server as unknown as typeof fetch
  })
  afterEach(() => {
    cleanup()
    globalThis.fetch = realFetch
  })
  const open = () => renderHook(() => useBroadcastDraft(BROADCAST), { wrapper }).result

  it('is saved before the author gets away', async () => {
    answers = []
    const draft = open()
    act(() => draft.current.change({ name: 'Changed' }))
    const left = mock(() => {})
    await act(async () => {
      askBeforeLeaving(left)
      expect(left).not.toHaveBeenCalled()
      await Bun.sleep(20)
    })
    expect([left.mock.calls.length, calls, draft.current.save.status]).toEqual([1, [1], 'saved'])
  })

  it('stops saving once somebody else changed it, and asks before leaving', async () => {
    answers = [409]
    const draft = open()
    act(() => draft.current.change({ name: 'Mine' }))
    await act(async () => { expect(await draft.current.flush()).toBeNull() })
    act(() => draft.current.change({ name: 'Mine again' }))
    await act(async () => { await Bun.sleep(1000) })
    expect([calls, draft.current.save.status, draft.current.draft.name]).toEqual([[1], 'conflict', 'Mine again'])
    const left = mock(() => {})
    await act(async () => { askBeforeLeaving(left); await Bun.sleep(20) })
    expect(left).not.toHaveBeenCalled()
    expect(document.body.textContent).toContain('Leave without saving?')
  })
})

describe('the leave guard', () => {
  afterEach(cleanup)
  it('asks while there is something to lose, and not after', () => {
    const asked = mock((leave: () => void) => leave())
    const { rerender } = renderHook(({ dirty }) => useLeaveGuard(dirty, asked), { initialProps: { dirty: false } })
    const go = mock(() => {})
    askBeforeLeaving(go)
    rerender({ dirty: true })
    askBeforeLeaving(go)
    rerender({ dirty: false })
    askBeforeLeaving(go)
    expect([asked.mock.calls.length, go.mock.calls.length]).toEqual([1, 3])
  })
})
