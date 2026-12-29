import { expect, test } from 'bun:test'
import { ownerInput } from '../src/claim'

test('owner input rejects extra fields and does not echo invalid credentials', () => {
  const owner = { siteName: 'Example', email: 'owner@example.test', password: 'only-a-test' }
  expect(ownerInput(JSON.stringify(owner))).toEqual(owner)
  expect(() => ownerInput(JSON.stringify({ ...owner, role: 'other' }))).toThrow('Expected siteName')
  expect(() => ownerInput('only-a-test')).toThrow('Expected owner JSON')
})
