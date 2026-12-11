import { readFile } from 'node:fs/promises'

import { describe, expect, it } from 'vitest'

import { SIGNATURE_HEADER, signBody } from '../src/signature.js'
import { buildTestApp } from './helpers/buildTestApp.js'
import { TEST_PLANE_SECRET } from './helpers/testConfig.js'
import { DEFAULT_LANE_PATH, GUNDLE_PATH, GUNDLE_URL, testLane } from './helpers/testLanes.js'

const bytes = await readFile(new URL('./fixtures/plane-v2-delivery.json', import.meta.url))

/**
 * The shipped vocabulary. FR-205 removes the single-lane deployment, so there is
 * now one shape to pin rather than a shipped one and a lanes one. FR-115 keeps
 * every shipped key's name and meaning; `lane` on a line about a request that
 * reached a lane, and `lanes` on health, are the only additions.
 */
const SHIPPED_DELIVERY_KEYS = [
  'delivery_id',
  'duration_ms',
  'event',
  'event_id',
  'level',
  'message',
  'outcome',
  'plane_delivery_id',
  'project_id',
  'received_at',
  'upstream',
  'upstream_status',
  'work_item_id',
]
const SHIPPED_HEALTH_KEYS = [
  'consecutive_forward_failures',
  'guard',
  'last_upstream_status',
  'status',
]
const SHIPPED_GUARD_KEYS = ['evictions', 'forwarded', 'held']

async function deliver(app: ReturnType<typeof buildTestApp>, path: string) {
  return app.app.inject({
    method: 'POST',
    url: path,
    headers: {
      'content-type': 'application/json',
      [SIGNATURE_HEADER]: signBody(bytes, TEST_PLANE_SECRET),
    },
    body: bytes,
  })
}

async function healthKeys(app: ReturnType<typeof buildTestApp>) {
  const body = (await app.app.inject({ method: 'GET', url: '/healthz' })).json()
  return {
    health: Object.keys(body).sort(),
    guard: Object.keys(body.guard as Record<string, unknown>).sort(),
  }
}

describe('FR-115 / FR-205: one delivery line and one health body, because there is one deployment shape', () => {
  it('the forwarded delivery line is the shipped 13 keys plus lane', async () => {
    const app = buildTestApp({ upstream: { status: 200, body: '{"received":true}' } })
    await deliver(app, DEFAULT_LANE_PATH)
    const line = app.logger.deliveries[0]
    if (!line) throw new Error('no delivery line')
    expect(Object.keys(line).sort()).toEqual([...SHIPPED_DELIVERY_KEYS, 'lane'].sort())
    expect(line.lane).toBe('default')
    await app.app.close()
  })

  it('the request-rejected line names the lane whose path it hit', async () => {
    // FR-115: an ingress rejection on a lane path names that lane, so an operator
    // reading a 405 can tell which webhook configuration to look at.
    const app = buildTestApp({ upstream: { status: 200, body: '{}' } })
    await app.app.inject({ method: 'GET', url: DEFAULT_LANE_PATH })
    const line = app.logger.warnLines[0]
    if (!line) throw new Error('no request-rejected line')
    expect(Object.keys(line).sort()).toEqual(
      ['lane', 'level', 'message', 'method', 'path', 'plane_delivery_id', 'reason'].sort(),
    )
    expect(line.lane).toBe('default')
    await app.app.close()
  })

  it('the health body keeps its 4 keys and its guard keys, and adds lanes', async () => {
    const app = buildTestApp({ upstream: { status: 200, body: '{"received":true}' } })
    await deliver(app, DEFAULT_LANE_PATH)
    expect(await healthKeys(app)).toEqual({
      health: [...SHIPPED_HEALTH_KEYS, 'lanes'].sort(),
      guard: SHIPPED_GUARD_KEYS,
    })
    await app.app.close()
  })

  it('a named lane appears in the delivery line and in the health lanes array', async () => {
    const app = buildTestApp({
      lanes: [testLane('gundle', GUNDLE_PATH, GUNDLE_URL)],
      upstream: { status: 200, body: '{"received":true}' },
    })
    await deliver(app, GUNDLE_PATH)
    const line = app.logger.deliveries[0]
    if (!line) throw new Error('no delivery line')
    expect(line.lane).toBe('gundle')

    const body = (await app.app.inject({ method: 'GET', url: '/healthz' })).json()
    const lane = body.lanes[0] as Record<string, unknown>
    expect(lane.name).toBe('gundle')
    // Which OpenHands the lane actually points at, so a mis-pointed lane is visible.
    expect(lane.openhands_host).toBe('upstream.test')
    // FR-231 and §7.1: `status` is a second verdict next to `state`, and it answers
    // a different question. This lane has no conditions, so there is nothing to
    // verify; a lane with conditions and no catalog read reports `unverified`.
    expect(lane.status).toBe('ok')
    expect(lane.unresolved_conditions).toEqual([])
    expect(Object.keys(lane).sort()).toEqual([
      'consecutive_forward_failures',
      'deliveries_seen',
      'dropped_by_rule',
      'field_absent_drops',
      'forwarded',
      'guard',
      'last_upstream_status',
      'name',
      'openhands_host',
      'rule_signals',
      'state',
      'status',
      'unresolved_conditions',
    ])
    await app.app.close()
  })
})
