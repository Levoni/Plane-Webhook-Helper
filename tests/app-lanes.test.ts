// tests/app-lanes.test.ts
import { describe, expect, it } from 'vitest'

import { buildTestApp } from './helpers/buildTestApp.js'
import { post } from './helpers/delivery.js'
import { GUNDLE_PATH, GUNDLE_URL, OPS_PATH, OPS_URL, testLane } from './helpers/testLanes.js'
import { TICKET_A, v2 } from './helpers/v2payload.js'

const OTHER_LABEL = '11111111-1111-4111-8111-111111111111'
const STATE_A = '22222222-2222-4222-8222-222222222222'
const AGENT_ACTOR = '1658d4fd-883a-48d0-9772-2130945bc2c2'
const OPS_PLANE_SECRET = 'ops-plane-secret-00000000000000'

describe('lane ingress', () => {
  it('a lane whose label rule is unsatisfied answers 202 and forwards nothing (FR-113, FR-119)', async () => {
    const app = buildTestApp({
      lanes: [testLane('gundle', GUNDLE_PATH, GUNDLE_URL, [{ type: 'label', ids: [OTHER_LABEL] }])],
    })

    const response = await post(app.app, JSON.stringify(v2({ ticket: TICKET_A })), {
      path: GUNDLE_PATH,
    })
    expect(response.statusCode).toBe(202)
    expect(response.json()).toEqual({ accepted: true })
    expect(app.requests).toHaveLength(0)

    const [line] = app.logger.deliveries
    expect(line).toMatchObject({
      outcome: 'dropped(rule)',
      reason: 'rule-unsatisfied',
      rules_unsatisfied: ['label'],
      field_absent: [],
      lane: 'gundle',
    })
  })

  it('a rule whose field is absent reports the absence, not a mismatch (FR-119)', async () => {
    const app = buildTestApp({
      lanes: [testLane('ops', OPS_PATH, OPS_URL, [{ type: 'state', ids: [STATE_A] }])],
    })

    await post(app.app, JSON.stringify(v2({ ticket: TICKET_A })), { path: OPS_PATH })

    const [line] = app.logger.deliveries
    expect(line).toMatchObject({
      outcome: 'dropped(rule)',
      reason: 'rule-field-absent',
      // A field that is missing is not a value that failed to match: the rule
      // type appears in `field_absent` only (the Task 3 RuleDecision contract).
      rules_unsatisfied: [],
      field_absent: ['state'],
    })

    // FR-119: the count is per lane, so a health reader can tell "this rule's
    // field never arrives on this org's deliveries" from "this rule never matches".
    const health = (await app.app.inject({ method: 'GET', url: '/healthz' })).json() as {
      lanes: {
        field_absent_drops: number
        rule_signals: { type: string; ids_seen: number; matched: number }[]
      }[]
    }
    expect(health.lanes[0]?.field_absent_drops).toBe(1)
    expect(health.lanes[0]?.rule_signals).toEqual([{ type: 'state', ids_seen: 0, matched: 0 }])
  })

  it('a rule-rejected delivery consumes no dedup slot (FR-110, Spec §9)', async () => {
    const app = buildTestApp({
      lanes: [testLane('gundle', GUNDLE_PATH, GUNDLE_URL, [{ type: 'label', ids: [OTHER_LABEL] }])],
    })
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const response = await post(
        app.app,
        JSON.stringify(v2({ ticket: TICKET_A, event_id: 'e1' })),
        {
          path: GUNDLE_PATH,
        },
      )
      expect(response.statusCode).toBe(202)
    }
    expect(app.logger.deliveries.map((line) => line.reason)).toEqual([
      'rule-unsatisfied',
      'rule-unsatisfied',
    ])

    const health = (await app.app.inject({ method: 'GET', url: '/healthz' })).json() as {
      lanes: { name: string; guard: { held: Record<string, number> } }[]
    }
    expect(health.lanes[0]?.name).toBe('gundle')
    expect(health.lanes[0]?.guard.held['duplicate-event']).toBe(0)
  })

  it('the same event_id is forwarded by two lanes independently (Spec §9 per-lane scope)', async () => {
    const app = buildTestApp({
      lanes: [testLane('gundle', GUNDLE_PATH, GUNDLE_URL), testLane('ops', OPS_PATH, OPS_URL)],
    })
    const body = JSON.stringify(v2({ ticket: TICKET_A, event_id: 'e1' }))
    expect((await post(app.app, body, { path: GUNDLE_PATH })).statusCode).toBe(202)
    expect((await post(app.app, body, { path: OPS_PATH })).statusCode).toBe(202)
    expect(app.requests).toHaveLength(2)
    expect(app.logger.deliveries.map((line) => line.outcome)).toEqual(['forwarded', 'forwarded'])
  })

  it("one lane's quiet window does not hold another lane's delivery (Spec §9)", async () => {
    const app = buildTestApp({
      lanes: [testLane('gundle', GUNDLE_PATH, GUNDLE_URL), testLane('ops', OPS_PATH, OPS_URL)],
    })
    await post(app.app, JSON.stringify(v2({ ticket: TICKET_A, event_id: 'e1' })), {
      path: GUNDLE_PATH,
    })
    await post(app.app, JSON.stringify(v2({ ticket: TICKET_A, event_id: 'e2' })), {
      path: GUNDLE_PATH,
    })
    const response = await post(app.app, JSON.stringify(v2({ ticket: TICKET_A, event_id: 'e3' })), {
      path: OPS_PATH,
    })
    expect(response.statusCode).toBe(202)
    expect(app.logger.deliveries.map((line) => line.outcome)).toEqual([
      'forwarded',
      'dropped(rule)',
      'forwarded',
    ])
  })

  it('a lane verifies its own plane secret (FR-104, FR-117)', async () => {
    const app = buildTestApp({
      lanes: [testLane('gundle', GUNDLE_PATH, GUNDLE_URL, [], 'gundle-plane-secret-0000000000')],
    })
    const response = await post(app.app, JSON.stringify(v2({ ticket: TICKET_A })), {
      path: GUNDLE_PATH,
      secret: OPS_PLANE_SECRET,
    })
    expect(response.statusCode).toBe(401)
    expect(response.json()).toEqual({ error: 'signature-mismatch' })
    expect(app.logger.deliveries[0]?.outcome).toBe('rejected(auth)')
    // AC-7: an unverifiable delivery is refused before the rules and never reaches
    // any destination, so a forged request cannot probe the OpenHands org.
    expect(app.requests).toHaveLength(0)
  })

  it('a GET on a lane path is 405, not a lane miss (FR-103)', async () => {
    const app = buildTestApp({ lanes: [testLane('gundle', GUNDLE_PATH, GUNDLE_URL)] })
    const response = await app.app.inject({ method: 'GET', url: GUNDLE_PATH })
    expect(response.statusCode).toBe(405)
    expect(response.json()).toEqual({ error: 'method-not-allowed' })
  })

  // FR-115 / AC-11: an operator reading one log line must be able to say which
  // lane it is about, even when the request never got past auth or the content
  // type. The 404 for an unregistered path is the one line that cannot name a
  // lane, because no lane owns that path.
  it('every lanes-mode line about a lane request names the lane (FR-115, AC-11)', async () => {
    const app = buildTestApp({ lanes: [testLane('gundle', GUNDLE_PATH, GUNDLE_URL)] })
    await post(app.app, JSON.stringify(v2({ ticket: TICKET_A })), {
      path: GUNDLE_PATH,
      secret: OPS_PLANE_SECRET,
    })
    await post(app.app, 'plain text', {
      path: GUNDLE_PATH,
      headers: { 'content-type': 'text/plain' },
    })
    await post(app.app, '{ not json', { path: GUNDLE_PATH })
    await app.app.inject({ method: 'GET', url: GUNDLE_PATH })

    const [authLine, mediaLine, parseLine] = app.logger.deliveries
    expect(authLine).toMatchObject({
      lane: 'gundle',
      outcome: 'rejected(auth)',
      reason: 'signature-mismatch',
    })
    expect(mediaLine).toMatchObject({
      lane: 'gundle',
      outcome: 'rejected(body)',
      reason: 'unsupported-media-type',
    })
    expect(parseLine).toMatchObject({ lane: 'gundle', outcome: 'rejected(body)' })
    const warnLine = app.logger.warnLines[app.logger.warnLines.length - 1]
    expect(warnLine).toMatchObject({
      lane: 'gundle',
      path: GUNDLE_PATH,
      reason: 'method-not-allowed',
    })
  })

  // FR-112 / AC-2: naming one unsatisfied rule is not enough — the operator has
  // to know every rule the delivery failed, or they fix one and still see nothing.
  it('a lane with two unsatisfied rules names both (FR-112, AC-2)', async () => {
    const app = buildTestApp({
      lanes: [
        testLane('gundle', GUNDLE_PATH, GUNDLE_URL, [
          { type: 'label', ids: [OTHER_LABEL] },
          { type: 'actor', ids: [AGENT_ACTOR] },
        ]),
      ],
    })
    await post(app.app, JSON.stringify(v2({ ticket: TICKET_A })), { path: GUNDLE_PATH })

    const [line] = app.logger.deliveries
    expect(line).toMatchObject({
      outcome: 'dropped(rule)',
      reason: 'rule-unsatisfied',
      rules_unsatisfied: ['label', 'actor'],
      field_absent: [],
      lane: 'gundle',
    })
  })

  it('an unregistered path is a 404, not a lane (FR-103)', async () => {
    const app = buildTestApp({ lanes: [testLane('gundle', GUNDLE_PATH, GUNDLE_URL)] })
    const response = await post(app.app, JSON.stringify(v2({})), { path: '/plane/nope' })
    expect(response.statusCode).toBe(404)
    expect(response.json()).toEqual({ error: 'unknown-path' })
  })

  it('legacy mode keeps the shipped health body and the shipped log line', async () => {
    const app = buildTestApp({})
    await post(app.app, JSON.stringify(v2({ ticket: TICKET_A })))

    const [line] = app.logger.deliveries
    expect(line).not.toHaveProperty('lane')
    expect(line).not.toHaveProperty('rules_unsatisfied')

    const health = (await app.app.inject({ method: 'GET', url: '/healthz' })).json()
    expect(Object.keys(health).sort()).toEqual([
      'consecutive_forward_failures',
      'guard',
      'last_upstream_status',
      'status',
    ])
  })

  it('a rule drop leaves every failure counter at zero (FR-114)', async () => {
    const app = buildTestApp({
      lanes: [testLane('gundle', GUNDLE_PATH, GUNDLE_URL, [{ type: 'label', ids: [OTHER_LABEL] }])],
    })
    await post(app.app, JSON.stringify(v2({ ticket: TICKET_A })), { path: GUNDLE_PATH })

    const health = (await app.app.inject({ method: 'GET', url: '/healthz' })).json() as {
      consecutive_forward_failures: number
      lanes: {
        consecutive_forward_failures: number
        dropped_by_rule: Record<string, number>
      }[]
    }
    expect(health.consecutive_forward_failures).toBe(0)
    expect(health.lanes[0]?.consecutive_forward_failures).toBe(0)
    expect(health.lanes[0]?.dropped_by_rule.label).toBe(1)
  })
})
