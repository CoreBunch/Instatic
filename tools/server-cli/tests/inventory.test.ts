import { expect, test } from 'bun:test'
import { inventory } from '../src/inventory'
import { assertAvailableId, displayLabel, labelIndex } from '../src/siteLabel'

const ids = ['one', 'two']
const record = (id: string, label: string) => JSON.stringify({ id, label })

test('display labels normalize composed text and reject invisible, control or ambiguous characters', () => {
  expect(displayLabel('Cafe\u0301 (East)')).toBe('Café (East)')
  expect(displayLabel('Český tým & 東京')).toBe('Český tým & 東京')
  expect(displayLabel('𐐀'.repeat(64))).toBe('𐐀'.repeat(64))
  for (const label of [
    '',
    ' test',
    'test ',
    'a  b',
    'a\tb',
    'a\nb',
    'a\nb\r',
    'a\u0000',
    'x\u001b[0m',
    'x\u202e',
    'x\u2066',
    'x\u200b',
    'x\u00a0y',
    'x\u034f',
    'x\ufe0f',
    'x\u3164',
    '\u0301',
    '../one',
    '--help',
    'user:password',
    '𐐀'.repeat(65),
  ])
    expect(() => displayLabel(label)).toThrow('display label')
})

test('custom labels reserve every ID and reject case and compatibility collisions', () => {
  expect(() => assertAvailableId('../new')).toThrow('Invalid site ID')
  const read = (id: string) => (id === 'one' ? record(id, 'Straße') : undefined)
  expect([...labelIndex(ids, read)]).toEqual([
    ['one', 'Straße'],
    ['two', 'two'],
  ])
  for (const label of ['ONE', 'Ｏｎｅ', 'STRASSE', 'straße']) {
    expect(() => labelIndex(ids, read, { id: 'two', label })).toThrow('conflicts')
  }
  expect(() => labelIndex(ids, (id) => record(id, 'Team'))).toThrow('conflicts')
  expect(() => labelIndex(ids, (id) => (id === 'one' ? record(id, 'two') : undefined))).toThrow('conflicts')
  expect(labelIndex(ids, read, { id: 'one', label: 'one' }).get('one')).toBe('one')
})

test('bad label records and unreadable files cannot be overwritten or exposed in errors', () => {
  const change = { id: 'one', label: 'Studio' }
  for (const raw of [
    'secret',
    record('two', 'Foreign'),
    record('one', 'bad\nname'),
    record('one', 'Cafe\u0301'),
    '{"id":"one","label":"A","label":"B"}',
    '{"id":"one","label":"A","token":"secret"}',
  ]) {
    expect(() => labelIndex(['one'], () => raw, change)).toThrow(
      /^Cannot verify the display label for site one$/
    )
  }
  expect(() =>
    labelIndex(ids, () => {
      throw new Error('secret')
    })
  ).toThrow(/^Cannot verify the display label for site one$/)
})

test('only explicit IDs and exact site commands reach inventory', async () => {
  for (const args of [
    [],
    ['site', 'list'],
    ['sites', 'list', 'one'],
    ['sites', 'inspect'],
    ['sites', 'inspect', '../one'],
    ['sites', 'inspect', 'Studio'],
    ['sites', 'rename', 'one'],
    ['sites', 'rename', 'one', 'A', 'B'],
    ['sites', 'rename', 'one', 'bad\u202e'],
    ['sites', 'remove', 'one'],
  ])
    await expect(inventory(args)).rejects.toThrow()
})
