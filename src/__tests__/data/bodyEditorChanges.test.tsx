/**
 * The body editor reports a change only when the text was edited (issue #930).
 *
 * Opening an entry, switching to another one and becoming editable all make
 * Tiptap emit updates, and a body does not always read back as it was stored.
 * Neither may mark a published entry as an unsaved draft.
 */
import { afterEach, describe, expect, it, mock } from 'bun:test'
import { cleanup, render, waitFor } from '@testing-library/react'
import type { Editor } from '@tiptap/core'
import { TiptapBodyEditor } from '@content/TiptapBodyEditor'

afterEach(cleanup)

// Stored forms the editor writes back differently: `*` bullets, equal list numbers, loose spacing.
const STORED = ['Intro', '', '', '* one', '* two', '', '1. first', '1. second', '1. third'].join('\n')

function open(markdown: string, readOnly = false) {
  const onChange = mock((_markdown: string) => {})
  const view = (props: { markdown: string; readOnly: boolean }) => (
    <TiptapBodyEditor {...props} onChange={onChange} onInsertDataToken={() => {}} />
  )
  const rendered = render(view({ markdown, readOnly }))
  return {
    onChange,
    update: (next: string, nextReadOnly = false) => rendered.rerender(view({ markdown: next, readOnly: nextReadOnly })),
    editor: async (): Promise<Editor> => {
      let found: Editor | undefined
      await waitFor(() => {
        found = (rendered.container.querySelector('.tiptap') as (HTMLElement & { editor?: Editor }) | null)?.editor
        expect(found).toBeDefined()
      })
      return found!
    },
  }
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 20))

describe('body editor changes', () => {
  it('reports nothing when a body opens and becomes editable', async () => {
    const { onChange, update, editor } = open(STORED, true)
    await editor()
    update(STORED, false)
    await settle()
    expect((await editor()).isEditable).toBe(true)
    expect(onChange).not.toHaveBeenCalled()
  })

  it('reports nothing when another entry is opened', async () => {
    const { onChange, update, editor } = open('First entry', true)
    await editor()
    update(STORED, false)
    await settle()
    expect((await editor()).getText()).toContain('second')
    expect(onChange).not.toHaveBeenCalled()
  })

  it('does not turn a bare domain into a link when it opens an entry', async () => {
    const { onChange, update, editor } = open('First entry', true)
    await editor()
    update('Visit example.com\n\nmore text', false)
    await settle()
    expect((await editor()).getHTML()).not.toContain('<a ')
    expect(onChange).not.toHaveBeenCalled()
  })

  it('reports an edit, and the stored text again once it is undone', async () => {
    const { onChange, editor } = open(STORED)
    const instance = await editor()
    instance.commands.insertContentAt(1, 'New ')
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(onChange.mock.calls[0]?.[0]).toBe(
      ['New Intro', '', '- one', '- two', '', '1. first', '2. second', '3. third'].join('\n'),
    )
    instance.commands.undo()
    expect(onChange).toHaveBeenCalledTimes(2)
    expect(onChange.mock.calls[1]?.[0]).toBe(STORED)
  })

  it('keeps the document in place when an edit comes back through the prop', async () => {
    const { onChange, update, editor } = open('Hello')
    const instance = await editor()
    instance.commands.insertContentAt(6, ' there')
    const edited = onChange.mock.calls[0]![0]
    instance.commands.setTextSelection(3)
    update(edited)
    await settle()
    expect(instance.state.selection.from).toBe(3)
    expect(onChange).toHaveBeenCalledTimes(1)
  })
})
