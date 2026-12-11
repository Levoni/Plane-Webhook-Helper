import { describe, expect, it } from 'vitest'

import { DeliveryGuard } from '../src/guard.js'
import { emptyGuardSnapshot } from './helpers/guardSnapshot.js'
import { fakeClock } from './helpers/clock.js'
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
    // AC-111: the window fields are absent on a hold that has no window, not null.
    // `toMatchObject` cannot assert absence, and `JSON.stringify` keeps `null`.
    expect(app.logger.deliveries[1]).not.toHaveProperty('window_expires_at')
    expect(app.logger.deliveries[1]).not.toHaveProperty('trigger_event_id')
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

  it('AC-128: a body over the cap answered 413 writes no guard state', async () => {
    const body = await fixtureText('plane-v2-delivery.json')
    // The cap is set to the fixture length so the same body is acceptable once the
    // extra byte is dropped: only the 413 path may have been taken.
    const app = buildTestApp({ config: { maxBodyBytes: Buffer.byteLength(body, 'utf8') } })
    const oversized = await post(
      app.app,
      Buffer.concat([Buffer.from(body, 'utf8'), Buffer.from(' ', 'utf8')]),
    )
    expect(oversized.statusCode).toBe(413)
    const health = await app.app.inject({ method: 'GET', url: '/healthz' })
    expect(health.json()).toMatchObject({
      status: 'ok',
      guard: {
        forwarded: 0,
        held: {
          'unsupported-shape': 0,
          'event-id-unusable': 0,
          'actor-unknown': 0,
          'ticket-unknown': 0,
          'actor-suppressed': 0,
          'duplicate-event': 0,
          'quiet-window': 0,
        },
        evictions: 0,
      },
    })
    // The same event_id delivered within the cap is forwarded, not held.
    await post(app.app, body)
    expect(app.requests).toHaveLength(1)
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

  it('QA HIGH-2 (accepted risk): a hold during a forward that then fails is not replayed', async () => {
    const body = await fixtureText('plane-v2-delivery.json')
    const app = buildTestApp({ upstream: { status: 500, delayMs: 30 } })
    const inFlight = post(app.app, body)
    await new Promise((resolve) => setTimeout(resolve, 5))
    const followOn = await post(app.app, withEventId(body, 'follow-on-edit'))
    await inFlight
    expect(followOn.statusCode).toBe(202)
    expect(app.requests).toHaveLength(1)
    // The in-flight forward logs last (it resolves after the hold), so find the
    // hold by reason rather than by position.
    expect(app.logger.deliveries).toContainEqual(
      expect.objectContaining({ outcome: 'dropped(rule)', reason: 'quiet-window' }),
    )
    // The failed forward gives the window back, so the loss is bounded to the
    // deliveries that arrived while it was in flight: the next edit goes through.
    await post(app.app, withEventId(body, 'next-edit'))
    expect(app.requests).toHaveLength(2)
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
    const healthBody = health.json() as Record<string, unknown>
    const { lanes, ...shipped } = healthBody
    expect(shipped).toEqual({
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
    // FR-115: the process-wide guard block is the sum of the per-lane guards, and
    // a single-lane deployment reports the same numbers in both places.
    expect((lanes as Record<string, unknown>[]).map((entry) => entry.guard)).toEqual([
      shipped.guard,
    ])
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

describe('AC-120 / FR-121: a throwing guard keeps the shipped fault path', () => {
  it('logs dropped(internal), counts a failure, and answers 202 accepted:false', async () => {
    const body = await fixtureText('plane-v2-delivery.json')
    const app = buildTestApp()
    // FR-205 removes the legacy deployment, and one injected guard cannot serve N
    // lanes without sharing their dedup state (Spec §9), so the app builds its own
    // guard per lane. The fault path is reached by breaking that lane's guard.
    app.lanes[0]!.guard = {
      evaluate: () => {
        throw new Error('guard exploded')
      },
      snapshot: emptyGuardSnapshot,
    }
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

describe('AC-103 / AC-127 / AC-129: the injected clock', () => {
  it('forwards again once the quiet window has passed', async () => {
    const clock = fakeClock()
    const app = buildTestApp({ now: clock.now })
    const body = await fixtureText('plane-v2-delivery.json')
    await post(app.app, body)
    clock.advance(59_000)
    await post(app.app, withEventId(body, 'inside-window'))
    clock.advance(2_000)
    await post(app.app, withEventId(body, 'after-window'))
    expect(app.requests).toHaveLength(2)
    expect(app.logger.deliveries.filter((line) => line.reason === 'quiet-window')).toHaveLength(1)
    await app.app.close()
  })

  it('forwards the same event_id again after the dedup window', async () => {
    const clock = fakeClock()
    const app = buildTestApp({ now: clock.now })
    const body = await fixtureText('plane-v2-delivery.json')
    await post(app.app, body)
    clock.advance(86_400_000 + 1)
    await post(app.app, body)
    expect(app.requests).toHaveLength(2)
    await app.app.close()
  })

  it('a backward clock step closes the window and forgets the event', async () => {
    const clock = fakeClock()
    const app = buildTestApp({ now: clock.now })
    const body = await fixtureText('plane-v2-delivery.json')
    await post(app.app, body)
    clock.set(clock.nowMs() - 86_400_001)
    await post(app.app, body)
    expect(app.requests).toHaveLength(2)
    await app.app.close()
  })
})

describe('AC-125 / FR-124: label deliveries key on the ticket', () => {
  it('forwards a label delivery and holds a second event on the same ticket', async () => {
    const label = await fixtureText('plane-v2-label-delivery.json')
    const issue = await fixtureText('plane-v2-delivery.json')
    const app = buildTestApp()
    await post(app.app, label)
    expect(app.requests).toHaveLength(1)
    // The shipped log field is entity_id (src/payload.ts:52), which on a label
    // delivery is the label. The window keys on data.id, which is the ticket.
    expect(app.logger.deliveries[0]?.work_item_id).toBe('da2906b4-2183-48eb-b0d3-d445673f9940')
    // Same ticket (data.id), different event_id: one user action, one run.
    await post(app.app, issue)
    expect(app.requests).toHaveLength(1)
    expect(app.logger.deliveries[1]).toMatchObject({
      outcome: 'dropped(rule)',
      reason: 'quiet-window',
      work_item_id: '709afc6a-4b8a-4b66-9c74-0c05a62ae19c',
    })
    await app.app.close()
  })
})

describe('FR-122 / FR-126: envelope rules at the HTTP boundary', () => {
  it('AC-131: an entity_type outside the supported set is held back', async () => {
    const body = withEntityType(await fixtureText('plane-v2-delivery.json'), 'issue_comment')
    const app = buildTestApp()
    await post(app.app, body)
    expect(app.requests).toHaveLength(0)
    expect(app.logger.deliveries[0]).toMatchObject({
      outcome: 'dropped(rule)',
      reason: 'unsupported-shape',
    })
    await app.app.close()
  })

  it('AC-108 / AC-109: every unusable actor and ticket id is held back fail-closed', async () => {
    const cases: [string, Record<string, unknown>][] = [
      ['actor-unknown', { updated_by_id: null }],
      ['actor-unknown', { updated_by_id: 42 }],
      ['actor-unknown', { updated_by_id: '' }],
      ['actor-unknown', { updated_by_id: '   ' }],
      ['ticket-unknown', { id: null }],
      ['ticket-unknown', { id: 42 }],
      ['ticket-unknown', { id: '' }],
      ['ticket-unknown', { id: '   ' }],
    ]
    for (const [reason, dataOverride] of cases) {
      const app = buildTestApp()
      const response = await post(
        app.app,
        withData(await fixtureText('plane-v2-delivery.json'), dataOverride),
      )
      expect(response.statusCode, reason).toBe(202)
      expect(response.json(), reason).toEqual({ accepted: true })
      expect(app.requests, reason).toHaveLength(0)
      expect(app.logger.deliveries[0]?.reason, reason).toBe(reason)
      await app.app.close()
    }
  })

  it('FR-126: archived and deleted tickets are ordinary activity', async () => {
    const body = withData(await fixtureText('plane-v2-delivery.json'), {
      archived_at: '2026-12-01T00:00:00Z',
      deleted_at: null,
    })
    const app = buildTestApp()
    await post(app.app, body)
    expect(app.requests).toHaveLength(1)
    await app.app.close()
  })
})

function withEntityType(body: string, entityType: string): string {
  const payload = JSON.parse(body) as Record<string, unknown>
  payload.entity_type = entityType
  return JSON.stringify(payload)
}

function withData(body: string, override: Record<string, unknown>): string {
  const payload = JSON.parse(body) as { data: Record<string, unknown> }
  Object.assign(payload.data, override)
  return JSON.stringify(payload)
}
