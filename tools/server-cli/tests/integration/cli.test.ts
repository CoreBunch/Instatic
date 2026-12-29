import { test, expect } from 'bun:test'
import { checkResponse } from '../../src/contract'
import { mkdtempSync, readdirSync, rmdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

test('fresh CLI emits validated JSON and leaves working directory empty', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'instatic-check-'))
  try {
    const cli = (...args: string[]) =>
      Bun.spawnSync([process.execPath, join(import.meta.dir, '../../src/cli.ts'), ...args], { cwd })
    const status = cli('status', '--json')
    expect(status.exitCode).toBe(0)
    const result = checkResponse(JSON.parse(status.stdout.toString()))
    expect(result.ok).toBeTrue()
    expect(cli('doctor').exitCode).toBe(result.ok && result.blockers.length ? 1 : 0)
    expect(cli('unknown').exitCode).toBe(2)
    expect(cli('--help').stdout.toString()).toContain('Usage:')
    expect(readdirSync(cwd)).toEqual([])
  } finally {
    rmdirSync(cwd)
  }
})
