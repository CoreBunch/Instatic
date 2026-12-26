/**
 * OpenRouter driver — direct HTTP against the Responses API.
 *
 * Talks to `POST https://openrouter.ai/api/v1/responses` with no SDK. OpenRouter
 * exposes the OpenAI **Responses** wire protocol, so it shares the entire
 * mapping + SSE translation with the OpenAI driver via `responses-shared.ts`;
 * this file owns only the OpenRouter-specific transport and two extras:
 *
 *   - the live `/api/v1/models` catalogue (`listModels`), fetched and validated
 *     by `router-models-shared.ts`, so the picker reflects OpenRouter's 400+ models; and
 *   - native per-call USD cost: the shared translator passes `usage.cost`
 *     through as `costUsd`, so OpenRouter turns never need a `pricing.ts` entry.
 *
 * Tools are sent with their canonical TypeBox `inputSchema` as the JSON Schema
 * `parameters` directly — no Zod bridge.
 */

import type {
  AiAuthMode,
  AiProviderId,
  AiStreamEvent,
} from '../runtime/types'
import type {
  AiProvider,
  AiProviderCapabilities,
  AiResolvedCredential,
  AiStreamRequest,
} from './types'
import { runToolLoop } from './http/toolLoop'
import { createResponsesAdapter } from './responses-shared'
import { fetchRouterModels } from './router-models-shared'

const SUPPORTED_AUTH_MODES: AiAuthMode[] = ['apiKey']

const OPENROUTER_BASE_URL = 'https://openrouter.ai/api/v1'
const OPENROUTER_ENDPOINT = `${OPENROUTER_BASE_URL}/responses`
const MODELS_SOURCE = { providerId: 'openrouter', baseUrl: OPENROUTER_BASE_URL } as const

// Capabilities are per-model and only knowable after `listModels()` has hit
// the catalog. The sync `capabilities()` accessor returns a permissive default
// (most OpenRouter models tool-call); the picker uses the richer per-model
// flags from `listModels()` when present.
const DEFAULT_CAPABILITIES: AiProviderCapabilities = {
  toolCalling: true,
  visionInput: false,
  toolResultImages: false,
  promptCache: false,
  streaming: true,
}

const openrouterAdapter = createResponsesAdapter({
  label: 'OpenRouter',
  endpoint: OPENROUTER_ENDPOINT,
  buildHeaders(req) {
    return {
      Authorization: `Bearer ${req.credentials.apiKey!}`,
      'content-type': 'application/json',
    }
  },
})

export const openrouterDriver: AiProvider = {
  id: 'openrouter' as AiProviderId,
  label: 'OpenRouter',
  supportedAuthModes: SUPPORTED_AUTH_MODES,

  capabilities(_modelId: string) {
    return DEFAULT_CAPABILITIES
  },

  async resolveCapabilities(creds: AiResolvedCredential, modelId: string, signal: AbortSignal) {
    const models = await fetchRouterModels(MODELS_SOURCE, creds, signal)
    return models.find((model) => model.id === modelId)?.capabilities
      ?? DEFAULT_CAPABILITIES
  },

  async listModels(creds: AiResolvedCredential, signal?: AbortSignal) {
    return fetchRouterModels(MODELS_SOURCE, creds, signal)
  },

  async *stream(req: AiStreamRequest): AsyncIterable<AiStreamEvent> {
    if (req.credentials.authMode !== 'apiKey' || !req.credentials.apiKey) {
      // Defensive: a non-apiKey credential reaching the driver implies a
      // mismatched DB row or a bypassed UI. Fail cleanly instead of POSTing
      // and getting a generic 401.
      yield {
        type: 'error',
        message:
          'OpenRouter requires an API key. Add an API-key credential in /admin/ai/providers and pick it for the site default.',
      }
      return
    }
    yield* runToolLoop(openrouterAdapter, req)
  },
}
