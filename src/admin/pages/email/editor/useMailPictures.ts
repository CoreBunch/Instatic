import { useCmsMediaLookup } from '@admin/pages/media/hooks/useCmsMediaAssetByPath'
import { mailPicturePaths, type MailContent, type MailPictures } from '@core/mail'

/** What the media library knows of the pictures in these emails, as the server looks it up when it sends one. */
export function useMailPictures(contents: ReadonlyArray<Pick<MailContent, 'format' | 'design'>>): MailPictures | undefined {
  const paths = contents.flatMap(({ format, design }) => (format === 'design' ? mailPicturePaths(design) : []))
  const { assets, settled } = useCmsMediaLookup(paths)
  // Nothing is said about a picture that is still being looked up.
  if (!settled) return undefined
  return Object.fromEntries([...assets].map(([path, { altText, width, height }]) => [path, { alt: altText, width, height }]))
}
