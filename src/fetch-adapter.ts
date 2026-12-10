import type { FetchLike } from './forwarder.js'

/**
 * The composition root's `fetch` adapter (FR-019). The forwarder reads only
 * `status`, a flat header map, and `text()`; a native `Response` is not assignable
 * to that shape because `Headers` has no index signature. The headers are
 * flattened rather than dropped: `src/forwarder.ts` reads `content-length` to
 * reject an oversized upstream response before reading it, and an absent header
 * would skip that check silently.
 */
export function createFetchAdapter(): FetchLike {
  return async (url, init) => {
    const response = await globalThis.fetch(url, init)
    const headers: Record<string, string> = {}
    response.headers.forEach((value, key) => {
      headers[key] = value
    })
    return { status: response.status, headers, text: () => response.text() }
  }
}
