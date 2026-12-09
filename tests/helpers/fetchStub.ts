import type { FetchLike, UpstreamRequest } from '../../src/forwarder.js'

export interface CapturedRequest {
  url: string
  method: string
  headers: Record<string, string>
  body: Buffer
}

export interface StubOptions {
  status?: number
  body?: string
  error?: Error
  /** Response headers, used to exercise the upstream response size guard. */
  headers?: Record<string, string>
  /** Resolve only after this many ms; combined with a short forward timeout it produces a real abort. */
  delayMs?: number
}

/**
 * Stands in for OpenHands. Records the exact bytes and headers the handler sent,
 * which is what AC-014 (signature over transmitted bytes) and AC-017 (outbound
 * header set) are checked against.
 */
export function stubFetch(options: StubOptions = {}) {
  const requests: CapturedRequest[] = []

  const fetchImpl: FetchLike = async (url, init: UpstreamRequest) => {
    requests.push({
      url,
      method: init.method,
      headers: init.headers,
      body: Buffer.from(init.body),
    })
    if (options.error !== undefined) throw options.error
    if (options.delayMs !== undefined) {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => resolve(), options.delayMs)
        init.signal.addEventListener('abort', () => {
          clearTimeout(timer)
          const abortError = new Error('This operation was aborted')
          abortError.name = 'TimeoutError'
          reject(abortError)
        })
      })
    }
    return {
      status: options.status ?? 200,
      text: async () => options.body ?? '',
      ...(options.headers ? { headers: options.headers } : {}),
    }
  }

  return { fetchImpl, requests }
}

export function timeoutError(): Error {
  const error = new Error('The operation was timed out')
  error.name = 'TimeoutError'
  return error
}

export function unreachableError(): Error {
  return new TypeError('fetch failed')
}
