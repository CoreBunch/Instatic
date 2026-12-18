import { useEffect } from 'react'
import type { CmsPublicSite } from '@core/persistence/auth'

/**
 * Browser-tab identity for the admin.
 *
 * `index.html` ships `<title>Instatic</title>` and the Instatic `/favicon.svg`.
 * Once the install has a site identity (the same `{ name, faviconUrl }` the
 * pre-auth brand row already renders), the tab should say whose admin it is:
 * operators with several installs open side by side can tell them apart, and
 * the people they hand a login to see their own site, not the product name.
 * With no identity set, the shipped defaults stay, so a fresh clone still
 * looks like itself.
 */
export function adminDocumentTitle(name: string | null): string | null {
  const trimmed = name?.trim()
  return trimmed ? `${trimmed} · Admin` : null
}

export function applyAdminDocumentIdentity(doc: Document, site: CmsPublicSite): void {
  const title = adminDocumentTitle(site.name)
  if (title && doc.title !== title) doc.title = title
  if (!site.faviconUrl) return
  for (const link of doc.querySelectorAll<HTMLLinkElement>('link[rel~="icon"]')) {
    if (link.getAttribute('href') === site.faviconUrl) continue
    link.removeAttribute('type')
    link.setAttribute('href', site.faviconUrl)
  }
}

export function useAdminDocumentIdentity(site: CmsPublicSite): void {
  const { name, faviconUrl } = site
  useEffect(() => {
    applyAdminDocumentIdentity(document, { name, faviconUrl })
  }, [name, faviconUrl])
}
