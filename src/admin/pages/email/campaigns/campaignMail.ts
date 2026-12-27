/** Emails to members, as the admin writes and previews them: their variables, with samples, and how they render. */
import { renderPreview } from '../editor/previewRender'
import { senderLine } from '../editor/senderLine'
import {
  campaignMailVariables,
  resolveMailSender,
  sampleMailVariables,
  type CampaignPurpose,
  type CampaignOverview,
  type MailContent,
  type MailSender,
  type MailTemplateVariable,
  type RenderedMailContent,
} from '@core/mail'

export interface CampaignMail {
  variables: MailTemplateVariable[]
  /** Who it comes from unless it says otherwise itself. */
  sender: MailSender
  /** Who this one comes from, as an inbox shows it. */
  from: (content: MailContent) => string
  render: (content: MailContent) => RenderedMailContent
}

export function campaignMail(overview: CampaignOverview, purpose: CampaignPurpose): CampaignMail {
  const known: Record<string, string> = {
    'site.name': overview.siteName,
    'site.url': overview.origin ?? window.location.origin,
    'postal.address': overview.settings.postalAddress || 'Your postal address',
  }
  const variables = campaignMailVariables(overview.profileFields).map((variable) =>
    variable.name in known ? { ...variable, sample: known[variable.name] } : variable)
  const values = sampleMailVariables(variables)
  const { sender } = overview
  return {
    variables,
    sender,
    from: (content) => senderLine(resolveMailSender(sender, content)),
    render: (content) => renderPreview(content, { variables, values, marketing: purpose === 'marketing' }),
  }
}
