import { domainTxt } from './domainDns'
import { unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { createDomainChallenge, domainTxtVisible, verifyDomainChallenge } from './domains'
import { protectedText, replace } from './host'
import { probeSite } from './install'
import { paths, requireIdle } from './service'
import { activateDomain, detachDomain, domainStatus } from './proxy'
import { installedService, requireStartable } from './lifecycle'

export async function domainCommand(args: string[], expected?: { hostname: string; value: string }) {
  const [command, action, id, name] = args
  if (command !== 'domain' || !id) throw new Error('Specify a site ID')
  if (action === 'detach' && (expected || process.getuid?.() !== 0))
    throw new Error('Only a host administrator can detach a domain')
  requireIdle(id)
  if (action === 'status' && args.length === 3) return domainStatus(id)
  if (action === 'detach' && name && args.length === 4) {
    const managed = installedService(id)
    requireStartable(managed)
    return detachDomain(managed, name)
  }
  const record = join(paths(id).configDir, 'domain.json')
  if (action === 'prepare' && name && args.length === 4) {
    if ((await probeSite(id)).needsSetup) throw new Error('Claim the site before requesting a domain')
    const challenge = createDomainChallenge(id, name)
    replace(record, JSON.stringify(challenge), 0o600)
    return challenge
  }
  if (action === 'check' && expected && args.length === 3) {
    const raw: unknown = JSON.parse(protectedText(record))
    return { id, hostname: expected.hostname, visible: await domainTxtVisible(id, raw, expected, domainTxt) }
  }
  if (action === 'attach' && args.length === 3) {
    const raw: unknown = JSON.parse(protectedText(record))
    const challenge = await verifyDomainChallenge(raw, domainTxt, 5000, expected)
    if (challenge.id !== id) throw new Error('Domain challenge belongs to a different site')
    const result = await activateDomain(id, challenge.hostname)
    unlinkSync(record)
    return result
  }
  throw new Error('Expected domain prepare, attach, status or detach with the required site and hostname')
}
