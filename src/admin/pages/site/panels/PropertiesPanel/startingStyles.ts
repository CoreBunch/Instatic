/**
 * What the selected element looks like before the styles being edited, for
 * modules that bring a look of their own. The style controls show it where
 * nothing is set, and offer only the styles the module takes.
 *
 * On a page this is empty: a page's modules start from the browser's own
 * styles, which `getCSSPropertyDefaultValue` covers. An email's modules start
 * from the look the email compiler gives them.
 */
import { createContext, use } from 'react'
import { MAIL_DESIGN_VERSION, mailModuleTakes, mailStartingStyles } from '@core/mail'
import { selectActiveCanvasPage, useEditorStore } from '@site/store/store'

export interface StartingStyles {
  values: Readonly<Record<string, string>>
  takes: (property: string) => boolean
}

const PAGE: StartingStyles = { values: {}, takes: () => true }

export const StartingStylesContext = createContext<StartingStyles>(PAGE)

export function useStartingStyles(): StartingStyles {
  return use(StartingStylesContext)
}

/** The starting styles of one element, for the provider above its style controls. */
export function useStartingStylesOf(nodeId: string | null): StartingStyles {
  const isEmail = useEditorStore((s) => s.editorSurface === 'email')
  const page = useEditorStore(selectActiveCanvasPage)
  const styleRules = useEditorStore((s) => s.site?.styleRules)
  const node = nodeId ? page?.nodes[nodeId] : undefined
  if (!isEmail || !page || !styleRules || !node) return PAGE
  return {
    values: mailStartingStyles({ version: MAIL_DESIGN_VERSION, tree: page, styleRules }, node.id),
    takes: (property) => mailModuleTakes(node.moduleId, property),
  }
}
