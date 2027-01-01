/**
 * Publish button after the editor opens (issue #927).
 *
 * The first collab sync replaces the store's `site` without an edit. The
 * button must still show a published draft as Published, whichever of the
 * sync and the status answer comes first, and must never hide a real edit.
 */
import { afterEach, beforeEach, expect, it } from 'bun:test'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import '@modules/base'
import { connectCollabProvider, disconnectCollabProvider } from '@site/store/slices/site/collabBinding'
import { whenCollabWritable } from '@site/store/slices/site/collabWriteGate'
import { clearCollabBlockNotice } from '@site/store/slices/site/collabNotices'
import { PublishButton } from '@site/toolbar/PublishButton'
import { StepUpProvider } from '@admin/shared/StepUp'
import { useEditorStore } from '@site/store/store'
import { metaMap } from '@core/collab'
import type { PersistenceSaveStatus } from '@site/hooks/usePersistence'
import { pageId, seededProvider } from '../collab/seededProvider'
import { makePage, makeSite } from '../fixtures'

const SYNCED: PersistenceSaveStatus = { state: 'synced' }
const originalFetch = globalThis.fetch
let answers: Array<(matches: boolean) => void> = []
/** Ends the publish requests that the server is still working on. */
let publishes: Array<() => void> = []

beforeEach(() => {
  answers = []
  publishes = []
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = input instanceof Request ? input.url : String(input)
    if (url.endsWith('/admin/api/cms/publish')) {
      await new Promise<void>((resolve) => { publishes.push(resolve) })
      return Response.json({ publishedPages: 1 })
    }
    if (!url.endsWith('/admin/api/cms/publish/status')) return Response.json({ error: 'not found' }, { status: 404 })
    const draftMatchesPublished = await new Promise<boolean>((resolve) => { answers.push(resolve) })
    return Response.json({ hasPublishedVersion: true, draftMatchesPublished, draftPages: 1, publishedPages: 1 })
  }) as typeof fetch
})

afterEach(() => {
  cleanup()
  disconnectCollabProvider()
  useEditorStore.getState().clearSite()
  clearCollabBlockNotice()
  globalThis.fetch = originalFetch
})

const button = () => screen.getByTestId('toolbar-publish-btn')
const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 20)))

async function answer(matches: boolean) {
  await waitFor(() => expect(answers.length).toBeGreaterThan(0))
  answers.shift()!(matches)
  await settle()
}

/** An opened editor whose docs are still syncing, like right after a reload. */
function openEditor() {
  const page = makePage({ id: 'home', slug: 'index', title: 'Home' })
  useEditorStore.getState().loadSite(makeSite({ pages: [page] }))
  const seeded = seededProvider(makeSite({ pages: [{ ...page, title: 'Home from the server' }] }))
  const toolbar = (saveStatus: PersistenceSaveStatus) => (
    <StepUpProvider><PublishButton saveStatus={saveStatus} /></StepUpProvider>
  )
  const view = render(toolbar({ state: 'connecting' }))
  connectCollabProvider(seeded.provider)
  view.rerender(toolbar(SYNCED))
  return {
    ...seeded,
    setStatus: (saveStatus: PersistenceSaveStatus) => view.rerender(toolbar(saveStatus)),
    sync: () => act(async () => {
      seeded.releaseAll()
      expect(await whenCollabWritable()).toBe(true)
    }),
  }
}

it('shows Published after the first sync replaced the site', async () => {
  const { sync } = openEditor()
  await settle()
  // Whatever was already asked before the sync is answered before it ends.
  for (const give of answers.splice(0)) give(true)
  await settle()
  const before = useEditorStore.getState().site
  await sync()
  expect(useEditorStore.getState().site).not.toBe(before)
  for (const give of answers.splice(0)) give(true)
  await waitFor(() => expect(button().textContent).toBe('Published'))
  await settle()
  expect(button().textContent).toBe('Published')
})

it('stays on Publish when the draft differs', async () => {
  const { sync } = openEditor()
  await sync()
  await answer(false)
  expect(button().textContent).toBe('Publish')
})

it('keeps an own edit visible when it was made before the answer arrived', async () => {
  const { sync } = openEditor()
  await sync()
  await waitFor(() => expect(answers.length).toBe(1))
  act(() => useEditorStore.getState().updateSiteName('Edited meanwhile'))
  await answer(true)
  expect(button().textContent).toBe('Publish')
})

it('keeps an edit by someone else visible when it arrives before the answer', async () => {
  const { sync, provider } = openEditor()
  await sync()
  await waitFor(() => expect(answers.length).toBe(1))
  await act(async () => { metaMap(provider.bind(pageId('home')).doc).set('title', 'Edited by a peer') })
  await answer(true)
  expect(button().textContent).toBe('Publish')
})

it('returns to Publish on the first edit, and a reconnect does not undo that', async () => {
  const { sync, setStatus } = openEditor()
  await sync()
  await answer(true)
  expect(button().textContent).toBe('Published')
  act(() => useEditorStore.getState().updateSiteName('Edited'))
  await waitFor(() => expect(button().textContent).toBe('Publish'))
  setStatus({ state: 'offline', message: 'Reconnecting' })
  setStatus(SYNCED)
  await settle()
  expect(answers).toHaveLength(0)
  expect(button().textContent).toBe('Publish')
})

it('asks again when the connection dropped before the answer', async () => {
  const { sync, setStatus } = openEditor()
  await sync()
  await waitFor(() => expect(answers.length).toBe(1))
  setStatus({ state: 'offline', message: 'Reconnecting' })
  await answer(true)
  expect(button().textContent).toBe('Publish')
  setStatus(SYNCED)
  await answer(true)
  expect(button().textContent).toBe('Published')
})

it('returns to Publish after a publish that an edit was too late for', async () => {
  const { sync } = openEditor()
  await sync()
  await answer(false)
  fireEvent.click(button())
  await waitFor(() => expect(publishes).toHaveLength(1))
  act(() => useEditorStore.getState().updateSiteName('Edited while publishing'))
  publishes[0]!()
  await waitFor(() => expect(button().textContent).toBe('Publish'))
})

it('can publish again while the draft is published', async () => {
  const { sync } = openEditor()
  await sync()
  await answer(true)
  expect(button().getAttribute('aria-disabled')).toBe('true')
  fireEvent.click(screen.getByTestId('toolbar-publish-actions-trigger'))
  fireEvent.click(await screen.findByTestId('toolbar-publish-again-action'))
  await waitFor(() => expect(publishes).toHaveLength(1))
  expect(button().textContent).toBe('Publishing')
  publishes[0]!()
  await waitFor(() => expect(button().textContent).toBe('Published'))
})
