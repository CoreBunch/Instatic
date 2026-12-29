import { expect, spyOn, test } from 'bun:test'
import { domainTxt } from '../src/domainDns'
import { createDomainChallenge, domainTxtVisible } from '../src/domains'

const challenge = createDomainChallenge('studio', 'studio.example.org')
const { name, value } = challenge
const negative = async () => { throw Object.assign(new Error('missing'), { code: 'ENOTFOUND' }) }

test('a local TXT result wins and a resolver failure stays closed', async () => {
  const unexpected = async () => { throw new Error('unexpected public query') }
  expect(await domainTxt(name, async () => [['different']], unexpected)).toEqual([['different']])
  await expect(domainTxt(name, async () => { throw new Error('refused') }, unexpected)).rejects.toThrow('refused')
})

test('negative caching requires matching public answers and exact current proof', async () => {
  const lookup = (other: string) => (query: string) => domainTxt(query, negative, async (endpoint, q) => {
    expect(q).toBe(name)
    return endpoint.includes('cloudflare') ? [value] : [other]
  })
  expect(await domainTxtVisible('studio', challenge, challenge, lookup(value))).toBe(true)
  expect(await domainTxtVisible('studio', challenge, challenge, lookup('other'))).toBe(false)
  expect(await domainTxt(name, async () => [], async () => [value])).toEqual([[value]])
  await expect(domainTxt(name, negative, async () => { throw new Error('offline') })).rejects.toThrow('offline')
})

test('HTTPS answers must be complete TXT records for the exact question and owner', async () => {
  const request = spyOn(globalThis, 'fetch')
  const row = { name, type: 16, data: value }
  const reply = { Status: 0, TC: false, Question: [{ name, type: 16 }], Answer: [row] }
  const answer = (body: unknown) => request.mockResolvedValueOnce(Response.json(body))
  try {
    answer({ ...reply, Answer: [{ ...row, data: '"' + value + '"' }] })
    answer({ ...reply, Question: [{ name: name + '.', type: 16 }], Answer: [{ ...row, name: name + '.' }] })
    expect(await domainTxt(name, negative)).toEqual([[value]])
    for (const [url, options] of request.mock.calls) {
      expect(String(url)).toEndWith('?name=' + name + '&type=TXT')
      expect(options?.redirect).toBe('error')
    }
    for (const invalid of [{ TC: true }, { Status: 3 }, { Question: [{ name: 'other', type: 16 }] }, { Answer: null }]) {
      answer({ ...reply, ...invalid })
      answer(reply)
      await expect(domainTxt(name, negative)).rejects.toThrow('Unexpected public TXT response')
    }
    answer({ ...reply, Answer: [{ ...row, name: 'other' }, { ...row, type: 1 }] })
    answer(reply)
    expect(await domainTxt(name, negative)).toEqual([])
  } finally {
    request.mockRestore()
  }
})
