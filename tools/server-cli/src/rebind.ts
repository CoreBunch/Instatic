import { join } from 'node:path'
import { Type } from '@sinclair/typebox'
import { Value } from '@sinclair/typebox/value'
import { activeCopy } from './editTarget'
import { protectedText, replace, syncDirectory } from './host'
import { assertCopyIntent, hostIdentity, projectFingerprint, receipt, Receipt } from './installationReceipt'
import { lastRestore } from './restore'
import { environmentValue, paths, requireIdle } from './service'

const Request = Type.Object(
  {
    ...Type.Omit(Receipt, ['version']).properties,
    transferId: Type.String({ pattern: '^tr_[a-f0-9]{24}$' }),
    exportId: Type.String({ pattern: '^[a-f0-9]{64}$' }),
  },
  { additionalProperties: false }
)

// Called via a fresh administrator session, never with the superseded device.
// A repeat after a lost reply can only return the same replacement identity.
export async function rebind(raw: string) {
  const input: unknown = JSON.parse(raw)
  if (!Value.Check(Request, input)) throw new Error('Invalid original deployment')
  const { site, operation, identity, host, transferId } = input
  requireIdle(site)
  const { configDir } = paths(site)
  const file = join(configDir, 'bootstrap.json')
  const original: unknown = JSON.parse(protectedText(file))
  if (!Value.Check(Receipt, original)) throw new Error('No matching Desktop installation')
  const change = lastRestore(site)
  const env = protectedText(join(configDir, 'site.env'))
  const expected = receipt(site, original.version, operation, env, hostIdentity())
  const copy = await activeCopy(site)
  if (
    change.previous !== identity ||
    change.exportId !== input.exportId ||
    change.replacement !== expected.identity ||
    change.previous === change.replacement ||
    host !== expected.host ||
    original.site !== site ||
    original.host !== host ||
    original.operation !== operation ||
    ![identity, expected.identity].includes(original.identity) ||
    copy.operation !== operation ||
    copy.id !== transferId ||
    protectedText(join(configDir, 'bootstrap-complete')) !== operation ||
    protectedText(join(configDir, 'install-complete')) !==
      protectedText(join(configDir, 'install-version')) ||
    protectedText(join(configDir, 'bootstrap-project')) !==
      projectFingerprint(environmentValue(env, 'INSTATIC_SECRET_KEY'))
  )
    throw new Error('The restored site does not match the approved first copy')
  if (original.identity === identity) {
    replace(file, JSON.stringify(expected), 0o600)
    syncDirectory(configDir)
  }
  return assertCopyIntent(site, operation)
}
