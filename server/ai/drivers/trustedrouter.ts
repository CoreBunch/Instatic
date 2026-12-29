/**
 * TrustedRouter driver — direct HTTP against the Responses API.
 *
 * Talks to `POST https://api.trustedrouter.com/v1/responses` with no SDK, over
 * the same shared mapping + SSE translation as the OpenAI and OpenRouter
 * drivers (`responses-shared.ts`). This file owns only the transport; the live
 * `/v1/models` catalogue comes from `router-models-shared.ts`, and the native
 * per-call cost (`usage.total_cost_microdollars`) is read by the shared
 * translator.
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

const TRUSTEDROUTER_BASE_URL = 'https://api.trustedrouter.com/v1'
// Tells TrustedRouter which app is calling. Fixed text, no site or user data.
const APP_HEADERS = { 'X-Title': 'Instatic' }
const TRUSTEDROUTER_ENDPOINT = `${TRUSTEDROUTER_BASE_URL}/responses`
const MODELS_SOURCE = { providerId: 'trustedrouter', baseUrl: TRUSTEDROUTER_BASE_URL, headers: APP_HEADERS } as const

// Capabilities are per-model and only knowable after `listModels()` has hit
// the catalog. The sync `capabilities()` accessor returns a permissive default
// (most TrustedRouter models tool-call); the picker uses the richer per-model
// flags from `listModels()` when present.
const DEFAULT_CAPABILITIES: AiProviderCapabilities = {
  toolCalling: true,
  visionInput: false,
  toolResultImages: false,
  promptCache: false,
  streaming: true,
}

const trustedrouterAdapter = createResponsesAdapter({
  label: 'TrustedRouter',
  endpoint: TRUSTEDROUTER_ENDPOINT,
  buildHeaders(req) {
    return {
      Authorization: `Bearer ${req.credentials.apiKey!}`,
      'content-type': 'application/json',
      ...APP_HEADERS,
    }
  },
})

export const trustedrouterDriver: AiProvider = {
  id: 'trustedrouter' as AiProviderId,
  label: 'TrustedRouter',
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
          'TrustedRouter requires an API key. Add an API-key credential in /admin/ai/providers and pick it for the site default.',
      }
      return
    }
    yield* runToolLoop(trustedrouterAdapter, req)
  },
}
