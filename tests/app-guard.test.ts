import { describe, expect, it } from 'vitest'

import { DeliveryGuard, emptyGuardSnapshot } from '../src/guard.js'
import { buildTestApp } from './helpers/buildTestApp.js'
import { post, withActor, withEventId } from './helpers/delivery.js'
import { fixtureText } from './helpers/fixtures.js'
import { TEST_AGENT_ID } from './helpers/testConfig.js'
import { timeoutError, unreachableError } from './helpers/fetchStub.js'

describe('AC-112 / AC-101: the guard sits between parse and forward', () => {
  it('acks Plane, forwards once, and holds the redelivery', async () => {
    const body = await fixtureText('plane-v2-delivery.json')
    const app = buildTestApp()
    const first = await post(app.app, body)
    const second = await post(app.app, body)
    expect(first.statusCode).toBe(202)
    expect(second.statusCode).toBe(202)
    expect(second.json()).toEqual({ accepted: true })
    expect(app.requests).toHaveLength(1)
    expect(app.logger.deliveries[1]).toMatchObject({
      outcome: 'dropped(rule)',
      reason: 'duplicate-event',
    })
    await app.app.close()
  })

  it('AC-113: two concurrent POSTs of one event_id produce one forward', async () => {
    const body = await fixtureText('plane-v2-delivery.json')
    const app = buildTestApp({ upstream: { status: 200, delayMs: 20 } })
    const [a, b] = await Promise.all([post(app.app, body), post(app.app, body)])
    expect([a.statusCode, b.statusCode]).toEqual([202, 202])
    expect(app.requests).toHaveLength(1)
    const outcomes = app.logger.deliveries.map((line) => line.reason ?? 'forwarded')
    expect(outcomes.sort()).toEqual(['duplicate-event', 'forwarded'])
    await app.app.close()
  })

  it('AC-113: two event_ids on one ticket produce one forward and one quiet-window', async () => {
    const body = await fixtureText('plane-v2-delivery.json')
    const app = buildTestApp()
    await post(app.app, body)
    await post(app.app, withEventId(body, 'second-event-id'))
    expect(app.requests).toHaveLength(1)
    expect(app.logger.deliveries[1]).toMatchObject({
      outcome: 'dropped(rule)',
      reason: 'quiet-window',
      window_expires_at: expect.any(String),
      trigger_event_id: 'a9e9befa-dfa7-45af-b786-6156c30dad14',
    })
    await app.app.close()
  })

  it('AC-110 / AC-128: unauthenticated and unparseable deliveries write no guard state', async () => {
    const body = await fixtureText('plane-v2-delivery.json')
    const app = buildTestApp()
    await post(app.app, body, { secret: 'wrong-secret' })
    await post(app.app, '{"event":"workitem.updated"', {
      headers: { 'content-type': 'application/json' },
    })
    await post(app.app, body)
    expect(app.requests).toHaveLength(1)
    expect(app.logger.deliveries.filter((line) => line.reason === 'duplicate-event')).toHaveLength(
      0,
    )
    await app.app.close()
  })

  it('AC-114: a restart clears both memories', async () => {
    const body = await fixtureText('plane-v2-delivery.json')
    const first = buildTestApp()
    await post(first.app, body)
    await first.app.close()
    const second = buildTestApp()
    await post(second.app, body)
    expect(second.requests).toHaveLength(1)
    await second.app.close()
  })

  it('AC-105: a Levon-Agent change forwards nothing', async () => {
    const body = withActor(await fixtureText('plane-v2-delivery.json'), TEST_AGENT_ID)
    const app = buildTestApp()
    const response = await post(app.app, body)
    expect(response.statusCode).toBe(202)
    expect(app.requests).toHaveLength(0)
    expect(app.logger.deliveries[0]).toMatchObject({
      outcome: 'dropped(rule)',
      reason: 'actor-suppressed',
    })
    await app.app.close()
  })

  it('AC-119: the human account still starts automation', async () => {
    const app = buildTestApp()
    await post(app.app, await fixtureText('plane-v2-delivery.json'))
    expect(app.requests).toHaveLength(1)
    expect(app.logger.deliveries[0]?.outcome).toBe('forwarded')
    await app.app.close()
  })
})

describe('AC-126 / FR-105: a failed forward gives its state back', () => {
  it.each([
    ['non-2xx', { status: 500 }],
    ['timeout', { error: timeoutError() }],
    ['connection failure', { error: unreachableError() }],
  ])('%s leaves no seen-entry and no window', async (_label, upstream) => {
    const body = await fixtureText('plane-v2-delivery.json')
    const app = buildTestApp({ upstream })
    await post(app.app, body)
    await post(app.app, body)
    expect(app.requests).toHaveLength(2)
    expect(app.logger.deliveries[1]?.outcome).not.toBe('dropped(rule)')
    // Both deliveries reached the upstream, so both are counted as failures.
    expect(app.tracker.snapshot().consecutive_forward_failures).toBe(2)
    await app.app.close()
  })

  it('a retry after a failed forward is forwarded, not held as quiet-window', async () => {
    const body = await fixtureText('plane-v2-delivery.json')
    const app = buildTestApp({ upstream: { status: 502 } })
    await post(app.app, body)
    await post(app.app, withEventId(body, 'retry-of-a-different-event'))
    const quiet = app.logger.deliveries.filter((line) => line.reason === 'quiet-window')
    expect(quiet).toHaveLength(0)
    await app.app.close()
  })
})

describe('AC-116 / FR-120: guard counters on health', () => {
  it('reports the pinned guard object and stays ok under suppression', async () => {
    const body = withActor(await fixtureText('plane-v2-delivery.json'), TEST_AGENT_ID)
    const app = buildTestApp()
    await post(app.app, body)
    const health = await app.app.inject({ method: 'GET', url: '/healthz' })
    expect(health.statusCode).toBe(200)
    expect(health.json()).toEqual({
      status: 'ok',
      consecutive_forward_failures: 0,
      last_upstream_status: null,
      guard: {
        forwarded: 0,
        held: {
          'unsupported-shape': 0,
          'event-id-unusable': 0,
          'actor-unknown': 0,
          'ticket-unknown': 0,
          'actor-suppressed': 1,
          'duplicate-event': 0,
          'quiet-window': 0,
        },
        evictions: 0,
      },
    })
    await app.app.close()
  })

  it('counts a forward that returned 2xx', async () => {
    const body = await fixtureText('plane-v2-delivery.json')
    const app = buildTestApp({ upstream: { status: 200 } })
    await post(app.app, body)
    const health = await app.app.inject({ method: 'GET', url: '/healthz' })
    expect((health.json() as { guard: { forwarded: number } }).guard.forwarded).toBe(1)
    await app.app.close()
  })

  it('counts only forwards that returned 2xx', async () => {
    const body = await fixtureText('plane-v2-delivery.json')
    const app = buildTestApp({ upstream: { status: 500 } })
    await post(app.app, body)
    expect(app.guard instanceof DeliveryGuard).toBe(true)
    const health = await app.app.inject({ method: 'GET', url: '/healthz' })
    expect((health.json() as { guard: { forwarded: number } }).guard.forwarded).toBe(0)
    await app.app.close()
  })
})

describe('AC-115 / FR-117: the cap at the HTTP boundary', () => {
  it('keeps answering 202 past the cap and never logs an eviction for one event', async () => {
    const body = await fixtureText('plane-v2-delivery.json')
    const app = buildTestApp({ config: { guardMaxEntries: 1 } })
    expect((await post(app.app, body)).statusCode).toBe(202)
    expect((await post(app.app, body)).statusCode).toBe(202)
    // One event_id only ever writes one seen entry, so a cap of 1 never evicts.
    expect(app.logger.warnLines.some((line) => line.message === 'guard-eviction')).toBe(false)
    expect(app.requests).toHaveLength(1)
    await app.app.close()
  })

  it('re-forwards an evicted event_id and still answers 202', async () => {
    // quietWindowMs 0 keeps the quiet window out of the way, so the only thing
    // that can hold the third delivery back is the seen-event store — which the
    // cap has just emptied.
    const body = await fixtureText('plane-v2-delivery.json')
    const app = buildTestApp({ config: { guardMaxEntries: 1, quietWindowMs: 0 } })
    for (const event_id of ['first-event-id', 'second-event-id', 'first-event-id']) {
      expect((await post(app.app, withEventId(body, event_id))).statusCode).toBe(202)
    }
    expect(app.requests).toHaveLength(3)
    expect(app.logger.warnLines.filter((line) => line.message === 'guard-eviction')).toHaveLength(2)
    await app.app.close()
  })
})

describe('AC-120 / FR-121: the guard throwing keeps the shipped fault path', () => {
  it('logs dropped(internal), counts a failure, and answers 202 accepted:false', async () => {
    const body = await fixtureText('plane-v2-delivery.json')
    const app = buildTestApp({
      guard: {
        evaluate: () => {
          throw new Error('guard exploded')
        },
        snapshot: emptyGuardSnapshot,
      },
    })
    const response = await post(app.app, body)
    expect(response.statusCode).toBe(202)
    expect(response.json()).toEqual({ accepted: false })
    expect(app.requests).toHaveLength(0)
    expect(app.logger.deliveries[0]).toMatchObject({
      outcome: 'dropped(internal)',
      reason: 'unhandled-error',
      upstream_status: null,
    })
    expect(app.tracker.snapshot().consecutive_forward_failures).toBe(1)
    await app.app.close()
  })
})
