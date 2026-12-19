/**
 * Reconstruct the canonical `AiMessage[]` history a driver replays each turn
 * from the persisted `MessageRecord` rows.
 *
 * The persister writes each tool call and its result as SEPARATE rows: an
 * assistant row carrying the `toolCall` block, then later a `role:'tool'` row
 * carrying the result. If a stream aborts BETWEEN those two writes — a server
 * restart mid-turn, a dropped connection (`ERR_INCOMPLETE_CHUNKED_ENCODING`),
 * an aborted request — the assistant `tool_use` row persists but its result
 * row never does. Replaying that history verbatim sends an unanswered
 * `tool_use` to the provider, which every provider rejects (Anthropic:
 * "tool_use ids were found without tool_result blocks immediately after").
 *
 * This module is the single boundary that turns DB rows into provider-replay
 * messages, so it is the right place to heal that gap: every `tool_use` left
 * unanswered by the persisted rows gets a synthetic error `tool_result`. The
 * model sees that the prior turn's tool call was interrupted and can retry,
 * instead of the whole conversation becoming permanently un-sendable.
 *
 * The opposite corruption can also happen: a `role:'tool'` result row may be
 * persisted without the assistant `toolCall` row that declared it. Those rows
 * are dropped here, because providers reject tool results that do not answer a
 * preceding tool call in the replayed history.
 */

import { INTERRUPTED_TOOL_RESULT_ERROR } from '@core/ai'
import type { AiContentBlock, AiMessage, AiToolOutput } from '../runtime/types'
import type { MessageRecord } from './types'

export const NON_VISION_USER_IMAGE_OMITTED =
  '[Attached image omitted because the selected model does not support image input.]'

/**
 * Replay `data` for a successful tool result from an earlier turn. The
 * persister keeps only `{ ok }` for successes, so without this marker drivers
 * would serialise the result as a bare `{"ok":true}` and the model would read
 * its earlier reads as empty, retracting findings it actually had.
 *
 * The note is a prompt, read once per replayed call. It lands on every
 * successful call, writes included, so it must not say "call the tool again":
 * repeating `site_insert_html` to see its output would insert twice. It says
 * the call succeeded, that the output is gone rather than empty, that it must
 * not be guessed, and that fresh data comes from a read.
 */
export const OMITTED_TOOL_RESULT_DATA = {
  ok: true,
  omitted: true,
  note: 'This earlier call succeeded and you saw its full output when it ran, but the output is not kept in conversation history. Do not guess what it returned. If you need the data now, read the current state again with a read tool; do not repeat a call that changed something just to see its output.',
} as const

/**
 * Reconstruct `AiMessage` history from persisted `MessageRecord` rows.
 *
 * - `user` / `assistant` rows replay their content verbatim (assistant rows
 *   keep their `toolCall` blocks — they're the `tool_use` half of a pair).
 * - `tool` rows become `tool`-role results, mapped per driver into the
 *   provider's tool-result shape.
 * - Any assistant `toolCall` block not answered by a persisted `tool` row gets
 *   a synthetic error result inserted before the next user turn (or at the end
 *   of history), so no `tool_use` is ever left dangling.
 */
export function buildMessageHistory(records: MessageRecord[]): AiMessage[] {
  const out: AiMessage[] = []
  // Tool-call ids declared by the current assistant run that have not yet been
  // answered by a persisted tool result. Insertion order preserved so synthetic
  // results land in the same order the calls were issued.
  const unanswered = new Map<string, string>()

  const flushSyntheticResults = (): void => {
    for (const [toolCallId] of unanswered) {
      out.push({
        role: 'tool',
        toolCallId,
        output: { ok: false, error: INTERRUPTED_TOOL_RESULT_ERROR },
      })
    }
    unanswered.clear()
  }

  for (const rec of records) {
    if (rec.role === 'user') {
      // Close any open assistant run first: a real user turn cannot follow an
      // unanswered tool_use. Synthetic results are emitted as a `tool` run that
      // the Anthropic driver then merges into this user turn.
      flushSyntheticResults()
      // `rec.content` is already validated `AiContentBlock[]` at the store read
      // boundary (`parseContentBlocks`), so no cast is needed here.
      out.push({ role: 'user', content: rec.content })
    } else if (rec.role === 'assistant') {
      const content = rec.content
      out.push({ role: 'assistant', content })
      for (const block of content) {
        if (block.kind === 'toolCall') unanswered.set(block.toolCallId, block.toolName)
      }
    } else if (rec.role === 'tool' && rec.toolCallId) {
      if (!unanswered.has(rec.toolCallId)) continue
      unanswered.delete(rec.toolCallId)
      // The outcome lives in a first-class `toolResult` block (validated at the
      // store boundary), so `ok`/`error` are read directly — never inferred from
      // an empty text block. A `role:'tool'` row with no `toolResult` block is a
      // malformed/legacy row; treat it as a failure so the model never sees a
      // silently-"succeeded" call with no data behind it. Successful results
      // carry an explicit omitted marker because their data was not persisted.
      const resultBlock = rec.content.find((b) => b.kind === 'toolResult')
      const output: AiToolOutput =
        resultBlock?.kind !== 'toolResult'
          ? { ok: false, error: INTERRUPTED_TOOL_RESULT_ERROR }
          : resultBlock.ok
            ? { ok: true, data: OMITTED_TOOL_RESULT_DATA }
            : { ok: false, error: resultBlock.error }
      out.push({ role: 'tool', toolCallId: rec.toolCallId, output })
    }
  }

  // Trailing assistant run whose tool calls were never answered — the exact
  // shape an aborted turn leaves behind.
  flushSyntheticResults()

  return out
}

/**
 * Adapt persisted user images to the selected model without mutating history.
 *
 * Vision models retain every image-bearing turn. Text-only models receive one
 * breadcrumb per image-bearing turn, which keeps a conversation usable after
 * switching away from a vision model.
 */
export function projectUserImagesForModel(
  messages: readonly AiMessage[],
  visionInput: boolean,
): AiMessage[] {
  if (visionInput) return [...messages]

  return messages.map((message) => {
    if (message.role !== 'user' || !message.content.some((block) => block.kind === 'image')) {
      return message
    }
    let breadcrumbAdded = false
    const content: AiContentBlock[] = []
    for (const block of message.content) {
      if (block.kind !== 'image') {
        content.push(block)
        continue
      }
      if (!breadcrumbAdded) {
        content.push({ kind: 'text', text: NON_VISION_USER_IMAGE_OMITTED })
        breadcrumbAdded = true
      }
    }
    return { role: 'user', content }
  })
}
