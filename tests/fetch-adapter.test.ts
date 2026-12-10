import { describe, expect, it } from 'vitest'

import { createFetchAdapter } from '../src/fetch-adapter.js'

/**
 * `src/server.ts` is excluded from coverage (thin composition root), so the one
 * piece of it that carries logic — the `fetch` adapter — lives in its own module
 * and is pinned here. If the flattening regresses, `src/forwarder.ts` reads
 * `Number(undefined)` for `content-length`, `Number.isFinite` is false, and the
 * oversized-response guard is skipped silently.
 */
describe('FR-019: the composition root fetch adapter', () => {
  function withFetch(response: Response, run: () => Promise<void>): Promise<void> {
    const original = globalThis.fetch
    globalThis.fetch = (async () => response) as typeof globalThis.fetch
    return run().finally(() => {
      globalThis.fetch = original
    })
  }

  it('flattens Headers into the map the forwarder reads', async () => {
    const response = new Response('{"received":true}', {
      status: 201,
      headers: { 'content-length': '17', 'x-trace': 'abc' },
    })
    await withFetch(response, async () => {
      const result = await createFetchAdapter()('http://upstream.test/events', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: Buffer.from('{}', 'utf8'),
        signal: new AbortController().signal,
      })
      expect(result.status).toBe(201)
      expect(result.headers).toEqual({
        'content-length': '17',
        'content-type': 'text/plain;charset=UTF-8',
        'x-trace': 'abc',
      })
      expect(await result.text()).toBe('{"received":true}')
    })
  })

  it('leaves a response with no content-length readable but without the key', async () => {
    const response = new Response('{}', { status: 200 })
    await withFetch(response, async () => {
      const result = await createFetchAdapter()('http://upstream.test/events', {
        method: 'POST',
        headers: {},
        body: Buffer.from('{}', 'utf8'),
        signal: new AbortController().signal,
      })
      expect(result.headers?.['content-length']).toBeUndefined()
      expect(result.status).toBe(200)
    })
  })
})
