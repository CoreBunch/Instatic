/**
 * The colour token menu must offer every colour of the palette (#378). A
 * palette is a few colours with many shade and transparency variants each, so
 * a capped list in generation order showed only the first two colours.
 */
import { describe, expect, it } from 'bun:test'
import { colorTokenOptions, type ColorVariable } from '@site/property-controls/colorTokenOptions'

const COLOURS = ['primary', 'secondary', 'tertiary', 'brand-custom']
const VARIANTS = Array.from({ length: 20 }, (_, i) => `v${i}`)

function palette(): ColorVariable[] {
  return COLOURS.flatMap((slug) => [
    { name: `--${slug}`, value: '#123456', tokenId: slug, slug, variantId: 'base' },
    ...VARIANTS.map((variant) => ({
      name: `--${slug}-${variant}`,
      value: '#123456',
      tokenId: slug,
      slug,
      variantId: variant,
      variantName: variant,
    })),
  ])
}

describe('colorTokenOptions', () => {
  it('offers every colour first, before any variant, when nothing is typed', () => {
    const options = colorTokenOptions('', palette())
    expect(options.slice(0, COLOURS.length).map((o) => o.name)).toEqual(
      ['--primary', '--secondary', '--tertiary', '--brand-custom'],
    )
  })

  it('never drops a token: the list is as long as the palette', () => {
    const all = palette()
    expect(colorTokenOptions('', all)).toHaveLength(all.length)
    expect(colorTokenOptions('#ffffff', all)).toHaveLength(all.length)
  })

  it('returns every match for a typed query', () => {
    const options = colorTokenOptions('tert', palette())
    expect(options).toHaveLength(VARIANTS.length + 1)
    expect(options[0].name).toBe('--tertiary')
  })

  it('matches a var() reference by its variable name', () => {
    expect(colorTokenOptions('var(--brand-custom)', palette())[0].name).toBe('--brand-custom')
  })
})
