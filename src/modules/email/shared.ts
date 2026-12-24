/**
 * What every email module has in common. They exist for the email builder's
 * canvas only: an email is compiled from its tree by `@core/mail`
 * (`design/compile.ts`), never by the page publisher, so `render()` gives
 * nothing. How they look unstyled comes from `mailCanvasCss()`, which reads
 * the same table the compiler does; an editor component adds no styles.
 */
import { createContext, use } from 'react'
import type { ModuleDefinition } from '@core/module-engine'

type MailModule<T extends Record<string, unknown>> = Omit<
  ModuleDefinition<T>,
  'version' | 'trusted' | 'surfaces' | 'render' | 'canHaveChildren'
> & { canHaveChildren?: boolean }

export function mailModule<T extends Record<string, unknown>>(definition: MailModule<T>): ModuleDefinition<T> {
  const whole = { version: '1.0.0', trusted: true, surfaces: ['email' as const], canHaveChildren: false, render: () => ({ html: '' }), ...definition }
  if (definition.insertable === false) return whole
  return { ...whole, schema: { ...definition.schema, hideOnPhone: { type: 'toggle', label: 'Hide on phones' } }, defaults: { ...definition.defaults, hideOnPhone: false } }
}

/** Where a button or picture sits in its section. */
export const ALIGN_OPTIONS = [
  { label: 'Left', value: 'left' },
  { label: 'Center', value: 'center' },
  { label: 'Right', value: 'right' },
]

type MailProps = { hideOnPhone?: boolean }
export type SectionProps = MailProps
export type ColumnsProps = MailProps & { layout: string; gap: number; stack: boolean; align: string }
export type HeadingProps = MailProps & { text: string; level: string }
export type TextProps = MailProps & { text: string }
export type ButtonProps = MailProps & { label: string; href: string; align: string }
export type ImageProps = MailProps & { src: string; alt: string; href: string; align: string; decorative: boolean }
export type LinksProps = MailProps & { items: string; separator: string }

/**
 * What the canvas shows for variables that stand for the site's own words and
 * not a member's, such as the postal address. The builder fills it.
 */
export const MailCanvasValuesContext = createContext<Readonly<Record<string, string>>>({})

export function useShownMailText(text: string): string {
  const values = use(MailCanvasValuesContext)
  return Object.entries(values).reduce((shown, [name, value]) => shown.replaceAll(`{${name}}`, value), text)
}
