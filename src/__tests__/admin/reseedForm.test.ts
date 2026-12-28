import { expect, it } from 'bun:test'
import { reseedForm } from '@admin/pages/email/reseedForm'

it('takes what was saved, and keeps what was typed meanwhile', () => {
  const before = { address: 'old', replyTo: '', name: 'Site' }
  expect(reseedForm({ ...before, address: 'new', replyTo: 'me@' }, before, { address: 'new', replyTo: '', name: 'Renamed' }))
    .toEqual({ address: 'new', replyTo: 'me@', name: 'Renamed' })
})
