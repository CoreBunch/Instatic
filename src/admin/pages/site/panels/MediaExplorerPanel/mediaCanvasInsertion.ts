import type { CmsMediaAsset } from '@core/persistence/cmsMedia'
import type { EditorSurface } from '@core/module-engine'
import { targetBucket } from './mediaExplorerUtils'

export type MediaCanvasModuleId = 'base.image' | 'base.video' | 'email.image'

export interface MediaCanvasInsertion {
  moduleId: MediaCanvasModuleId
  defaults: Record<string, string>
  name: 'Image' | 'Video'
}

export function mediaCanvasInsertionForAsset(asset: CmsMediaAsset, surface: EditorSurface): MediaCanvasInsertion | null {
  const bucket = targetBucket(asset)
  if (bucket === 'images') {
    return {
      moduleId: surface === 'email' ? 'email.image' : 'base.image',
      defaults: { src: asset.publicPath },
      name: 'Image',
    }
  }

  // No mail client plays a video.
  if (bucket === 'videos' && surface === 'site') {
    return {
      moduleId: 'base.video',
      defaults: { videoUrl: asset.publicPath },
      name: 'Video',
    }
  }

  return null
}
