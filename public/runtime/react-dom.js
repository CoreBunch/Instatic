// fallow-ignore-file unused-file
// Loaded at runtime by plugin bundles via the import map in index.html.
// Fallow cannot see this static-asset path; the file is live in production.
/**
 * Plugin-runtime shim for `react-dom`.
 *
 * Mirrors `react.js`: the host's main bundle exposes its react-dom on
 * `globalThis.__instatic.ReactDOM`; this file re-exports the named
 * API (portals, `flushSync`, resource hints, form hooks). Plugins should
 * NOT need `createRoot` — the host already controls the React root.
 */
const G = globalThis.__instatic?.ReactDOM
if (!G) {
  throw new Error(
    "[@instatic/runtime] Host ReactDOM not initialized. Did the host bundle finish loading before the plugin import?",
  )
}

export const createPortal = G.createPortal
export const flushSync = G.flushSync
export const preconnect = G.preconnect
export const prefetchDNS = G.prefetchDNS
export const preinit = G.preinit
export const preinitModule = G.preinitModule
export const preload = G.preload
export const preloadModule = G.preloadModule
export const requestFormReset = G.requestFormReset
export const unstable_batchedUpdates = G.unstable_batchedUpdates
export const useFormState = G.useFormState
export const useFormStatus = G.useFormStatus
export const version = G.version
export default G
