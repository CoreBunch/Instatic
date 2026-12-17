/**
 * base.image canvas preview: the variant follows the rendered width.
 *
 * The canvas viewport is as wide as the breakpoint being edited, so the old
 * `sizes="100vw"` made a 2× display download the largest variant for every
 * image (4513 px webp for a ~400 px card thumbnail). The editor now measures
 * the image and loads the variant that fits, as a single `srcset` candidate
 * whose density keeps the natural width at one viewport, the size the
 * published `sizes="100vw"` fallback gives an image with `width: auto`.
 */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import React from 'react'
import { act, cleanup, render } from '@testing-library/react'
import { ImageEditor } from '@modules/base/image/ImageEditor'
import { ImageModule } from '@modules/base/image'
import {
  primeCmsMediaAssetCache,
  refreshCmsMediaAssetCache,
} from '@admin/pages/media/hooks/useCmsMediaAssetByPath'

const src = '/uploads/card.png'

type ResizeCallback = (entries: Array<{ contentRect: { width: number } }>) => void

// The editor uses the image's own realm's observer (the canvas may be an
// iframe), so the fake goes on the document's window as well as globalThis.
const view = document.defaultView as unknown as { ResizeObserver: typeof ResizeObserver; innerWidth: number }
const originalResizeObserver = globalThis.ResizeObserver
const originalViewResizeObserver = view.ResizeObserver
const originalInnerWidth = view.innerWidth
const originalDevicePixelRatio = window.devicePixelRatio
let observed: Array<{ callback: ResizeCallback; target: Element | null; disconnected: boolean }> = []

class FakeResizeObserver {
  private record: (typeof observed)[number]
  constructor(callback: ResizeCallback) {
    this.record = { callback, target: null, disconnected: false }
    observed.push(this.record)
  }
  observe(target: Element) {
    this.record.target = target
  }
  unobserve() {}
  disconnect() {
    this.record.disconnected = true
  }
}

function resize(width: number) {
  act(() => {
    for (const entry of observed) {
      if (!entry.disconnected) entry.callback([{ contentRect: { width } }])
    }
  })
}

// ImageEditor waits 150ms for a width to hold before using it.
async function settle() {
  await act(() => new Promise((resolve) => setTimeout(resolve, 200)))
}

beforeEach(() => {
  observed = []
  view.innerWidth = 1440
  window.devicePixelRatio = 2
  globalThis.ResizeObserver = FakeResizeObserver as unknown as typeof ResizeObserver
  view.ResizeObserver = FakeResizeObserver as unknown as typeof ResizeObserver
  refreshCmsMediaAssetCache()
  primeCmsMediaAssetCache({
    id: 'asset-card',
    filename: 'card.png',
    mimeType: 'image/png',
    sizeBytes: 1000,
    publicPath: src,
    uploadedByUserId: null,
    createdAt: '2026-10-15T00:00:00.000Z',
    altText: '',
    caption: '',
    title: '',
    tags: [],
    width: 4513,
    height: 1975,
    durationMs: null,
    dominantColor: null,
    deletedAt: null,
    replacedAt: null,
    folderIds: [],
    blurHash: null,
    posterPath: null,
    variants: [640, 1024, 2048, 4513].map((width) => ({
      width,
      height: Math.round((width * 1975) / 4513),
      format: 'webp',
      path: `/uploads/card-w${width}.webp`,
      sizeBytes: width * 10,
    })),
  })
})

afterEach(() => {
  cleanup()
  globalThis.ResizeObserver = originalResizeObserver
  view.ResizeObserver = originalViewResizeObserver
  view.innerWidth = originalInnerWidth
  window.devicePixelRatio = originalDevicePixelRatio
  refreshCmsMediaAssetCache()
})

/** The one candidate the image offers: its url and the natural width it gives. */
function candidate(img: HTMLImageElement): { url: string; naturalWidth: number } {
  const [url, density] = img.getAttribute('srcset')!.split(' ')
  const fileWidth = Number(/-w(\d+)\.webp$/.exec(url)![1])
  return { url, naturalWidth: Math.round(fileWidth / Number(density.replace('x', ''))) }
}

describe('ImageEditor variant choice', () => {
  it('loads the variant that fits the measured width, not the canvas viewport', async () => {
    const { container } = render(<ImageEditor props={{ ...ImageModule.defaults, src }} />)
    const img = container.querySelector('img')!
    // Before the first layout: the preview-tile guess (320px at 2×).
    expect(img.getAttribute('src')).toBe('/uploads/card-w640.webp')
    expect(img.hasAttribute('sizes')).toBe(false)
    expect(observed.some((entry) => entry.target === img)).toBe(true)

    resize(431.2)
    await settle()
    expect(img.getAttribute('src')).toBe('/uploads/card-w1024.webp')
    expect(candidate(img).url).toBe('/uploads/card-w1024.webp')

    resize(1200)
    await settle()
    expect(img.getAttribute('src')).toBe('/uploads/card-w4513.webp')
  })

  it('keeps the natural width at one viewport whichever variant loads', async () => {
    const { container } = render(<ImageEditor props={{ ...ImageModule.defaults, src }} />)
    const img = container.querySelector('img')!
    // An image with `width: auto` renders at this width, so it must not
    // depend on the variant: 1440px here, as under `sizes="100vw"`.
    expect(candidate(img)).toEqual({ url: '/uploads/card-w640.webp', naturalWidth: 1440 })

    resize(1440)
    await settle()
    expect(candidate(img)).toEqual({ url: '/uploads/card-w4513.webp', naturalWidth: 1440 })

    // The canvas switches to a narrower breakpoint.
    view.innerWidth = 768
    act(() => {
      window.dispatchEvent(new Event('resize'))
    })
    resize(768)
    await settle()
    expect(candidate(img)).toEqual({ url: '/uploads/card-w2048.webp', naturalWidth: 768 })
  })

  it('skips a transient full-width layout that settles before the delay', async () => {
    const { container } = render(<ImageEditor props={{ ...ImageModule.defaults, src }} />)
    const img = container.querySelector('img')!
    // Unstyled first layout: the card spans its 1400px container...
    resize(1400)
    // ...then the grid CSS lands and it shrinks to its column.
    resize(430)
    expect(img.getAttribute('src')).toBe('/uploads/card-w640.webp')
    await settle()
    expect(img.getAttribute('src')).toBe('/uploads/card-w1024.webp')
  })

  it('ignores a zero-width layout (hidden image) and stops observing on unmount', async () => {
    const { container, unmount } = render(<ImageEditor props={{ ...ImageModule.defaults, src }} />)
    const img = container.querySelector('img')!
    resize(0)
    await settle()
    expect(img.getAttribute('src')).toBe('/uploads/card-w640.webp')

    unmount()
    expect(observed.every((entry) => entry.disconnected)).toBe(true)
  })
})
