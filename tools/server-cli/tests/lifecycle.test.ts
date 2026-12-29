import { test, expect } from 'bun:test'
import { journalSummary, lifecycle } from '../src/lifecycle'

test('diagnostics only emit timestamps, source and numeric priority for this service', () => {
  const unit = 'instatic-one.service'
  const entry = {
    __REALTIME_TIMESTAMP: '1700000000000000',
    _SYSTEMD_UNIT: unit,
    PRIORITY: '4',
    MESSAGE: 'secret',
    SYSLOG_IDENTIFIER: 'secret',
  }
  const lines = [
    entry,
    { ...entry, _SYSTEMD_UNIT: 'init.scope', _PID: '1', UNIT: unit },
    { ...entry, _SYSTEMD_UNIT: 'instatic-two.service' },
    { ...entry, PRIORITY: 'bad' },
    { ...entry, __REALTIME_TIMESTAMP: 'secret' },
  ]
  expect(journalSummary('one', lines.map((item) => JSON.stringify(item)).join('\n'))).toEqual([
    { time: 1700000000000, source: 'cms', priority: 4 },
    { time: 1700000000000, source: 'systemd', priority: 4 },
  ])
  expect(journalSummary('one', '')).toEqual([])
})

test('service commands allow only a single site name and no arbitrary actions', async () => {
  for (const args of [
    ['start', '../other'],
    ['logs', '--all'],
    ['restart', 'one', 'two'],
    ['kill', 'one'],
    ['stop'],
  ])
    await expect(lifecycle(args)).rejects.toThrow()
})
