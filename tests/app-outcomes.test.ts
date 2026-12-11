import { readFile } from 'node:fs/promises'

import { describe, expect, it } from 'vitest'

import { signBody } from '../src/signature.js'
import { buildTestApp } from './helpers/buildTestApp.js'
import { withEventId } from './helpers/delivery.js'
import { emptyGuardSnapshot } from './helpers/guardSnapshot.js'
import { TEST_PLANE_SECRET, TEST_UPSTREAM_URL, testConfig } from './helpers/testConfig.js'
import { testLane } from './helpers/testLanes.js'

async function fixture(name: string): Promise<Buffer> {
  return readFile(new URL(`./fixtures/${name}`, import.meta.url))
}

/**
 * FR-115 adds a per-lane `lanes` array to the health body. These assertions pin the
 * shipped keys and their process-wide meaning; the per-lane array is pinned in
 * tests/app-shape.test.ts. Counters are asserted as numbers, not values, because
 * they are cumulative since process start.
 */
function shippedHealth(body: unknown) {
  const { lanes: _lanes, ...shipped } = body as Record<string, unknown>
  return shipped
}

function healthBody(status: 'ok' | 'degraded', failures: number, lastStatus: number | null) {
  return {
    status,
    consecutive_forward_failures: failures,
    last_upstream_status: lastStatus,
    guard: {
      forwarded: expect.any(Number),
      held: {
        'unsupported-shape': expect.any(Number),
        'event-id-unusable': expect.any(Number),
        'actor-unknown': expect.any(Number),
        'ticket-unknown': expect.any(Number),
        'actor-suppressed': expect.any(Number),
        'duplicate-event': expect.any(Number),
        'quiet-window': expect.any(Number),
      },
      evictions: expect.any(Number),
    },
  }
}

const JSON_HEADERS = { 'content-type': 'application/json' }

async function postDelivery(app: ReturnType<typeof buildTestApp>, body: Buffer) {
  return app.app.inject({
    method: 'POST',
    url: '/plane',
    headers: {
      ...JSON_HEADERS,
      'x-plane-signature': signBody(body, TEST_PLANE_SECRET),
      // Plane stamps every delivery with this header; the handler logs it as
      // plane_delivery_id so a Plane-side delivery can be found in our logs.
      'x-plane-delivery': 'delivery-1',
    },
    body,
  })
}

describe('AC-002: a forwarded delivery reports what OpenHands answered', () => {
  it('logs the upstream status and the EventResponse summary', async () => {
    const body = await fixture('plane-v2-delivery.json')
    const app = buildTestApp({
      upstream: {
        status: 200,
        body: '{"received":true,"matched":1,"runs_created":["run-1"],"conversations_continued":[]}',
      },
    })
    const response = await postDelivery(app, body)
    expect(response.statusCode).toBe(202)
    expect(app.logger.deliveries[0]).toMatchObject({
      outcome: 'forwarded',
      upstream_status: 200,
      upstream: { received: true, matched: 1, runs_created: 1, conversations_continued: 0 },
    })
    await app.app.close()
  })

  it('carries the identity fields from the payload', async () => {
    const body = await fixture('plane-v2-delivery.json')
    const app = buildTestApp()
    await postDelivery(app, body)
    expect(app.logger.deliveries[0]).toMatchObject({
      plane_delivery_id: 'delivery-1',
      event: 'workitem.updated',
      event_id: 'a9e9befa-dfa7-45af-b786-6156c30dad14',
      delivery_id: '033bae2a-52b5-47c0-804c-9c84df926d26',
      work_item_id: '709afc6a-4b8a-4b66-9c74-0c05a62ae19c',
      project_id: '36563f2b-b8d0-40dd-9511-ad776f387342',
    })
    await app.app.close()
  })
})

describe('AC-006: an unreachable OpenHands still acks Plane', () => {
  it('returns 202 within the forward timeout and logs dropped(upstream-timeout)', async () => {
    const body = await fixture('plane-v2-delivery.json')
    const app = buildTestApp({
      config: { forwardTimeoutMs: 20 },
      upstream: { delayMs: 5000 },
    })
    const startedAt = Date.now()
    const response = await postDelivery(app, body)
    const tookMs = Date.now() - startedAt
    expect(response.statusCode).toBe(202)
    expect(tookMs).toBeLessThan(1500)
    expect(app.logger.deliveries[0]).toMatchObject({
      outcome: 'dropped(upstream-timeout)',
      upstream_status: null,
    })
    await app.app.close()
  })

  it('logs dropped(upstream-unreachable) for a connection failure', async () => {
    const body = await fixture('plane-v2-delivery.json')
    const app = buildTestApp({ upstream: { error: new TypeError('fetch failed') } })
    const response = await postDelivery(app, body)
    expect(response.statusCode).toBe(202)
    expect(app.logger.deliveries[0]?.outcome).toBe('dropped(upstream-unreachable)')
    await app.app.close()
  })
})

describe('AC-007: matched = 0 is a normal delivery', () => {
  it('logs forwarded at info level with no error line', async () => {
    const body = await fixture('plane-v2-delivery.json')
    const app = buildTestApp({
      upstream: {
        status: 200,
        body: '{"received":true,"matched":0,"runs_created":[],"conversations_continued":[]}',
      },
    })
    const response = await postDelivery(app, body)
    expect(response.statusCode).toBe(202)
    expect(app.logger.deliveries[0]).toMatchObject({
      outcome: 'forwarded',
      upstream: { matched: 0, runs_created: 0 },
    })
    expect(app.logger.lines.filter((line) => line.level === 'error')).toHaveLength(0)
    expect(app.logger.warnLines).toHaveLength(0)
    await app.app.close()
  })
})

describe('AC-008: an upstream failure is visible without killing the ack', () => {
  it('returns 202, logs dropped(upstream-status) with the status, and counts the failure', async () => {
    const body = await fixture('plane-v2-delivery.json')
    const app = buildTestApp({ upstream: { status: 401, body: '{"detail":"Invalid signature"}' } })
    const response = await postDelivery(app, body)
    expect(response.statusCode).toBe(202)
    expect(app.logger.deliveries[0]).toMatchObject({
      outcome: 'dropped(upstream-status)',
      upstream_status: 401,
      reason: 'upstream returned 401',
    })
    expect(app.tracker.snapshot()).toEqual({
      status: 'ok',
      consecutive_forward_failures: 1,
      last_upstream_status: 401,
    })
    await app.app.close()
  })
})

describe('AC-009: the health endpoint degrades', () => {
  it('reports degraded after the threshold and ok after a success', async () => {
    const body = await fixture('plane-v2-delivery.json')
    const app = buildTestApp({ config: { failureThreshold: 2 }, upstream: { status: 500 } })
    await postDelivery(app, body)
    let health = await app.app.inject({ method: 'GET', url: '/healthz' })
    expect(health.statusCode).toBe(200)
    expect(shippedHealth(health.json())).toEqual(healthBody('ok', 1, 500))

    // The guard would hold the redelivery as duplicate-event and it would never
    // reach the upstream, so the second failure needs its own event_id.
    await postDelivery(app, Buffer.from(withEventId(body.toString('utf8'), 'second-event'), 'utf8'))
    health = await app.app.inject({ method: 'GET', url: '/healthz' })
    expect(health.statusCode).toBe(200)
    expect(shippedHealth(health.json())).toEqual(healthBody('degraded', 2, 500))

    const okApp = buildTestApp({ config: { failureThreshold: 2 }, upstream: { status: 200 } })
    await postDelivery(okApp, body)
    const recovered = await okApp.app.inject({ method: 'GET', url: '/healthz' })
    expect(shippedHealth(recovered.json())).toEqual(healthBody('ok', 0, 200))
    await app.app.close()
    await okApp.app.close()
  })
})

describe('AC-123: a payload with no usable event_id is held back', () => {
  it('holds the Shape B fixture as unsupported-shape and forwards nothing', async () => {
    const body = await fixture('plane-shape-b.json')
    const app = buildTestApp({
      upstream: { status: 400, body: '{"detail":"Invalid body delivery ID"}' },
    })
    const response = await postDelivery(app, body)
    expect(response.statusCode).toBe(202)
    expect(app.requests).toHaveLength(0)
    expect(app.logger.deliveries[0]).toMatchObject({
      outcome: 'dropped(rule)',
      reason: 'unsupported-shape',
    })
    expect(app.tracker.snapshot().consecutive_forward_failures).toBe(0)
    // FR-115: a warn line about a request that reached a lane names that lane.
    expect(app.logger.lines.filter((line) => line.message === 'payload-warning')).toEqual([
      {
        lane: 'default',
        level: 'warn',
        message: 'payload-warning',
        reason: 'event_id-missing',
        plane_delivery_id: 'delivery-1',
      },
    ])
    await app.app.close()
  })

  it('holds empty, non-string, and over-long event_id values as event-id-unusable', async () => {
    const cases: [string, string][] = [
      [
        'event_id-empty',
        '{"event":"workitem.updated","entity_type":"issue","event_id":"","data":{"id":"i1","updated_by_id":"u1"}}',
      ],
      [
        'event_id-not-a-string',
        '{"event":"workitem.updated","entity_type":"issue","event_id":42,"data":{"id":"i1","updated_by_id":"u1"}}',
      ],
      [
        'event_id-too-long',
        `{"event":"workitem.updated","entity_type":"issue","event_id":"${'x'.repeat(256)}","data":{"id":"i1","updated_by_id":"u1"}}`,
      ],
    ]
    for (const [reason, json] of cases) {
      const app = buildTestApp()
      const response = await postDelivery(app, Buffer.from(json, 'utf8'))
      expect(response.statusCode).toBe(202)
      expect(app.logger.deliveries[0]).toMatchObject({
        outcome: 'dropped(rule)',
        reason: 'event-id-unusable',
      })
      expect(app.requests).toHaveLength(0)
      // The shipped payload-warning line is unchanged: it is a warn line, not a delivery line.
      expect(
        app.logger.lines.filter((line) => line.message === 'payload-warning')[0],
      ).toMatchObject({ reason })
      await app.app.close()
    }
  })
})

describe('FR-118: the guard seam', () => {
  it('a holding guard drops the delivery, acks Plane, and forwards nothing', async () => {
    const body = await fixture('plane-v2-delivery.json')
    const app = buildTestApp()
    // There is no injected guard any more (FR-205): the app builds one per lane, so
    // the test replaces the lane's own guard to force a hold.
    app.lanes[0]!.guard = {
      evaluate: () => ({
        outcome: 'hold',
        reason: 'actor-suppressed',
        commit: () => {},
        retract: () => {},
      }),
      snapshot: emptyGuardSnapshot,
    }
    const response = await postDelivery(app, body)
    expect(response.statusCode).toBe(202)
    expect(response.json()).toEqual({ accepted: true })
    expect(app.requests).toHaveLength(0)
    expect(app.logger.deliveries[0]).toMatchObject({
      outcome: 'dropped(rule)',
      reason: 'actor-suppressed',
    })
    await app.app.close()
  })

  it('the default guard forwards an eligible delivery', async () => {
    const body = await fixture('plane-v2-delivery.json')
    const app = buildTestApp()
    await postDelivery(app, body)
    expect(app.requests).toHaveLength(1)
    await app.app.close()
  })
})

describe('AC-012: a restart loses nothing but the counter', () => {
  it('a fresh app starts at zero failures', async () => {
    const body = await fixture('plane-v2-delivery.json')
    const first = buildTestApp({ upstream: { status: 500 } })
    await postDelivery(first, body)
    await first.app.close()

    const second = buildTestApp()
    const health = await second.app.inject({ method: 'GET', url: '/healthz' })
    expect(shippedHealth(health.json())).toEqual(healthBody('ok', 0, null))
    await second.app.close()
  })
})

describe('config overrides', () => {
  it('honours a custom webhook and health path', async () => {
    const body = await fixture('plane-v2-delivery.json')
    const config = testConfig({ healthPath: '/status' })
    const app = buildTestApp({
      config,
      lanes: [testLane('custom', '/hooks/plane', TEST_UPSTREAM_URL)],
    })
    const response = await app.app.inject({
      method: 'POST',
      url: '/hooks/plane',
      headers: { ...JSON_HEADERS, 'x-plane-signature': signBody(body, TEST_PLANE_SECRET) },
      body,
    })
    const health = await app.app.inject({ method: 'GET', url: '/status' })
    expect(response.statusCode).toBe(202)
    expect(health.statusCode).toBe(200)
    await app.app.close()
  })
})
