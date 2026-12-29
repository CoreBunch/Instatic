/**
 * The document schema of the entry body editor.
 *
 * Both editing surfaces (`TiptapBodyEditor` in write mode, `LiveCanvas` in
 * live mode) edit the same markdown body, so they share one list of
 * node and mark extensions. Each surface adds its own behaviour
 * extensions (placeholder copy, slash menu, upload placeholder, key
 * bindings) on top.
 *
 * Every node, mark and attribute registered here must survive
 * `proseMirrorDocToMarkdown` → `markdownToProseMirrorDoc`. An extension
 * whose output the markdown serializer drops (text alignment was one)
 * does not belong in this list: the author would see formatting that is
 * neither saved nor published.
 */

import type { Extensions } from '@tiptap/core'
import { StarterKit } from '@tiptap/starter-kit'
import { Table } from '@tiptap/extension-table'
import { TableRow } from '@tiptap/extension-table-row'
import { TableHeader } from '@tiptap/extension-table-header'
import { TableCell } from '@tiptap/extension-table-cell'
import { MediaNode } from './nodes/MediaNode'

export function bodyDocumentExtensions(): Extensions {
  return [
    StarterKit.configure({
      heading: { levels: [2, 3, 4] },
      // Clicking a link places the caret instead of navigating.
      link: { openOnClick: false, autolink: true, linkOnPaste: true },
    }),
    Table.configure({ resizable: true }),
    TableRow,
    TableHeader,
    TableCell,
    MediaNode,
  ]
}
