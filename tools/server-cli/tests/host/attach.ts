// Connect a domain with the source of release 1.1.0, without DNS or a public
// certificate. Run as root: attach.ts SOURCE_OF_1.1.0 SITE HOSTNAME
import { join } from 'node:path'

const [source, id, hostname] = Bun.argv.slice(2)
const { activateDomain } = await import(join(source!, 'tools/server-cli/src/proxy.ts'))
await activateDomain(id, hostname, async () => {})
