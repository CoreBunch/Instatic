import { test, expect } from 'bun:test'
import { requireCapacity } from '../src/storage'

test('disk preflight protects remaining space, including on invalid or overflowing totals', () => {
  const reserve = 256 * 1024 * 1024
  expect(() => requireCapacity(reserve + 1000, 1000)).not.toThrow()
  for (const value of [-1, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    expect(() => requireCapacity(value, 1)).toThrow()
    expect(() => requireCapacity(reserve + 1, value)).toThrow()
  }
  expect(() => requireCapacity(reserve - 1, 0)).toThrow()
  expect(() => requireCapacity(reserve + 999, 1000)).toThrow()
})
