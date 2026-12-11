import { describe, expect, it } from 'vitest'

import type { CatalogSnapshot } from '../src/catalog.js'
import type { Lane } from '../src/lanes.js'
import { buildTestApp } from './helpers/buildTestApp.js'
import { JSON_HEADERS, signed } from './helpers/delivery.js'
import { fixtureText } from './helpers/fixtures.js'
import { TEST_PLANE_SECRET, testConfig } from './helpers/testConfig.js'
import { GUNDLE_PATH, GUNDLE_URL, testLane } from './helpers/testLanes.js'

const LABEL_ID = 'da2906b4-2183-48eb-b0d3-d445673f9940'
const OK = { status: 200, body: '{"received":true,"matched":1}' }

function catalogWith(ids: string[]): CatalogSnapshot {
  return {
    complete: true,
    fetchedAtMs: 1,
    lastSuccessAtMs: 1,
    entries: { label: ids.map((id) => ({ id, name: 'needs-review' })), state: [], actor: [] },
    index: { label: new Set(ids), state: new Set<string>(), actor: new Set<string>() },
    names: { label: new Map(), state: new Map(), actor: new Map() },
    error: null,
  }
}

function stalledLane(): Lane {
  return testLane('gundle', GUNDLE_PATH, GUNDLE_URL, [{ type: 'label', ids: [LABEL_ID] }])
}

/** A lane whose label condition Plane no longer knows: two complete refreshes have said so. */
async function stalled(catalog: CatalogSnapshot | null = catalogWith([])) {
  const body = await fixtureText('plane-v2-delivery.json')
  const app = buildTestApp({ lanes: [stalledLane()], upstream: OK, catalog })
  app.registry.applyStatuses()
  app.registry.applyStatuses()
  return { app, body }
}

function deliver(app: ReturnType<typeof buildTestApp>, body: string) {
  return app.app.inject({
    method: 'POST',
    url: GUNDLE_PATH,
    headers: { ...JSON_HEADERS, 'x-plane-signature': signed(body, TEST_PLANE_SECRET) },
    payload: body,
  })
}

describe('a lane whose condition no longer exists (FR-217, FR-218, AC-208)', () => {
  it('forwards nothing and answers Plane with a deliberate 202', async () => {
    const { app, body } = await stalled()
    expect(app.registry.resolve(GUNDLE_PATH)?.status).toBe('needs-attention')
    const response = await deliver(app, body)
    expect(response.statusCode).toBe(202)
    expect(response.json()).toEqual({ accepted: true })
    expect(app.requests).toHaveLength(0)
    await app.app.close()
  })

  it('logs a reason distinct from rule-unsatisfied and rule-field-absent (FR-218, AC-215)', async () => {
    const { app, body } = await stalled()
    await deliver(app, body)
    expect(app.logger.deliveries[0]).toMatchObject({
      outcome: 'dropped(rule)',
      reason: 'condition-unresolved',
      lane: 'gundle',
      unresolved_conditions: [{ kind: 'label', ids: [LABEL_ID] }],
    })
    await app.app.close()
  })

  it('consumes no dedup slot and opens no quiet window (FR-223, AC-214)', async () => {
    const { app, body } = await stalled()
    await deliver(app, body)
    await deliver(app, body)
    expect(app.logger.deliveries.filter((line) => line.reason === 'duplicate-event')).toHaveLength(
      0,
    )
    const guard = app.registry.resolve(GUNDLE_PATH)?.guard
    if (!guard) throw new Error('no lane to inspect')
    expect(guard.snapshot().held).toMatchObject({ 'duplicate-event': 0, 'quiet-window': 0 })
    await app.app.close()
  })

  it('an unverified lane keeps forwarding on its saved identifiers (FR-219, AC-209)', async () => {
    const body = await fixtureText('plane-v2-delivery.json')
    const app = buildTestApp({ lanes: [stalledLane()], upstream: OK, catalog: null })
    app.registry.applyStatuses()
    expect(app.registry.resolve(GUNDLE_PATH)?.status).toBe('unverified')
    const response = await deliver(app, body)
    expect(response.statusCode).toBe(202)
    expect(app.requests).toHaveLength(1)
    await app.app.close()
  })

  it('the health body shows the stalled lane without reading logs (FR-231)', async () => {
    const { app } = await stalled()
    const health = (await app.app.inject({ method: 'GET', url: '/healthz' })).json() as {
      status: string
      lanes: { name: string; status: string; unresolved_conditions: unknown[] }[]
    }
    expect(health.lanes[0]?.status).toBe('needs-attention')
    expect(health.lanes[0]?.unresolved_conditions).toEqual([{ kind: 'label', ids: [LABEL_ID] }])
    // §15: a configuration fault the operator fixes, not a service fault a restart cures.
    expect(health.status).toBe('ok')
    await app.app.close()
  })
})

describe('the catalog is never on the delivery path (FR-221, AC-218)', () => {
  it('makes no Plane API call while handling a delivery', async () => {
    const body = await fixtureText('plane-v2-delivery.json')
    const app = buildTestApp({
      lanes: [stalledLane()],
      upstream: OK,
      config: testConfig({
        planeApiUrl: 'http://plane.test',
        planeApiToken: 'read-key',
        planeWorkspaceSlug: 'acme',
        planeProjectIds: ['p1'],
      }),
      catalog: catalogWith([LABEL_ID]),
    })
    app.registry.applyStatuses()
    expect(app.registry.resolve(GUNDLE_PATH)?.status).toBe('ok')
    await deliver(app, body)
    // `buildTestApp` records every upstream call the process makes. A catalog read
    // on the delivery path would show up here as a call to plane.test.
    expect(app.requests).toHaveLength(1)
    expect(app.requests.filter((r) => JSON.stringify(r).includes('plane.test'))).toHaveLength(0)
    await app.app.close()
  })
})
