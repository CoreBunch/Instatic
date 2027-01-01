/** A connected provider whose server-seeded docs stay unsynced until the test releases them. */
import * as Y from 'yjs'
import { Awareness } from 'y-protocols/awareness'
import { encodeCollabDocId, MAIN_SITE_DOC_ID, seedPageDoc, seedSiteDoc } from '@core/collab'
import type { CollabProvider, BoundCollabDoc } from '@site/collab/collabProvider'
import type { makeSite } from '../fixtures'

export function seededProvider(site: ReturnType<typeof makeSite>) {
  const presence = new Y.Doc()
  const awareness = new Awareness(presence)
  const bound = new Map<string, BoundCollabDoc>()
  const releases: Array<() => void> = []
  const provider: CollabProvider = {
    bind(id) {
      const existing = bound.get(id)
      if (existing) return existing
      const doc = new Y.Doc()
      if (id === MAIN_SITE_DOC_ID) seedSiteDoc(doc, site)
      else {
        const page = site.pages.find((p) => pageId(p.id) === id)
        if (page) seedPageDoc(doc, page)
      }
      let release = () => {}
      const whenSynced = new Promise<void>((resolve) => { release = resolve })
      const entry = { doc, synced: false, whenSynced }
      bound.set(id, entry)
      releases.push(() => { entry.synced = true; release() })
      return entry
    },
    unbind(id) { bound.get(id)?.doc.destroy(); bound.delete(id) },
    awareness,
    status: () => 'connected',
    canSend: () => true,
    reconnectNow() {},
    reopen() {},
    onStatus: () => () => {},
    onReset: () => () => {},
    destroy() {
      for (const entry of bound.values()) entry.doc.destroy()
      awareness.destroy()
      presence.destroy()
    },
  }
  return { provider, releaseAll: () => { for (const release of releases) release() } }
}

export function pageId(id: string) {
  return encodeCollabDocId({ kind: 'page', branchId: 'main', rowId: id })
}
