/**
 * Building email designs in code: the blank email, the starting points the
 * builder offers, and the ready-made blocks in its inserter. They are drawn
 * with the same modules and classes a page is. Ids are given by the caller's
 * `newId`, so a design made here can be put into another one.
 */
import type { PageNode, StyleRule } from '@core/page-tree'
import type { SavedLayout } from '@core/layouts-schema'
import { MAIL_BODY_CONFIG, parseMailBody, writeEscapedBraces } from '../filling'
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
const oneColumn = { gridTemplateColumns: '1fr' }

/**
 * The classes the starting points and ready-made blocks are drawn with. Their
 * ids are fixed, so a block added to an email takes on the look its author
 * already gave that class, and changing `email-button` changes every button.
 * Their names start with `email-`, which leaves `button` to the site's own.
 * Later ones win over earlier ones.
 */
const MAIL_CLASSES = {
  body: { styles: { backgroundColor: '#f4f4f5', color: '#27272a', fontFamily: 'Helvetica, Arial, sans-serif', lineHeight: '1.6', paddingTop: '32px', paddingBottom: '32px' } },
  section: {
    styles: { width: '100%', maxWidth: '600px', marginLeft: 'auto', marginRight: 'auto', backgroundColor: '#ffffff', ...pad('24px', '32px', '24px') },
    mobile: narrow,
  },
  header: { styles: pad('28px', '32px', '12px'), mobile: narrow },
  brand: { styles: { fontSize: '18px', fontWeight: '700', color: '#18181b' } },
  title: { styles: { fontSize: '30px', lineHeight: '1.25', color: '#18181b', marginBottom: '12px' }, mobile: { fontSize: '26px' } },
  subtitle: { styles: { fontSize: '18px', lineHeight: '1.3', color: '#18181b', marginBottom: '8px' } },
  copy: { styles: { color: '#3f3f46', marginBottom: '16px' } },
  list: { styles: { color: '#3f3f46', listStyleType: 'disc', paddingLeft: '20px', marginBottom: '16px' } },
  numbers: { styles: { listStyleType: 'decimal' } },
  quote: { styles: { borderLeftWidth: '3px', borderLeftStyle: 'solid', borderLeftColor: '#d4d4d8', paddingLeft: '16px', marginBottom: '16px' } },
  link: { styles: { textDecoration: 'underline' } },
  button: {
    styles: {
      display: 'inline-block', backgroundColor: '#18181b', color: '#ffffff', fontWeight: '600', lineHeight: '1.25', textDecoration: 'none', ...pad('12px', '22px', '12px'),
      borderTopLeftRadius: '6px', borderTopRightRadius: '6px', borderBottomRightRadius: '6px', borderBottomLeftRadius: '6px',
    },
  },
  columns: { styles: { display: 'grid', gridTemplateColumns: '1fr 1fr', columnGap: '24px', rowGap: '24px' }, mobile: oneColumn },
  'picture-columns': { styles: { display: 'grid', gridTemplateColumns: '1fr 2fr', columnGap: '24px', rowGap: '16px' }, mobile: oneColumn },
  callout: { styles: { backgroundColor: '#18181b', color: '#ffffff', textAlign: 'center', ...pad('32px', '32px', '32px') }, mobile: narrow },
  'callout-title': { styles: { fontSize: '24px', lineHeight: '1.3', marginBottom: '16px' } },
  'callout-button': { styles: { backgroundColor: '#ffffff', color: '#18181b' } },
  footer: { styles: { backgroundColor: 'transparent', textAlign: 'center', ...pad('24px', '32px', '8px') }, mobile: narrow },
  'small-print': { styles: { fontSize: '13px', lineHeight: '1.5', color: '#71717a', marginBottom: '8px' } },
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

const box = (classes: readonly MailClassName[], ...children: Draft[]) => el('base.container', { tag: 'div', customTag: '' }, classes, children)
/** An element of a tag the module offers no name for: a paragraph with links in it, an item of a list. */
const tagged = (customTag: string, classes: readonly MailClassName[], ...children: Draft[]) =>
  el('base.container', { tag: 'custom', customTag }, classes, children)
const text = (value: string, tag: string, ...classes: MailClassName[]) => el('base.text', { text: value, tag }, classes)
const words = (value: string) => text(value, 'none')
const link = (label: string, href: string, ...children: Draft[]) => el('base.link', { href, text: label, target: '_self' }, ['link'], children)
const button = (label: string, href = '{site.url}', ...classes: MailClassName[]) => el('base.button', { label, href, target: '_self' }, ['button', ...classes])
const section = (label: string, children: Draft[], ...classes: MailClassName[]): Draft => ({ ...box(['section', ...classes], ...children), label })

const header = () => section('Header', [text('{site.name}', 'p', 'brand')], 'header')

/** What a design is for. A broadcast needs a way out; an email about someone's account has none to offer. */
export type MailDesignPurpose = 'broadcast' | 'account'

const footer = (purpose: MailDesignPurpose) =>
  section('Footer', purpose === 'broadcast'
    ? [
        text('You receive this email because you asked for news from {site.name}.', 'p', 'small-print'),
        text('{postal.address}', 'p', 'small-print'),
        tagged('p', ['small-print'], link('Unsubscribe', '{unsubscribe.link}'), words(' · '), link('Email preferences', '{preferences.link}')),
      ]
    : [tagged('p', ['small-print'], link('{site.name}', '{site.url}'))], 'footer')

const hero = () =>
  section('Hero', [
    text('A headline worth opening', 'h1', 'title'),
    text('Say what this email is about in one or two sentences.', 'p', 'copy'),
    button('Read more'),
  ])

const story = (title: string, copy: string, ...more: Draft[]) => box([], text(title, 'h3', 'subtitle'), text(copy, 'p', 'copy'), ...more)

const twoColumns = () =>
  section('Two columns', [
    box(['columns'], story('First thing', 'A short paragraph about it.'), story('Second thing', 'A short paragraph about it.')),
  ])

const imageAndText = () =>
  section('Image and text', [box(['picture-columns'], el('base.image', { src: '' }), story('A story', 'Tell it here.', button('Read it')))])

const callout = () =>
  section('Call to action', [text('One thing to do next', 'h2', 'callout-title'), button('Do it', undefined, 'callout-button')], 'callout')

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

const ELEMENT_NODE = 1
const spoken = (node: Node) => writeEscapedBraces((node.textContent ?? '').replace(/\s+/g, ' '))
const onlyText = (element: Element) => element.children.length === 0

/** What runs on in a line: words, and the elements among them. */
function phrases(parent: Element): Draft[] {
  return Array.from(parent.childNodes).flatMap((node): Draft[] => {
    if (node.nodeType !== ELEMENT_NODE) return node.textContent ? [words(spoken(node))] : []
    const element = node as Element
    const tag = element.tagName.toLowerCase()
    if (tag === 'a') return [link(onlyText(element) ? spoken(element) : '', hrefOf(element), ...(onlyText(element) ? [] : phrases(element)))]
    if (tag === 'img') return [picture(element)]
    if ((tag === 'strong' || tag === 'em') && onlyText(element)) return [text(spoken(element), tag)]
    return BLOCKS.has(tag) ? block(element) : [tagged(tag, [], ...phrases(element))]
  })
}

const hrefOf = (element: Element) => writeEscapedBraces(element.getAttribute('href') ?? '')
const picture = (element: Element) =>
  el('base.image', { src: element.getAttribute('src') ?? '', htmlAttributes: { alt: element.getAttribute('alt') ?? '' } })

const BLOCKS: ReadonlySet<string> = new Set(['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'blockquote', 'pre', 'table', 'hr'])

function block(element: Element): Draft[] {
  const tag = element.tagName.toLowerCase()
  if (tag === 'p' && element.childNodes.length === 1 && element.firstElementChild?.tagName === 'A' && onlyText(element.firstElementChild)) {
    // One link and nothing else is how the built-in wordings write the thing to click.
    return [box(['copy'], button(spoken(element), hrefOf(element.firstElementChild)))]
  }
  if (tag === 'hr') return [tagged('hr', ['copy'])]
  if (tag === 'pre') return [text(writeEscapedBraces(element.textContent ?? '').trimEnd(), 'p', 'copy')]
  if (tag === 'blockquote') return [tagged('blockquote', ['quote'], ...Array.from(element.children).flatMap(block))]
  if (tag === 'table') {
    return Array.from(element.querySelectorAll('tr')).map((row) =>
      box(['columns'], ...Array.from(row.children).map((cell) => tagged('p', ['copy'], ...phrases(cell)))))
  }
  if (tag === 'ul' || tag === 'ol') {
    const items = Array.from(element.children)
    const classes: MailClassName[] = tag === 'ol' ? ['list', 'numbers'] : ['list']
    return items.every(onlyText)
      ? [el('base.list', { items: items.map(spoken).join('\n'), listType: tag === 'ol' ? 'ordered' : 'unordered' }, classes)]
      : [el('base.container', { tag, customTag: '' }, classes, items.map((item) => tagged('li', [], ...phrases(item))))]
  }
  const look: MailClassName = tag === 'p' ? 'copy' : tag === 'h1' ? 'title' : 'subtitle'
  return onlyText(element) ? [text(spoken(element), tag, look)] : [tagged(tag, [look], ...phrases(element))]
}

/** The elements that say what a text email says. */
const wording = (body: string): Draft[] => Array.from(parseMailBody(body, MAIL_BODY_CONFIG).children).flatMap(block)

interface StarterDraft {
  id: string
  name: string
  description: string
  sections: Draft[]
}

const blank = (purpose: MailDesignPurpose): StarterDraft => ({
  id: 'blank', name: 'Blank', description: 'One empty section and the footer.',
  sections: [section('Content', [text('Write something.', 'p', 'copy')]), footer(purpose)],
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
        text('Welcome, {member.name|friend}', 'h1', 'title'),
        text('Thank you for joining {site.name}. Here are three good places to start:', 'p', 'copy'),
        el('base.list', { items: 'The first one\nThe second one\nThe third one', listType: 'unordered' }, ['list']),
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
    id: rootNodeId, moduleId: MAIL_ROOT_MODULE_ID, props: {}, breakpointOverrides: {}, children: [], parentId: null, classIds: [classId('body')],
  }
  nodes[rootNodeId].children = sections.map((draft) => materialise(draft, newId, nodes, rootNodeId))
  return { version: MAIL_DESIGN_VERSION, tree: { rootNodeId, nodes }, styleRules: classRules(['body', ...sections.flatMap(classNames)]) }
}

/** Ready-made sections, offered in the builder's inserter the way saved layouts are on a page. */
export function mailBlockLayouts(purpose: MailDesignPurpose, newId: () => string): SavedLayout[] {
  return [header(), hero(), twoColumns(), imageAndText(), callout(), footer(purpose)].map((draft) => {
    const nodes: Record<string, PageNode> = {}
    const rootNodeId = materialise(draft, newId, nodes, null)
    return { id: newId(), name: draft.label ?? 'Section', rootNodeId, nodes, classes: classRules(classNames(draft)), createdAt: 0 }
  })
}
