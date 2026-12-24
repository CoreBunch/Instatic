/**
 * Campaign settings (`mail_settings.campaigns_json`), and the address the
 * links in a campaign's emails are built from. Nobody makes a request when a
 * scheduled email leaves, so on a site without a configured public origin
 * the address is noted when the owner schedules or switches something on.
 */
import { Type } from '@sinclair/typebox'
import {
  CampaignSettingsSchema,
  DEFAULT_CAMPAIGN_SETTINGS,
  type CampaignBlocker,
  type CampaignSettings,
  type MailDefaults,
} from '@core/mail'
import { nowIso } from '@core/utils/isoDate'
import { configuredPublicOrigin } from '../../auth/security'
import type { DbClient } from '../../db/client'
import { readJsonColumn } from '../../db/jsonColumn'
import { getMemberPagePaths } from '../../members/pages'
import { getMailDefaults, saveMailDefaults } from '../defaults'
import { mailDeliveryMode } from '../send'
import type { QuietHours } from './smartTiming'

const StoredSchema = Type.Object({ settings: Type.Partial(CampaignSettingsSchema), linkOrigin: Type.Optional(Type.String()) })

async function readStored(db: DbClient): Promise<{ settings: CampaignSettings; linkOrigin?: string }> {
  const { rows } = await db<{ campaigns_json: unknown }>`select campaigns_json from mail_settings where id = 'default'`
  const stored = readJsonColumn(StoredSchema, rows[0]?.campaigns_json ?? null, { settings: {} })
  return { ...stored, settings: { ...DEFAULT_CAMPAIGN_SETTINGS, ...stored.settings } }
}

async function writeStored(db: DbClient, stored: { settings: CampaignSettings; linkOrigin?: string }, actorUserId: string): Promise<void> {
  const { rowCount } = await db`update mail_settings set campaigns_json = ${stored}, updated_at = ${nowIso()} where id = 'default'`
  if (rowCount > 0) return
  // No row yet: nothing under Defaults was ever saved. Create it, then write.
  await saveMailDefaults(db, await getMailDefaults(db), actorUserId)
  await db`update mail_settings set campaigns_json = ${stored} where id = 'default'`
}

export async function getCampaignSettings(db: DbClient): Promise<CampaignSettings> {
  return (await readStored(db)).settings
}

export async function saveCampaignSettings(db: DbClient, settings: CampaignSettings, actorUserId: string): Promise<void> {
  await writeStored(db, { ...(await readStored(db)), settings }, actorUserId)
}

/** Note the address this request reached the site at, for emails sent when there is no request. */
export async function rememberLinkOrigin(db: DbClient, origin: string | null, actorUserId: string): Promise<void> {
  if (origin === null || configuredPublicOrigin()) return
  const stored = await readStored(db)
  if (stored.linkOrigin !== origin) await writeStored(db, { ...stored, linkOrigin: origin }, actorUserId)
}

export async function campaignLinkOrigin(db: DbClient): Promise<string | null> {
  return configuredPublicOrigin() ?? (await readStored(db)).linkOrigin ?? null
}

export function quietHoursOf(settings: CampaignSettings): QuietHours {
  return { from: settings.quietFrom, to: settings.quietTo, timeZone: settings.timeZone }
}

/** Broadcasts may have a sender of their own; whatever is left empty comes from Defaults. */
export function campaignSender(settings: CampaignSettings, defaults: MailDefaults): MailDefaults {
  return {
    ...defaults,
    fromAddress: settings.fromAddress || defaults.fromAddress,
    fromName: settings.fromName || defaults.fromName,
    replyTo: settings.replyTo || defaults.replyTo,
  }
}

/** What stands in the way of sending. `origin` is the address links can be built from right now, if any. */
export async function campaignBlockers(db: DbClient, purpose: 'marketing' | 'service', origin: string | null): Promise<CampaignBlocker[]> {
  const blockers: CampaignBlocker[] = []
  if (mailDeliveryMode(await getMailDefaults(db)) === 'off') blockers.push('sender')
  if (!origin) blockers.push('public_address')
  if (purpose === 'marketing') {
    if ((await getCampaignSettings(db)).postalAddress.trim() === '') blockers.push('postal_address')
    if (!(await getMemberPagePaths(db)).emailPreferences) blockers.push('preferences_page')
  }
  return blockers
}
