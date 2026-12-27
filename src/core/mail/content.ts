/**
 * What an email says, however it was written: as text (Markdown) or in the
 * canvas builder. Templates, broadcasts and automation emails all store this
 * shape and are all rendered by `renderMailContent`.
 */
import { Type, type Static } from '@sinclair/typebox'
import { MailDesignSchema, type MailDesign } from './design/schema'
import { renderMailDesign, type MailDesignIssue } from './design/compile'
import type { MailVariables } from './filling'
import { mailSenderProblem, MailFormatSchema, OwnSenderFields, type MailTemplateVariable } from './schemas'
import { renderMailTemplate, type RenderedMail } from './templates'

export const OneLine = (maxLength: number) => Type.String({ maxLength, pattern: '^[^\\r\\n]*$' })

/** An email as it is written: as text (Markdown) or in the canvas builder. Both are kept, so switching loses nothing. */
export const MailContentSchema = Type.Object(
  {
    format: MailFormatSchema,
    subject: OneLine(200),
    /** The line an inbox shows after the subject. */
    preheader: OneLine(200),
    body: Type.String({ maxLength: 20_000 }),
    design: Type.Union([MailDesignSchema, Type.Null()]),
    /** Its own sender. Empty means the one it would have anyway. */
    ...OwnSenderFields,
  },
  { additionalProperties: false },
)
export type MailContentInput = Static<typeof MailContentSchema>
export interface MailContent extends Omit<MailContentInput, 'design'> {
  design: MailDesign | null
}

export const EMPTY_MAIL_CONTENT: MailContent = { format: 'text', subject: '', preheader: '', body: '', design: null, fromAddress: '', fromName: '', replyTo: '' }

export const UNSUBSCRIBE_VARIABLE = 'unsubscribe.link'

export const POSTAL_ADDRESS_VARIABLE = 'postal.address'

/** The words and addresses a reader gets to see, on every screen: not a hidden layer, nor one hidden on phones. */
function shownTexts(content: MailContent): string[] {
  if (content.format === 'text') return [content.body]
  const tree = content.design?.tree
  const texts: string[] = []
  const visit = (id: string): void => {
    const node = tree?.nodes[id]
    if (!node || node.hidden || node.props.hideOnPhone === true) return
    for (const value of [node.props.text, node.props.label, node.props.href, node.props.items]) if (typeof value === 'string') texts.push(value)
    node.children.forEach(visit)
  }
  if (tree) visit(tree.rootNodeId)
  return texts
}

export interface RenderedMailContent extends RenderedMail {
  issues: MailDesignIssue[]
}

export interface RenderContentOptions {
  /** The template's key, when it is one: a plugin's template has stricter rules. */
  key?: string
  variables: readonly MailTemplateVariable[]
  values: MailVariables
  /** Goes to members who agreed to receive email: it must carry a way out. */
  marketing: boolean
  track?: (address: string) => string
}

/**
 * Render an email, however it was written, and say what is wrong with it. A
 * text email gets the small print (postal address, unsubscribe link) added
 * under it; a design has a Footer block for that, and without one it says so.
 */
export function renderMailContent(content: MailContent, options: RenderContentOptions): RenderedMailContent {
  const { key, variables, values, marketing, track } = options
  const issues: MailDesignIssue[] = []
  const problem = (level: MailDesignIssue['level'], message: string, nodeId: string | null = null) => issues.push({ level, message, nodeId })
  if (content.subject.trim() === '') problem('error', 'Write a subject.')
  const senderProblem = mailSenderProblem(content)
  if (senderProblem) problem('error', senderProblem)
  const texts = marketing ? shownTexts(content) : []
  const shows = (variable: string) => texts.some((text) => text.includes(`{${variable}}`))
  const wayOut = shows(UNSUBSCRIBE_VARIABLE)
  const address = shows(POSTAL_ADDRESS_VARIABLE)
  let rendered: RenderedMail
  if (content.format === 'design' && content.design) {
    const design = renderMailDesign({ key, subject: content.subject, preheader: content.preheader, design: content.design, variables }, values, track)
    issues.push(...design.issues)
    rendered = design
    if (marketing && !wayOut) problem('error', 'Add the Footer block, shown on every screen: a broadcast must carry an unsubscribe link.')
    if (marketing && !address) {
      problem('error', 'Add your postal address with {postal.address}, shown on every screen. The Footer block has it.')
    }
  } else {
    if (content.format === 'design') problem('error', 'Design this email first.')
    else if (content.body.trim() === '') problem('error', 'Write the email.')
    const smallPrint = [
      ...(address ? [] : [`{${POSTAL_ADDRESS_VARIABLE}}`]),
      ...(wayOut ? [] : [`[Unsubscribe]({${UNSUBSCRIBE_VARIABLE}})`]),
    ].join('\n\n')
    rendered = renderMailTemplate({ key, subject: content.subject, body: content.body, variables }, values, {
      track,
      preheader: content.preheader,
      ...(marketing && smallPrint ? { smallPrint } : {}),
    })
    if (/href="#"/.test(rendered.html)) problem('error', 'A link has no usable address. It must start with https:// or be a page of this site.')
  }
  const names = (list: readonly string[]) => list.map((name) => `{${name}}`).join(', ')
  if (rendered.unknown.length > 0) problem('error', `${names(rendered.unknown)} is not a variable of this email.`)
  if (rendered.refused.length > 0) problem('error', `${names(rendered.refused)} must stand alone, or be the whole address of a link.`)
  if (marketing && content.preheader.trim() === '') problem('warning', 'No preview text. Inboxes will show the first words of the email instead.')
  return { ...rendered, issues }
}
