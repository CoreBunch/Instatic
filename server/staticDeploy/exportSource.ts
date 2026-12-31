import { ExportError } from './paths'

export const MAX_FILE = 100 * 1024 * 1024

/** Run the same anonymous GET that a visitor would make, with no redirects or session. */
export function publicSource(origin: string, request: (req: Request) => Promise<Response>) {
  return async (target: string) => {
    const url = new URL(origin + target)
    const path = url.pathname
    if (url.origin !== origin || path.startsWith('//')) throw new ExportError('Invalid source path')
    const response = await request(new Request(url.href, {
      credentials: 'omit',
      redirect: 'manual',
      headers: { 'accept-encoding': 'identity' },
    }))
    const type = (response.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase()
    const reader = response.body?.getReader()
    try {
      if (response.status !== 200 || response.redirected) {
        throw new ExportError(`Public request for ${path} returned HTTP ${response.status}.`)
      }
      if (/private|no-store/i.test(response.headers.get('cache-control') ?? '')) {
        throw new ExportError(`Non-public cache policy for ${path}`)
      }
      if (response.headers.has('set-cookie') || /\b(cookie|authorization)\b/i.test(response.headers.get('vary') ?? '')) {
        throw new ExportError(`Session-dependent response for ${path}`)
      }
      const chunks: Uint8Array[] = []
      let size = 0
      if (reader) {
        while (true) {
          const chunk = await reader.read()
          if (chunk.done) break
          size += chunk.value.byteLength
          if (size > MAX_FILE) throw new ExportError(`File exceeds 100 MiB: ${path}`)
          chunks.push(chunk.value)
        }
      }
      return { data: Buffer.concat(chunks, size), type }
    } finally {
      await reader?.cancel()
    }
  }
}
