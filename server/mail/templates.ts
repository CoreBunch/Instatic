/**
 * Email templates as stored: `mail_templates` holds only the templates an
 * owner has edited. Everything else comes from the catalogue in
 * `@core/mail`, so a new release's wording reaches untouched templates and
 * "reset" is simply deleting the row.
 */
import type { DbClient } from '../db/client'
// The renderer works on the sanitizer's parsed tree; on the server that is jsdom.
import '../richtextSanitizer'
import {
  getMailTemplateDefinition,
  listMailTemplateDefinitions,
  parseMailDesign,
  renderMailContent,
  sampleMailVariables,
  type MailContent,
  type MailDesign,
  type MailTemplate,
  type MailTemplateDefinition,
} from '@core/mail'
import { getErrorMessage } from '@core/utils/errorMessage'
import { nowIso } from '@core/utils/isoDate'
import { configuredPublicOrigin } from '../auth/security'
import { MAIN_SCOPE } from '../branches/scope'
import { getDraftSite } from '../repositories/site'

interface TemplateRow {
  template_key: string
  subject: string
  body_markdown: string
  format: string
  preheader: string
  design_json: unknown
  from_address: string
  from_name: string
  reply_to: string
}

/** A template whose design was read and checked. */
export type StoredMailTemplate = Omit<MailTemplate, 'design'> & { design: MailDesign | null }

/** An unreadable design is no design: the email falls back to its text. */
function readDesign(raw: unknown): MailDesign | null {
  if (raw === null || raw === undefined) return null
  try {
    return parseMailDesign(raw)
  } catch (err) {
    console.error('[mail] a stored template design could not be read:', getErrorMessage(err, 'unknown error'))
    return null
  }
}

/** The values every template can use: the site's name and address. */
export async function siteMailVariables(db: DbClient): Promise<Record<string, string>> {
  const site = await getDraftSite(db, MAIN_SCOPE)
  return {
    'site.name': site?.name?.trim() || 'this site',
    'site.url': configuredPublicOrigin() ?? '',
  }
}

/**
 * The site's own variables preview with their real values, so the editor
 * shows the name and address an email will actually carry. Only the
 * per-recipient variables keep the definition's made-up sample.
 */
function toTemplate(
  definition: MailTemplateDefinition,
  row: TemplateRow | undefined,
  site: Record<string, string>,
  sendingEnabled: boolean,
): StoredMailTemplate {
  const design = readDesign(row?.design_json)
  const format = row?.format === 'design' && design ? 'design' : 'text'
  const wording = {
    format,
    subject: row?.subject ?? definition.defaultSubject,
    preheader: row?.preheader ?? '',
    body: row?.body_markdown ?? definition.defaultBody,
    design,
    fromAddress: row?.from_address ?? '',
    fromName: row?.from_name ?? '',
    replyTo: row?.reply_to ?? '',
  } as const
  return {
    key: definition.key,
    label: definition.label,
    description: definition.description,
    group: definition.group,
    variables: definition.variables.map((variable) =>
      variable.name in site ? { ...variable, sample: site[variable.name] } : variable,
    ),
    ...wording,
    sendingEnabled,
    customised: row !== undefined,
    wordingProblem: row ? mailWordingProblem(definition, wording) : null,
  }
}

/**
 * Why a wording of this template cannot be sent as written, or null when it
 * can. Checked with the template's sample values: a link that does not
 * stand alone (`Link:{link}`, `<{link}>`) is left unfilled by the renderer,
 * and an email must never go out with a variable still in it.
 */
export function mailWordingProblem(
  definition: MailTemplateDefinition,
  wording: MailContent,
): string | null {
  const rendered = renderMailContent(wording, {
    key: definition.key,
    variables: definition.variables,
    values: { 'site.name': 'Site', 'site.url': 'https://example.com', ...sampleMailVariables(definition.variables) },
    marketing: false,
  })
  const design = wording.format === 'design' ? rendered.issues.find((issue) => issue.level === 'error') : undefined
  return describeWordingProblem(rendered) ?? design?.message ?? null
}

/** What is wrong with a rendered wording, in a sentence for the owner, or null when nothing is. */
export function describeWordingProblem(rendered: { refused: readonly string[]; unknown: readonly string[] }): string | null {
  const names = (list: readonly string[]) => list.map((name) => `{${name}}`).join(', ')
  if (rendered.unknown.length > 0) {
    return `${names(rendered.unknown)} ${rendered.unknown.length === 1 ? 'is not a variable' : 'are not variables'} of this email. Remove ${rendered.unknown.length === 1 ? 'it' : 'them'}, or write \\{ to keep the braces.`
  }
  if (rendered.refused.length > 0) {
    return `${names(rendered.refused)} must stand alone: put a space or a line break around ${rendered.refused.length === 1 ? 'it' : 'each'}, or use it as the address of a link.`
  }
  return null
}

/** The owner's edits that cannot be sent as written. Logged once at boot; the Templates list shows each. */
export async function listUnusableTemplateEdits(db: DbClient): Promise<Array<{ key: string; problem: string }>> {
  const templates = await listMailTemplates(db)
  return templates.flatMap((template) =>
    template.wordingProblem !== null ? [{ key: template.key, problem: template.wordingProblem }] : [],
  )
}

export async function listMailTemplates(db: DbClient): Promise<StoredMailTemplate[]> {
  const { rows } = await db<TemplateRow>`select template_key, subject, body_markdown, format, preheader, design_json, from_address, from_name, reply_to from mail_templates`
  const disabled = await db<{ template_key: string }>`select template_key from disabled_mail_templates`
  const disabledKeys = new Set(disabled.rows.map((row) => row.template_key))
  const byKey = new Map(rows.map((row) => [row.template_key, row]))
  const site = await siteMailVariables(db)
  return listMailTemplateDefinitions().map((definition) => toTemplate(definition, byKey.get(definition.key), site, !disabledKeys.has(definition.key)))
}

/** A template by key, with the owner's edits applied. Null for a key not in the catalogue. */
export async function getMailTemplate(db: DbClient, key: string): Promise<StoredMailTemplate | null> {
  const definition = getMailTemplateDefinition(key)
  if (!definition) return null
  const { rows } = await db<TemplateRow>`
    select template_key, subject, body_markdown, format, preheader, design_json, from_address, from_name, reply_to from mail_templates where template_key = ${key}
  `
  const disabled = await db`select template_key from disabled_mail_templates where template_key = ${key}`
  return toTemplate(definition, rows[0], await siteMailVariables(db), disabled.rows.length === 0)
}

export async function saveMailTemplate(
  db: DbClient,
  key: string,
  input: MailContent,
  actorUserId: string,
): Promise<void> {
  await db`
    insert into mail_templates (template_key, subject, body_markdown, format, preheader, design_json, from_address, from_name, reply_to, updated_by_user_id, updated_at)
    values (${key}, ${input.subject.trim()}, ${input.body}, ${input.format}, ${input.preheader.trim()}, ${input.design}, ${input.fromAddress.trim()}, ${input.fromName.trim()}, ${input.replyTo.trim()}, ${actorUserId}, ${nowIso()})
    on conflict (template_key) do update set
      subject = excluded.subject,
      body_markdown = excluded.body_markdown,
      format = excluded.format,
      preheader = excluded.preheader,
      design_json = excluded.design_json,
      from_address = excluded.from_address,
      from_name = excluded.from_name,
      reply_to = excluded.reply_to,
      updated_by_user_id = excluded.updated_by_user_id,
      updated_at = excluded.updated_at
  `
}

/** Back to the built-in wording. */
export async function resetMailTemplate(db: DbClient, key: string): Promise<void> {
  await db`delete from mail_templates where template_key = ${key}`
}
