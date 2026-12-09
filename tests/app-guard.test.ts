import { describe, expect, it } from 'vitest'

import { buildTestApp } from './helpers/buildTestApp.js'
import { post, withActor, withEventId } from './helpers/delivery.js'
import { fixtureText } from './helpers/fixtures.js'
import { TEST_AGENT_ID } from './helpers/testConfig.js'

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
