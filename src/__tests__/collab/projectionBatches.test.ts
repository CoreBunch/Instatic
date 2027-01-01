import { afterEach, expect, it } from 'bun:test'
import '@modules/base'
import { metaMap } from '@core/collab'
import { connectCollabProvider, disconnectCollabProvider } from '@site/store/slices/site/collabBinding'
import { whenCollabWritable } from '@site/store/slices/site/collabWriteGate'
import { clearCollabBlockNotice } from '@site/store/slices/site/collabNotices'
import { useEditorStore } from '@site/store/store'
import { makePage, makeSite } from '../fixtures'
import { pageId, seededProvider } from './seededProvider'

afterEach(() => {
  disconnectCollabProvider()
  useEditorStore.getState().clearSite()
  clearCollabBlockNotice()
})

it('commits an initial row burst once and opens writes only after its projection', async () => {
  const pages = Array.from({ length: 30 }, (_, i) => makePage({ id: `page-${i}`, slug: `page-${i}` }))
  const site = makeSite({ pages })
  useEditorStore.getState().loadSite(site)
  const { provider, releaseAll } = seededProvider(makeSite({
    pages: pages.map((p, i) => ({ ...p, title: `Server ${i}` })),
  }))
  connectCollabProvider(provider)
  let changes = 0
  const off = useEditorStore.subscribe((next, previous) => {
    if (next.site !== previous.site) changes++
  })
  try {
    releaseAll()
    await Promise.resolve()
    expect(await whenCollabWritable(1)).toBe(false)
    useEditorStore.getState().updateSiteName('Premature write')
    expect(useEditorStore.getState().site!.name).toBe(site.name)
    expect(await whenCollabWritable()).toBe(true)
    expect(changes).toBe(1)
    expect(useEditorStore.getState().site!.pages.map((p) => p.title)).toEqual(
      pages.map((_p, i) => `Server ${i}`),
    )
    // After startup a live peer edit still projects in the next microtask.
    metaMap(provider.bind(pageId(pages[0].id)).doc).set('title', 'Live edit')
    await Promise.resolve()
    expect(useEditorStore.getState().site!.pages[0].title).toBe('Live edit')
    expect(changes).toBe(2)
  } finally {
    off()
  }
})
