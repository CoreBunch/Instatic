import { describe, expect, it } from 'bun:test'
import '../../../server/richtextSanitizer'
import {
  mailCanvasCss,
  mailColor,
  mailTakesStyle,
  type MailPictures,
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
    expect(Object.values(own.design.tree.nodes).filter((node) => node.moduleId === 'base.button').map((node) => node.props.href)).toEqual(['{unsubscribe.link}'])
    expect(mail.text).toContain('Hello.')
    expect(mail.html).toMatch(/<strong[^>]*>if<\/strong>/)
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
    expect(render(withNode('base.text', { text: 'Hi {member.nmae}', tag: 'h2' })).unknown).toEqual(['member.nmae'])
  })

  it('counts clicks in the HTML only, and never on a personal link', () => {
    const mail = render(buildMailDesign('announcement', ids()), VALUES, (address) => `https://site.test/c?${encodeURIComponent(address)}`)
    expect(mail.html).toContain('https://site.test/c?https%3A%2F%2Fsite.test')
    expect(mail.html).toContain('href="https://site.test/u/abc"')
    expect(mail.text).not.toContain('/c?')
  })
})

describe('addresses', () => {
  const button = (href: string) => render(withNode('base.button', { label: 'Go', href }))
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
    const design = withNode('base.text', { text: 'Big', tag: 'h1' }, { classIds: ['b', 'a'], inlineStyles: { color: 'rgb(255, 0, 0)' } })
    design.styleRules = { a: rule('a', { fontSize: '40px', color: '#00ff00' }, { fontSize: '24px' }, 1), b: rule('b', { fontSize: '10px' }, {}, 0) }
    const { html } = render(design)
    expect(html).toMatch(/<h1 class="m\d+" style="[^"]*font-size:40px;[^"]*color:#ff0000;/)
    expect(html).toMatch(/\.m\d+\{font-size:24px !important;\}/)
  })

  it('says which styles were left out', () => {
    const design = withNode('base.text', { text: 'Big', tag: 'h1' }, { inlineStyles: { boxShadow: '0 0 4px red', position: 'absolute' } })
    const mail = render(design)
    expect(mail.html).not.toContain('absolute')
    expect(mail.issues.some((issue) => issue.message.includes('box-shadow, position'))).toBe(true)
  })

  it('cannot be used to break out of a style attribute', () => {
    const design = withNode('base.text', { text: 'x', tag: 'h1' }, {
      inlineStyles: { color: 'red"><script>', fontFamily: 'A"><script>alert(1)</script>', borderTopStyle: 'solid;x:y' },
    })
    expect(render(design).html).not.toContain('<script>')
  })

  it('writes any colour the picker makes as hex', () => {
    expect([mailColor('#abc'), mailColor('rgba(0,0,0,.5)'), mailColor('hsl(0 100% 50%)'), mailColor('hsla(120, 100%, 50%, 1)'), mailColor('nonsense')])
      .toEqual(['#aabbcc', '#808080', '#ff0000', '#00ff00', null])
  })

  it('has what a page starts from on the canvas', () => {
    expect(mailCanvasCss()).toContain('[data-module-id="base.button"]')
  })
})

describe('columns', () => {
  it('shares the width out exactly, for Outlook too', () => {
    const mail = render(buildMailDesign('newsletter', ids()))
    const widths = [...mail.html.matchAll(/<!--\[if mso\]><td width="(\d+)"/g)].map((match) => Number(match[1]))
    expect(widths).toEqual([268, 268])
    expect(widths[0] + widths[1]).toBe(536)
  })
})

describe('what is not a design', () => {
  it('refuses a page element, a loop, a missing child and no body', () => {
    const page = withNode('base.form', {})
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
    const picture = render(withNode('base.image', { src: 'https://site.test/a.png', htmlAttributes: { alt: '' } }, { inlineStyles: { width: '520px' } }))
    expect(picture.html).toMatch(/<img [^>]*width="520"[^>]*width:100%;max-width:520px/)
    expect(picture.html).toContain('alt=""')
    const design = withNode('base.button', { label: 'Go', href: 'https://a.test' }, { classIds: ['a'] })
    design.styleRules = { a: rule('a', { color: '#ffffff' }, { color: '#112233', backgroundColor: '#ddeeff' }) }
    const { html } = render(design)
    expect(html).toMatch(/@media[^{]*\{[\s\S]*color:#112233 !important/)
    expect(html).toMatch(/background-color:#ddeeff !important/)
  })
})

/** An element with others in it, in the first section. */
function withTree(classStyles: Record<string, ReturnType<typeof rule>>, build: (add: (id: string, parent: string, moduleId: string, props?: Record<string, unknown>, extra?: Record<string, unknown>) => void) => void): MailDesign {
  const design = withNode('base.container', { tag: 'div', customTag: '' }, { classIds: ['x'] })
  design.styleRules = classStyles
  build((id, parentId, moduleId, props = { tag: 'div', customTag: '' }, extra = {}) => {
    design.tree.nodes[id] = { id, moduleId, props, breakpointOverrides: {}, children: [], classIds: [], parentId, ...extra }
    design.tree.nodes[parentId].children.push(id)
  })
  return design
}

describe('the layouts of a page', () => {
  const cells = (add: (id: string, parent: string, moduleId: string, props?: Record<string, unknown>) => void, count: number) => {
    for (let at = 0; at < count; at += 1) add(`c${at}`, 'x', 'base.text', { text: `Cell ${at}`, tag: 'p' })
  }

  it('makes a grid a table of columns, stacked on a phone when its phone styles say so', () => {
    const grid = (mobile: Record<string, unknown>) => render(withTree({ x: rule('x', { display: 'grid', gridTemplateColumns: '1fr 2fr', columnGap: '30px' }, mobile) }, (add) => cells(add, 2))).html
    expect(grid({ gridTemplateColumns: '1fr' })).toContain('Cell 1')
    expect(grid({ gridTemplateColumns: '1fr' })).not.toMatch(/display:\s*(grid|flex)/)
    expect(grid({ gridTemplateColumns: '1fr' })).not.toBe(grid({}))
  })

  it('writes a flex row in its direction', () => {
    const order = (direction: string) => {
      const { html } = render(withTree({ x: rule('x', { display: 'flex', flexDirection: direction }) }, (add) => cells(add, 2)))
      return (html.indexOf('Cell 0') < html.indexOf('Cell 1')) !== html.includes('dir="rtl"')
    }
    expect([order('row'), order('row-reverse'), order('column')]).toEqual([true, false, true])
  })

  it('keeps every element of a deep tree', () => {
    const { html, text } = render(withTree({ x: rule('x', {}) }, (add) => {
      add('a', 'x', 'base.container')
      add('b', 'a', 'base.container')
      add('t', 'b', 'base.text', { text: 'Deep down', tag: 'p' })
      add('l', 'b', 'base.list', { items: 'One\nTwo', listType: 'ordered' })
    }))
    for (const said of [html, text]) for (const word of ['Deep down', 'One', 'Two']) expect(said).toContain(word)
  })

  it('joins links and words in one paragraph', () => {
    const { html, text } = render(withTree({ x: rule('x', {}) }, (add) => {
      add('p', 'x', 'base.container', { tag: 'custom', customTag: 'p' })
      add('w', 'p', 'base.text', { text: 'Read ', tag: 'none' })
      add('a', 'p', 'base.link', { text: 'the plans', href: '/pricing' })
    }))
    expect(html).toMatch(/Read <a [^>]*href="https:\/\/site\.test\/pricing"[^>]*>the plans<\/a>/)
    expect(text).toContain('Read the plans (https://site.test/pricing)')
  })
})

describe('what a layout must not get wrong', () => {
  const css = (html: string) => /<style>@media.*?<\/style>/s.exec(html)![0]
  const phone = (name: string, desktop: Record<string, unknown>, mobile: Record<string, unknown>) => ({ [name]: rule(name, desktop, mobile) })

  it('stays quick however deep the containers are', () => {
    const start = performance.now()
    render(withTree({ x: rule('x', {}) }, (add) => {
      for (let at = 0; at < 60; at += 1) add(`d${at}`, at === 0 ? 'x' : `d${at - 1}`, 'base.container')
      add('t', 'd59', 'base.text', { text: 'Deep', tag: 'p' })
    }))
    expect(performance.now() - start).toBeLessThan(1000)
  })

  it('hides on a phone what is hidden there, whatever the row around it does', () => {
    const { html } = render(withTree({ ...phone('x', { display: 'flex' }, { flexDirection: 'column' }), ...phone('gone', {}, { display: 'none' }) }, (add) => {
      add('a', 'x', 'base.text', { text: 'Kept', tag: 'p' })
      add('b', 'x', 'base.text', { text: 'Hidden', tag: 'p' }, { classIds: ['gone'] })
    }))
    // The rules are of one weight, so the last one wins.
    expect(css(html)).toMatch(/\.m\d+\{display:none !important;\}\}<\/style>$/)
  })

  it('gives a phone the width and height it is told, not the ones of a desktop', () => {
    const { html } = render(withTree(phone('x', { width: '200px', minHeight: '200px' }, { width: '100%', minHeight: '50px' }), (add) => add('a', 'x', 'base.text', { text: 'Hi', tag: 'p' })))
    expect(css(html)).toContain('{width:100% !important;max-width:100% !important;}')
    expect(css(html)).toContain('{height:50px !important;}')
  })

  it('moves a button with the text around it on a phone', () => {
    const { html } = render(withTree(phone('x', {}, { textAlign: 'center' }), (add) => add('a', 'x', 'base.button', { label: 'Go', href: 'https://a.test' })))
    expect(css(html)).toContain('>table{float:none !important;margin:0 auto !important;}')
  })

  it('loses no list in a line of text', () => {
    const { text } = render(withTree(phone('x', {}, {}), (add) => {
      add('a', 'x', 'base.text', { text: 'Before ', tag: 'none' })
      add('b', 'x', 'base.list', { items: 'One\nTwo', listType: 'unordered' }, { inlineStyles: { display: 'inline-block' } })
    }))
    expect(text).toMatch(/Before\s+One\nTwo/)
  })

  it('keeps the address of a link apart from what follows it', () => {
    const { text } = render(withTree(phone('x', {}, {}), (add) => {
      add('a', 'x', 'base.link', { text: 'Bye', href: '{unsubscribe.link}' })
      add('b', 'x', 'base.text', { text: '@evil.test/x', tag: 'none' })
    }))
    expect(text).toContain('Bye (https://site.test/u/abc) @evil.test/x')
  })

  it('says so when an element would show only to some on a page', () => {
    const { issues } = render(withNode('base.text', { text: 'Hi', tag: 'p', showWhen: { visitor: 'signedIn' } }))
    expect(issues.filter((issue) => issue.nodeId === 'x').map((issue) => issue.level)).toEqual(['warning'])
  })
})

describe('what an email takes', () => {
  it('is the layout and look of a page, without what no mail client shows', () => {
    expect(['display', 'gridTemplateColumns', 'gap', 'padding', 'borderRadius', 'color'].filter((name) => !mailTakesStyle(name))).toEqual([])
    expect(['boxShadow', 'position', 'transform', 'filter'].filter(mailTakesStyle)).toEqual([])
  })
})

describe('pictures', () => {
  const PATH = '/uploads/a.png'
  const picture = (props: Record<string, unknown>, pictures?: MailPictures) => {
    const design = withNode('base.image', { src: PATH, ...props })
    const mail = renderMailDesign({ subject: 'S', preheader: 'P', design, variables: VARIABLES, pictures }, VALUES)
    return { alt: /<img [^>]*alt="([^"]*)"/.exec(mail.html)?.[1], hint: mail.issues.some((issue) => issue.nodeId === 'x' && issue.level === 'warning') }
  }
  const known = (alt: string): MailPictures => ({ [PATH]: { alt, width: 300, height: 200 } })

  it('are described by the media library, unless the email has its own words', () => {
    expect(picture({}, known('A cabin'))).toEqual({ alt: 'A cabin', hint: false })
    expect(picture({ htmlAttributes: { alt: 'Our cabin' } }, known('A cabin'))).toEqual({ alt: 'Our cabin', hint: false })
  })
  it('are asked about only when it is known that nobody described them', () => {
    expect(picture({}, known(''))).toEqual({ alt: '', hint: true })
    expect(picture({ htmlAttributes: { alt: '' } }, known(''))).toEqual({ alt: '', hint: false })
    expect(picture({})).toEqual({ alt: '', hint: false })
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

  it('is not satisfied by a link without words, or by the name of a variable', () => {
    for (const patch of [{ text: '' }, { text: '\\{unsubscribe.link}', href: 'https://site.test' }]) {
      const design = buildMailDesign('newsletter', ids())
      const way = Object.values(design.tree.nodes).find((node) => node.props.href === '{unsubscribe.link}')!
      Object.assign(way.props, patch)
      expect(send({ format: 'design', design }).issues.map((issue) => issue.message).join()).toContain('must carry an unsubscribe link')
    }
  })

  it('is not satisfied by a footer nobody, or nobody on a phone, can see', () => {
    const footed = () => buildMailDesign('newsletter', ids())
    expect(errors({ format: 'design', design: footed() })).toBe(0)
    for (const hide of [{ hidden: true }, { classIds: ['gone'] }]) {
      const design = footed()
      const last = design.tree.nodes[design.tree.nodes[design.tree.rootNodeId].children.at(-1)!]
      design.styleRules.gone = rule('gone', {}, { display: 'none' }, 99)
      Object.assign(last, hide)
      expect(errors({ format: 'design', design })).toBe(2)
    }
  })
})

it('lets no value of a plugin choose an image, though the owner draws the email', () => {
  const design = withNode('base.image', { src: '{pic}', htmlAttributes: { alt: 'Picture' } })
  const content: MailContent = { format: 'design', subject: 'Hi', preheader: 'x', body: '', design, fromAddress: '', fromName: '', replyTo: '' }
  const variables: MailTemplateVariable[] = [{ name: 'pic', label: 'Picture', sample: '', kind: 'link' }]
  const html = (key: string) => renderMailContent(content, { key, variables, values: { ...VALUES, pic: 'https://evil.test/p.png' }, marketing: false }).html
  expect(html('plugin.acme.shop~receipt')).not.toContain('evil.test')
  expect(html('member.welcome')).toContain('evil.test')
  design.tree.nodes.x.props.src = '/uploads/logo.png'
  expect(html('plugin.acme.shop~receipt')).toContain('https://site.test/uploads/logo.png')
})
