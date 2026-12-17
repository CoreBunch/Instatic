import { describe, expect, it } from 'bun:test'
import type { DataField, DataTableListItem } from '@core/data/schemas'
import { entryCollectionFieldOptions } from '@site/panels/PropertiesPanel/loopEntryFieldOptions'
import { makePage } from '../publisher/helpers'

const CASE_FIELDS: DataField[] = [
  { id: 'title', label: 'Title', type: 'text' },
  { id: 'gallery', label: 'Gallery', type: 'media', mediaKind: 'image', allowMultiple: true },
  { id: 'cover', label: 'Cover', type: 'media', mediaKind: 'image' },
  {
    id: 'blocks',
    label: 'Blocks',
    type: 'repeater',
    fields: [
      { id: 'layout', label: 'Layout', type: 'text' },
      { id: 'images', label: 'Images', type: 'media', mediaKind: 'image', allowMultiple: true },
      { id: 'tags', label: 'Tags', type: 'multiSelect', options: [] },
    ],
  },
]

function table(id: string, fields: DataField[]): DataTableListItem {
  return { id, slug: id, name: id, fields } as unknown as DataTableListItem
}

const TABLES = [
  table('cases', CASE_FIELDS),
  table('team', [{ id: 'skills', label: 'Skills', type: 'multiSelect', options: [] }]),
]

function entryLoop(fieldId: string, children: string[]) {
  return { moduleId: 'base.loop', props: { sourceId: 'entry.field', filters: { fieldId } }, children }
}

function caseTemplate(nodes: Parameters<typeof makePage>[0]) {
  return {
    ...makePage(nodes),
    template: { enabled: true, target: { kind: 'postTypes' as const, tableSlugs: ['cases'] }, priority: 0 },
  }
}

describe('Current entry field picker options', () => {
  it('offers the multi-value fields and repeaters of the template entry', () => {
    const page = caseTemplate({
      root: { moduleId: 'base.body', children: ['loop'] },
      loop: entryLoop('', []),
    })

    expect(entryCollectionFieldOptions(page, 'loop', TABLES)).toEqual([
      { label: 'Gallery', value: 'gallery' },
      { label: 'Blocks', value: 'blocks' },
    ])
  })

  it('offers the repeater sub-fields inside a loop over that repeater', () => {
    const page = caseTemplate({
      root: { moduleId: 'base.body', children: ['blocks'] },
      blocks: entryLoop('blocks', ['inner']),
      inner: entryLoop('', []),
    })

    expect(entryCollectionFieldOptions(page, 'inner', TABLES)).toEqual([
      { label: 'Images', value: 'images' },
      { label: 'Tags', value: 'tags' },
    ])
  })

  it('reads the repeater from the table of an enclosing data rows loop', () => {
    const page = makePage({
      root: { moduleId: 'base.body', children: ['rows'] },
      rows: {
        moduleId: 'base.loop',
        props: { sourceId: 'data.rows', filters: { tableId: 'cases' } },
        children: ['blocks'],
      },
      blocks: entryLoop('blocks', ['inner']),
      inner: entryLoop('', []),
    })

    expect(entryCollectionFieldOptions(page, 'blocks', TABLES)).toEqual([
      { label: 'Gallery', value: 'gallery' },
      { label: 'Blocks', value: 'blocks' },
    ])
    expect(entryCollectionFieldOptions(page, 'inner', TABLES)).toEqual([
      { label: 'Images', value: 'images' },
      { label: 'Tags', value: 'tags' },
    ])
  })

  it('offers nothing inside a loop over a field that is not a repeater', () => {
    const page = caseTemplate({
      root: { moduleId: 'base.body', children: ['gallery'] },
      gallery: entryLoop('gallery', ['inner']),
      inner: entryLoop('', []),
    })

    expect(entryCollectionFieldOptions(page, 'inner', TABLES)).toEqual([])
  })
})
