import { describe, expect, it } from 'bun:test'
import { createElement, type ComponentProps } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import '../../../server/richtextSanitizer'
import { TextEditor } from '@modules/email/editors'
import {
  arrangeMailTree,
  mailCanvasCss,
  mailColor,
  mailModuleTakes,
  mailStartingStyles,
  renderMailContent,
  type MailContent,
  mailStarters,
  MailDesignError,
  parseMailDesign,
  renderMailDesign,
  type MailDesign,
  type MailTemplateVariable,
} from '@core/mail'

const VARIABLES: MailTemplateVariable[] = [
  { name: 'member.name', label: 'Name', sample: 'Ada' },
  { name: 'postal.address', label: 'Address', sample: '' },
  { name: 'unsubscribe.link', label: 'Unsubscribe', sample: '', kind: 'link' },
  { name: 'preferences.link', label: 'Preferences', sample: '', kind: 'link' },
]
const VALUES = {
  'site.name': 'Northlight', 'site.url': 'https://site.test', 'member.name': 'Ada', 'postal.address': '1 Main Street, Prague',
  'unsubscribe.link': 'https://site.test/u/abc', 'preferences.link': 'https://site.test/p/abc',
}

function ids(): () => string {
  let count = 0
  return () => `n${(count += 1)}`
}
function buildMailDesign(id: string, newId: () => string): MailDesign {
  const starter = mailStarters('broadcast', '', newId).find((candidate) => candidate.id === id)
  if (!starter) throw new Error(`No starter "${id}"`)
  return starter.design
}
function render(design: MailDesign, values: Record<string, string> = VALUES, track?: (address: string) => string) {
  return renderMailDesign({ subject: 'Hello {member.name|there}', preheader: 'A peek', design, variables: VARIABLES }, values, track)
}
function withNode(moduleId: string, props: Record<string, unknown>, extra: Record<string, unknown> = {}): MailDesign {
  const design = buildMailDesign('blank', ids())
  const section = design.tree.nodes[design.tree.nodes[design.tree.rootNodeId].children[0]]
  design.tree.nodes.x = { id: 'x', moduleId, props, breakpointOverrides: {}, children: [], classIds: [], parentId: section.id, ...extra }
  section.children = ['x']
  return design
}
const rule = (id: string, styles: Record<string, unknown>, mobile: Record<string, unknown> = {}, order = 0) => ({
  id, name: id, kind: 'class' as const, selector: `.${id}`, order, styles, contextStyles: { mobile }, createdAt: 0, updatedAt: 0,
})

describe('every starting point', () => {
  for (const starter of mailStarters('broadcast', '', ids())) {
    it(`${starter.id} compiles to HTML a mail client reads`, () => {
      const design = buildMailDesign(starter.id, ids())
      expect(parseMailDesign(JSON.parse(JSON.stringify(design))).tree.rootNodeId).toBe(design.tree.rootNodeId)
      const mail = render(design)
      expect(mail.html).not.toMatch(/var\(|\d(rem|vw)\b|flex|oklch|display:grid|undefined|NaN/)
      expect(mail.html.split('<!--[if mso]>').length).toBe(mail.html.split('<![endif]-->').length)
      for (const tag of ['table', 'tr', 'td', 'div', 'a']) {
        expect([tag, mail.html.match(new RegExp(`<${tag}[ >]`, 'g'))?.length ?? 0]).toEqual([tag, mail.html.match(new RegExp(`</${tag}>`, 'g'))?.length ?? 0])
      }
      for (const table of mail.html.match(/<table[^>]*>/g) ?? []) expect(table).toContain('role="presentation"')
      expect(mail.html).toContain('https://site.test/u/abc')
      expect(mail.text).toContain('Unsubscribe (https://site.test/u/abc)')
      expect([...mail.unknown, ...mail.missing, ...mail.refused, ...mail.issues.filter((issue) => issue.level === 'error')]).toEqual([])
      expect(mail.issues.filter((issue) => issue.message.includes('left out'))).toEqual([])
    })
  }
})

describe('a design made from a text email', () => {
  const [own] = mailStarters('account', 'Hello.\n\n[Confirm]({unsubscribe.link})\n\nIgnore this **if** it was not you.', ids())
  it('keeps the words, makes the lone link a button and offers no way to unsubscribe', () => {
    const mail = render(own.design)
    expect(own.id).toBe('text')
    expect(Object.values(own.design.tree.nodes).filter((node) => node.moduleId === 'email.button').map((node) => node.props.href)).toEqual(['{unsubscribe.link}'])
    expect(mail.text).toContain('Hello.')
    expect(mail.html).toContain('<strong>if</strong>')
    expect(mail.html).not.toContain('Unsubscribe')
    expect(mail.issues.filter((issue) => issue.level === 'error')).toEqual([])
  })
  it('is offered only when there is text', () => {
    expect(mailStarters('account', ' ', ids()).map((starter) => starter.id)).toEqual(['blank'])
  })
})

describe('values', () => {
  it('writes the fallback when a value is empty, and the value when it is not', () => {
    const design = buildMailDesign('welcome', ids())
    expect(render(design).text).toContain('Welcome, Ada')
    expect(render(design, { ...VALUES, 'member.name': '' }).text).toContain('Welcome, friend')
    expect(render(design, { ...VALUES, 'member.name': '' }).subject).toBe('Hello there')
  })

  it('never lets a value be markup', () => {
    const mail = render(buildMailDesign('welcome', ids()), { ...VALUES, 'member.name': '<img src=x onerror=1>' })
    expect(mail.html).not.toContain('<img src=x')
    expect(mail.html).toContain('&lt;img src=x')
  })

  it('reports a variable that does not exist', () => {
    expect(render(withNode('email.heading', { text: 'Hi {member.nmae}', level: 'h2' })).unknown).toEqual(['member.nmae'])
  })

  it('counts clicks in the HTML only, and never on a personal link', () => {
    const mail = render(buildMailDesign('announcement', ids()), VALUES, (address) => `https://site.test/c?${encodeURIComponent(address)}`)
    expect(mail.html).toContain('https://site.test/c?https%3A%2F%2Fsite.test')
    expect(mail.html).toContain('href="https://site.test/u/abc"')
    expect(mail.text).not.toContain('/c?')
  })
})

describe('addresses', () => {
  const button = (href: string) => render(withNode('email.button', { label: 'Go', href, align: 'left' }))
  it('accepts the site address with a path, and a path on the site', () => {
    expect(button('{site.url}/pricing').html).toContain('href="https://site.test/pricing"')
    expect(button('/pricing').html).toContain('href="https://site.test/pricing"')
  })
  it('refuses a personal link inside another address, scripts and nothing', () => {
    for (const href of ['https://evil.test/?t={unsubscribe.link}', 'javascript:alert(1)', '//evil.test', '']) {
      expect(button(href).issues.some((issue) => issue.level === 'error' && issue.nodeId === 'x')).toBe(true)
      expect(button(href).html).not.toContain('evil.test')
    }
  })
})

describe('styles', () => {
  it('applies classes in order, then inline styles, and puts what differs on a phone in the media query', () => {
    const design = withNode('email.heading', { text: 'Big', level: 'h1' }, { classIds: ['b', 'a'], inlineStyles: { color: 'rgb(255, 0, 0)' } })
    design.styleRules = { a: rule('a', { fontSize: '40px', color: '#00ff00' }, { fontSize: '24px' }, 1), b: rule('b', { fontSize: '10px' }, {}, 0) }
    const { html } = render(design)
    expect(html).toMatch(/<h1 class="m\d+" style="[^"]*font-size:40px;[^"]*color:#ff0000;/)
    expect(html).toMatch(/\.m\d+\{font-size:24px !important;\}/)
  })

  it('says which styles were left out', () => {
    const design = withNode('email.heading', { text: 'Big', level: 'h1' }, { inlineStyles: { boxShadow: '0 0 4px red', position: 'absolute' } })
    const mail = render(design)
    expect(mail.html).not.toContain('absolute')
    expect(mail.issues.some((issue) => issue.message.includes('box-shadow, position'))).toBe(true)
  })

  it('cannot be used to break out of a style attribute', () => {
    const design = withNode('email.heading', { text: 'x', level: 'h1' }, {
      inlineStyles: { color: 'red"><script>', fontFamily: 'A"><script>alert(1)</script>', borderTopStyle: 'solid;x:y' },
    })
    expect(render(design).html).not.toContain('<script>')
  })

  it('writes any colour the picker makes as hex', () => {
    expect([mailColor('#abc'), mailColor('rgba(0,0,0,.5)'), mailColor('hsl(0 100% 50%)'), mailColor('hsla(120, 100%, 50%, 1)'), mailColor('nonsense')])
      .toEqual(['#aabbcc', '#808080', '#ff0000', '#00ff00', null])
  })

  it('shows the same defaults on the canvas', () => {
    expect(mailCanvasCss()).toContain(':where([data-module-id="email.button"]){background-color:#18181b')
  })
})

describe('columns', () => {
  it('shares the width out exactly, for Outlook too', () => {
    const mail = render(buildMailDesign('newsletter', ids()))
    const widths = [...mail.html.matchAll(/<!--\[if mso\]><td width="(\d+)"/g)].map((match) => Number(match[1]))
    expect(widths).toEqual([256, 280])
    expect(widths[0] + widths[1]).toBe(536)
  })
})

describe('what is not a design', () => {
  it('refuses a page element, a loop, a missing child and no body', () => {
    const page = withNode('base.container', {})
    const loop = buildMailDesign('blank', ids())
    loop.tree.nodes[loop.tree.nodes[loop.tree.rootNodeId].children[0]].children = [loop.tree.rootNodeId]
    const missing = buildMailDesign('blank', ids())
    missing.tree.nodes[missing.tree.rootNodeId].children = ['gone']
    for (const bad of [page, loop, missing, {}, null, { tree: { rootNodeId: 'a', nodes: {} } }]) {
      expect(() => parseMailDesign(bad)).toThrow(MailDesignError)
    }
  })
})

describe('on a phone', () => {
  it('shrinks a picture to the screen and restyles a button', () => {
    const picture = render(withNode('email.image', { src: 'https://site.test/a.png', alt: '', href: '', align: 'left' }, { inlineStyles: { width: '520px' } }))
    expect(picture.html).toMatch(/<img [^>]*class="[^"]*\bimg\b[^"]*"/)
    expect(picture.html).toContain('alt=""')
    const design = withNode('email.button', { label: 'Go', href: 'https://a.test', align: 'left' }, { classIds: ['a'] })
    design.styleRules = { a: rule('a', { color: '#ffffff' }, { color: '#112233', backgroundColor: '#ddeeff' }) }
    const { html } = render(design)
    expect(html).toMatch(/@media[^{]*\{[\s\S]*color:#112233 !important/)
    expect(html).toMatch(/background-color:#ddeeff !important/)
  })
})

describe('what a module takes', () => {
  it('drops a style it cannot carry, says so, and starts from its own look', () => {
    expect([mailModuleTakes('email.button', 'backgroundColor'), mailModuleTakes('email.text', 'backgroundImage')]).toEqual([true, false])
    const design = withNode('email.button', { label: 'Go', href: 'https://a.test', align: 'left' }, { inlineStyles: { backgroundColor: '#ff0000' } })
    expect(mailStartingStyles(design, 'x').backgroundColor).toBe('#18181b')
  })
})

describe('keeping the tree a shape an email can have', () => {
  const kinds = (design: MailDesign, id = design.tree.rootNodeId): unknown[] =>
    design.tree.nodes[id].children.map((child) => {
      const below = kinds(design, child)
      const kind = design.tree.nodes[child].moduleId.replace('email.', '')
      return below.length > 0 ? [kind, below] : kind
    })
  /** The blank start ends with the small print, in a section of its own. */
  const footer = ['section', ['text']]
  const node = (design: MailDesign, id: string, moduleId: string, parentId: string, props: Record<string, unknown> = {}) => {
    design.tree.nodes[id] = { id, moduleId, props, breakpointOverrides: {}, children: [], classIds: [], parentId }
    design.tree.nodes[parentId].children.push(id)
  }

  it('puts a section around what was dropped on the body', () => {
    const design = withNode('email.text', { text: 'In' })
    node(design, 'loose', 'email.text', design.tree.rootNodeId, { text: 'Loose' })
    arrangeMailTree(design.tree, () => crypto.randomUUID())
    expect(kinds(design)).toEqual([['section', ['text']], footer, ['section', ['text']]])
  })

  it('takes sections out of each other, in the order they are read', () => {
    const design = withNode('email.text', { text: 'One' })
    const outer = design.tree.nodes.x.parentId!
    const last = design.tree.nodes[design.tree.rootNodeId].children.at(-1)!
    node(design, 'two', 'email.section', outer)
    node(design, 'three', 'email.section', 'two')
    node(design, 'four', 'email.section', outer)
    arrangeMailTree(design.tree, () => crypto.randomUUID())
    expect(design.tree.nodes[design.tree.rootNodeId].children).toEqual([outer, 'two', 'three', 'four', last])
    expect(['two', 'three', 'four'].map((id) => design.tree.nodes[id].parentId)).toEqual(Array(3).fill(design.tree.rootNodeId))
  })

  it('gives a column dropped anywhere a row of its own', () => {
    const design = withNode('email.column', {})
    arrangeMailTree(design.tree, () => crypto.randomUUID())
    expect(kinds(design)).toEqual([['section', [['columns', ['column']]]], footer])
  })
})

describe('what a broadcast must carry', () => {
  const content = (patch: Partial<MailContent>): MailContent => ({ format: 'text', subject: 'S', preheader: 'P', body: 'Hello', design: null, fromAddress: '', fromName: '', replyTo: '', ...patch })
  const send = (patch: Partial<MailContent>) => renderMailContent(content(patch), { variables: VARIABLES, values: VALUES, marketing: true })
  const errors = (patch: Partial<MailContent>) => send(patch).issues.filter((issue) => issue.level === 'error').length

  it('adds only the small print a text email does not have yet', () => {
    const times = (text: string, part: string) => text.split(part).length - 1
    for (const body of ['Hello', 'Hello\n\n{postal.address}', 'Hello\n\n[Stop]({unsubscribe.link})', 'Hello\n\n{postal.address}\n\n[Stop]({unsubscribe.link})']) {
      const { text } = send({ body })
      expect([body, times(text, '1 Main Street'), times(text, 'https://site.test/u/abc')]).toEqual([body, 1, 1])
    }
  })

  it('is not satisfied by a footer nobody, or nobody on a phone, can see', () => {
    const footed = () => buildMailDesign('newsletter', ids())
    expect(errors({ format: 'design', design: footed() })).toBe(0)
    for (const hide of [{ hidden: true }, { props: { hideOnPhone: true } }]) {
      const design = footed()
      const last = design.tree.nodes[design.tree.nodes[design.tree.rootNodeId].children.at(-1)!]
      Object.assign(last, hide)
      expect(errors({ format: 'design', design })).toBe(2)
    }
  })
})

it('shows no script of a text block on the canvas', () => {
  const html = renderToStaticMarkup(createElement(TextEditor, { props: { text: 'Hi **you** <img src=x onerror="alert(1)"><script>alert(1)</script><a href="javascript:alert(1)">x</a>' } } as unknown as ComponentProps<typeof TextEditor>))
  expect(html).toContain('<strong>you</strong>')
  expect(html).not.toMatch(/onerror|<script|javascript:/)
})

it('lets no value of a plugin choose an image, though the owner draws the email', () => {
  const design = withNode('email.image', { src: '{pic}', alt: 'Picture', href: '' })
  const content: MailContent = { format: 'design', subject: 'Hi', preheader: 'x', body: '', design, fromAddress: '', fromName: '', replyTo: '' }
  const variables: MailTemplateVariable[] = [{ name: 'pic', label: 'Picture', sample: '', kind: 'link' }]
  const html = (key: string) => renderMailContent(content, { key, variables, values: { ...VALUES, pic: 'https://evil.test/p.png' }, marketing: false }).html
  expect(html('plugin.acme.shop~receipt')).not.toContain('evil.test')
  expect(html('member.welcome')).toContain('evil.test')
  const text = withNode('email.text', { text: '![a]({pic}) [Plans](/pricing) [Write](mailto:a@example.com)' })
  const written = renderMailContent({ ...content, design: text }, { key: 'plugin.acme.shop~receipt', variables, values: { ...VALUES, pic: 'https://evil.test/p.png' }, marketing: false }).html
  expect(written).not.toContain('evil.test')
  expect(written).toContain('https://site.test/pricing')
  expect(written).toContain('mailto:a@example.com')
  design.tree.nodes.x.props.src = '/uploads/logo.png'
  expect(html('plugin.acme.shop~receipt')).toContain('https://site.test/uploads/logo.png')
})
