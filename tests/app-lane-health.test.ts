// tests/app-lane-health.test.ts
import { describe, expect, it } from 'vitest'

import { buildTestApp } from './helpers/buildTestApp.js'
import { post } from './helpers/delivery.js'
import { GUNDLE_PATH, GUNDLE_URL, OPS_PATH, OPS_URL, testLane } from './helpers/testLanes.js'
import { v2 } from './helpers/v2payload.js'

const OTHER_LABEL = '11111111-1111-4111-8111-111111111111'
const LABEL_ID = 'da2906b4-2183-48eb-b0d3-d445673f9940'
const STATE_ID = '7f37e150-905d-4800-933b-517a0642203d'
// A state id that is present on the delivery but is not the rule's value, so the
// rule is unsatisfied rather than absent — which is what keeps `ids_seen` counting.
const NO_STATE = '22222222-2222-4222-8222-222222222222'
const TICKET = '709afc6a-4b8a-4b66-9c74-0c05a62ae19c'
const UPSTREAM_DOWN = { status: 500, body: 'upstream says no' }

interface LaneHealth {
  name: string
  state: string
  consecutive_forward_failures: number
  last_upstream_status: number | null
  rule_signals?: { type: string; ids_seen: number; matched: number }[]
  guard: { forwarded: number; held: Record<string, number> }
}

interface HealthBody {
  status: string
  consecutive_forward_failures: number
  guard: { forwarded: number; held: Record<string, number> }
  lanes: LaneHealth[]
}

async function health(app: ReturnType<typeof buildTestApp>): Promise<HealthBody> {
  const response = await app.app.inject({ method: 'GET', url: '/healthz' })
  return response.json() as HealthBody
}

function byName(lanes: LaneHealth[]): Record<string, LaneHealth> {
  return Object.fromEntries(lanes.map((lane) => [lane.name, lane]))
}

describe('per-lane health', () => {
  it('one lane failing does not degrade the other lane (FR-114)', async () => {
    const app = buildTestApp({
      lanes: [testLane('gundle', GUNDLE_PATH, GUNDLE_URL), testLane('ops', OPS_PATH, OPS_URL)],
      upstreamByUrl: { [GUNDLE_URL]: UPSTREAM_DOWN, [OPS_URL]: {} },
    })
    for (let attempt = 0; attempt < 3; attempt += 1) {
      await post(app.app, JSON.stringify(v2({ ticket: TICKET, event_id: `g${attempt}` })), {
        path: GUNDLE_PATH,
      })
    }
    await post(app.app, JSON.stringify(v2({ ticket: TICKET, event_id: 'o1' })), {
      path: OPS_PATH,
    })

    const body = await health(app)
    const lanes = byName(body.lanes)
    expect(lanes.gundle?.state).toBe('degraded')
    expect(lanes.gundle?.consecutive_forward_failures).toBe(3)
    expect(lanes.gundle?.last_upstream_status).toBe(500)
    expect(lanes.ops?.state).toBe('ok')
    expect(lanes.ops?.consecutive_forward_failures).toBe(0)
    // FR-114: the shipped top-level keys keep their process-wide meaning — the
    // most recent forward succeeded, so the shared tracker is clean.
    expect(body.consecutive_forward_failures).toBe(0)
    // A degraded lane is still visible without reading lanes[].
    expect(body.status).toBe('degraded')
  })

  it('the shipped guard key aggregates every lane (FR-114)', async () => {
    const app = buildTestApp({
      lanes: [testLane('gundle', GUNDLE_PATH, GUNDLE_URL), testLane('ops', OPS_PATH, OPS_URL)],
    })
    await post(app.app, JSON.stringify(v2({ ticket: TICKET, event_id: 'g1' })), {
      path: GUNDLE_PATH,
    })
    await post(app.app, JSON.stringify(v2({ ticket: TICKET, event_id: 'g2' })), {
      path: GUNDLE_PATH,
    })
    await post(app.app, JSON.stringify(v2({ ticket: TICKET, event_id: 'o1' })), {
      path: OPS_PATH,
    })

    const body = await health(app)
    // Plan erratum (found in Task 7): the plan expected 3 forwards, but the quiet
    // window is keyed by (ticket, trigger_event_type) — not by event id — so the
    // second gundle delivery is held. Two forwards across the two lanes is the
    // correct aggregate, and it is what proves the counters are per-lane.
    expect(body.guard.forwarded).toBe(2)
    expect(body.guard.held['quiet-window']).toBe(1)
  })

  it('health reports one entry per lane, in declaration order', async () => {
    const app = buildTestApp({
      lanes: [testLane('gundle', GUNDLE_PATH, GUNDLE_URL), testLane('ops', OPS_PATH, OPS_URL)],
    })
    await post(app.app, JSON.stringify(v2({ ticket: TICKET })), { path: OPS_PATH })

    const body = await health(app)
    expect(body.lanes.map((lane) => lane.name)).toEqual(['gundle', 'ops'])
    expect(body.lanes[0]).toHaveProperty('openhands_host', 'upstream.test')
  })

  // A stale lane is a maintenance signal, not a fault: Spec §15 keeps the overall
  // status `ok` so a rule that never matches cannot turn the deployment red and
  // page an operator. Only `degraded` (an upstream fault) may do that.
  it('a stale lane keeps the overall status ok (Spec §15)', async () => {
    const app = buildTestApp({
      lanes: [testLane('gundle', GUNDLE_PATH, GUNDLE_URL, [{ type: 'label', ids: [OTHER_LABEL] }])],
    })
    for (let attempt = 0; attempt < 4; attempt += 1) {
      await post(
        app.app,
        JSON.stringify(v2({ ticket: `709afc6a-4b8a-4b66-9c74-0c05a62ae19${attempt}` })),
        { path: GUNDLE_PATH },
      )
    }

    const body = await health(app)
    expect(body.lanes[0]?.state).toBe('stale')
    expect(body.status).toBe('ok')
    expect(body.consecutive_forward_failures).toBe(0)
  })

  // FR-116 signal 2, seen where an operator reads it: every rule can match on its
  // own, but no delivery ever satisfied both, so the lane forwards nothing forever.
  it('a lane whose rules never match together reports unsatisfiable (FR-116)', async () => {
    const app = buildTestApp({
      lanes: [
        testLane('gundle', GUNDLE_PATH, GUNDLE_URL, [
          { type: 'label', ids: [LABEL_ID] },
          { type: 'state', ids: [STATE_ID] },
        ]),
      ],
    })
    const send = async (labelIds: string[], stateId: string | null, eventId: string) => {
      const payload = v2({ ticket: TICKET, event_id: eventId })
      const data = payload.data as Record<string, unknown>
      data.label_ids = labelIds
      if (stateId !== null) data.state_id = stateId
      await post(app.app, JSON.stringify(payload), { path: GUNDLE_PATH })
    }
    await send([LABEL_ID], NO_STATE, 'x1')
    await send([OTHER_LABEL], STATE_ID, 'x2')
    await send([LABEL_ID], NO_STATE, 'x3')

    const body = await health(app)
    expect(body.lanes[0]?.state).toBe('unsatisfiable')
    expect(body.status).toBe('ok')
    expect(body.lanes[0]?.rule_signals).toEqual([
      { type: 'label', ids_seen: 3, matched: 2 },
      { type: 'state', ids_seen: 3, matched: 1 },
    ])
  })

  // Plan erratum (found in Task 7): the plan expected `unsatisfiable` here, but
  // that state means "every rule has matched at least once, yet no delivery
  // satisfied all of them at once". A label rule whose id never appears on
  // this project's work items is signal 1 — a stale rule — so the state is
  // `stale`, which is what FR-116 asks for in this scenario.
  it('a lane whose rule can never match reports stale (FR-116)', async () => {
    const app = buildTestApp({
      lanes: [testLane('gundle', GUNDLE_PATH, GUNDLE_URL, [{ type: 'label', ids: [OTHER_LABEL] }])],
    })
    for (let attempt = 0; attempt < 4; attempt += 1) {
      await post(
        app.app,
        JSON.stringify(v2({ ticket: `709afc6a-4b8a-4b66-9c74-0c05a62ae19${attempt}` })),
        { path: GUNDLE_PATH },
      )
    }

    const body = await health(app)
    expect(body.lanes[0]?.state).toBe('stale')
  })
})
