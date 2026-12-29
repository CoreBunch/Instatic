import { Type, type Static } from '@sinclair/typebox'
import { Value } from '@sinclair/typebox/value'
import { probeSite } from './install'
import { paths } from './service'

export const Owner = Type.Object(
  {
    siteName: Type.String({ minLength: 1, maxLength: 160 }),
    email: Type.String({ minLength: 3, maxLength: 320 }),
    password: Type.String({ minLength: 1, maxLength: 1024 }),
  },
  { additionalProperties: false }
)

export function ownerInput(raw: string) {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new Error('Expected owner JSON on standard input')
  }
  if (!Value.Check(Owner, parsed)) throw new Error('Expected siteName, email and password')
  return parsed
}

export async function claimSite(id: string, owner: Static<typeof Owner>) {
  paths(id)
  if (!(await probeSite(id)).needsSetup) throw new Error('This site already has an owner')
  const result = await fetch('http://localhost/admin/api/cms/setup', {
    method: 'POST',
    unix: '/run/instatic-' + id + '/cms.sock',
    redirect: 'error',
    headers: { origin: 'http://localhost', 'content-type': 'application/json' },
    body: JSON.stringify(owner),
    signal: AbortSignal.timeout(30000),
  })
  if (!result.ok)
    throw new Error('Owner setup refused (HTTP ' + result.status + '). Check setup status and owner details.')
  const state = await probeSite(id)
  if (state.needsSetup) throw new Error('Owner setup could not be confirmed')
  return { id, ...state }
}
