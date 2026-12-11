import { describe, expect, it } from 'vitest'

import { buildTestApp } from './helpers/buildTestApp.js'
import { JSON_HEADERS, signed } from './helpers/delivery.js'
import { fixtureText } from './helpers/fixtures.js'
import { TEST_PLANE_SECRET } from './helpers/testConfig.js'
import { GUNDLE_PATH, GUNDLE_URL, OPS_URL, testLane } from './helpers/testLanes.js'

const OK = { status: 200, body: '{"received":true,"matched":1}' }

/**
 * Both deliveries must look new to the guard, which dedups on the payload's
 * `delivery_id` as well as `event_id`, and opens a quiet window per ticket — so
 * the second delivery needs its own ticket as well as its own ids.
 */
function withIds(body: string, id: string): string {
  const payload = JSON.parse(body) as {
    delivery_id?: string
    event_id?: string
    data?: Record<string, unknown>
  }
  payload.delivery_id = id
  payload.event_id = id
  if (payload.data !== undefined) payload.data.id = `ticket-${id}`
  return JSON.stringify(payload)
}

describe('request-time routing (FR-208, FR-209, AC-203, AC-213)', () => {
  it('answers 404 unknown-path for a path no lane owns', async () => {
    const app = buildTestApp({ lanes: [], upstream: OK })
    const response = await app.app.inject({
      method: 'POST',
      url: GUNDLE_PATH,
      headers: JSON_HEADERS,
      payload: '{}',
    })
    expect(response.statusCode).toBe(404)
    expect(response.json()).toEqual({ error: 'unknown-path' })
    await app.app.close()
  })

  it('answers 405 for a non-POST on a lane path, naming the lane', async () => {
    const app = buildTestApp({ lanes: [testLane('gundle', GUNDLE_PATH, GUNDLE_URL)], upstream: OK })
    const response = await app.app.inject({ method: 'GET', url: GUNDLE_PATH })
    expect(response.statusCode).toBe(405)
    expect(app.logger.warnLines[0]).toMatchObject({
      reason: 'method-not-allowed',
      lane: 'gundle',
    })
    await app.app.close()
  })

  it('a lane created after boot is live for the next delivery, with no restart (G1)', async () => {
    const body = await fixtureText('plane-v2-delivery.json')
    const app = buildTestApp({ lanes: [], upstream: OK })
    app.registry.apply([testLane('gundle', GUNDLE_PATH, GUNDLE_URL)])
    const response = await app.app.inject({
      method: 'POST',
      url: GUNDLE_PATH,
      headers: { ...JSON_HEADERS, 'x-plane-signature': signed(body, TEST_PLANE_SECRET) },
      payload: body,
    })
    expect(response.statusCode).toBe(202)
    expect(app.requests[0]?.url).toBe(GUNDLE_URL)
    await app.app.close()
  })

  it('a deleted lane answers 404 like any unknown path (FR-209, D7)', async () => {
    const lane = testLane('gundle', GUNDLE_PATH, GUNDLE_URL)
    const app = buildTestApp({ lanes: [lane], upstream: OK })
    app.registry.remove(lane.id)
    const response = await app.app.inject({
      method: 'POST',
      url: GUNDLE_PATH,
      headers: JSON_HEADERS,
      payload: '{}',
    })
    expect(response.statusCode).toBe(404)
    await app.app.close()
  })

  it('an in-flight delivery finishes under the definition it was accepted with (AC-213)', async () => {
    const fixture = await fixtureText('plane-v2-delivery.json')
    const first = withIds(fixture, 'inflight-first')
    const second = withIds(fixture, 'inflight-second')
    const lane = testLane('gundle', GUNDLE_PATH, GUNDLE_URL)
    // delayMs is what makes the window real: the handler is parked inside the
    // upstream call while the test edits the lane.
    const app = buildTestApp({ lanes: [lane], upstream: { ...OK, delayMs: 60 } })
    const inFlight = app.app.inject({
      method: 'POST',
      url: GUNDLE_PATH,
      headers: { ...JSON_HEADERS, 'x-plane-signature': signed(first, TEST_PLANE_SECRET) },
      payload: first,
    })
    await new Promise((resolve) => setTimeout(resolve, 20))
    // The operator moves this lane to another OpenHands organisation while the
    // delivery above is still being forwarded.
    app.registry.apply([{ ...lane, openHandsUrl: OPS_URL }])
    await inFlight
    // The delivery Plane was told about goes where the lane pointed when it was
    // accepted. The edit takes effect from the next delivery onward.
    expect(app.requests[0]?.url).toBe(GUNDLE_URL)
    const next = await app.app.inject({
      method: 'POST',
      url: GUNDLE_PATH,
      headers: { ...JSON_HEADERS, 'x-plane-signature': signed(second, TEST_PLANE_SECRET) },
      payload: second,
    })
    expect(next.statusCode).toBe(202)
    expect(app.requests[1]?.url).toBe(OPS_URL)
    await app.app.close()
  })

  it('the health path and a lane path never shadow each other', async () => {
    const app = buildTestApp({
      lanes: [testLane('gundle', GUNDLE_PATH, GUNDLE_URL)],
      upstream: OK,
    })
    expect((await app.app.inject({ method: 'GET', url: '/healthz' })).statusCode).toBe(200)
    expect(
      (await app.app.inject({ method: 'POST', url: '/healthz', payload: '{}' })).statusCode,
    ).toBe(404)
    await app.app.close()
  })

  it('a lane path with a query string still resolves to its lane', async () => {
    const app = buildTestApp({ lanes: [testLane('gundle', GUNDLE_PATH, GUNDLE_URL)], upstream: OK })
    const response = await app.app.inject({
      method: 'GET',
      url: `${GUNDLE_PATH}?retry=3`,
    })
    expect(response.statusCode).toBe(405)
    await app.app.close()
  })
})

describe('live state survives a rename (FR-233, AC-221)', () => {
  it('a Plane retry after a rename is still suppressed as a duplicate', async () => {
    const fixture = Buffer.from(
      withIds(await fixtureText('plane-v2-delivery.json'), 'retry-after-rename'),
    )
    const lane = testLane('gundle', GUNDLE_PATH, GUNDLE_URL)
    const app = buildTestApp({ lanes: [lane], upstream: OK })
    const headers = { ...JSON_HEADERS, 'x-plane-signature': signed(fixture, TEST_PLANE_SECRET) }

    const first = await app.app.inject({
      method: 'POST',
      url: GUNDLE_PATH,
      headers,
      payload: fixture,
    })
    // A save keeps the lane id, which is what keeps this lane's guard, quiet
    // window, and counters: the operator renamed a label on the tin, not the lane.
    app.registry.apply([{ ...lane, name: 'gundle-renamed' }])
    const retry = await app.app.inject({
      method: 'POST',
      url: GUNDLE_PATH,
      headers,
      payload: fixture,
    })

    expect(first.statusCode).toBe(202)
    expect(retry.statusCode).toBe(202)
    // Only the first delivery reached OpenHands.
    expect(app.requests).toHaveLength(1)
    expect(app.logger.deliveries[1]).toMatchObject({
      lane: 'gundle-renamed',
      outcome: 'dropped(rule)',
      reason: 'duplicate-event',
    })
    await app.app.close()
  })
})
