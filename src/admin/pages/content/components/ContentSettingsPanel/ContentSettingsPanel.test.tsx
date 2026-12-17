/**
 * ContentSettingsPanel — custom (non-built-in) field rendering.
 *
 * Regression for GH-163: fields the user adds to a post type must be
 * editable from the Content page's settings sidebar. The built-ins keep
 * their dedicated inputs; everything else renders generically through
 * `CellEditorRenderer`.
 */
import { afterEach, describe, expect, it, mock } from 'bun:test'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { buildPostTypeDefaultFields } from '@core/data/fields'
import type { DataRow, DataTable } from '@core/data/schemas'
import { ContentSettingsPanel } from './ContentSettingsPanel'

afterEach(cleanup)

function fakeCollection(): DataTable {
  return {
    id: 'tbl_posts',
    name: 'Posts',
    slug: 'posts',
    kind: 'postType',
    singularLabel: 'Post',
    pluralLabel: 'Posts',
    routeBase: '/blog',
    primaryFieldId: 'title',
    fields: [
      ...buildPostTypeDefaultFields(),
      { type: 'text', id: 'subtitle', label: 'Subtitle', description: 'Shown under the title' },
      {
        type: 'select',
        id: 'category',
        label: 'Category',
        options: [{ id: 'opt_news', label: 'News', value: 'news' }],
      },
      { type: 'boolean', id: 'featured', label: 'Featured' },
      {
        type: 'repeater',
        id: 'feature_rows',
        label: 'Feature rows',
        description: 'Highlights shown on the post',
        fields: [{ type: 'text', id: 'heading', label: 'Heading' }],
      },
    ],
    system: true,
    createdByUserId: null,
    updatedByUserId: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  }
}

function fakeEntry(): DataRow {
  return {
    id: 'row_1',
    tableId: 'tbl_posts',
    cells: { title: 'Hello', slug: 'hello', subtitle: 'World' },
    slug: 'hello',
    status: 'draft',
    authorUserId: null,
    createdByUserId: null,
    updatedByUserId: null,
    publishedByUserId: null,
    author: null,
    createdBy: null,
    updatedBy: null,
    publishedBy: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    publishedAt: null,
    scheduledPublishAt: null,
    deletedAt: null,
  }
}

async function renderPanel(overrides: Partial<Parameters<typeof ContentSettingsPanel>[0]> = {}) {
  const collection = fakeCollection()
  const onCustomCellChange = mock(() => {})
  const onPublishedAtChange = mock((_iso: string | null) => {})
  render(
    <ContentSettingsPanel
      selectedEntry={fakeEntry()}
      authors={[]}
      authorsLoading={false}
      collections={[collection]}
      tables={[collection]}
      selectedCollection={collection}
      loading={false}
      slug="hello"
      slugId="slug-id"
      seoTitle=""
      seoTitleId="seo-title-id"
      seoDescription=""
      seoDescriptionId="seo-description-id"
      publicPath="/blog/hello"
      mediaError={null}
      featuredMediaId={null}
      featuredMediaAsset={null}
      customCells={{
        subtitle: 'World',
        feature_rows: [{
          id: 'feature_1',
          cells: { heading: 'Fast' },
        }],
      }}
      canEditEntry
      canMoveEntry
      canPublishEntry
      canChangeAuthor={false}
      onCollectionChange={mock(() => {})}
      onAuthorChange={mock(() => {})}
      onSlugChange={mock(() => {})}
      onSeoTitleChange={mock(() => {})}
      onSeoDescriptionChange={mock(() => {})}
      onCustomCellChange={onCustomCellChange}
      onStatusChange={mock(() => {})}
      onPublishedAtChange={onPublishedAtChange}
      onChooseFeaturedMedia={mock(() => {})}
      onClearFeaturedMedia={mock(() => {})}
      onEditFeaturedMedia={mock(() => {})}
      {...overrides}
    />,
  )
  // Wait for the lazy ContentCustomFields chunk to mount, then flush the
  // closed RelationPickerDialog's async no-op row load so its setState lands
  // inside act() instead of warning after the test body.
  await screen.findByTestId('content-custom-field-subtitle')
  await act(async () => {})
  return { onCustomCellChange, onPublishedAtChange }
}

describe('ContentSettingsPanel custom fields', () => {
  it('renders an editor for every custom field, none for built-ins', async () => {
    await renderPanel()

    expect(screen.getByTestId('content-custom-field-subtitle')).toBeTruthy()
    expect(screen.getByTestId('content-custom-field-category')).toBeTruthy()
    expect(screen.getByTestId('content-custom-field-featured')).toBeTruthy()
    // Built-ins keep their dedicated inputs — no generic editor for them.
    expect(screen.queryByTestId('content-custom-field-title')).toBeNull()
    expect(screen.queryByTestId('content-custom-field-body')).toBeNull()
  })

  it('shows the draft value and the field description', async () => {
    await renderPanel()

    const subtitleInput = screen.getByLabelText('Subtitle') as HTMLInputElement
    expect(subtitleInput.value).toBe('World')
    expect(screen.getByText('Shown under the title')).toBeTruthy()
  })

  it('lets the repeater editor own its label and description without duplicating them', async () => {
    await renderPanel()

    expect(screen.getAllByText('Feature rows')).toHaveLength(1)
    expect(screen.getAllByText('Highlights shown on the post')).toHaveLength(1)
    expect(screen.getByText('1 item')).toBeTruthy()
  })

  it('propagates edits through onCustomCellChange', async () => {
    const { onCustomCellChange } = await renderPanel()

    fireEvent.change(screen.getByLabelText('Subtitle'), { target: { value: 'Universe' } })

    expect(onCustomCellChange).toHaveBeenCalledWith('subtitle', 'Universe')
  })

  it('renders custom fields read-only when the user cannot edit the entry', async () => {
    await renderPanel({ canEditEntry: false })

    const subtitleInput = screen.getByLabelText('Subtitle') as HTMLInputElement
    expect(subtitleInput.readOnly).toBe(true)
  })
})

describe('ContentSettingsPanel publish date', () => {
  it('commits a backdated publish date on blur as an ISO instant', async () => {
    const { onPublishedAtChange } = await renderPanel()

    const input = screen.getByLabelText('Published on') as HTMLInputElement
    expect(input.value).toBe('')
    fireEvent.change(input, { target: { value: '2020-03-14T09:30' } })
    fireEvent.blur(input)

    expect(onPublishedAtChange).toHaveBeenCalledTimes(1)
    expect(onPublishedAtChange.mock.calls[0][0]).toBe(new Date('2020-03-14T09:30').toISOString())
  })

  it('shows the saved date in local time and ignores an unchanged blur', async () => {
    const publishedAt = new Date('2021-11-02T18:00').toISOString()
    const { onPublishedAtChange } = await renderPanel({
      selectedEntry: { ...fakeEntry(), status: 'published', publishedAt },
    })

    const input = screen.getByLabelText('Published on') as HTMLInputElement
    expect(input.value).toBe('2021-11-02T18:00')
    fireEvent.blur(input)
    expect(onPublishedAtChange).not.toHaveBeenCalled()
  })

  it('refuses a future date next to the field instead of sending it', async () => {
    const { onPublishedAtChange } = await renderPanel()

    const input = screen.getByLabelText('Published on') as HTMLInputElement
    fireEvent.change(input, { target: { value: '2999-01-01T00:00' } })
    fireEvent.blur(input)

    expect(onPublishedAtChange).not.toHaveBeenCalled()
    expect(screen.getByRole('alert').textContent).toContain('Pick a date that has passed')
    expect(input.getAttribute('aria-invalid')).toBe('true')

    fireEvent.change(input, { target: { value: '2020-03-14T09:30' } })
    fireEvent.blur(input)
    expect(screen.queryByRole('alert')).toBeNull()
    expect(onPublishedAtChange).toHaveBeenCalledTimes(1)
  })

  it('clears a date set on a draft, and keeps the date of a live entry', async () => {
    const publishedAt = new Date('2021-11-02T18:00').toISOString()
    const draft = await renderPanel({ selectedEntry: { ...fakeEntry(), publishedAt } })
    const draftInput = screen.getByLabelText('Published on') as HTMLInputElement
    fireEvent.change(draftInput, { target: { value: '' } })
    fireEvent.blur(draftInput)
    expect(draft.onPublishedAtChange).toHaveBeenCalledTimes(1)
    expect(draft.onPublishedAtChange.mock.calls[0][0]).toBeNull()
    cleanup()

    const live = await renderPanel({ selectedEntry: { ...fakeEntry(), status: 'published', publishedAt } })
    const liveInput = screen.getByLabelText('Published on') as HTMLInputElement
    fireEvent.change(liveInput, { target: { value: '' } })
    fireEvent.blur(liveInput)
    expect(live.onPublishedAtChange).not.toHaveBeenCalled()
    expect(liveInput.value).toBe('2021-11-02T18:00')
  })

  it('is read-only without publish rights and hidden for scheduled entries', async () => {
    await renderPanel({ canPublishEntry: false })
    expect((screen.getByLabelText('Published on') as HTMLInputElement).disabled).toBe(true)
    cleanup()

    await renderPanel({
      selectedEntry: { ...fakeEntry(), status: 'scheduled', scheduledPublishAt: '2030-01-01T00:00:00.000Z' },
    })
    expect(screen.queryByLabelText('Published on')).toBeNull()
  })
})
