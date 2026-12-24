/** Formatted text stored as Markdown, written in the same editor as a post, at side panel size. */
import { useRef, useState } from 'react'
import { TiptapBodyEditor, type TiptapBodyEditorHandle } from '@admin/pages/content/TiptapBodyEditor'
import { Button } from '@ui/components/Button'
import { ControlRow } from '@ui/components/ControlRow'
import { BracesIcon } from 'pixel-art-icons/icons/braces'
import type { ControlProps } from './shared'
import { useInsertableVariables } from './insertableVariables'
import { VariableMenu } from './VariableMenu'
import styles from './controls.module.css'

export function MarkdownControl({ propKey, value, onChange, label, isOverride, disabled, layout }: ControlProps<string>) {
  const variables = useInsertableVariables()
  const editorRef = useRef<TiptapBodyEditorHandle>(null)
  const boxRef = useRef<HTMLDivElement>(null)
  const [menu, setMenu] = useState<DOMRect | null>(null)
  const openAt = (element: HTMLElement | null) => {
    if (element && variables.length > 0) setMenu(element.getBoundingClientRect())
  }
  return (
    <ControlRow
      propKey={propKey}
      label={label}
      layout={layout}
      isOverride={isOverride}
      disabled={disabled}
      labelAction={variables.length > 0 && !disabled ? (
        <Button variant="ghost" size="micro" iconOnly aria-label="Insert a variable" tooltip="Insert a variable" onClick={(event) => openAt(event.currentTarget)}>
          <BracesIcon size={11} aria-hidden="true" />
        </Button>
      ) : undefined}
    >
      <div ref={boxRef} className={styles.markdownControl}>
        <TiptapBodyEditor
          compact
          markdown={value ?? ''}
          readOnly={disabled}
          editorRef={editorRef}
          onChange={(markdown) => onChange(propKey, markdown)}
          onInsertDataToken={() => openAt(boxRef.current)}
          ariaLabel={label || propKey}
        />
      </div>
      {menu && (
        <VariableMenu
          rect={menu}
          variables={variables}
          onClose={() => setMenu(null)}
          onPick={(token) => {
            editorRef.current?.insertText(token)
            setMenu(null)
          }}
        />
      )}
    </ControlRow>
  )
}
