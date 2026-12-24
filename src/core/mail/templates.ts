/**
 * Renders an email template and its values into a subject, a plain-text body
 * and an HTML body.
 *
 * A template is a subject line and a Markdown body. Both may contain
 * `{name}` variables. The same renderer runs on the server (to send) and in
 * the admin (the live preview), so what an owner sees is what is sent.
 *
 * Variable values are data, never markup, and a template is not trusted to
 * carry a secret value (a member's single-use link) somewhere else. The body
 * is rendered from Markdown to HTML with the variables still in place,
 * sanitized to the few elements an email needs, and the rules are then
 * applied to that parsed tree, never to markup as text: see `readTree` in `filling.ts`.
 * The plain-text part and the HTML part are read off that one tree.
 */
import { escapeHtml } from '@core/publisher'
import { renderMarkdownToHtml } from '@core/markdown/renderMarkdown'
import { sanitizeToFragment } from '@core/sanitize'
import {
  createFilling,
  fill,
  fillPieces,
  isPluginMailTemplateKey,
  MAIL_BODY_CONFIG,
  MailRendererUnavailableError,
  PLUGIN_MAIL_BODY_CONFIG,
  readTree,
  restoreEscapedBraces,
  setEscapedBracesAside,
  singleLine,
  unmark,
  type Filling,
  type MailVariables,
} from './filling'
import type { MailTemplateVariable } from './schemas'

export interface RenderedMail {
  subject: string
  /** The line inboxes show after the subject. */
  preheader: string
  text: string
  html: string
  /**
   * Names the wording puts in braces that are not variables of this
   * template (a typo, a variable an upgrade removed). Only reported for a
   * template that says which variables it has. They are left as written,
   * and the email must not be sent. Braces meant literally are written `\{`.
   */
  unknown: string[]
  /**
   * Variables the template declares and its wording uses that were given no
   * value (for a link, an empty one counts as none). They are left as
   * written, and the email must not be sent.
   */
  missing: string[]
  /**
   * Variables that have a value but were left as written, because the
   * template puts them where they do not stand alone (see `standsAlone`).
   * The admin preview names them.
   */
  refused: string[]
}

const LAYOUT_STYLE = {
  body: 'margin:0;padding:0;background:#f4f4f5;',
  card:
    'max-width:560px;margin:0 auto;padding:32px;background:#ffffff;' +
    "font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif;" +
    'font-size:16px;line-height:1.55;color:#18181b;',
  footer:
    'max-width:560px;margin:0 auto;padding:16px 32px 32px;' +
    "font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif;" +
    'font-size:13px;color:#71717a;',
  footerLink: 'color:#71717a;',
} as const

/** Wrap a rendered body in the plain, client-safe layout every email shares. */
function wrapInLayout(bodyHtml: string, footerHtml: string, preheaderHtml: string): string {
  return (
    '<!doctype html><html><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1"></head>' +
    `<body style="${LAYOUT_STYLE.body}">` +
    (preheaderHtml
      ? `<div style="display:none;max-height:0;overflow:hidden;font-size:1px;line-height:1px;color:#f4f4f5;mso-hide:all;">${preheaderHtml}</div>`
      : '') +
    '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">' +
    `<tr><td style="padding:32px 16px 0;"><div style="${LAYOUT_STYLE.card}">${bodyHtml}</div></td></tr>` +
    `<tr><td><div style="${LAYOUT_STYLE.footer}">${footerHtml}</div></td></tr>` +
    '</table></body></html>'
  )
}

export interface RenderTemplateOptions {
  /** Rewrites link addresses in the HTML part (click counting). */
  track?: (address: string) => string
  /** The line an inbox shows after the subject. */
  preheader?: string
  /** Markdown shown under the email, small, after the site's name. */
  smallPrint?: string
}

/** Render Markdown with its values in, as HTML and as text. */
function renderBody(source: string, filling: Filling, strict: boolean): { html: string; text: string } {
  const body = sanitizeToFragment(
    renderMarkdownToHtml(setEscapedBracesAside(source)),
    strict ? PLUGIN_MAIL_BODY_CONFIG : MAIL_BODY_CONFIG,
  )
  // No parser, no email: the rules above are only as good as the tree they run on.
  if (!body) throw new MailRendererUnavailableError()
  const text = fillPieces(readTree(body, filling), filling)
  const holder = body.ownerDocument.createElement('div')
  holder.appendChild(body)
  return { html: holder.innerHTML, text: text.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim() }
}

/** One line of text with its values in. */
function renderLine(source: string, filling: Filling): string {
  return singleLine(unmark(fill(singleLine(setEscapedBracesAside(source)), filling)))
}

/**
 * Render a template with values. Variables with no value are left as
 * written (`{like.this}`), so a typo is visible in the preview instead of
 * silently vanishing.
 */
export function renderMailTemplate(
  template: { key?: string; subject: string; body: string; variables?: readonly MailTemplateVariable[] },
  variables: MailVariables,
  options: RenderTemplateOptions = {},
): RenderedMail {
  const strict = isPluginMailTemplateKey(template.key)
  const filling = createFilling({ variables: template.variables, strict }, variables, options.track)
  const body = renderBody(template.body, filling, strict)
  const smallPrint = options.smallPrint ? renderBody(options.smallPrint, filling, strict) : null
  const siteName = escapeHtml(variables['site.name'] ?? '')
  const subject = renderLine(template.subject, filling)
  const preheader = renderLine(options.preheader ?? '', filling)
  return {
    subject: restoreEscapedBraces(subject),
    preheader: restoreEscapedBraces(preheader),
    text: restoreEscapedBraces(smallPrint ? `${body.text}\n\n---\n\n${smallPrint.text}` : body.text),
    html: restoreEscapedBraces(wrapInLayout(body.html, `${siteName}${(smallPrint?.html ?? '').replaceAll('<a ', `<a style="${LAYOUT_STYLE.footerLink}" `)}`, escapeHtml(preheader))),
    refused: [...filling.refused],
    missing: [...filling.missing],
    unknown: [...(filling.unknown ?? [])],
  }
}

/** The preview values of a template's variables. */
export function sampleMailVariables(variables: readonly MailTemplateVariable[]): Record<string, string> {
  return Object.fromEntries(variables.map((variable) => [variable.name, variable.sample]))
}
