// The installer enables this separate Unix listener only for an unpublished
// host. Never expose the supervisor, Manager or first-owner bootstrap over SSH.
export function privateSiteRequest(req: Request): boolean {
  const host = req.headers.get('host') ?? ''
  if (!/^127\.0\.0\.1:[1-9]\d{0,4}$/.test(host) || Number(host.split(':')[1]) > 65535) return false
  const origin = req.headers.get('origin')
  if (origin && origin !== 'http://' + host) return false
  const path = new URL(req.url).pathname.toLowerCase()
  if (/^\/_instatic\/(?:manager|shutdown)(?:\/|$)/.test(path)) return false
  if (/^\/admin\/api\/cms\/setup(?:\/|$)/.test(path))
    return req.method === 'GET' && path === '/admin/api/cms/setup/status'
  return true
}
