import { readFile } from 'node:fs/promises'

import { describe, expect, it } from 'vitest'

import { SIGNATURE_HEADER, signBody } from '../src/signature.js'
import { buildTestApp } from './helpers/buildTestApp.js'
import { GUNDLE_PATH, GUNDLE_URL, testLane } from './helpers/testLanes.js'
import { TEST_PLANE_SECRET } from './helpers/testConfig.js'

const bytes = await readFile(new URL('./fixtures/plane-v2-delivery.json', import.meta.url))

// The shipped vocabulary. A lanes deployment may add fields; it may not rename,
// reorder, or drop one, and a deployment that never sets LANES_FILE must be
// byte-for-byte what the operator read before (FR-118).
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

describe('FR-118: a single-lane deployment reports exactly what it did before', () => {
  it('the forwarded delivery line carries the shipped 13 keys and nothing else', async () => {
    const app = buildTestApp({ upstream: { status: 200, body: '{"received":true}' } })
    await deliver(app, '/plane')
    const line = app.logger.deliveries[0]
    if (!line) throw new Error('no delivery line')
    expect(Object.keys(line).sort()).toEqual(SHIPPED_DELIVERY_KEYS)
    await app.app.close()
  })

  it('the request-rejected line keeps its shipped keys and gains no lane (FR-118)', async () => {
    // The legacy deployment registers its default lane through the same code path,
    // so naming a lane there would change a line operators have always read.
    const app = buildTestApp({ upstream: { status: 200, body: '{}' } })
    await app.app.inject({ method: 'GET', url: '/plane' })
    const line = app.logger.warnLines[0]
    if (!line) throw new Error('no request-rejected line')
    expect(Object.keys(line).sort()).toEqual([
      'level',
      'message',
      'method',
      'path',
      'plane_delivery_id',
      'reason',
    ])
    expect(line.lane).toBeUndefined()
    await app.app.close()
  })

  it('the health body carries the shipped 4 keys and the guard its shipped 3', async () => {
    const app = buildTestApp({ upstream: { status: 200, body: '{"received":true}' } })
    await deliver(app, '/plane')
    expect(await healthKeys(app)).toEqual({
      health: SHIPPED_HEALTH_KEYS,
      guard: SHIPPED_GUARD_KEYS,
    })
    await app.app.close()
  })
})

describe('lanes mode adds fields without disturbing the shipped ones', () => {
  it('the forwarded line is the shipped 13 keys plus lane', async () => {
    const app = buildTestApp({
      lanes: [testLane('gundle', GUNDLE_PATH, GUNDLE_URL)],
      upstream: { status: 200, body: '{"received":true}' },
    })
    await deliver(app, GUNDLE_PATH)
    const line = app.logger.deliveries[0]
    if (!line) throw new Error('no delivery line')
    expect(Object.keys(line).sort()).toEqual([...SHIPPED_DELIVERY_KEYS, 'lane'].sort())
    await app.app.close()
  })

  it('the health body keeps its 4 keys and its guard keys, and adds lanes', async () => {
    const app = buildTestApp({
      lanes: [testLane('gundle', GUNDLE_PATH, GUNDLE_URL)],
      upstream: { status: 200, body: '{"received":true}' },
    })
    await deliver(app, GUNDLE_PATH)
    const body = (await app.app.inject({ method: 'GET', url: '/healthz' })).json()
    expect(Object.keys(body).sort()).toEqual([...SHIPPED_HEALTH_KEYS, 'lanes'].sort())
    expect(Object.keys(body.guard as Record<string, unknown>).sort()).toEqual(SHIPPED_GUARD_KEYS)
    expect(Object.keys(body.lanes[0] as Record<string, unknown>).sort()).toContain('openhands_host')
    await app.app.close()
  })
})
