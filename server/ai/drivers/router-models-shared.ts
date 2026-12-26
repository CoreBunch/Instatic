/**
 * Shared live model catalogue for the multi-provider routers.
 *
 * OpenRouter and TrustedRouter publish the same `GET /models` shape: display
 * name, input modalities, supported parameters, context window and per-token
 * prices, all inline. `openrouter.ts` and `trustedrouter.ts` own their base URL
 * and headers; the boundary validation and the mapping to `AiProviderModel`
 * live here.
 */

import { Type, parseValue } from '@core/utils/typeboxHelpers'
import type { AiProviderId } from '../runtime/types'
import type { AiProviderModel, AiResolvedCredential } from './types'

const RouterModelSchema = Type.Object({
  id: Type.String(),
  name: Type.Optional(Type.String()),
  architecture: Type.Optional(
    Type.Object({
      input_modalities: Type.Optional(Type.Array(Type.String())),
    }),
  ),
  supported_parameters: Type.Optional(Type.Array(Type.String())),
  // null for models without a token context (image, video, speech).
  context_length: Type.Optional(Type.Union([Type.Number(), Type.Null()])),
  pricing: Type.Optional(
    Type.Object(
      {
        prompt: Type.Optional(Type.String()),
        completion: Type.Optional(Type.String()),
      },
      { additionalProperties: true },
    ),
  ),
  // TrustedRouter-only: false for rows the Responses API can't serve
  // (embeddings, video, rerank, …). OpenRouter omits it.
  trustedrouter: Type.Optional(
    Type.Object(
      { supports_responses: Type.Optional(Type.Boolean()) },
      { additionalProperties: true },
    ),
  ),
})

const RouterModelsResponseSchema = Type.Object({
  data: Type.Array(RouterModelSchema),
})

/** Routers quote prices per token as a decimal string; the picker shows
 *  per-million-token. Returns null for an absent/blank/non-finite value, and
 *  for the negative placeholder routers use for "varies with the model". */
function perMTok(value: string | undefined): number | null {
  if (value === undefined || value.trim() === '') return null
  const perToken = Number(value)
  if (!Number.isFinite(perToken) || perToken < 0) return null
  return perToken * 1_000_000
}

interface RouterModelsOptions {
  /** Driver id, used in the error message. */
  readonly providerId: AiProviderId
  readonly baseUrl: string
  /** Headers besides the bearer. */
  readonly headers?: Record<string, string>
}

export async function fetchRouterModels(
  opts: RouterModelsOptions,
  creds: AiResolvedCredential,
  signal?: AbortSignal,
): Promise<AiProviderModel[]> {
  const headers: Record<string, string> = { ...opts.headers }
  // The catalogue endpoint is public, but sending the bearer lets per-key
  // availability (e.g. BYOK-only models) reflect in the list.
  if (creds.apiKey) headers.Authorization = `Bearer ${creds.apiKey}`

  const res = await fetch(`${opts.baseUrl}/models`, { headers, signal })
  if (!res.ok) {
    throw new Error(`[ai/${opts.providerId}] models request failed: ${res.status} ${res.statusText}`)
  }

  // Validate the external API body at the boundary (no `as` cast).
  const parsed = parseValue(RouterModelsResponseSchema, await res.json())

  const models = parsed.data.filter((model) => model.trustedrouter?.supports_responses !== false)

  return models.map((model) => {
    const params = model.supported_parameters ?? null
    const modalities = model.architecture?.input_modalities ?? null
    // Routers publish prices + context windows inline, so the picker is
    // enriched straight from this fetch (Anthropic/OpenAI are enriched by the
    // models handler from the shared catalogue instead — their APIs omit both).
    const inputPerMTok = perMTok(model.pricing?.prompt)
    const outputPerMTok = perMTok(model.pricing?.completion)
    return {
      id: model.id,
      label: model.name ?? model.id,
      capabilities: {
        // When the catalogue declares parameters, honour the flag; when it
        // omits them, assume tool-calling (the common case for router
        // chat models) rather than hiding the model from a tool-using scope.
        toolCalling: params ? params.includes('tools') : true,
        visionInput: modalities ? modalities.includes('image') : false,
        toolResultImages: false,
        promptCache: false,
        streaming: true,
      },
      ...(inputPerMTok !== null && outputPerMTok !== null
        ? { pricing: { inputPerMTok, outputPerMTok } }
        : {}),
      ...(model.context_length && Number.isFinite(model.context_length)
        ? { contextWindow: model.context_length }
        : {}),
    }
  })
}
