/**
 * Building email designs in code: the blank email, the starting points the
 * builder offers, and the ready-made blocks in its inserter. Ids are given by
 * the caller's `newId`, so a design made here can be put into another one.
 */
import type { PageNode, StyleRule } from '@core/page-tree'
import type { SavedLayout } from '@core/layouts-schema'
import { MAIL_COLUMNS_DEFAULTS } from './arrange'
import { MAIL_MOBILE_CONTEXT } from './styles'
import { MAIL_DESIGN_VERSION, MAIL_ROOT_MODULE_ID, type MailDesign, type MailModuleId } from './schema'

interface Draft {
  moduleId: MailModuleId
  props: Record<string, unknown>
  classes?: readonly MailClassName[]
  label?: string
  children?: Draft[]
}

const pad = (top: string, right: string, bottom: string) => ({
  paddingTop: top, paddingRight: right, paddingBottom: bottom, paddingLeft: right,
})
const narrow = { paddingLeft: '20px', paddingRight: '20px' }

/**
 * The classes the starting points and ready-made blocks are drawn with. Their
 * ids are fixed, so a block added to an email takes on the look its author
 * already gave that class, and changing `email-button` changes every button.
 * Their names start with `email-`, which leaves `button` to the site's own.
 */
const MAIL_CLASSES = {
  header: { styles: pad('28px', '32px', '12px'), mobile: narrow },
  brand: { styles: { fontSize: '18px', color: '#18181b', marginBottom: '0px' } },
  section: { styles: pad('24px', '32px', '24px'), mobile: narrow },
  title: { styles: { fontSize: '30px' }, mobile: { fontSize: '26px' } },
  subtitle: { styles: { fontSize: '18px', marginBottom: '8px' } },
  copy: { styles: { color: '#3f3f46' } },
  button: { styles: { backgroundColor: '#18181b', color: '#ffffff' } },
  callout: { styles: { backgroundColor: '#18181b', color: '#ffffff', ...pad('32px', '32px', '24px') }, mobile: narrow },
  'callout-title': { styles: { color: '#ffffff', textAlign: 'center' } },
  'callout-button': { styles: { backgroundColor: '#ffffff', color: '#18181b' } },
  footer: { styles: { backgroundColor: 'transparent', ...pad('24px', '32px', '8px') }, mobile: narrow },
  'small-print': { styles: { fontSize: '13px', lineHeight: '1.5', color: '#71717a', textAlign: 'center', marginBottom: '0px' } },
} satisfies Record<string, { styles: Record<string, string>; mobile?: Record<string, string> }>
type MailClassName = keyof typeof MAIL_CLASSES

const classId = (name: MailClassName) => `mail-${name}`

function classRules(names: Iterable<MailClassName>): Record<string, StyleRule> {
  const used = new Set(names)
  const rules: Record<string, StyleRule> = {}
  for (const [order, name] of (Object.keys(MAIL_CLASSES) as MailClassName[]).entries()) {
    if (!used.has(name)) continue
    const { styles, mobile }: { styles: Record<string, string>; mobile?: Record<string, string> } = MAIL_CLASSES[name]
    const id = classId(name)
    rules[id] = {
      id, name: `email-${name}`, kind: 'class', selector: `.email-${name}`, order, styles: { ...styles },
      contextStyles: mobile ? { [MAIL_MOBILE_CONTEXT]: { ...mobile } } : {}, createdAt: 0, updatedAt: 0,
    }
  }
  return rules
}

function classNames(draft: Draft): MailClassName[] {
  return [...(draft.classes ?? []), ...(draft.children ?? []).flatMap(classNames)]
}

const el = (
  moduleId: MailModuleId,
  props: Record<string, unknown> = {},
  classes?: readonly MailClassName[],
  children?: Draft[],
  label?: string,
): Draft => ({ moduleId, props, classes, children, label })

const heading = (text: string, level = 'h2', ...classes: MailClassName[]) => el('email.heading', { text, level }, classes)
const text = (value: string, name: MailClassName = 'copy') => el('email.text', { text: value }, [name])
const button = (label: string, align = 'left', ...classes: MailClassName[]) =>
  el('email.button', { label, href: '{site.url}', align }, ['button', ...classes])
const image = (alt: string) => el('email.image', { src: '', alt, href: '', align: 'center', decorative: false })
const column = (...children: Draft[]) => el('email.column', {}, undefined, children)
const columns = (layout: string, ...children: Draft[]) => el('email.columns', { ...MAIL_COLUMNS_DEFAULTS, layout }, undefined, children)

const SMALL_PRINT =
  'You receive this email because you asked for news from {site.name}.\n\n' +
  '{postal.address}\n\n[Unsubscribe]({unsubscribe.link}) · [Email preferences]({preferences.link})'

const header = () => el('email.section', {}, ['header'], [text('**{site.name}**', 'brand')], 'Header')

/** What a design is for. A broadcast needs a way out; an email about someone's account has none to offer. */
export type MailDesignPurpose = 'broadcast' | 'account'

const footer = (purpose: MailDesignPurpose) =>
  el('email.section', {}, ['footer'], [text(purpose === 'broadcast' ? SMALL_PRINT : '[{site.name}]({site.url})', 'small-print')], 'Footer')

const hero = () =>
  el('email.section', {}, ['section'], [
    heading('A headline worth opening', 'h1', 'title'),
    text('Say what this email is about in one or two sentences.'),
    button('Read more'),
  ], 'Hero')

const twoColumns = () =>
  el('email.section', {}, ['section'], [
    columns(
      '1-1',
      column(heading('First thing', 'h3', 'subtitle'), text('A short paragraph about it.')),
      column(heading('Second thing', 'h3', 'subtitle'), text('A short paragraph about it.')),
    ),
  ], 'Two columns')

const imageAndText = () =>
  el('email.section', {}, ['section'], [
    columns('1-2', column(image('Describe the picture')), column(heading('A story', 'h3', 'subtitle'), text('Tell it here.'), button('Read it'))),
  ], 'Image and text')

const callout = () =>
  el('email.section', {}, ['callout'], [
    heading('One thing to do next', 'h2', 'callout-title'),
    button('Do it', 'center', 'callout-button'),
  ], 'Call to action')

function materialise(
  draft: Draft,
  newId: () => string,
  nodes: Record<string, PageNode>,
  parentId: string | null,
): string {
  const id = newId()
  nodes[id] = {
    id,
    moduleId: draft.moduleId,
    props: draft.props,
    breakpointOverrides: {},
    children: [],
    parentId,
    classIds: (draft.classes ?? []).map(classId),
    ...(draft.label ? { label: draft.label } : {}),
  }
  nodes[id].children = (draft.children ?? []).map((child) => materialise(child, newId, nodes, id))
  return id
}

/** A paragraph that is one link and nothing else, as the built-in wordings write the thing to click. */
const LONE_LINK_RE = /^\[([^\]]+)\]\((\S+)\)$/

/** The blocks that say what a text email says: its paragraphs, with a link standing alone turned into a button. */
function wording(body: string): Draft[] {
  const blocks: Draft[] = []
  let paragraphs: string[] = []
  const flush = () => {
    if (paragraphs.length > 0) blocks.push(text(paragraphs.join('\n\n')))
    paragraphs = []
  }
  for (const paragraph of body.trim().split(/\n{2,}/)) {
    const link = LONE_LINK_RE.exec(paragraph.trim())
    if (!link) {
      paragraphs.push(paragraph)
      continue
    }
    flush()
    blocks.push(el('email.button', { label: link[1], href: link[2], align: 'left' }, ['button']))
  }
  flush()
  return blocks
}

interface StarterDraft {
  id: string
  name: string
  description: string
  sections: Draft[]
}

const section = (label: string, children: Draft[]) => el('email.section', {}, ['section'], children, label)

const blank = (purpose: MailDesignPurpose): StarterDraft => ({
  id: 'blank', name: 'Blank', description: 'One empty section and the footer.',
  sections: [section('Content', [text('Write something.')]), footer(purpose)],
})

function broadcastStarters(): StarterDraft[] {
  return [
    blank('broadcast'),
    { id: 'announcement', name: 'Announcement', description: 'One message and one button.', sections: [header(), hero(), footer('broadcast')] },
    { id: 'newsletter', name: 'Newsletter', description: 'A lead story, two short ones and a closing call.', sections: [
      header(), hero(), twoColumns(), callout(), footer('broadcast'),
    ] },
    { id: 'welcome', name: 'Welcome', description: 'A warm hello and where to start.', sections: [
      header(),
      section('Welcome', [
        heading('Welcome, {member.name|friend}', 'h1', 'title'),
        text('Thank you for joining {site.name}. Here are three good places to start:\n\n- The first one\n- The second one\n- The third one'),
        button('Get started'),
      ]),
      footer('broadcast'),
    ] },
  ]
}

export interface MailStarter {
  id: string
  name: string
  description: string
  design: MailDesign
}

/**
 * What a new design can start from. An email that already says something can
 * start from its own words, which is the only sensible start for one about an
 * account: its variables are its own.
 */
export function mailStarters(purpose: MailDesignPurpose, body: string, newId: () => string): MailStarter[] {
  const own = body.trim() === '' ? null : wording(body)
  const starters: StarterDraft[] = [
    ...(own ? [{ id: 'text', name: 'Your text', description: 'What the email says now, ready to be styled.', sections: [header(), section('Content', own), footer(purpose)] }] : []),
    ...(purpose === 'broadcast' ? broadcastStarters() : [blank(purpose)]),
  ]
  return starters.map(({ sections, ...starter }) => ({ ...starter, design: designOf(sections, newId) }))
}

function designOf(sections: readonly Draft[], newId: () => string): MailDesign {
  const nodes: Record<string, PageNode> = {}
  const rootNodeId = newId()
  nodes[rootNodeId] = {
    id: rootNodeId, moduleId: MAIL_ROOT_MODULE_ID, props: {}, breakpointOverrides: {}, children: [], parentId: null, classIds: [],
  }
  nodes[rootNodeId].children = sections.map((draft) => materialise(draft, newId, nodes, rootNodeId))
  return { version: MAIL_DESIGN_VERSION, tree: { rootNodeId, nodes }, styleRules: classRules(sections.flatMap(classNames)) }
}

/** Ready-made sections, offered in the builder's inserter the way saved layouts are on a page. */
export function mailBlockLayouts(purpose: MailDesignPurpose, newId: () => string): SavedLayout[] {
  return [header(), hero(), twoColumns(), imageAndText(), callout(), footer(purpose)].map((draft) => {
    const nodes: Record<string, PageNode> = {}
    const rootNodeId = materialise(draft, newId, nodes, null)
    return { id: newId(), name: draft.label ?? 'Section', rootNodeId, nodes, classes: classRules(classNames(draft)), createdAt: 0 }
  })
}
