/**
 * The site's own classes, offered in the email builder.
 *
 * A page's class may say `var(--primary)`, `clamp(…)` or `2rem`; an email has
 * to carry plain values. The server sends the classes with the CSS that gives
 * them their meaning, the builder has the browser work it out at the two
 * widths an email has (`builder/siteClasses.ts`), and what comes out here are
 * ordinary email classes. An email keeps those it uses, as they were: a later
 * change to the site does not reach into an email that is already written.
 */
import { Type, type Static } from '@sinclair/typebox'
import { StyleRuleSchema, type StyleRule } from '@core/page-tree'
import type { MailDesign } from './schema'
import { MAIL_MOBILE_CONTEXT, MAIL_STYLE_PROPERTIES, mailValue, type MailStyles } from './styles'

export const MailSiteStylesSchema = Type.Object({
  /** In the order in which the site applies them. */
  classes: Type.Array(StyleRuleSchema),
  /** The media query of each context a class may have its own values for. */
  contexts: Type.Array(Type.Object({ id: Type.String(), media: Type.String() })),
  /** The variables and classes those values refer to. */
  css: Type.String(),
})
export type MailSiteStyles = Static<typeof MailSiteStylesSchema>

/** What tells a class of the site from one that was made for this email. */
const SITE_CLASS_PREFIX = 'site:'

/** The id a class goes by on the other side: in an email for one of the site, on the site for one in an email. */
export function siteClassCounterpart(id: string): string {
  return id.startsWith(SITE_CLASS_PREFIX) ? id.slice(SITE_CLASS_PREFIX.length) : `${SITE_CLASS_PREFIX}${id}`
}

/** After the ready-made ones, before what is added to the email later, and the same every time it is opened. */
const SITE_CLASS_ORDER = 1000

/** One class of the site with plain values, or null when nothing of it has an email form. */
export function siteMailClass(rule: StyleRule, position: number, desktop: MailStyles, mobile: MailStyles): StyleRule | null {
  const styles: MailStyles = {}
  const onPhone: MailStyles = {}
  for (const property of MAIL_STYLE_PROPERTIES) {
    const wide = property in desktop ? mailValue(property, desktop[property]) : null
    const narrow = property in mobile ? mailValue(property, mobile[property]) : null
    if (wide !== null) styles[property] = wide
    if (narrow !== null && narrow !== wide) onPhone[property] = narrow
  }
  if (Object.keys(styles).length + Object.keys(onPhone).length === 0) return null
  return {
    id: `${SITE_CLASS_PREFIX}${rule.id}`,
    name: rule.name,
    kind: 'class',
    selector: rule.selector,
    order: SITE_CLASS_ORDER + position,
    styles,
    contextStyles: Object.keys(onPhone).length > 0 ? { [MAIL_MOBILE_CONTEXT]: onPhone } : {},
    createdAt: 0,
    updatedAt: 0,
  }
}

/** The classes to choose from while an email is designed. What the email already has comes first, by id and by name. */
export function withSiteClasses(own: MailDesign['styleRules'], site: readonly StyleRule[]): Record<string, StyleRule> {
  const names = new Set(Object.values(own).map((rule) => rule.name))
  const added = site.filter((rule) => !(rule.id in own) && !names.has(rule.name))
  return { ...Object.fromEntries(added.map((rule) => [rule.id, rule])), ...own }
}

/** What an email keeps of them: its own classes, and those of the site that it uses. */
export function withoutUnusedSiteClasses(design: MailDesign): MailDesign {
  const used = new Set(Object.values(design.tree.nodes).flatMap((node) => node.classIds))
  const kept = Object.entries(design.styleRules).filter(([id]) => !id.startsWith(SITE_CLASS_PREFIX) || used.has(id))
  return { ...design, styleRules: Object.fromEntries(kept) }
}
