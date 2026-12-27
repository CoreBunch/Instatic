import { renderMailContent, type MailContent, type RenderedMailContent } from '@core/mail'

/**
 * An email rendered to look at in the admin. Pictures of the site come from
 * where the admin is open: the public address the email itself uses may not
 * lead anywhere yet, or not from here.
 */
export function renderPreview(content: MailContent, options: Parameters<typeof renderMailContent>[1]): RenderedMailContent {
  const rendered = renderMailContent(content, options)
  const site = options.values['site.url']?.replace(/\/+$/, '')
  if (!site) return rendered
  return { ...rendered, html: rendered.html.replaceAll(`src="${site}/`, `src="${window.location.origin}/`) }
}
