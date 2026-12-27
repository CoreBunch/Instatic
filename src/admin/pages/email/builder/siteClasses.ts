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
import { siteMailClass, type MailSiteStyles } from '@core/mail'
import type { StyleRule } from '@core/page-tree'
import { getCmsMailSiteStyles } from '@core/persistence'
import { bagToInlineStyle } from '@core/publisher'
import { getErrorMessage } from '@core/utils/errorMessage'
import { pushToast } from '@ui/components/Toast'
import { DESKTOP_WIDTH, PHONE_WIDTH } from './mailSite'

type Values = Record<string, string>

/** Sides written relative to the text, as the sides an email knows. */
const PHYSICAL: Readonly<Record<string, string>> = {
  paddingInlineStart: 'paddingLeft', paddingInlineEnd: 'paddingRight', paddingBlockStart: 'paddingTop', paddingBlockEnd: 'paddingBottom',
  marginBlockStart: 'marginTop', marginBlockEnd: 'marginBottom', inlineSize: 'width', blockSize: 'height', maxInlineSize: 'maxWidth',
  textDecorationLine: 'textDecoration',
}
const camel = (name: string) => name.replace(/-([a-z])/g, (_match, letter: string) => letter.toUpperCase())

/** The single properties a style bag sets: `padding` is four of them. */
function propertiesOf(bag: Record<string, unknown>, probe: HTMLElement): string[] {
  probe.style.cssText = bagToInlineStyle(bag)
  return Array.from(probe.style, camel)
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

/** The values of every class at the frame's present width. */
function readValues(view: Window, elements: readonly HTMLElement[], { classes, contexts }: MailSiteStyles): Values[] {
  const probe = view.document.createElement('div')
  const color = colorReader()
  const inForce = contexts.filter(({ media }) => view.matchMedia(media).matches)
  return classes.map((rule, at) => {
    const set = new Set([rule.styles, ...inForce.map(({ id }) => rule.contextStyles[id] ?? {})].flatMap((bag) => propertiesOf(bag, probe)))
    const computed = view.getComputedStyle(elements[at])
    const values: Values = {}
    for (const name of set) {
      const property = PHYSICAL[name] ?? name
      const value = computed.getPropertyValue(property.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`))
      if (value === '') continue
      if (property.endsWith('Color') || property === 'color') values[property] = color(value)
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
  Object.assign(frame.style, { position: 'fixed', visibility: 'hidden', border: '0', left: '-9999px', height: '900px', width: `${DESKTOP_WIDTH}px` })
  document.body.append(frame)
  try {
    const view = frame.contentWindow
    if (!view) return []
    // A constructed sheet loads nothing from elsewhere: `@import` has no effect in one.
    const sheet = new (view as Window & typeof globalThis).CSSStyleSheet()
    sheet.replaceSync(site.css)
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
    frame.style.width = `${PHONE_WIDTH}px`
    const mobile = readValues(view, elements, site)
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
    getCmsMailSiteStyles(controller.signal)
      .then(resolveSiteClasses)
      .catch((err: unknown) => {
        if (!controller.signal.aborted) {
          console.error('[useSiteClasses] load failed:', err)
          pushToast({ kind: 'error', title: 'Your site’s classes are not available in this email', body: getErrorMessage(err, 'Unknown error') })
        }
        return []
      })
      .then((loaded) => { if (!controller.signal.aborted) setClasses(loaded) })
    return () => controller.abort()
  }, [])
  return classes
}
