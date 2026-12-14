// Tracked form links: the same conventions the site and the lead router already use.
//   entry = lp:<page>:<where>  for links on exoent.co (the site script adds these to Apply links too)
//   entry = <source>:<campaign> for links that live elsewhere (ads, emails, social, partners)
//   utm_*  are passed through as HeyForm hidden fields and land on the PostHog person and the CRM note.

export interface LinkInput {
  origin: string
  formId: string
  /** Where the link lives: 'site' (a page on exoent.co) or a channel. */
  placement: 'site' | 'email' | 'ad' | 'social' | 'partner' | 'other'
  page?: string
  where?: string
  source?: string
  medium?: string
  campaign?: string
  content?: string
  term?: string
  /** Prefill the email question, e.g. "{{email}}" for an email tool's merge tag. */
  prefillEmail?: string
}

const slug = (s?: string) =>
  (s || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9{}_.-]+/g, '-')
    .replace(/^-+|-+$/g, '')

const MEDIUM: Record<LinkInput['placement'], string> = {
  site: 'website',
  email: 'email',
  ad: 'paid',
  social: 'social',
  partner: 'referral',
  other: 'other',
}

export function trackedLink(input: LinkInput): string {
  const origin = input.origin.replace(/\/+$/, '')
  const q: [string, string][] = []
  const source = slug(input.source) || (input.placement === 'site' ? 'exoent' : input.placement)
  const entry =
    input.placement === 'site'
      ? `lp:${slug(input.page) || 'home'}:${slug(input.where) || 'link'}`
      : `${source}:${slug(input.campaign) || 'general'}`
  q.push(['entry', entry])
  q.push(['utm_source', source])
  q.push(['utm_medium', slug(input.medium) || MEDIUM[input.placement]])
  if (slug(input.campaign)) q.push(['utm_campaign', slug(input.campaign)])
  if (slug(input.content)) q.push(['utm_content', slug(input.content)])
  if (slug(input.term)) q.push(['utm_term', slug(input.term)])
  const qs = q.map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
  // Merge tags such as {{email}} or *|EMAIL|* must stay unencoded for the email tool to replace them.
  if (input.prefillEmail?.trim()) qs.push(`email=${input.prefillEmail.trim().replace(/[^\w{}|*@.+-]/g, '')}`)
  return `${origin}/form/${input.formId}?${qs.join('&')}`
}

export function buttonSnippet(url: string, label: string): string {
  const safe = label.replace(/[<>&"]/g, '')
  return `<a href="${url.replace(/"/g, '&quot;')}" style="display:inline-block;padding:14px 28px;border-radius:999px;background:#070906;color:#F5F5F0;font:500 16px/1 Inter,system-ui,sans-serif;text-decoration:none">${safe}</a>`
}
