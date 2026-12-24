import { createPortal } from 'react-dom'
import { ContextMenu, ContextMenuItem } from '@ui/components/ContextMenu'
import { variableToken, type InsertableVariable } from './insertableVariables'
import styles from './controls.module.css'

interface VariableMenuProps {
  rect: DOMRect
  variables: readonly Pick<InsertableVariable, 'name' | 'label' | 'fallback'>[]
  /** Told what to put into the text. */
  onPick: (token: string) => void
  onClose: () => void
}

/** Every variable of the email, by its label, with what it is written as. */
export function VariableMenu({ rect, variables, onPick, onClose }: VariableMenuProps) {
  return createPortal(
    <ContextMenu x={rect.left} y={rect.bottom + 6} width={300} minWidth={300} maxHeight={360} ariaLabel="Insert a variable" onClose={onClose}>
      {variables.map((variable) => (
        <ContextMenuItem key={variable.name} onClick={() => onPick(variableToken(variable))}>
          <span className={styles.variableLabel}>{variable.label}</span>
          <code className={styles.variableToken}>{`{${variable.name}}`}</code>
        </ContextMenuItem>
      ))}
    </ContextMenu>,
    document.body,
  )
}
