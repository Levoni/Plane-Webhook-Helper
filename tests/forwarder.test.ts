import { createHmac } from 'node:crypto'

import { describe, expect, it } from 'vitest'

import { buildOutbound, forwardPayload } from '../src/forwarder.js'
import { SIGNATURE_HEADER } from '../src/signature.js'
import { stubFetch, timeoutError, unreachableError } from './helpers/fetchStub.js'
import { TEST_OPENHANDS_SECRET, TEST_UPSTREAM_URL, testLaneConfig } from './helpers/testConfig.js'

const payload = {
  event: 'workitem.updated',
  event_id: 'event-1',
  data: { label_ids: ['label-1'] },
}

describe('buildOutbound', () => {
  it('serializes once and signs the exact bytes it will send (FR-006)', () => {
    const { body, headers } = buildOutbound(payload, testLaneConfig())
    const expected = createHmac('sha256', TEST_OPENHANDS_SECRET).update(body).digest('hex')
    expect(headers[SIGNATURE_HEADER]).toBe(expected)
    expect(JSON.parse(body.toString('utf8'))).toEqual(payload)
  })

  it('sends exactly the outbound header set (FR-017, AC-017)', () => {
    const { headers } = buildOutbound(payload, testLaneConfig({ userAgent: 'ua-test' }))
    // Header names are compared exactly as the handler emits them. HTTP header
    // names are case-insensitive on the wire; the handler emits Plane's own
    // spelling because that is the value OpenHands' `signature_header` is set to.
    expect(Object.keys(headers).sort()).toEqual([SIGNATURE_HEADER, 'content-type', 'user-agent'])
    expect(headers['content-type']).toBe('application/json')
    expect(headers['user-agent']).toBe('ua-test')
  })
})

describe('forwardPayload', () => {
  it('posts to the configured URL and reports forwarded on 2xx', async () => {
    const { fetchImpl, requests } = stubFetch({
      status: 200,
      body: '{"received":true,"matched":1,"runs_created":["run-1"],"conversations_continued":[]}',
    })
    const result = await forwardPayload(payload, testLaneConfig(), fetchImpl)
    expect(requests[0]?.url).toBe(TEST_UPSTREAM_URL)
    expect(requests[0]?.method).toBe('POST')
    expect(result.outcome).toBe('forwarded')
    expect(result.status).toBe(200)
    expect(result.body).toEqual({
      received: true,
      matched: 1,
      runs_created: ['run-1'],
      conversations_continued: [],
    })
  })

  it('the signature verifies against the transmitted bytes (AC-014)', async () => {
    const { fetchImpl, requests } = stubFetch({ status: 200 })
    await forwardPayload(payload, testLaneConfig(), fetchImpl)
    const sent = requests[0]
    if (!sent) throw new Error('no request captured')
    const recomputed = createHmac('sha256', TEST_OPENHANDS_SECRET).update(sent.body).digest('hex')
    expect(sent.headers[SIGNATURE_HEADER]).toBe(recomputed)
  })

  it('reports dropped(upstream-status) with the status on non-2xx', async () => {
    const { fetchImpl } = stubFetch({ status: 401, body: '{"detail":"Invalid signature"}' })
    const result = await forwardPayload(payload, testLaneConfig(), fetchImpl)
    expect(result.outcome).toBe('dropped(upstream-status)')
    expect(result.status).toBe(401)
    expect(result.reason).toBe('upstream returned 401')
  })

  it('treats 200 with matched = 0 as a normal accepted delivery', async () => {
    const { fetchImpl } = stubFetch({
      status: 200,
      body: '{"received":true,"matched":0,"runs_created":[],"conversations_continued":[]}',
    })
    const result = await forwardPayload(payload, testLaneConfig(), fetchImpl)
    expect(result.outcome).toBe('forwarded')
    expect(result.body?.matched).toBe(0)
  })

  it('reports dropped(upstream-timeout) when the deadline aborts', async () => {
    const { fetchImpl } = stubFetch({ delayMs: 500 })
    const result = await forwardPayload(
      payload,
      testLaneConfig({ forwardTimeoutMs: 20 }),
      fetchImpl,
    )
    expect(result.outcome).toBe('dropped(upstream-timeout)')
    expect(result.status).toBeNull()
    expect(result.reason).toContain('forward timed out after 20ms')
  })

  it('reports dropped(upstream-timeout) for a thrown TimeoutError', async () => {
    const { fetchImpl } = stubFetch({ error: timeoutError() })
    const result = await forwardPayload(payload, testLaneConfig(), fetchImpl)
    expect(result.outcome).toBe('dropped(upstream-timeout)')
  })

  it('reports dropped(upstream-unreachable) for a connection failure', async () => {
    const { fetchImpl } = stubFetch({ error: unreachableError() })
    const result = await forwardPayload(payload, testLaneConfig(), fetchImpl)
    expect(result.outcome).toBe('dropped(upstream-unreachable)')
    expect(result.status).toBeNull()
    expect(result.reason).toContain('fetch failed')
  })

  it('survives an unparseable upstream body', async () => {
    const { fetchImpl } = stubFetch({ status: 502, body: '<html>bad gateway</html>' })
    const result = await forwardPayload(payload, testLaneConfig(), fetchImpl)
    expect(result.outcome).toBe('dropped(upstream-status)')
    expect(result.body).toBeNull()
  })
})
