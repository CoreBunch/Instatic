/**
 * base.image editor preview component.
 *
 * Mirrors what the publisher emits so the canvas WYSIWYG reflects what's
 * actually shipped:
 *   - the variant that fits the rendered width (by DPR), not the original
 *   - the natural size the published `sizes="100vw"` fallback gives
 *   - intrinsic width / height to prevent CLS in the canvas
 *   - BlurHash data-URL backdrop while the variant streams in
 *   - alt text comes from the library asset (single source of truth — edit
 *     via the Media viewer; there is no per-instance override)
 *
 * Component-only file so React Fast Refresh can hot-patch edits without
 * re-running module registration.
 */
import React, { useState } from 'react'
import type { ModuleComponentProps } from '@core/module-engine'
import type { CmsMediaVariant } from '@core/persistence/cmsMedia'
import {
  blurHashToDataUrl,
  pickVariant,
} from '@admin/pages/media/utils/variants'
import { useCmsMediaAssetByPath } from '@admin/pages/media/hooks/useCmsMediaAssetByPath'
import { CanvasModulePlaceholder } from '@ui/components/CanvasModulePlaceholder'
import { ImageSolidIcon } from 'pixel-art-icons/icons/image-solid'
import { useCanvasHtmlAttributes } from '@modules/base/shared/useCanvasHtmlAttributes'
import type { ImageStoredProps } from './props'
import { shouldUseBlurPlaceholder } from './placeholder'

// CSS width assumed until the image has been measured: the preview-tile
// size, so the first request is a small variant.
const CANVAS_CSS_WIDTH = 320

// A width only counts once it has held this long. The first layouts of a
// page can run before the site's stylesheets apply, when a grid card is
// briefly as wide as its container; fetching for that width would download
// the largest variant before settling on the right one.
const SETTLED_WIDTH_MS = 150

interface CanvasImageLayout {
  /** The image's settled laid-out CSS width; null until measured. */
  renderedWidth: number | null
  /** Width of the canvas viewport the image lives in; null until attached. */
  viewportWidth: number | null
}

/**
 * Tracks the image's laid-out width and the width of its viewport. Both come
 * from the image's own realm (`ownerDocument.defaultView`): the canvas
 * renders into an iframe as wide as the breakpoint being edited.
 */
function useCanvasImageLayout(): [
  CanvasImageLayout,
  (el: HTMLImageElement | null) => (() => void) | undefined,
] {
  const [layout, setLayout] = useState<CanvasImageLayout>({ renderedWidth: null, viewportWidth: null })
  const ref = (el: HTMLImageElement | null) => {
    const view = el?.ownerDocument.defaultView
    if (!el || !view) return undefined
    const readViewport = () => {
      const viewportWidth = view.innerWidth > 0 ? view.innerWidth : null
      setLayout((current) => (current.viewportWidth === viewportWidth ? current : { ...current, viewportWidth }))
    }
    readViewport()
    view.addEventListener('resize', readViewport)

    let timer: ReturnType<typeof setTimeout> | undefined
    const observer = view.ResizeObserver
      ? new view.ResizeObserver((entries) => {
          const renderedWidth = Math.ceil(entries[0]?.contentRect.width ?? 0)
          clearTimeout(timer)
          if (renderedWidth <= 0) return
          timer = setTimeout(() => {
            setLayout((current) => (current.renderedWidth === renderedWidth ? current : { ...current, renderedWidth }))
          }, SETTLED_WIDTH_MS)
        })
      : null
    observer?.observe(el)
    return () => {
      clearTimeout(timer)
      observer?.disconnect()
      view.removeEventListener('resize', readViewport)
    }
  }
  return [layout, ref]
}

/**
 * `srcset` for the one variant the canvas loads. The published page falls
 * back to `sizes="100vw"`, which gives an image whose CSS width is `auto` a
 * natural width of one viewport. Letting the browser pick with `100vw` here
 * made a 2× display download the largest variant for every image, card
 * thumbnails included; naming the measured width in `sizes` instead would
 * change that natural width, and an `auto` image would shrink to whatever
 * was named. A single candidate with a density of `variant width / viewport
 * width` keeps the natural width at one viewport whichever variant loads.
 */
function viewportSizedSrcset(variant: CmsMediaVariant, viewportWidth: number | null): string | undefined {
  if (!viewportWidth) return undefined
  return `${variant.path} ${variant.width / viewportWidth}x`
}

export const ImageEditor: React.FC<ModuleComponentProps<ImageStoredProps>> = ({ props, mcClassName, nodeWrapperProps }) => {
  // Resolve the asset row server-side metadata is cached in a module-
  // level map, so dozens of image modules on one page share a single
  // round trip. `null` until the cache is populated — render shows the
  // raw src in the meantime so there's no flash of "No image selected".
  const asset = useCmsMediaAssetByPath(props.src || null)
  const [layout, layoutRef] = useCanvasImageLayout()
  const variant = asset ? pickVariant(asset, layout.renderedWidth ?? CANVAS_CSS_WIDTH) : null

  const responsive = !asset
    ? null
    : {
        src: variant?.path ?? asset.publicPath,
        srcset: variant ? viewportSizedSrcset(variant, layout.viewportWidth) : undefined,
        blurUrl: shouldUseBlurPlaceholder(asset.blurHash, asset.mimeType)
          ? blurHashToDataUrl(asset.blurHash)
          : null,
        width: asset.width,
        height: asset.height,
        libraryAlt: asset.altText,
      }

  const htmlAttrs = useCanvasHtmlAttributes(props.htmlAttributes)
  if (!props.src) {
    return (
      <CanvasModulePlaceholder
        {...nodeWrapperProps}
        className={mcClassName}
        icon={<ImageSolidIcon size={32} />}
        label="No image selected"
        layout="row"
      />
    )
  }

  // Alt text: library asset is the single source of truth. Matches the
  // published-render behaviour so the canvas preview never disagrees
  // with the published HTML. Edit alt via the Media viewer.
  const alt = responsive?.libraryAlt ?? ''

  // No resolved asset yet (cache loading, external URL, or row missing).
  // Render the raw src so the user never sees a flash of blank.
  if (!responsive) {
    return (
      <img
        {...nodeWrapperProps}
        {...htmlAttrs}
        src={props.src}
        alt={alt}
        className={mcClassName}
        loading={props.loading}
        decoding="async"
      />
    )
  }

  // Merge the BlurHash backdrop with the node's inline styles carried by
  // nodeWrapperProps.style — an explicit `style` prop after the spread would
  // otherwise clobber them (even `style={undefined}` wins over the spread),
  // making the canvas ignore inline styles the published render honours.
  const style = responsive.blurUrl
    ? ({
        ...nodeWrapperProps?.style,
        backgroundImage: `url(${responsive.blurUrl})`,
        backgroundSize: 'cover',
        backgroundPosition: 'center',
      } as React.CSSProperties)
    : nodeWrapperProps?.style

  return (
    <img
      {...nodeWrapperProps}
      {...htmlAttrs}
      ref={layoutRef}
      src={responsive.src}
      srcSet={responsive.srcset}
      alt={alt}
      width={responsive.width ?? undefined}
      height={responsive.height ?? undefined}
      className={mcClassName}
      loading={props.loading}
      decoding="async"
      style={style}
    />
  )
}
