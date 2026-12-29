import { join } from 'node:path'
import type { Grant } from './device'
import { check, Info } from './firstCopyProtocol'
import { protectedText } from './host'
import { managerInfo } from './install'
import { assertCopyIntent } from './installationReceipt'
import { verifiedDomain } from './proxy'
import { paths, requireIdle } from './service'

export async function activeCopy(site: string) {
  requireIdle(site)
  const info = check(Info, await managerInfo(site))
  if (info.needsSetup || info.pendingRestore || info.transfer || !info.firstCopy || info.empty)
    throw new Error('Complete the first copy before connecting to the live editor')
  const { configDir } = paths(site)
  if (
    info.version !== protectedText(join(configDir, 'install-complete')) ||
    info.secretKeyFingerprint !== protectedText(join(configDir, 'bootstrap-project')).slice(0, 16)
  )
    throw new Error('The active site does not match the paired copy')
  return info.firstCopy
}

// SSH identifies the approved installation. The public CMS still authenticates
// the owner and authorizes every operation independently.
export async function editTarget({ site, host, identity, tunnel }: Grant) {
  const firstCopy = await activeCopy(site)
  const receipt = assertCopyIntent(site, firstCopy.operation)
  if (receipt.host !== host || receipt.identity !== identity) throw new Error('Pairing no longer matches')
  const proof = await verifiedDomain(site)
  if (!proof && tunnel) return { id: site, host, identity, privateSite: true, firstCopy }
  if (!proof) throw new Error('Connect a verified HTTPS domain before reviewing edits')
  return { id: site, host, identity, ...proof, firstCopy }
}
