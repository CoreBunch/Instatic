/**
 * UrlControl stores what the author types when it is a link the publisher
 * would render: relative paths, anchors and data-token paths included (#237).
 * A rejected value shows "Invalid URL" and is NOT stored, so a validator that
 * is stricter than the publisher silently drops legitimate links.
 */
import { afterEach, describe, expect, it } from 'bun:test'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { UrlControl } from '@site/property-controls/UrlControl'

afterEach(() => {
  cleanup()
})

function typeIntoUrlField(value: string): { stored: string[] } {
  const stored: string[] = []
  render(
    <UrlControl
      propKey="href"
      value=""
      label="Link"
      onChange={(_key, next) => stored.push(next)}
    />,
  )
  fireEvent.change(screen.getByRole('textbox'), { target: { value } })
  return { stored }
}

describe('UrlControl accepts the links the publisher renders', () => {
  for (const link of ['/about', '#top', '/kunden/{currentEntry.slug}', 'https://example.com']) {
    it(`stores ${link}`, () => {
      const { stored } = typeIntoUrlField(link)
      expect(stored).toEqual([link])
      expect(screen.queryByText('Invalid URL')).toBeNull()
    })
  }

  it('flags prose and does not store it', () => {
    const { stored } = typeIntoUrlField('see the about page')
    expect(stored).toEqual([])
    expect(screen.getByText('Invalid URL')).toBeTruthy()
  })
})
