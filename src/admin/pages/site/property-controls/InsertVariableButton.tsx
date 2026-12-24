import { useState } from 'react'
import { Button } from '@ui/components/Button'
import { BracesIcon } from 'pixel-art-icons/icons/braces'
import type { InsertableVariable } from './insertableVariables'
import { VariableMenu } from './VariableMenu'

interface InsertVariableButtonProps {
  /** The text field the variable goes into, at its caret. */
  fieldId: string
  variables: readonly InsertableVariable[]
  value: string
  onChange: (next: string) => void
}

export function InsertVariableButton({ fieldId, variables, value, onChange }: InsertVariableButtonProps) {
  const [menu, setMenu] = useState<{ rect: DOMRect; start: number; end: number } | null>(null)
  return (
    <>
      <Button
        variant="ghost"
        size="micro"
        iconOnly
        aria-label="Insert a variable"
        tooltip="Insert a variable"
        onClick={(event) => {
          const field = document.getElementById(fieldId)
          const typed = field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement
          // An address field reports no caret.
          const start = (typed ? field.selectionStart : null) ?? value.length
          const end = (typed ? field.selectionEnd : null) ?? value.length
          setMenu({ rect: event.currentTarget.getBoundingClientRect(), start, end })
        }}
      >
        <BracesIcon size={11} aria-hidden="true" />
      </Button>
      {menu && (
        <VariableMenu
          rect={menu.rect}
          variables={variables}
          onClose={() => setMenu(null)}
          onPick={(token) => {
            onChange(`${value.slice(0, menu.start)}${token}${value.slice(menu.end)}`)
            setMenu(null)
          }}
        />
      )}
    </>
  )
}
