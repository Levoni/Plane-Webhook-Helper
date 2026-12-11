import type { FetchLike, UpstreamRequest, UpstreamResponse } from '../../src/forwarder.js'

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

/** Resolve only after `delayMs`, aborting on the request signal like a real socket would. */
async function applyDelay(init: UpstreamRequest, delayMs: number): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => resolve(), delayMs)
    init.signal.addEventListener('abort', () => {
      clearTimeout(timer)
      const abortError = new Error('This operation was aborted')
      abortError.name = 'TimeoutError'
      reject(abortError)
    })
  })
}

function respondWith(options: StubOptions): UpstreamResponse {
  return {
    status: options.status ?? 200,
    text: async () => options.body ?? '',
    ...(options.headers ? { headers: options.headers } : {}),
  }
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
      // A delivery always carries a signed body; a catalog GET carries none, and
      // this stub records an empty one so the recorded shape stays uniform.
      body: 'body' in init ? Buffer.from(init.body) : Buffer.alloc(0),
    })
    if (options.error !== undefined) throw options.error
    if (options.delayMs !== undefined) await applyDelay(init, options.delayMs)
    return respondWith(options)
  }

  return { fetchImpl, requests }
}

/**
 * Per-URL responses. A two-lane deployment needs one lane's upstream to fail
 * while the other's succeeds, which one StubOptions cannot express.
 */
export function stubFetchByUrl(responses: Record<string, StubOptions>) {
  const requests: CapturedRequest[] = []

  const fetchImpl: FetchLike = async (url, init: UpstreamRequest) => {
    requests.push({
      url,
      method: init.method,
      headers: init.headers,
      // A delivery always carries a signed body; a catalog GET carries none, and
      // this stub records an empty one so the recorded shape stays uniform.
      body: 'body' in init ? Buffer.from(init.body) : Buffer.alloc(0),
    })
    const options = responses[url]
    if (options === undefined) {
      // A lane pointed at a destination this test never declared would otherwise
      // be answered with a silent 200, which is exactly the misrouting a two-lane
      // test exists to catch.
      throw new Error(`stubFetchByUrl: no upstream configured for ${url}`)
    }
    if (options.error !== undefined) throw options.error
    if (options.delayMs !== undefined) await applyDelay(init, options.delayMs)
    return respondWith(options)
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
