export const STATIC_DEPLOY_API = '/admin/api/cms/static-deploy'

// The CMS resolves the preview port. Open synchronously from the click so the
// browser can keep the editor and the separate, untrusted site origin apart.
export function openStaticPreview() {
  window.open(`${STATIC_DEPLOY_API}/preview`, '_blank', 'noopener,noreferrer')
}
