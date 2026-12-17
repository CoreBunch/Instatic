import { describe, test, expect } from 'bun:test'
import { INTERRUPTED_TOOL_RESULT_ERROR } from '@core/ai'
import {
  buildMessageHistory,
  NON_VISION_USER_IMAGE_OMITTED,
  OMITTED_TOOL_RESULT_DATA,
  projectUserImagesForModel,
} from '../../../server/ai/conversations/history'
import { mapHistory as mapAnthropicHistory } from '../../../server/ai/drivers/anthropic'
import { mapChatHistory } from '../../../server/ai/drivers/http/chatCompletions'
import { mapResponsesHistory } from '../../../server/ai/drivers/responses-shared'
import type { MessageRecord } from '../../../server/ai/conversations/types'
import type { AiContentBlock } from '../../../server/ai/runtime/types'

let seq = 0
function rec(
  role: MessageRecord['role'],
  content: AiContentBlock[],
  toolCallId: string | null = null,
  toolName: string | null = null,
): MessageRecord {
  seq += 1
  return {
    id: `m${seq}`,
    conversationId: 'c1',
    position: seq,
    role,
    content,
    toolCallId,
    toolName,
    promptTokens: 0,
    completionTokens: 0,
    costUsd: 0,
    cacheReadTokens: 0,
    cacheCreationTokens: 0,
    createdAt: '2026-01-01T00:00:00.000Z',
  }
}

function userText(text: string): MessageRecord {
  return rec('user', [{ kind: 'text', text }])
}
function userImage(data: string, text?: string): MessageRecord {
  return rec('user', [
    ...(text ? [{ kind: 'text' as const, text }] : []),
    { kind: 'image', mimeType: 'image/jpeg', data },
  ])
}
function assistantToolCall(id: string, name: string, input: unknown): MessageRecord {
  return rec('assistant', [{ kind: 'toolCall', toolCallId: id, toolName: name, input }], id, name)
}
function toolResult(id: string, name: string, errorText = ''): MessageRecord {
  const block: AiContentBlock =
    errorText === ''
      ? { kind: 'toolResult', ok: true }
      : { kind: 'toolResult', ok: false, error: errorText }
  return rec('tool', [block], id, name)
}

describe('buildMessageHistory', () => {
  test('replays a completed conversation unchanged (no synthetic results)', () => {
    const history = buildMessageHistory([
      userText('hi'),
      rec('assistant', [{ kind: 'text', text: 'ok' }]),
      assistantToolCall('t1', 'site_insert_html', { a: 1 }),
      toolResult('t1', 'site_insert_html'),
      rec('assistant', [{ kind: 'text', text: 'done' }]),
    ])

    expect(history).toEqual([
      { role: 'user', content: [{ kind: 'text', text: 'hi' }] },
      { role: 'assistant', content: [{ kind: 'text', text: 'ok' }] },
      { role: 'assistant', content: [{ kind: 'toolCall', toolCallId: 't1', toolName: 'site_insert_html', input: { a: 1 } }] },
      { role: 'tool', toolCallId: 't1', output: { ok: true, data: OMITTED_TOOL_RESULT_DATA } },
      { role: 'assistant', content: [{ kind: 'text', text: 'done' }] },
    ])
  })

  test('drops a tool result row with no preceding assistant tool call', () => {
    const history = buildMessageHistory([
      userText('hi'),
      toolResult('orphan', 'site_apply_css'),
      rec('assistant', [{ kind: 'text', text: 'still ok' }]),
    ])

    expect(history).toEqual([
      { role: 'user', content: [{ kind: 'text', text: 'hi' }] },
      { role: 'assistant', content: [{ kind: 'text', text: 'still ok' }] },
    ])
  })

  test('drops orphan tool results while preserving valid pairs in mixed corrupted history', () => {
    const history = buildMessageHistory([
      userText('duplicate prompt'),
      userText('duplicate prompt'),
      toolResult('orphan-before-a', 'site_apply_css', 'late write failed'),
      assistantToolCall('valid-a', 'site_apply_css', { sel: 'main' }),
      toolResult('valid-a', 'site_apply_css'),
      toolResult('orphan-before-b', 'site_apply_css'),
      toolResult('orphan-before-c', 'site_apply_css', 'late browser disconnect'),
      userText('later prompt'),
      rec('assistant', [{ kind: 'text', text: 'recovered' }]),
    ])

    const toolMsgs = history.filter((m) => m.role === 'tool')
    expect(toolMsgs).toHaveLength(1)
    expect(toolMsgs[0]).toEqual({
      role: 'tool',
      toolCallId: 'valid-a',
      output: { ok: true, data: OMITTED_TOOL_RESULT_DATA },
    })
    expect(history).toEqual([
      { role: 'user', content: [{ kind: 'text', text: 'duplicate prompt' }] },
      { role: 'user', content: [{ kind: 'text', text: 'duplicate prompt' }] },
      {
        role: 'assistant',
        content: [
          {
            kind: 'toolCall',
            toolCallId: 'valid-a',
            toolName: 'site_apply_css',
            input: { sel: 'main' },
          },
        ],
      },
      { role: 'tool', toolCallId: 'valid-a', output: { ok: true, data: OMITTED_TOOL_RESULT_DATA } },
      { role: 'user', content: [{ kind: 'text', text: 'later prompt' }] },
      { role: 'assistant', content: [{ kind: 'text', text: 'recovered' }] },
    ])
  })

  test('synthesizes an error result for trailing orphaned tool calls (aborted turn)', () => {
    // The reported bug: 5 parallel tool_use rows persisted, stream died before
    // any result landed.
    const records = [userText('continue')]
    for (const id of ['a', 'b', 'c', 'd', 'e']) {
      records.push(assistantToolCall(id, 'site_apply_css', { sel: id }))
    }

    const history = buildMessageHistory(records)

    // Every tool_use is now answered by a synthetic error result.
    const toolMsgs = history.filter((m) => m.role === 'tool')
    expect(toolMsgs).toHaveLength(5)
    for (const m of toolMsgs) {
      expect(m).toMatchObject({ role: 'tool', output: { ok: false, error: INTERRUPTED_TOOL_RESULT_ERROR } })
    }
    expect(history.filter((m) => m.role === 'assistant')).toHaveLength(5)
  })

  test('synthesizes results only for the unanswered subset (partial interruption)', () => {
    const history = buildMessageHistory([
      userText('go'),
      assistantToolCall('a', 'tool', {}),
      assistantToolCall('b', 'tool', {}),
      assistantToolCall('c', 'tool', {}),
      toolResult('a', 'tool'),
      toolResult('b', 'tool'),
    ])

    const toolMsgs = history.filter((m) => m.role === 'tool')
    expect(toolMsgs).toHaveLength(3)
    // a, b real (ok); c synthesized (error)
    const byId = Object.fromEntries(
      toolMsgs.map((m) => [(m as { toolCallId: string }).toolCallId, m]),
    )
    expect(byId['a']).toMatchObject({ output: { ok: true } })
    expect(byId['b']).toMatchObject({ output: { ok: true } })
    expect(byId['c']).toMatchObject({ output: { ok: false, error: INTERRUPTED_TOOL_RESULT_ERROR } })
  })

  test('inserts synthetic results before a following user turn', () => {
    // Orphaned tool_use from an aborted turn, then the user sends a new prompt.
    const history = buildMessageHistory([
      userText('continue'),
      assistantToolCall('a', 'tool', {}),
      userText('next prompt'),
    ])

    expect(history).toEqual([
      { role: 'user', content: [{ kind: 'text', text: 'continue' }] },
      { role: 'assistant', content: [{ kind: 'toolCall', toolCallId: 'a', toolName: 'tool', input: {} }] },
      { role: 'tool', toolCallId: 'a', output: { ok: false, error: INTERRUPTED_TOOL_RESULT_ERROR } },
      { role: 'user', content: [{ kind: 'text', text: 'next prompt' }] },
    ])
  })

  test('drops a late tool result after a user turn flushed its unanswered call', () => {
    const history = buildMessageHistory([
      userText('continue'),
      assistantToolCall('late', 'tool', {}),
      userText('next prompt'),
      toolResult('late', 'tool'),
    ])

    expect(history).toEqual([
      { role: 'user', content: [{ kind: 'text', text: 'continue' }] },
      {
        role: 'assistant',
        content: [{ kind: 'toolCall', toolCallId: 'late', toolName: 'tool', input: {} }],
      },
      { role: 'tool', toolCallId: 'late', output: { ok: false, error: INTERRUPTED_TOOL_RESULT_ERROR } },
      { role: 'user', content: [{ kind: 'text', text: 'next prompt' }] },
    ])
  })

  test('preserves a persisted error tool result as an error', () => {
    const history = buildMessageHistory([
      assistantToolCall('t1', 'x', {}),
      toolResult('t1', 'x', 'boom'),
    ])
    expect(history[1]).toEqual({
      role: 'tool',
      toolCallId: 't1',
      output: { ok: false, error: 'boom' },
    })
  })
})

describe('earlier successful tool results on replay', () => {
  // A read turn followed by a write turn, then a new prompt: the shape that
  // made the agent disown its own findings when results replayed as {"ok":true}.
  const priorTurns = (): MessageRecord[] => [
    userText('Read the home page, change nothing yet.'),
    assistantToolCall('read1', 'site_read_document', { document: 'home' }),
    toolResult('read1', 'site_read_document'),
    rec('assistant', [{ kind: 'text', text: 'Found .section.nav' }]),
    userText('Add a footer.'),
    assistantToolCall('write1', 'site_insert_html', { html: '<footer></footer>' }),
    toolResult('write1', 'site_insert_html'),
    rec('assistant', [{ kind: 'text', text: 'Added the footer.' }]),
    userText('Good, now apply your plan.'),
  ]

  /** The tool-result text each provider API receives, keyed by tool-call id. */
  function replayedResultText(): Record<string, Record<string, string>> {
    const history = buildMessageHistory(priorTurns())
    const anthropic: Record<string, string> = {}
    for (const message of mapAnthropicHistory(history)) {
      for (const block of message.content) {
        if (block.type !== 'tool_result') continue
        expect(message.role).toBe('user')
        expect(block.is_error).toBeUndefined()
        expect(typeof block.content).toBe('string')
        if (typeof block.content === 'string') anthropic[block.tool_use_id] = block.content
      }
    }
    const responses: Record<string, string> = {}
    for (const item of mapResponsesHistory(history).flat()) {
      if (item.type === 'function_call_output') responses[item.call_id] = item.output
    }
    const chat: Record<string, string> = {}
    for (const message of mapChatHistory([], history).flat()) {
      if (message.role === 'tool' && typeof message.content === 'string') {
        chat[message.tool_call_id ?? ''] = message.content
      }
    }
    return { anthropic, responses, chat }
  }

  test('every driver sends the omitted marker, never a bare {"ok":true}', () => {
    const byDriver = replayedResultText()
    expect(Object.keys(byDriver)).toEqual(['anthropic', 'responses', 'chat'])
    for (const results of Object.values(byDriver)) {
      // One result per declared call: no orphan and no missing result.
      expect(Object.keys(results).sort()).toEqual(['read1', 'write1'])
      for (const text of Object.values(results)) {
        expect(text).not.toBe('{"ok":true}')
        expect(text).toBe(JSON.stringify(OMITTED_TOOL_RESULT_DATA))
      }
    }
  })

  test('the marker reads as a success whose output is unavailable', () => {
    expect(OMITTED_TOOL_RESULT_DATA.ok).toBe(true)
    expect(OMITTED_TOOL_RESULT_DATA.omitted).toBe(true)
    const note = OMITTED_TOOL_RESULT_DATA.note
    expect(note).toContain('succeeded')
    expect(note).toContain('Do not guess')
    // The marker also lands on write tools, so it must never tell the model to
    // run the same call again: that would repeat the change.
    expect(note).not.toMatch(/call (the|this) tool again/i)
    expect(note).toContain('do not repeat a call that changed something')
  })

  test('a tool that genuinely returned nothing in the live loop still reads {"ok":true}', () => {
    const live = mapChatHistory([], [
      { role: 'assistant', content: [{ kind: 'toolCall', toolCallId: 'c1', toolName: 'site_delete_node', input: {} }] },
      { role: 'tool', toolCallId: 'c1', output: { ok: true } },
    ]).flat().find((m) => m.role === 'tool')
    expect(live?.content).toBe('{"ok":true}')
  })
})

describe('user-image history projection', () => {
  test('keeps every image-bearing user turn for a vision model', () => {
    const history = buildMessageHistory([
      userImage('old-image', 'Old screenshot'),
      rec('assistant', [{ kind: 'text', text: 'old answer' }]),
      rec('user', [
        { kind: 'image', mimeType: 'image/jpeg', data: 'new-image-1' },
        { kind: 'image', mimeType: 'image/jpeg', data: 'new-image-2' },
      ]),
      rec('assistant', [{ kind: 'text', text: 'new answer' }]),
    ])
    const original = JSON.stringify(history)

    const projected = projectUserImagesForModel(history, true)

    expect(projected).toEqual([
      {
        role: 'user',
        content: [
          { kind: 'text', text: 'Old screenshot' },
          { kind: 'image', mimeType: 'image/jpeg', data: 'old-image' },
        ],
      },
      { role: 'assistant', content: [{ kind: 'text', text: 'old answer' }] },
      {
        role: 'user',
        content: [
          { kind: 'image', mimeType: 'image/jpeg', data: 'new-image-1' },
          { kind: 'image', mimeType: 'image/jpeg', data: 'new-image-2' },
        ],
      },
      { role: 'assistant', content: [{ kind: 'text', text: 'new answer' }] },
    ])
    expect(JSON.stringify(history)).toBe(original)
  })

  test('elides every user image for a text-only model while keeping turns valid', () => {
    const history = buildMessageHistory([
      userImage('old-image', 'First'),
      rec('assistant', [{ kind: 'text', text: 'answer' }]),
      userImage('new-image'),
    ])
    const original = JSON.stringify(history)

    const projected = projectUserImagesForModel(history, false)

    expect(projected).toEqual([
      {
        role: 'user',
        content: [
          { kind: 'text', text: 'First' },
          { kind: 'text', text: NON_VISION_USER_IMAGE_OMITTED },
        ],
      },
      { role: 'assistant', content: [{ kind: 'text', text: 'answer' }] },
      {
        role: 'user',
        content: [{ kind: 'text', text: NON_VISION_USER_IMAGE_OMITTED }],
      },
    ])
    expect(JSON.stringify(history)).toBe(original)
  })
})
