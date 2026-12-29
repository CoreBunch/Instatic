/**
 * Works out what the site's classes come to in an email.
 *
 * Variables, `clamp()`, `rem`, `color-mix()` and breakpoints are what a
 * browser is for, so it is asked: the site's CSS goes into a hidden frame as
 * wide as the email, each class onto an element of its own, and the computed
 * value of every property the class sets is read back. The elements are not
 * displayed, so nothing is laid out and no image is loaded.
 */
import { useEffect, useState } from 'react'
import { MAIL_DESKTOP_WIDTH, MAIL_PHONE_WIDTH, siteMailClass, type MailSiteStyles } from '@core/mail'
import type { StyleRule } from '@core/page-tree'
import { getCmsMailSiteStyles } from '@core/persistence'
import { bagToInlineStyle } from '@core/publisher'
import { getErrorMessage } from '@core/utils/errorMessage'
import { pushToast } from '@ui/components/Toast'

type Values = Record<string, string>

const PATIENCE_MS = 8000

/** Sides written relative to the text, as the sides an email knows. */
const PHYSICAL: Readonly<Record<string, string>> = {
  paddingInlineStart: 'paddingLeft', paddingInlineEnd: 'paddingRight', paddingBlockStart: 'paddingTop', paddingBlockEnd: 'paddingBottom',
  marginInlineStart: 'marginLeft', marginInlineEnd: 'marginRight', marginBlockStart: 'marginTop', marginBlockEnd: 'marginBottom', inlineSize: 'width', blockSize: 'height', maxInlineSize: 'maxWidth', minBlockSize: 'minHeight',
  textDecorationLine: 'textDecoration',
}
const camel = (name: string) => name.replace(/-([a-z])/g, (_match, letter: string) => letter.toUpperCase())

const kebab = (name: string) => name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)

/** The single properties some style bags set, the later over the earlier: `padding` is four of them. One that is inherited has no value of its own. */
function propertiesOf(bags: ReadonlyArray<Record<string, unknown>>, probe: HTMLElement): Set<string> {
  const set = new Set<string>()
  for (const bag of bags) {
    probe.style.cssText = bagToInlineStyle(bag)
    for (const name of Array.from(probe.style)) {
      if (/^(inherit|unset)$/.test(probe.style.getPropertyValue(name))) set.delete(PHYSICAL[camel(name)] ?? camel(name))
      else set.add(PHYSICAL[camel(name)] ?? camel(name))
    }
  }
  return set
}

/** Any colour a browser knows (`oklch()`, `color-mix()`), as `rgb()`. */
function colorReader(): (value: string) => string {
  const context = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d', { willReadFrequently: true })
  return (value) => {
    if (!context || /^rgba?\(|^transparent$/.test(value)) return value
    context.clearRect(0, 0, 1, 1)
    context.fillStyle = value
    context.fillRect(0, 0, 1, 1)
    const [r, g, b, a] = context.getImageData(0, 0, 1, 1).data
    return `rgba(${r}, ${g}, ${b}, ${a / 255})`
  }
}

const isClear = (value: string) => value === 'transparent' || /^rgba\(.*, 0\)$/.test(value)

/** The values of every class at the frame's present width, also of what `wider` sets: what a class does on a wide screen only, it undoes on a phone. */
function readValues(view: Window, elements: readonly HTMLElement[], { classes, contexts }: MailSiteStyles, wider: readonly Values[] = []): Values[] {
  const probe = view.document.createElement('div')
  const color = colorReader()
  const inForce = contexts.filter(({ media }) => view.matchMedia(media).matches)
  return classes.map((rule, at) => {
    const set = propertiesOf([rule.styles, ...inForce.map(({ id }) => rule.contextStyles[id] ?? {})], probe)
    for (const property of Object.keys(wider[at] ?? {})) set.add(property)
    const computed = view.getComputedStyle(elements[at])
    const values: Values = {}
    for (const property of set) {
      const value = computed.getPropertyValue(kebab(property))
      if (value === '') continue
      if (property === 'backgroundColor' && isClear(color(value))) values[property] = 'transparent'
      else if (property.endsWith('Color') || property === 'color') values[property] = color(value)
      // As a share of the text size, so that it still fits text of another size.
      else if (property === 'lineHeight') values[property] = String(Math.round((parseFloat(value) / parseFloat(computed.fontSize)) * 100) / 100)
      else values[property] = value
    }
    return values
  })
}

export function resolveSiteClasses(site: MailSiteStyles): StyleRule[] {
  if (site.classes.length === 0) return []
  const frame = document.createElement('iframe')
  frame.setAttribute('aria-hidden', 'true')
  frame.tabIndex = -1
  Object.assign(frame.style, { position: 'fixed', visibility: 'hidden', border: '0', left: '-9999px', height: '900px', width: `${MAIL_DESKTOP_WIDTH}px` })
  document.body.append(frame)
  try {
    const view = frame.contentWindow
    if (!view) return []
    // A constructed sheet loads nothing from elsewhere: `@import` has no effect in one.
    const sheet = new (view as Window & typeof globalThis).CSSStyleSheet()
    // A border without a style is computed as 0 wide, whatever the class says. `:where()` gives way to any class.
    sheet.replaceSync(`:where(div){border-style:solid}\n${site.css}`)
    view.document.adoptedStyleSheets = [sheet]
    const list = view.document.createElement('div')
    list.style.setProperty('display', 'none', 'important')
    const elements = site.classes.map((rule) => {
      const element = view.document.createElement('div')
      element.className = rule.name
      return element
    })
    list.append(...elements)
    view.document.body.append(list)
    const desktop = readValues(view, elements, site)
    frame.style.width = `${MAIL_PHONE_WIDTH}px`
    const mobile = readValues(view, elements, site, desktop)
    return site.classes.flatMap((rule, at) => siteMailClass(rule, at, desktop[at], mobile[at]) ?? [])
  } finally {
    frame.remove()
  }
}

/** The site's classes, or null while they are on their way. An email can be designed without them, so a failure is told and passed over. */
export function useSiteClasses(): StyleRule[] | null {
  const [classes, setClasses] = useState<StyleRule[] | null>(null)
  useEffect(() => {
    const controller = new AbortController()
    let left = false
    // The email can be designed without them: a server that does not answer must not keep the builder shut.
    const timer = window.setTimeout(() => controller.abort(), PATIENCE_MS)
    getCmsMailSiteStyles(controller.signal)
      .then(resolveSiteClasses)
      .catch((err: unknown) => {
        if (!left) {
          console.error('[useSiteClasses] load failed:', err)
          pushToast({ kind: 'error', title: 'Your site’s classes are not available in this email', body: getErrorMessage(err, 'Unknown error') })
        }
        return []
      })
      .then((loaded) => { if (!left) setClasses(loaded) })
      .finally(() => window.clearTimeout(timer))
    return () => {
      left = true
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [])
  return classes
}
