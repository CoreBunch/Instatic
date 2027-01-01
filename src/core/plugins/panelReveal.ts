/**
 * Plugin requests to bring one of their panels into view
 * (`editor.panels.reveal`). The runtime only relays them: the panel rail
 * listens and opens the panel where its `placement` says.
 */
type PanelRevealListener = (panelId: string) => void

const listeners = new Set<PanelRevealListener>()

export function requestPanelReveal(panelId: string): void {
  for (const listener of listeners) listener(panelId)
}

export function subscribePanelReveal(listener: PanelRevealListener): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
