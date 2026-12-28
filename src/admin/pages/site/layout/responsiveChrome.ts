import { useEffect, useState } from 'react'
import { useEditorStore } from '@site/store/store'

/**
 * Below this width only one side panel fits beside the canvas. An email's two
 * widths are designed side by side, so its canvas needs more room of its own.
 */
const NARROW_EDITOR_CHROME_QUERY = {
  site: '(max-width: 900px)',
  email: '(max-width: 1200px)',
} as const

export function isNarrowEditorChromeViewport(): boolean {
  return typeof window !== 'undefined' && window.matchMedia(NARROW_EDITOR_CHROME_QUERY[useEditorStore.getState().editorSurface]).matches
}

export function useNarrowEditorChrome(): boolean {
  const query = NARROW_EDITOR_CHROME_QUERY[useEditorStore((s) => s.editorSurface)]
  const [matches, setMatches] = useState(isNarrowEditorChromeViewport)

  useEffect(() => {
    if (typeof window === 'undefined') return

    const media = window.matchMedia(query)
    const update = () => setMatches(media.matches)

    update()
    media.addEventListener('change', update)

    return () => media.removeEventListener('change', update)
  }, [query])

  return matches
}
