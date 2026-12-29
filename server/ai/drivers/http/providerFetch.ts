/**
 * The one fetch for a provider address a user typed in (`baseUrl`).
 *
 * Only the owner may point a provider at an internal address, a local model
 * for example. Checking that when the URL is saved is not enough: the host
 * may redirect, or resolve elsewhere, once it is in use. So a credential of
 * anyone else goes through the guarded fetch, which checks every hop and
 * connects to the address it checked.
 *
 * Providers with a fixed endpoint have no `baseUrl` and use plain `fetch`.
 */
import { guardedFetch } from '../../../plugins/host/network'
import { isAbortError } from './errors'
import type { AiResolvedCredential } from '../types'

interface ProviderRequest {
  method?: string
  headers: Record<string, string>
  body?: string
  signal?: AbortSignal
}

export async function fetchProvider(
  credentials: Pick<AiResolvedCredential, 'baseUrl' | 'internalAddressAllowed'>,
  url: string,
  init: ProviderRequest,
): Promise<Response> {
  if (credentials.baseUrl === null || credentials.internalAddressAllowed) return fetch(url, init)
  const { signal, ...request } = init
  try {
    return await guardedFetch(url, request, { signal, label: 'AI provider' })
  } catch (err) {
    if (isAbortError(err) || signal?.aborted) throw err
    // The reason can name an internal host and the address it resolves to,
    // and callers show the message. It stays in `cause`, for the server log.
    throw new Error('The provider address cannot be reached or is not allowed', { cause: err })
  }
}
