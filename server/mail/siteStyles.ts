/** The site's classes, with the CSS their values depend on, for the email builder to work out as plain values. */
import { breakpointMediaQuery, isUserVisibleClass, type StyleRule } from '@core/page-tree'
import { buildFrameworkPlan } from '@core/framework'
import { generateFontsCss } from '@core/fonts'
import type { MailSiteStyles } from '@core/mail'
import { collectUserStylesheetCss, generateClassCSS } from '@core/publisher'
import type { DbClient } from '../db/client'
import { MAIN_SCOPE } from '../branches/scope'
import { getDraftSite } from '../repositories/site'

export async function readMailSiteStyles(db: DbClient): Promise<MailSiteStyles> {
  const site = await getDraftSite(db, MAIN_SCOPE)
  if (!site) return { classes: [], contexts: [], css: '' }
  const { rootCss, utilityClasses } = buildFrameworkPlan(site.settings.framework)
  const byOrder = (rules: Record<string, StyleRule>) => Object.values(rules).sort((a, b) => a.order - b.order)
  // A utility the site has not stored yet is as good as one it has. The site's own classes win over them, as on a page.
  const own = byOrder(site.styleRules).filter((rule) => !(rule.id in utilityClasses))
  const rules = [...byOrder(utilityClasses), ...own]
  return {
    // `.card .title` or `.button:hover` says nothing about an element that carries the class alone.
    classes: rules.filter((rule) => rule.kind === 'class' && !rule.rawCss && isUserVisibleClass(rule) && /^\.(?:[\w-]|\\.)+$/.test(rule.selector)),
    contexts: [
      ...site.breakpoints.map((breakpoint) => ({ id: breakpoint.id, media: breakpointMediaQuery(breakpoint) })),
      ...(site.conditions ?? []).flatMap(({ id, condition }) => (condition.kind === 'media' ? [{ id, media: condition.query }] : [])),
    ],
    css: [
      generateFontsCss(site.settings.fonts),
      rootCss,
      generateClassCSS(utilityClasses, site.breakpoints, site.conditions),
      generateClassCSS(Object.fromEntries(own.map((rule) => [rule.id, rule])), site.breakpoints, site.conditions),
      collectUserStylesheetCss({ ...site, pages: [], visualComponents: [], layouts: [] }),
    ].filter(Boolean).join('\n'),
  }
}
