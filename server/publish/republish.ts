/**
 * Background republish primitives.
 *
 * `republishAllPages` backs the plugin API call `api.cms.content.republishAll()`
 * (host handler `handleContentRepublishAll` in
 * `server/plugins/host/handlers/content.ts`). It drives the full published-HTML
 * pipeline (publish.before → publish.html filter → publish.after) for already-
 * published pages, without writing a new snapshot. The side-effects — hook
 * listeners and filter handlers firing — are the whole point.
 *
 * Background republishes skip template documents, which have no standalone
 * public route. Directly routable pages use their public permalink as the
 * synthetic URL so `{route.*}` bindings match a visitor render. The `path`
 * a filter is handed does not come from that URL: the renderer derives it
 * from the page itself.
 */

import type { DbClient } from '../db/client'
import { buildPageFrame, isTemplatePage } from '@core/templates'
import { getPublishedPageSnapshotById } from '../repositories/publish'
import { renderPublishedSnapshot } from './publicRenderer'
import { getAccessIndex, pageAudience } from './accessGate'
import { getPublishVersion } from './publishState'
import { applyPublishedHtmlPipeline } from './publishedHtmlPipeline'

// ---------------------------------------------------------------------------
// Typed error — callers can distinguish "page not found / not published" from
// transient failures.
// ---------------------------------------------------------------------------

class PageNotPublishedError extends Error {
  readonly pageId: string
  constructor(pageId: string) {
    super(`Page "${pageId}" is not currently published`)
    this.name = 'PageNotPublishedError'
    this.pageId = pageId
  }
}

// ---------------------------------------------------------------------------
// Republish helpers
// ---------------------------------------------------------------------------

/**
 * Re-run the full publish pipeline for a single page that is already in the
 * `published` state. Discards the rendered HTML — the sole purpose is to
 * fire plugin hook listeners and filters so their side-effects are applied to
 * a page that was published before the plugin was activated.
 *
 * Returns `false` for a published template document because templates only
 * wrap public routes and must not be presented to plugins as standalone
 * public pages.
 *
 * Throws `PageNotPublishedError` if the page is not found or is not currently
 * published.
 */
async function republishSinglePage(db: DbClient, pageId: string): Promise<boolean> {
  // Typed read through the publish repository — the snapshot column is parsed
  // by the DbClient (`*_json` auto-parse) and typed as `PublishedPageSnapshot`,
  // so there is no boundary cast here.
  const snapshot = await getPublishedPageSnapshotById(db, pageId)
  if (!snapshot) {
    throw new PageNotPublishedError(pageId)
  }

  const page = snapshot.site.pages.find((candidate) => candidate.id === snapshot.pageRowId)
  if (!page) {
    throw new PageNotPublishedError(pageId)
  }
  if (isTemplatePage(page)) {
    return false
  }
  const syntheticUrl = new URL(buildPageFrame(page).permalink, 'http://localhost')

  // Drive the full pipeline (publish.before → frontend.assets injection →
  // publish.html filter → publish.after). The returned HTML is discarded —
  // the side-effects are what the caller actually needs (lets plugins
  // catch up on pages published before they were activated).
  const rendered = await renderPublishedSnapshot(snapshot, { db, url: syntheticUrl })
  // A page behind an access rule is not public HTML: only plugins that may
  // read members get to filter it, as when it is rendered for a member. The
  // rules are the ones the public router applies (an entry template takes
  // the rules of the tables it renders).
  const accessIndex = await getAccessIndex(db, getPublishVersion())
  await applyPublishedHtmlPipeline(rendered, db, pageAudience(accessIndex, page))
  return true
}

/**
 * Republish every currently-published, directly routable page. Template
 * documents are intentionally skipped because they do not have standalone
 * public paths. Returns the total count republished.
 *
 * Errors for individual pages are logged and do not abort the batch — the
 * count reflects pages that completed without error.
 */
export async function republishAllPages(db: DbClient): Promise<number> {
  const { rows } = await db<{ id: string }>`
    select id
    from data_rows
    where branch_id = 'main'
      and table_id = 'pages'
      and status = 'published'
      and deleted_at is null
    order by created_at asc
  `
  const results = await Promise.allSettled(rows.map(row => republishSinglePage(db, row.id)))
  let count = 0
  for (const [i, result] of results.entries()) {
    if (result.status === 'fulfilled') {
      if (result.value) count++
    } else {
      console.error(`[publish:republish] republishSinglePage("${rows[i].id}") threw:`, result.reason)
    }
  }
  return count
}
