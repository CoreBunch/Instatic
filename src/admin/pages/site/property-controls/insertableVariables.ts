/**
 * Variables the document being edited can hold in its text, offered beside
 * every text field. Empty on a page, which has data bindings instead; the
 * email builder provides the variables of the email.
 */
import { createContext, use } from 'react'

export interface InsertableVariable {
  name: string
  label: string
  /** Its value is a web address, so it can be a link. */
  isAddress: boolean
  /** Written with it, for when it has no value: `{member.firstName|there}`. */
  fallback?: string
}

/** What is put into the text for a variable. */
export function variableToken({ name, fallback }: Pick<InsertableVariable, 'name' | 'fallback'>): string {
  return fallback ? `{${name}|${fallback}}` : `{${name}}`
}

export const InsertableVariablesContext = createContext<readonly InsertableVariable[]>([])

export function useInsertableVariables(): readonly InsertableVariable[] {
  return use(InsertableVariablesContext)
}
