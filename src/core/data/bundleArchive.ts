import { BundleAttachmentSchema } from './attachments'
/**
 * CMS site-transfer archive format.
 *
 * User-facing exports are ZIP files:
 *   - .instatic/site-bundle.json  metadata manifest
 *   - media/<storagePath>         raw media bytes
 *
 * The manifest is the first stored entry so preview can read it with a small
 * `Blob.slice()` and archive import can validate site data before streaming
 * media entries to disk. The embedded-byte `SiteBundle` JSON shape remains the
 * internal direct-import format.
 */
import { BundlePublicationSchema } from './bundlePublication'
import { Type, type Static } from '@core/utils/typeboxHelpers'
import { DataRowSchema, DataTableSchema } from './schemas'
import { SiteShellSchema } from '@core/page-tree'
import { AccessRuleSchema } from '@core/members'
import {
  BundleMediaFolderSchema,
  BundleRedirectSchema,
  MediaAssetMetadataSchema,
} from './bundleSchema'

export const BUNDLE_ARCHIVE_MANIFEST_PATH = '.instatic/site-bundle.json'
export const BUNDLE_ARCHIVE_MEDIA_PREFIX = 'media/'

export function mediaArchivePath(storagePath: string): string {
  return `${BUNDLE_ARCHIVE_MEDIA_PREFIX}${storagePath}`
}

export const SiteBundleArchiveManifestSchema = Type.Object({
  schemaVersion: Type.Literal(1),
  exportedAt: Type.String(),
  sourceSiteName: Type.Optional(Type.String()),
  site: Type.Optional(SiteShellSchema),
  tables: Type.Array(DataTableSchema),
  tableAccess: Type.Optional(Type.Record(Type.String(), AccessRuleSchema)),
  rows: Type.Array(DataRowSchema),
  publication: Type.Optional(BundlePublicationSchema),
  attachments: Type.Optional(Type.Array(BundleAttachmentSchema)),
  media: Type.Optional(Type.Array(MediaAssetMetadataSchema)),
  mediaFolders: Type.Optional(Type.Array(BundleMediaFolderSchema)),
  redirects: Type.Optional(Type.Array(BundleRedirectSchema)),
})

export type SiteBundleArchiveManifest = Static<typeof SiteBundleArchiveManifestSchema>
