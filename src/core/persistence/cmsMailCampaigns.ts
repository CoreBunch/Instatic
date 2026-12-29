/**
 * Client for the broadcasts and automations API
 * (`server/handlers/cms/mailCampaigns.ts`). Every response is validated
 * against the shared `@core/mail` schemas, and every design is read into a
 * tree the builder can open.
 */
import type { Static, TSchema } from '@sinclair/typebox'
import { apiRequest } from '@core/http'
import {
  AudienceCountResponseSchema,
  AutomationResponseSchema,
  AutomationsResponseSchema,
  BroadcastReportResponseSchema,
  BroadcastResponseSchema,
  BroadcastsResponseSchema,
  CampaignHistoryResponseSchema,
  CampaignOverviewResponseSchema,
  MailSiteStylesSchema,
  MailTestResponseSchema,
  parseMailDesign,
  SavedMailDesignsResponseSchema,
  SubscribeAudienceResponseSchema,
  type Audience,
  type AudienceCount,
  type Automation,
  type AutomationCreate,
  type CampaignPurpose,
  type AutomationStep,
  type AutomationSummary,
  type Broadcast,
  type BroadcastReport,
  type BroadcastSummary,
  type BroadcastTiming,
  type CampaignHistory,
  type CampaignOverview,
  type CampaignSettings,
  type MailActivityStatus,
  type MailContent,
  type MailContentInput,
  type MailDesign,
  type MailDesignPurpose,
  type MailSiteStyles,
} from '@core/mail'

const PATH = '/admin/api/cms/mail'

export type CmsBroadcast = Omit<Broadcast, 'content'> & { content: MailContent }
export type CmsAutomationStep = Exclude<AutomationStep, { type: 'email' }> | (Omit<Extract<AutomationStep, { type: 'email' }>, 'content'> & { content: MailContent })
export type CmsAutomation = Omit<Automation, 'steps'> & { steps: CmsAutomationStep[] }
export type CmsAutomationDraft = Omit<AutomationCreate, 'steps'> & { steps: CmsAutomationStep[] }

export function readMailContent(content: MailContentInput): MailContent {
  return { ...content, design: content.design === null ? null : parseMailDesign(content.design) }
}

function call<T extends TSchema>(method: string, path: string, schema: T, fallbackMessage: string, body?: object, signal?: AbortSignal): Promise<Static<T>> {
  return apiRequest(`${PATH}/${path}`, { method, schema, fallbackMessage, ...(body ? { body } : {}), ...(signal ? { signal } : {}) })
}

const readBroadcast = ({ broadcast }: { broadcast: Broadcast }): CmsBroadcast => ({ ...broadcast, content: readMailContent(broadcast.content) })
const readAutomation = ({ automation }: { automation: Automation }): CmsAutomation => ({
  ...automation,
  steps: automation.steps.map((step) => (step.type === 'email' ? { ...step, content: readMailContent(step.content) } : step)),
})
const segment = encodeURIComponent

export async function getCmsCampaignOverview(signal?: AbortSignal): Promise<CampaignOverview> {
  return (await call('GET', 'campaigns', CampaignOverviewResponseSchema, 'Could not load the broadcast settings', undefined, signal)).overview
}

export async function getCmsCampaignHistory(signal?: AbortSignal): Promise<CampaignHistory> {
  return (await call('GET', 'campaigns/history', CampaignHistoryResponseSchema, 'Could not load the last thirty days', undefined, signal)).history
}

export async function saveCmsCampaignSettings(settings: CampaignSettings): Promise<CampaignOverview> {
  return (await call('PUT', 'campaigns/settings', CampaignOverviewResponseSchema, 'Could not save the settings', settings)).overview
}

export async function countCmsAudience(
  input: { audience: Audience; purpose: CampaignPurpose; smart?: { at: string | null; windowHours: number } },
  signal?: AbortSignal,
): Promise<AudienceCount> {
  return (await call('POST', 'campaigns/audience', AudienceCountResponseSchema, 'Could not count the audience', input, signal)).count
}

/** Subscribe the members of an audience who were never asked. Answers with how many that were. */
export async function subscribeCmsAudience(audience: Audience): Promise<number> {
  return (await call('POST', 'campaigns/subscribe', SubscribeAudienceResponseSchema, 'The members could not be subscribed', { audience })).subscribed
}

export async function sendCmsMailContentTest(to: string, content: MailContent): Promise<MailActivityStatus> {
  return (await call('POST', 'campaigns/test', MailTestResponseSchema, 'The test email could not be sent', { to, content })).status
}

export async function listCmsBroadcasts(signal?: AbortSignal): Promise<BroadcastSummary[]> {
  return (await call('GET', 'broadcasts', BroadcastsResponseSchema, 'Could not load the broadcasts', undefined, signal)).broadcasts
}

export async function createCmsBroadcast(input: { name: string; content?: MailContent; audience?: Audience }): Promise<CmsBroadcast> {
  return readBroadcast(await call('POST', 'broadcasts', BroadcastResponseSchema, 'Could not create the broadcast', input))
}

export async function getCmsBroadcast(id: string, signal?: AbortSignal): Promise<CmsBroadcast> {
  return readBroadcast(await call('GET', `broadcasts/${segment(id)}`, BroadcastResponseSchema, 'Could not load the broadcast', undefined, signal))
}

export async function saveCmsBroadcast(
  id: string,
  input: { name: string; content: MailContent; audience: Audience; purpose: CampaignPurpose; timing: BroadcastTiming; revision: number },
): Promise<CmsBroadcast> {
  return readBroadcast(await call('PUT', `broadcasts/${segment(id)}`, BroadcastResponseSchema, 'Could not save the broadcast', input))
}

export async function deleteCmsBroadcast(id: string): Promise<BroadcastSummary[]> {
  return (await call('DELETE', `broadcasts/${segment(id)}`, BroadcastsResponseSchema, 'Could not delete the broadcast')).broadcasts
}

export type CmsBroadcastAction = 'unschedule' | 'pause' | 'resume' | 'stop' | 'duplicate' | 'follow-up'

export async function runCmsBroadcastAction(id: string, action: CmsBroadcastAction): Promise<CmsBroadcast> {
  return readBroadcast(await call('POST', `broadcasts/${segment(id)}/${action}`, BroadcastResponseSchema, 'Could not change the broadcast'))
}

/** Send, or schedule, the draft as it was at `revision`. */
export async function scheduleCmsBroadcast(id: string, revision: number): Promise<CmsBroadcast> {
  return readBroadcast(await call('POST', `broadcasts/${segment(id)}/schedule`, BroadcastResponseSchema, 'Could not schedule the broadcast', { revision }))
}

export async function getCmsBroadcastReport(id: string, show: string, offset: number, signal?: AbortSignal): Promise<BroadcastReport> {
  const query = new URLSearchParams({ show, offset: String(offset) })
  return (await call('GET', `broadcasts/${segment(id)}/report?${query}`, BroadcastReportResponseSchema, 'Could not load the report', undefined, signal)).report
}

export async function listCmsAutomations(signal?: AbortSignal): Promise<AutomationSummary[]> {
  return (await call('GET', 'automations', AutomationsResponseSchema, 'Could not load the automations', undefined, signal)).automations
}

export async function createCmsAutomation(input: CmsAutomationDraft): Promise<CmsAutomation> {
  return readAutomation(await call('POST', 'automations', AutomationResponseSchema, 'Could not create the automation', input))
}

export async function getCmsAutomation(id: string, signal?: AbortSignal): Promise<CmsAutomation> {
  return readAutomation(await call('GET', `automations/${segment(id)}`, AutomationResponseSchema, 'Could not load the automation', undefined, signal))
}

export async function saveCmsAutomation(id: string, input: CmsAutomationDraft & { revision: number }): Promise<CmsAutomation> {
  return readAutomation(await call('PUT', `automations/${segment(id)}`, AutomationResponseSchema, 'Could not save the automation', input))
}

export async function deleteCmsAutomation(id: string): Promise<AutomationSummary[]> {
  return (await call('DELETE', `automations/${segment(id)}`, AutomationsResponseSchema, 'Could not delete the automation')).automations
}

export async function activateCmsAutomation(id: string, revision: number): Promise<CmsAutomation> {
  return readAutomation(await call('POST', `automations/${segment(id)}/activate`, AutomationResponseSchema, 'Could not switch the automation on', { revision }))
}

export async function pauseCmsAutomation(id: string): Promise<CmsAutomation> {
  return readAutomation(await call('POST', `automations/${segment(id)}/pause`, AutomationResponseSchema, 'Could not pause the automation'))
}

export async function duplicateCmsAutomation(id: string): Promise<CmsAutomation> {
  return readAutomation(await call('POST', `automations/${segment(id)}/duplicate`, AutomationResponseSchema, 'Could not copy the automation'))
}

export interface CmsSavedMailDesign {
  id: string
  name: string
  purpose: MailDesignPurpose
  design: MailDesign
}

const readDesigns = ({ designs }: Static<typeof SavedMailDesignsResponseSchema>): CmsSavedMailDesign[] =>
  designs.map((saved) => ({ ...saved, design: parseMailDesign(saved.design) }))

export async function listCmsMailDesigns(signal?: AbortSignal): Promise<CmsSavedMailDesign[]> {
  return readDesigns(await call('GET', 'designs', SavedMailDesignsResponseSchema, 'Could not load your designs', undefined, signal))
}

export async function saveCmsMailDesign(input: { name: string; purpose: MailDesignPurpose; design: MailDesign }): Promise<CmsSavedMailDesign[]> {
  return readDesigns(await call('POST', 'designs', SavedMailDesignsResponseSchema, 'Could not save the design', input))
}

export async function deleteCmsMailDesign(id: string): Promise<CmsSavedMailDesign[]> {
  return readDesigns(await call('DELETE', `designs/${segment(id)}`, SavedMailDesignsResponseSchema, 'Could not delete the design'))
}

export function getCmsMailSiteStyles(signal?: AbortSignal): Promise<MailSiteStyles> {
  return call('GET', 'site-styles', MailSiteStylesSchema, 'Could not load the site’s classes', undefined, signal)
}
