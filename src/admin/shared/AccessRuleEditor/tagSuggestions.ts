import type { TagSuggestion } from '@ui/components/TagInput'

/** Tags in use, as the field offers them. */
export function tagSuggestions(tags: ReadonlyArray<{ tag: string; count: number }>): TagSuggestion[] {
  return tags.map(({ tag, count }) => ({ tag, note: `${count.toLocaleString()} ${count === 1 ? 'member' : 'members'}` }))
}
