import { resolveTxt } from 'node:dns/promises'
import { Type } from '@sinclair/typebox'
import { Value } from '@sinclair/typebox/value'

const Txt = Type.Object({
  name: Type.String(),
  type: Type.Number(),
  data: Type.String(),
})
const ResponseSchema = Type.Object({
  Status: Type.Literal(0),
  TC: Type.Literal(false),
  Question: Type.Tuple([Type.Object({ name: Type.String(), type: Type.Literal(16) })]),
  Answer: Type.Array(Txt),
})

async function publicTxt(endpoint: string, name: string) {
  const url = new URL(endpoint)
  url.searchParams.set('name', name)
  url.searchParams.set('type', 'TXT')
  const response = await fetch(url, {
    headers: { Accept: 'application/dns-json' },
    signal: AbortSignal.timeout(2000),
    redirect: 'error',
  })
  if (!response.ok) throw new Error('Public TXT lookup failed')
  const result: unknown = await response.json()
  const matches = (owner: string) => owner === name || owner === name + '.'
  if (!Value.Check(ResponseSchema, result) || !matches(result.Question[0].name)) {
    throw new Error('Unexpected public TXT response')
  }
  return result.Answer.filter(row => row.type === 16 && matches(row.name))
    .map(row => row.data.replace(/^"([^"]*)"$/, '$1'))
}

// A provider may cache NXDOMAIN longer than the one-use proof lives. Only
// query public names after a negative answer. Never send the pending value.
// Both HTTPS resolvers must independently return the same exact TXT data.
export async function domainTxt(
  name: string,
  local: (hostname: string) => Promise<string[][]> = resolveTxt,
  lookup = publicTxt
): Promise<string[][]> {
  try {
    const records = await local(name)
    if (records.length) return records
  } catch (error) {
    if (!(error instanceof Error && 'code' in error &&
        (error.code === 'ENOTFOUND' || error.code === 'ENODATA'))) throw error
  }
  const [first, second] = await Promise.all([
    lookup('https://cloudflare-dns.com/dns-query', name),
    lookup('https://dns.google/resolve', name),
  ])
  return first.filter(value => second.includes(value)).map(value => [value])
}
