import { isGrantableMemberTag } from '@core/members'
import { TagInput, type TagSuggestion } from '@ui/components/TagInput'

/** A tag as members hold it: lower-case, no spaces. */
function normalizeTag(raw: string): string {
  return raw.trim().toLowerCase().replace(/\s+/g, '-')
}

function tagProblem(tag: string): string | null {
  return isGrantableMemberTag(tag)
    ? null
    : 'Use lower-case letters, digits, and . _ : - (start with a letter or a digit).'
}

/** Member tags, checked as they are typed. */
export function MemberTagsInput({
  value,
  onChange,
  disabled,
  ariaLabel = 'Member tags',
  maxTags = 20,
  suggestions,
}: {
  value: readonly string[]
  onChange: (next: string[]) => void
  disabled?: boolean
  ariaLabel?: string
  maxTags?: number
  /** Tags members have, offered in a list. */
  suggestions?: readonly TagSuggestion[]
}) {
  return (
    <TagInput
      value={value}
      onChange={onChange}
      ariaLabel={ariaLabel}
      placeholder={value.length > 0 ? 'Add another tag' : suggestions?.length ? 'Choose a tag or type a new one' : 'Type a tag and press Enter'}
      normalize={normalizeTag}
      validate={tagProblem}
      maxTags={maxTags}
      suggestions={suggestions}
      disabled={disabled}
    />
  )
}
