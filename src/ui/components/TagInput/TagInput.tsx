/**
 * TagInput: a short list of text tags, edited as removable pills plus one
 * text field. Enter or a comma adds what is typed; Backspace on an empty
 * field removes the last tag. `validate` returns why a tag is not allowed,
 * shown under the field instead of adding it. With `suggestions` the field
 * opens a list of the tags already in use, narrowed down while typing, and
 * offers to create what is typed when it is not one of them. Leaving the
 * field adds what is typed, unless it is only part of a suggestion: then it
 * may be a tag nobody has, so the field asks. Once `maxTags`
 * is reached the field gives way to the tags.
 */
import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react'
import { ContextMenu, ContextMenuItem } from '../ContextMenu'
import { Input } from '../Input'
import { TagPill } from '../TagPill'
import styles from './TagInput.module.css'

export interface TagSuggestion {
  tag: string
  /** Shown beside it, such as how many have it. */
  note?: string
}

interface TagInputProps {
  value: readonly string[]
  onChange: (next: string[]) => void
  /** Names the field for assistive tech. */
  ariaLabel: string
  placeholder?: string
  disabled?: boolean
  /** Turn what was typed into a tag (trim, lower-case, …) before it is checked. */
  normalize?: (raw: string) => string
  /** Why this tag cannot be added, or null when it can. */
  validate?: (tag: string) => string | null
  maxTags?: number
  /** Tags already in use, offered in a list under the field. */
  suggestions?: readonly TagSuggestion[]
}

export function TagInput({
  value,
  onChange,
  ariaLabel,
  placeholder,
  disabled = false,
  normalize = (raw) => raw.trim(),
  validate,
  maxTags,
  suggestions = [],
}: TagInputProps) {
  const [draft, setDraft] = useState('')
  const [problem, setProblem] = useState<string | null>(null)
  const [open, setOpen] = useState(false)
  // The highlighted row. None until an arrow key or the pointer picks one, so Enter adds what is typed.
  const [active, setActive] = useState(-1)
  /** Moved by an arrow key, so it is brought into view. The pointer never scrolls the list. */
  const [byKey, setByKey] = useState(false)
  const problemId = useId()
  const listId = useId()
  const rootRef = useRef<HTMLDivElement>(null)
  const fieldRef = useRef<HTMLDivElement>(null)
  const full = maxTags !== undefined && value.length >= maxTags

  const typed = normalize(draft)
  const matches = suggestions.filter(({ tag }) => !value.includes(tag) && tag.includes(typed))
  const creates = suggestions.length > 0 && typed !== '' && !value.includes(typed) && !suggestions.some(({ tag }) => tag === typed) && !validate?.(typed)
  const rows: Array<TagSuggestion & { create?: boolean }> = [...matches, ...(creates ? [{ tag: typed, create: true }] : [])]
  const listed = open && !disabled && rows.length > 0

  useEffect(() => {
    if (byKey && active >= 0) document.getElementById(`${listId}-${active}`)?.scrollIntoView({ block: 'nearest' })
  }, [active, byKey, listId])

  function remove(tag: string) {
    onChange(value.filter((other) => other !== tag))
    // The button that had the focus is gone; the field is where to go on.
    requestAnimationFrame(() => rootRef.current?.querySelector('input')?.focus())
  }

  /** Added on purpose. The last one takes the field away, so the focus goes to what replaced it. */
  function add(raw = draft) {
    const last = maxTags !== undefined && value.length + 1 >= maxTags
    if (commit(raw) && last) requestAnimationFrame(() => rootRef.current?.querySelector('button')?.focus())
  }

  function handleBlur() {
    setOpen(false)
    if (creates && matches.length > 0) setProblem(`“${typed}” is not in use yet. Press Enter to create it, or choose one from the list.`)
    else commit()
  }

  function commit(raw = draft): boolean {
    const tag = normalize(raw)
    setActive(-1)
    if (tag === '') {
      setDraft('')
      return true
    }
    if (value.includes(tag)) {
      setDraft('')
      setProblem(null)
      return true
    }
    const reason = full ? `No more than ${maxTags} tags.` : (validate?.(tag) ?? null)
    if (reason) {
      setProblem(reason)
      return false
    }
    onChange([...value, tag])
    setDraft('')
    setProblem(null)
    return true
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && rows.length > 0) {
      event.preventDefault()
      const step = event.key === 'ArrowDown' ? 1 : -1
      setActive(listed ? (active + step + rows.length + (active < 0 && step < 0 ? 1 : 0)) % rows.length : 0)
      setByKey(true)
      setOpen(true)
      return
    }
    if (event.key === 'Escape' && listed) {
      // Closes the list, not the dialog it may be in.
      event.preventDefault()
      event.stopPropagation()
      setOpen(false)
      return
    }
    if (event.key === 'Enter' && listed && rows[active]) {
      event.preventDefault()
      add(rows[active].tag)
      return
    }
    if (event.key === 'Enter' || event.key === ',') {
      // Enter must not submit the surrounding form while a tag is being typed.
      if (draft.trim() !== '' || event.key === ',') event.preventDefault()
      add()
      return
    }
    if (event.key === 'Backspace' && draft === '' && value.length > 0) {
      onChange(value.slice(0, -1))
    }
  }

  return (
    <div ref={rootRef} className={styles.root}>
      {value.length > 0 && (
        <div className={styles.tags}>
          {value.map((tag) => (
            <TagPill
              key={tag}
              label={tag}
              size="sm"
              monospace
              {...(disabled
                ? {}
                : { onRemove: () => remove(tag), removeAriaLabel: `Remove ${tag}` })}
            />
          ))}
        </div>
      )}
      {!full && (
        <div ref={fieldRef}>
          <Input
            fieldSize="sm"
            value={draft}
            onChange={(event) => {
              setDraft(event.target.value)
              setProblem(null)
              setActive(-1)
              setOpen(true)
            }}
            onFocus={() => setOpen(true)}
            onClick={() => setOpen(true)}
            onKeyDown={handleKeyDown}
            onBlur={handleBlur}
            placeholder={placeholder}
            aria-label={ariaLabel}
            aria-describedby={problem ? problemId : undefined}
            {...(suggestions.length > 0
              ? { role: 'combobox', 'aria-autocomplete': 'list' as const, 'aria-expanded': listed, 'aria-controls': listId, 'aria-activedescendant': listed && active >= 0 ? `${listId}-${active}` : undefined }
              : {})}
            invalid={problem !== null}
            disabled={disabled}
            autoComplete="off"
            spellCheck={false}
          />
        </div>
      )}
      {listed && !full && (
        <ContextMenu
          id={listId}
          role="listbox"
          ariaLabel={`${ariaLabel}: in use`}
          anchorRef={fieldRef}
          matchAnchorWidth
          maxHeight={280}
          zIndex={10000}
          offset={4}
          onClose={() => setOpen(false)}
          // Keeps the focus in the field, also when the scrollbar is dragged.
          onMouseDown={(event) => event.preventDefault()}
        >
          {rows.map((row, index) => (
            <ContextMenuItem
              key={row.create ? 'create' : row.tag}
              id={`${listId}-${index}`}
              role="option"
              aria-selected={index === active}
              active={index === active}
              tabIndex={-1}
              onMouseEnter={() => {
                setByKey(false)
                setActive(index)
              }}
              onClick={() => add(row.tag)}
            >
              <span className={styles.option}>
                <span>{row.create ? `Create “${row.tag}”` : row.tag}</span>
                {row.note && <small>{row.note}</small>}
              </span>
            </ContextMenuItem>
          ))}
        </ContextMenu>
      )}
      {problem && <p id={problemId} role="alert" className={styles.problem}>{problem}</p>}
    </div>
  )
}
