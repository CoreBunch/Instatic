/**
 * The site editor's canvas edits a site, so an email opened in it is dressed
 * up as one: a site with a single page, the email's own classes, two widths,
 * and the stylesheet and ready-made sections every email shares. Only the
 * tree and the classes are the email's: those are what comes back out.
 */
import { nanoid } from 'nanoid'
import {
  MAIL_DESIGN_VERSION,
  MAIL_MOBILE_CONTEXT,
  MAIL_MOBILE_QUERY,
  mailBlockLayouts,
  mailCanvasCss,
  type MailDesign,
  type MailDesignPurpose,
} from '@core/mail'
import type { SiteDocument } from '@core/page-tree'
import { createDefaultSiteDocument } from '@site/store/slices/site/defaults'

const DESKTOP_WIDTH = 680
const PHONE_WIDTH = 375

export function siteFromMailDesign(design: MailDesign, siteName: string, purpose: MailDesignPurpose): SiteDocument {
  const site = createDefaultSiteDocument(siteName)
  const now = Date.now()
  return {
    ...site,
    pages: [{
      ...site.pages[0],
      rootNodeId: design.tree.rootNodeId,
      // The store freezes and re-indexes what it is given: the host keeps its own copy.
      nodes: structuredClone(design.tree.nodes),
    }],
    styleRules: structuredClone(design.styleRules),
    breakpoints: [
      // `desktop` is the width the base styles belong to.
      { id: 'desktop', label: 'Desktop', width: DESKTOP_WIDTH, mediaQuery: `(max-width: ${DESKTOP_WIDTH}px)`, icon: 'monitor' },
      { id: MAIL_MOBILE_CONTEXT, label: 'Phone', width: PHONE_WIDTH, mediaQuery: MAIL_MOBILE_QUERY, icon: 'smartphone' },
    ],
    files: [{ id: nanoid(), path: 'src/styles/email.css', type: 'style', content: mailCanvasCss(), createdAt: now, updatedAt: now }],
    layouts: mailBlockLayouts(purpose, nanoid),
  }
}

export function mailDesignFromSite(site: SiteDocument): MailDesign {
  const [page] = site.pages
  return {
    version: MAIL_DESIGN_VERSION,
    tree: { rootNodeId: page.rootNodeId, nodes: page.nodes },
    styleRules: site.styleRules,
  }
}
