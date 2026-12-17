/**
 * Issue 687 part D: the body editor must not offer text alignment.
 *
 * The body is stored as markdown, which has no alignment syntax, so an
 * alignment set in the editor was never saved or published. The editor
 * therefore carries no alignment command, no alignment attribute and no
 * alignment button.
 */
import { afterEach, describe, expect, it } from 'bun:test'
import { act, cleanup, render, waitFor } from '@testing-library/react'
import { Editor } from '@tiptap/core'
import { bodyDocumentExtensions } from '@content/bodyDocumentExtensions'
import { BodyBubbleMenu } from '@content/components/BodyBubbleMenu/BodyBubbleMenu'

let editor: Editor | null = null

function mountEditor(): Editor {
  const element = document.createElement('div')
  document.body.appendChild(element)
  editor = new Editor({
    element,
    extensions: bodyDocumentExtensions(),
    content: {
      type: 'doc',
      content: [
        { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Title' }] },
        { type: 'paragraph', content: [{ type: 'text', text: 'Some body text' }] },
      ],
    },
  })
  return editor
}

afterEach(() => {
  cleanup()
  editor?.destroy()
  editor = null
  document.body.innerHTML = ''
})

describe('body editor text alignment', () => {
  it('registers no alignment command or attribute', () => {
    const ed = mountEditor()

    expect(Object.keys(ed.commands).filter((name) => /align/i.test(name))).toEqual([])
    expect(ed.extensionManager.extensions.map((extension) => extension.name)).not.toContain('textAlign')
    expect(Object.keys(ed.schema.nodes.paragraph.spec.attrs ?? {})).not.toContain('textAlign')
    expect(Object.keys(ed.schema.nodes.heading.spec.attrs ?? {})).not.toContain('textAlign')
  })

  it('shows no alignment button in the bubble menu', async () => {
    const ed = mountEditor()
    render(<BodyBubbleMenu editor={ed} />)

    act(() => {
      ed.chain().focus().setTextSelection({ from: 9, to: 13 }).run()
    })

    // The mark buttons prove the toolbar itself rendered.
    const bar = await waitFor(() => {
      const found = document.querySelector('[data-testid="content-bubble-menu"]')
      if (!found) throw new Error('bubble menu not rendered')
      return found
    })
    const labels = Array.from(bar.querySelectorAll('button')).map(
      (button) => button.getAttribute('aria-label') ?? button.textContent ?? '',
    )
    expect(labels).toContain('Bold (Cmd-B)')
    expect(labels.filter((label) => /align|justify/i.test(label))).toEqual([])
  })
})
