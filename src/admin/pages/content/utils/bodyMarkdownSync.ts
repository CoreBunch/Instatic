/**
 * Keeps an entry body editor and its markdown in step.
 *
 * Opening a body parses its markdown into a document, and writing that
 * document back does not always give the same text: `* item` comes back as
 * `- item`, for example. Editors also report an update when nothing was
 * edited, such as when they become editable. So text that was only opened
 * keeps its stored form, and so does a body whose edits were all undone.
 * Without that, an untouched entry shows as an unsaved draft.
 */
import type { Editor } from '@tiptap/core'
import { markdownToProseMirrorDoc, proseMirrorDocToMarkdown } from '@core/markdown/markdownDocument'

export class BodyMarkdownSync {
  /** Markdown the editor and its parent last agreed on. */
  private shared: string
  /** Markdown the document was last loaded from, exactly as stored. */
  private loaded: string
  /** What `loaded` reads as once written back from a document. */
  private loadedAsWritten: string | null = null

  constructor(markdown: string) {
    this.shared = markdown
    this.loaded = markdown
  }

  /** The editor's markdown after an update, or `null` when it did not change. */
  takeChange(editor: Editor): string | null {
    const markdown = this.read(editor)
    if (markdown === this.shared) return null
    this.shared = markdown
    return markdown
  }

  /** Show markdown that came from outside the editor, such as another entry. */
  show(editor: Editor, markdown: string): void {
    if (markdown === this.shared) return
    this.shared = markdown
    // Replacing a document that already says this would move the caret.
    if (this.read(editor) === markdown) return
    this.loaded = markdown
    this.loadedAsWritten = null
    // Autolink is for typing. On a load it would turn a bare domain into a link nobody added.
    editor.chain()
      .setMeta('preventAutolink', true)
      .setContent(markdownToProseMirrorDoc(markdown), { emitUpdate: false })
      .run()
  }

  private read(editor: Editor): string {
    const written = proseMirrorDocToMarkdown(editor.getJSON())
    this.loadedAsWritten ??= proseMirrorDocToMarkdown(
      editor.schema.nodeFromJSON(markdownToProseMirrorDoc(this.loaded)).toJSON(),
    )
    return written === this.loadedAsWritten ? this.loaded : written
  }
}
