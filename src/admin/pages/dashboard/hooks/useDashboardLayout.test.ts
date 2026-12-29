/**
 * The default dashboard arrangement, exercised through the pure
 * `buildDefaultItems`. A viewer who cannot see some widgets must still get a
 * full 12-column grid: no holes where a hidden tile would have been.
 */
import { describe, expect, it } from 'bun:test'
import { buildDefaultItems } from './useDashboardLayout'

/** Columns covered in each row band, keyed by the band's first row. */
function columnsPerBand(items: ReturnType<typeof buildDefaultItems>): Record<number, number> {
  const bands: Record<number, number> = {}
  for (const item of items) bands[item.row] = (bands[item.row] ?? 0) + item.size
  return bands
}

describe('buildDefaultItems', () => {
  it('fills every band edge to edge when the viewer sees every widget', () => {
    const items = buildDefaultItems(() => true)
    expect(items.map((i) => i.id)).toEqual([
      'pages', 'posts', 'media', 'status', 'publish', 'activity', 'storage', 'plugins', 'domain',
    ])
    expect(columnsPerBand(items)).toEqual({ 1: 12, 4: 12, 8: 12 })
  })

  it('widens the rest of a band when a widget is hidden', () => {
    const hidden = new Set(['storage', 'activity', 'plugins'])
    const items = buildDefaultItems((id) => !hidden.has(id))
    expect(items.find((i) => i.id === 'publish')).toMatchObject({ col: 1, size: 12 })
    expect(items.find((i) => i.id === 'domain')).toMatchObject({ col: 1, size: 12 })
    expect(columnsPerBand(items)).toEqual({ 1: 12, 4: 12, 8: 12 })
  })

  it('closes up a band the viewer sees nothing in', () => {
    const hidden = new Set(['publish', 'activity'])
    const items = buildDefaultItems((id) => !hidden.has(id))
    expect(items.find((i) => i.id === 'storage')?.row).toBe(4)
  })
})
