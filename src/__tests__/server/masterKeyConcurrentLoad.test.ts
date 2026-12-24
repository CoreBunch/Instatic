import { afterEach, expect, it, spyOn } from 'bun:test'
import { __resetMasterKeyCacheForTesting, getMasterKeyFingerprint, loadMasterKey } from '../../../server/secrets/masterKey'

const previous = process.env.INSTATIC_SECRET_KEY

afterEach(() => {
  if (previous === undefined) delete process.env.INSTATIC_SECRET_KEY
  else process.env.INSTATIC_SECRET_KEY = previous
  __resetMasterKeyCacheForTesting()
})

it('gives every caller the fingerprint while the first load is still under way', async () => {
  process.env.INSTATIC_SECRET_KEY = Buffer.alloc(32, 7).toString('base64')
  __resetMasterKeyCacheForTesting()
  // Hold the first load between its two steps: key imported, fingerprint not yet.
  let release = () => {}
  const held = new Promise<void>((resolve) => { release = resolve })
  let reached = () => {}
  const digesting = new Promise<void>((resolve) => { reached = resolve })
  const digest = crypto.subtle.digest.bind(crypto.subtle)
  const spy = spyOn(crypto.subtle, 'digest').mockImplementation(async (...args) => {
    reached()
    await held
    return digest(...args)
  })
  try {
    const first = loadMasterKey()
    await digesting
    const second = getMasterKeyFingerprint()
    release()
    await first
    expect(await second).toBe(await getMasterKeyFingerprint())
  } finally {
    spy.mockRestore()
  }
})
