import { renderMailContent, type MailContent, type RenderedMailContent } from '@core/mail'

/**
 * An email rendered to look at in the admin.
 *
 * Its HTML leaves out the subject and the preview text. An email carries both
 * where its reader does not see them, and a frame loads again whenever its
 * HTML changes, so typing a subject would flash an email that looks the same.
 *
 * Pictures of the site come from where the admin is open: the public address
 * the email itself uses may not lead anywhere yet, or not from here.
 */
export function renderPreview(content: MailContent, options: Parameters<typeof renderMailContent>[1]): RenderedMailContent {
  const rendered = renderMailContent(content, options)
  const { html } = renderMailContent({ ...content, subject: '', preheader: '' }, options)
  const site = options.values['site.url']?.replace(/\/+$/, '')
  return { ...rendered, html: site ? html.replaceAll(`src="${site}/`, `src="${window.location.origin}/`) : html }
}
