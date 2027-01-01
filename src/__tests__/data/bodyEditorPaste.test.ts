/**
 * Plain text pasted into the body editor stays text: a name or a year at the
 * start of a line is not a list, and code keeps its numbered lines.
 */
import { afterEach, describe, expect, it } from 'bun:test'
import { Editor, type JSONContent } from '@tiptap/core'
import { markdownToProseMirrorDoc, proseMirrorDocToMarkdown } from '@core/markdown/markdownDocument'
import { bodyDocumentExtensions } from '@content/bodyDocumentExtensions'

let editor: Editor | null = null

function pasteInto(block: JSONContent, text: string): Editor {
  const element = document.createElement('div')
  document.body.appendChild(element)
  editor = new Editor({ element, extensions: bodyDocumentExtensions(), content: { type: 'doc', content: [block] } })
  editor.commands.setTextSelection(1)
  const event = new Event('paste')
  const clipboardData = { getData: (type: string) => (type === 'text/plain' ? text : '') }
  Object.defineProperty(event, 'clipboardData', { value: clipboardData })
  editor.view.pasteText(text, event as ClipboardEvent)
  return editor
}

afterEach(() => {
  editor?.destroy()
  editor = null
  document.body.innerHTML = ''
})

describe('pasting plain text into the body editor', () => {
  it.each(['J. Smith wrote this', '2026. That was the year', 'A. Novak\nB. Smith'])('keeps %j as text', (text) => {
    const ed = pasteInto({ type: 'paragraph' }, text)
    expect(ed.getText({ blockSeparator: '\n' }).trim()).toBe(text)
    // Saved and opened again, it is still one paragraph per line.
    const reloaded = markdownToProseMirrorDoc(proseMirrorDocToMarkdown(ed.getJSON()))
    expect(reloaded.content).toEqual(text.split('\n').map((line) => ({ type: 'paragraph', content: [{ type: 'text', text: line }] })))
  })

  it('keeps numbered lines inside a code block', () => {
    const ed = pasteInto({ type: 'codeBlock' }, '1. one\n2. two')
    expect(ed.getJSON().content?.[0]).toMatchObject({ type: 'codeBlock', content: [{ type: 'text', text: '1. one\n2. two' }] })
  })
})
