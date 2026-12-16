import { Suspense, lazy, useState } from 'react'
import { Input, Textarea } from '@ui/components/Input'
import { Select } from '@ui/components/Select'
import { SkeletonBlock } from '@ui/components/Skeleton'
import { cn } from '@ui/cn'
import { Settings2SolidIcon } from 'pixel-art-icons/icons/settings-2-solid'
import type { CmsMediaAsset } from '@core/persistence'
import { MediaPickerField } from '@admin/pages/media/components/MediaPickerField'
import { useWorkspaceLayout } from '@admin/state/workspaceLayout'
import { dataTableHasField } from '@core/data/fields'
import {
  POST_TYPE_FIELD_FEATURED_MEDIA,
  POST_TYPE_FIELD_SEO_TITLE,
  type DataField,
  type DataRowCells,
  type DataTable,
  type DataRow,
  type DataRowStatus,
  type DataUserReference,
} from '@core/data/schemas'
import propertiesStyles from '../../../site/panels/PropertiesPanel/PropertiesPanel.module.css'
import { PanelHeader } from '@admin/shared/PanelHeader'
import { useBranchPublishGate } from '@admin/state/branchStore'
import styles from '../../ContentPage.module.css'

// Lazy-load the generic custom-field editors: they pull in the Data
// workspace's cell-editor graph (media picker workspace, relation picker),
// which is too heavy for the Content page's initial chunk budget. Only
// collections that actually have custom fields pay for it.
const ContentCustomFields = lazy(() =>
  import('./ContentCustomFields').then((m) => ({ default: m.ContentCustomFields })),
)

interface ContentSettingsPanelProps {
  selectedEntry: DataRow | null
  authors: DataUserReference[]
  authorsLoading: boolean
  collections: DataTable[]
  /** Every data table (all kinds) — relation custom fields can target any of them. */
  tables: DataTable[]
  selectedCollection: DataTable | null
  loading: boolean
  slug: string
  slugId: string
  seoTitle: string
  seoTitleId: string
  seoDescription: string
  seoDescriptionId: string
  publicPath: string
  mediaError: string | null
  featuredMediaId: string | null
  featuredMediaAsset: CmsMediaAsset | null
  /** Draft values of the collection's custom (non-built-in) fields, keyed by field id. */
  customCells: DataRowCells
  canEditEntry: boolean
  canMoveEntry: boolean
  canPublishEntry: boolean
  canChangeAuthor: boolean
  onCollectionChange: (tableId: string) => void
  onAuthorChange: (authorUserId: string) => void
  onSlugChange: (value: string) => void
  onSeoTitleChange: (value: string) => void
  onSeoDescriptionChange: (value: string) => void
  onCustomCellChange: (fieldId: string, value: unknown) => void
  onStatusChange: (status: DataRowStatus) => void
  /**
   * Set the entry's publish date (ISO 8601), backdating allowed. `null` clears
   * a date set on an entry that is not live.
   */
  onPublishedAtChange: (publishedAtIso: string | null) => void
  onChooseFeaturedMedia: () => void
  onClearFeaturedMedia: () => void
  /**
   * Open the MediaViewerWindow on the currently-picked featured media asset.
   * Hidden when `featuredMediaAsset` is null (nothing to edit yet).
   */
  onEditFeaturedMedia: () => void
}

function contentAuthor(entry: DataRow): DataUserReference | null {
  return entry.author ?? entry.createdBy ?? entry.updatedBy ?? null
}

function contentAuthorLabel(entry: DataRow): string {
  const user = contentAuthor(entry)
  if (user?.displayName) return user.displayName
  if (user?.email) return user.email
  return 'Unknown user'
}

function contentAuthorRoleLabel(entry: DataRow): string | null {
  const author = contentAuthor(entry)
  return author?.roleName ?? author?.roleSlug ?? null
}

/**
 * ISO instant → the local `YYYY-MM-DDTHH:mm` a `datetime-local` input shows.
 * The input has no time zone, so the editor works in the browser's local time.
 */
function toDateTimeLocalValue(iso: string | null): string {
  if (!iso) return ''
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`
}

const FUTURE_PUBLISH_DATE_MESSAGE = 'Pick a date that has passed. To go live later, set the status to Scheduled.'

interface PublishedOnFieldProps {
  entry: DataRow
  hintId: string
  disabled: boolean
  onChange: (publishedAtIso: string | null) => void
}

/**
 * The entry's publish date. A `datetime-local` fires change per segment, so
 * the input is uncontrolled and commits on blur. A live entry always carries a
 * date; on any other entry the field can be emptied again.
 */
function PublishedOnField({ entry, hintId, disabled, onChange }: PublishedOnFieldProps) {
  const [error, setError] = useState<string | null>(null)
  const savedValue = toDateTimeLocalValue(entry.publishedAt)
  const isLive = entry.status === 'published'

  return (
    <div className={styles.field}>
      <span>Published on</span>
      <Input
        aria-label="Published on"
        aria-describedby={isLive ? undefined : hintId}
        type="datetime-local"
        defaultValue={savedValue}
        disabled={disabled}
        invalid={error !== null}
        onBlur={(event) => {
          const next = event.target.value
          setError(null)
          if (next === savedValue) return
          if (!next) {
            if (isLive) event.target.value = savedValue
            else onChange(null)
            return
          }
          const date = new Date(next)
          if (Number.isNaN(date.getTime())) return
          if (date.getTime() > Date.now()) {
            setError(FUTURE_PUBLISH_DATE_MESSAGE)
            return
          }
          onChange(date.toISOString())
        }}
      />
      {error && <p className={styles.error} role="alert">{error}</p>}
      {!isLive && (
        <p id={hintId} className={styles.fieldHint} role="note">
          {entry.publishedAt
            ? 'Publishing keeps this date. Clear it to publish under the moment you publish.'
            : 'Set a date to publish under it, for example to backdate an older post. Empty means the moment you publish.'}
        </p>
      )}
    </div>
  )
}

function authorOptionLabel(author: DataUserReference): string {
  return author.displayName || author.email || 'Unknown user'
}

/**
 * Custom fields the settings panel can edit: everything the user added to
 * the collection. `pageTree` / `fieldSchema` cells hold whole documents
 * (a node tree / a field array), not values — they have dedicated editors
 * and never belong to a generic input.
 */
function isEditableCustomField(field: DataField): boolean {
  return field.builtIn !== true && field.type !== 'pageTree' && field.type !== 'fieldSchema'
}

export function ContentSettingsPanel({
  selectedEntry,
  authors,
  authorsLoading,
  collections,
  tables,
  selectedCollection,
  loading,
  slug,
  slugId,
  seoTitle,
  seoTitleId,
  seoDescription,
  seoDescriptionId,
  publicPath,
  mediaError,
  featuredMediaId,
  featuredMediaAsset,
  customCells,
  canEditEntry,
  canMoveEntry,
  canPublishEntry,
  canChangeAuthor,
  onCollectionChange,
  onAuthorChange,
  onSlugChange,
  onSeoTitleChange,
  onSeoDescriptionChange,
  onCustomCellChange,
  onStatusChange,
  onPublishedAtChange,
  onChooseFeaturedMedia,
  onClearFeaturedMedia,
  onEditFeaturedMedia,
}: ContentSettingsPanelProps) {
  const setRightPanel = useWorkspaceLayout((s) => s.setRightPanel)
  const seoEnabled = selectedCollection ? dataTableHasField(selectedCollection, POST_TYPE_FIELD_SEO_TITLE) : false
  const featuredMediaEnabled = selectedCollection ? dataTableHasField(selectedCollection, POST_TYPE_FIELD_FEATURED_MEDIA) : false
  const customFields = selectedCollection?.fields.filter(isEditableCustomField) ?? []
  const authorRoleLabel = selectedEntry ? contentAuthorRoleLabel(selectedEntry) : null
  const selectedAuthor = selectedEntry ? contentAuthor(selectedEntry) : null
  const authorOptions = selectedAuthor && !authors.some((author) => author.id === selectedAuthor.id)
    ? [selectedAuthor, ...authors]
    : authors
  const canEditSelectedEntry = Boolean(selectedEntry && canEditEntry)
  const canMoveSelectedEntry = Boolean(selectedEntry && canMoveEntry)
  const canChangeStatus = Boolean(selectedEntry && (canEditEntry || canPublishEntry))
  // Publishing only exists on main — the option stays listed but disabled,
  // and the reason renders under the control while a branch is active.
  const branchGate = useBranchPublishGate()
  const canPublishHere = canPublishEntry && !branchGate.onBranch
  const statusOptions = [
    { value: 'draft', label: 'Draft', enabled: canEditEntry },
    { value: 'scheduled', label: 'Scheduled', enabled: false },
    { value: 'published', label: 'Published', enabled: canPublishHere },
    { value: 'unpublished', label: 'Unpublished', enabled: canEditEntry },
  ].filter((option) => option.enabled || option.value === selectedEntry?.status)
    .map(({ value, label, enabled }) => ({ value, label, disabled: !enabled }))
  // A scheduled entry's date is its schedule; every other state can carry a
  // chosen publish date — a live one shows it, a draft keeps it for publish.
  const showPublishedAt = Boolean(selectedEntry && selectedEntry.status !== 'scheduled')

  return (
    <aside
      data-panel=""
      data-testid="content-settings-panel"
      role="complementary"
      aria-label="Content settings"
      className={cn(propertiesStyles.panel, propertiesStyles.panelDocked)}
    >
      <PanelHeader
        panelId="content-settings"
        title="Settings"
        titleContent={(
          <span className={propertiesStyles.headerNodeTitle}>
            <Settings2SolidIcon size={13} aria-hidden="true" />
            <span className={propertiesStyles.headerNodeLabel}>Settings</span>
          </span>
        )}
        onClose={() => setRightPanel({ collapsed: true })}
      />

      <div className={styles.settingsBody}>
        {loading ? (
          <ContentSettingsLoading />
        ) : (
          <>
            <div className={styles.field}>
              <span>Collection</span>
              <Select
                aria-label="Collection"
                value={selectedEntry?.tableId ?? selectedCollection?.id ?? ''}
                disabled={!canMoveSelectedEntry}
                onChange={(event) => onCollectionChange(event.target.value)}
                options={collections.map((collection) => ({
                  value: collection.id,
                  label: collection.pluralLabel || collection.name,
                }))}
              />
            </div>
            <label className={styles.field} htmlFor={slugId}>
              <span>Slug</span>
              <Input
                id={slugId}
                value={slug}
                onChange={(event) => onSlugChange(event.target.value)}
                disabled={!canEditSelectedEntry}
              />
            </label>
            {seoEnabled && (
              <>
                <label className={styles.field} htmlFor={seoTitleId}>
                  <span>SEO title</span>
                  <Input
                    id={seoTitleId}
                    value={seoTitle}
                    onChange={(event) => onSeoTitleChange(event.target.value)}
                    disabled={!canEditSelectedEntry}
                  />
                </label>
                <label className={styles.field} htmlFor={seoDescriptionId}>
                  <span>SEO description</span>
                  <Textarea
                    id={seoDescriptionId}
                    value={seoDescription}
                    onChange={(event) => onSeoDescriptionChange(event.target.value)}
                    disabled={!canEditSelectedEntry}
                    resize="none"
                    rows={4}
                  />
                </label>
              </>
            )}
            <div className={styles.field}>
              <span>Status</span>
              <Select
                aria-label="Status"
                value={selectedEntry?.status ?? 'draft'}
                disabled={!canChangeStatus}
                onChange={(event) => {
                  const nextStatus = event.target.value as DataRowStatus
                  if (nextStatus === 'published' && !canPublishHere) return
                  if (nextStatus !== 'published' && !canEditEntry) return
                  onStatusChange(nextStatus)
                }}
                options={statusOptions}
              />
              {branchGate.reason && (
                <p className={styles.fieldHint} role="note">{branchGate.reason}</p>
              )}
            </div>
            {showPublishedAt && selectedEntry && (
              <PublishedOnField
                // Remounts when the entry or its saved date changes, which
                // resets the uncontrolled input and the field error.
                key={`${selectedEntry.id}:${selectedEntry.publishedAt ?? ''}`}
                entry={selectedEntry}
                hintId={`${slugId}-published-at-hint`}
                disabled={!canPublishHere}
                onChange={onPublishedAtChange}
              />
            )}
            <div className={styles.metaBlock}>
              <span>Public URL</span>
              <strong>{publicPath || 'Not available'}</strong>
            </div>
            {selectedEntry && (
              <div className={styles.authorBlock} aria-label="Content author">
                <span>Author</span>
                <div className={styles.authorRow}>
                  {canChangeAuthor && authorOptions.length > 0 ? (
                    <Select
                      aria-label="Author"
                      value={selectedEntry.authorUserId ?? selectedAuthor?.id ?? ''}
                      disabled={authorsLoading}
                      onChange={(event) => onAuthorChange(event.target.value)}
                      options={authorOptions.map((author) => ({
                        value: author.id,
                        label: authorOptionLabel(author),
                      }))}
                    />
                  ) : (
                    <strong>{contentAuthorLabel(selectedEntry)}</strong>
                  )}
                  {authorRoleLabel && (
                    <span className={styles.authorRoleBadge}>{authorRoleLabel}</span>
                  )}
                </div>
              </div>
            )}
            {featuredMediaEnabled && (
              <div className={styles.featuredMediaField}>
                <span>Featured media</span>
                <MediaPickerField
                  asset={featuredMediaAsset}
                  hasValue={Boolean(featuredMediaId)}
                  fallbackLabel={featuredMediaId ?? undefined}
                  fallbackHint="Saved reference"
                  mediaKind={featuredMediaAsset?.mimeType.startsWith('video/') ? 'video' : 'image'}
                  subjectLabel="featured media"
                  chooseLabel="Choose featured media"
                  disabled={!canEditSelectedEntry}
                  onBrowse={onChooseFeaturedMedia}
                  onEdit={featuredMediaAsset ? onEditFeaturedMedia : undefined}
                  onClear={featuredMediaId ? onClearFeaturedMedia : undefined}
                />
                {mediaError && <p className={styles.error} role="alert">{mediaError}</p>}
              </div>
            )}
            {selectedEntry && customFields.length > 0 && (
              <Suspense fallback={null}>
                <ContentCustomFields
                  fields={customFields}
                  entryId={selectedEntry.id}
                  tables={tables}
                  customCells={customCells}
                  readOnly={!canEditSelectedEntry}
                  onCustomCellChange={onCustomCellChange}
                />
              </Suspense>
            )}
          </>
        )}
      </div>
    </aside>
  )
}

function ContentSettingsLoading() {
  // Universal three-bar block — same visual as every other settings /
  // dialog / panel loading region in the editor. The bespoke
  // `settingsSkeleton*` shapes that used to render label / input /
  // textarea silhouettes have been retired in favour of
  // `<SkeletonBlock>`.
  return (
    <div
      className={styles.settingsSkeleton}
      data-testid="content-settings-loading"
      aria-busy="true"
      aria-label="Loading content settings"
    >
      <SkeletonBlock minHeight={200} />
    </div>
  )
}
