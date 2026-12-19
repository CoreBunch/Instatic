import type { generateFrameworkColorVariableSets } from '@core/framework'

export type ColorVariable = ReturnType<typeof generateFrameworkColorVariableSets>['light'][number]

/**
 * The colour tokens offered in a colour field's menu for the text typed so far.
 *
 * With nothing token-like typed, every colour is offered, and each colour's
 * base variable comes before any shade or transparency variant: a palette is
 * a handful of colours with dozens of variants each, so listing variables in
 * generation order buries every colour after the first two. With a query,
 * the matches are offered in generation order.
 *
 * The list is never truncated. A cap here silently hides tokens that exist;
 * the menu scrolls instead.
 */
export function colorTokenOptions(value: string, variables: ColorVariable[]): ColorVariable[] {
  const query = colorTokenSearchQuery(value)
  if (query) return variables.filter((variable) => tokenVariableMatches(variable, query))
  return [
    ...variables.filter((variable) => variable.variantId === 'base'),
    ...variables.filter((variable) => variable.variantId !== 'base'),
  ]
}

function colorTokenSearchQuery(value: string): string {
  const trimmed = value.trim().toLowerCase()
  const variableMatch = /^var\(\s*(--[a-z0-9_-]+)\s*\)$/i.exec(trimmed)
  const tokenishValue = variableMatch?.[1] ?? trimmed
  if (tokenishValue.startsWith('--')) return tokenishValue.slice(2)
  if (/^[a-z0-9_-]+$/.test(tokenishValue)) return tokenishValue
  return ''
}

function tokenVariableMatches(variable: ColorVariable, query: string): boolean {
  const name = variable.name.slice(2).toLowerCase()
  return name.includes(query) ||
    variable.slug.toLowerCase().includes(query) ||
    (variable.variantName?.toLowerCase().includes(query) ?? false)
}
