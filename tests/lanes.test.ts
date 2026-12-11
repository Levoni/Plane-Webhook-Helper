import { describe, expect, it } from 'vitest'

import { ConfigError, configFor, describeLane, newLaneId, parseLanes } from '../src/lanes.js'
import { GUNDLE_PATH, GUNDLE_URL, OPS_PATH, OPS_URL, testLane } from './helpers/testLanes.js'
import { testConfig } from './helpers/testConfig.js'

const LABEL_ID = 'e83ec99c-862c-4625-8365-058b4b8ff589'
const STATE_ID = '9071c1a8-ebb4-4a8b-9705-991535703199'
const SECRET = 'a-secret-at-least-sixteen-chars'
const LANE_ID = '4b0ac1a6-2f1e-4c3a-9d5e-6a7b8c9d0e1f'

function laneJson(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    lanes: [
      {
        id: LANE_ID,
        name: 'gundle',
        path: '/plane/gundle',
        planeSecret: SECRET,
        openhandsUrl: 'https://openhands.test/api/automation/v1/events/org-1/gundle',
        openhandsSecret: SECRET,
        rules: [{ type: 'label', ids: [LABEL_ID] }],
        ...overrides,
      },
    ],
  })
}

describe('parseLanes', () => {
  it('accepts a fully specified lane', () => {
    const [lane] = parseLanes(laneJson())
    expect(lane).toEqual({
      id: LANE_ID,
      name: 'gundle',
      path: '/plane/gundle',
      planeSecret: SECRET,
      openHandsUrl: 'https://openhands.test/api/automation/v1/events/org-1/gundle',
      openHandsSecret: SECRET,
      rules: [{ type: 'label', ids: [LABEL_ID] }],
      starveAfter: 20,
      changedAt: null,
    })
  })

  it('treats an omitted rules array as an empty rule set', () => {
    expect(parseLanes(laneJson({ rules: undefined }))[0]?.rules).toEqual([])
  })

  it.each([
    ['not JSON at all', 'Lanes file is not valid JSON'],
    ['[]', 'Lanes file must be an object with a "lanes" array'],
  ])('refuses a malformed file: %s', (raw, message) => {
    expect(() => parseLanes(raw)).toThrowError(ConfigError)
    expect(() => parseLanes(raw)).toThrowError(message)
  })

  // FR-203: an empty store is a valid state, not a misconfiguration. The operator
  // reaches the screen before they have created a lane.
  it('accepts an empty lane set', () => {
    expect(parseLanes('{"lanes":[]}')).toEqual([])
  })

  it.each([
    [{ name: '' }, 'lane "#0" — name: must be a non-empty string'],
    [{ path: 'plane/gundle' }, 'lane "gundle" — path: must start with "/"'],
    [{ planeSecret: 'short' }, 'lane "gundle" — planeSecret: must be at least 16 characters'],
    [
      { openhandsUrl: 'ftp://openhands.test/events/x' },
      'lane "gundle" — openhandsUrl: must be an absolute http or https URL',
    ],
    [
      { openhandsUrl: 'https://openhands.test/hooks/x' },
      'lane "gundle" — openhandsUrl: must point at an OpenHands events endpoint',
    ],
    [
      { rules: [{ type: 'sprint', ids: [LABEL_ID] }] },
      'lane "gundle" — rules[0].type: must be "label", "state", or "actor"',
    ],
    [
      { rules: [{ type: 'label', ids: ['not-a-uuid'] }] },
      'lane "gundle" — rules[0].ids: each value must be a Plane UUID',
    ],
    [
      {
        rules: [
          { type: 'label', ids: [LABEL_ID] },
          { type: 'label', ids: [STATE_ID] },
        ],
      },
      'lane "gundle" — rules: at most one rule per type',
    ],
    [
      { path: '/plane/:name' },
      'lane "gundle" — path: must be "/"-separated segments of letters, digits and -._~ — Fastify reads ":", "*" and "{}" as route syntax',
    ],
    [
      { path: '/plane/*' },
      'lane "gundle" — path: must be "/"-separated segments of letters, digits and -._~ — Fastify reads ":", "*" and "{}" as route syntax',
    ],
    [
      { path: '/plane/gundle/' },
      'lane "gundle" — path: must be "/"-separated segments of letters, digits and -._~ — Fastify reads ":", "*" and "{}" as route syntax',
    ],
    [
      { path: '/plane/../healthz' },
      'lane "gundle" — path: must not contain "." or ".." — Fastify normalises the request path, so the lane would be unreachable',
    ],
    [
      { path: '/plane/x/./gundle' },
      'lane "gundle" — path: must not contain "." or ".." — Fastify normalises the request path, so the lane would be unreachable',
    ],
    [
      { rule: [{ type: 'label', ids: [LABEL_ID] }] },
      'lane "gundle" — rule: unknown field in a lane record (known: id, name, path, planeSecret, openhandsUrl, openhandsSecret, rules, starveAfter, changedAt)',
    ],
  ])('names the lane and the field: %o', (override, message) => {
    expect(() => parseLanes(laneJson(override))).toThrowError(message)
  })

  it('accepts a nested lane path, so the alphabet rule is not a straitjacket', () => {
    expect(parseLanes(laneJson({ path: '/plane/v2/gundle' }))[0]?.path).toBe('/plane/v2/gundle')
  })

  // A misspelled `rules` key is the one validation gap that fails OPEN: a lane with
  // no rules forwards everything (FR-108), so the filter silently disappears.
  it('refuses a lane record whose keys it does not know (FR-102)', () => {
    expect(() => parseLanes(laneJson({ rulesz: [] } as Record<string, unknown>))).toThrowError(
      'lane "gundle" — rulesz: unknown field in a lane record',
    )
  })

  // Two spellings of one endpoint are one destination: OpenHands dedups on
  // (org_id, source, provider_event_id), so the second lane would collapse into
  // the first while this check saw two.
  it.each([
    [
      'a trailing slash',
      '/api/automation/v1/events/org-1/shared',
      '/api/automation/v1/events/org-1/shared/',
    ],
    [
      'host case',
      '/api/automation/v1/events/org-1/shared',
      '/api/automation/v1/events/org-1/shared',
    ],
    [
      'percent-encoding',
      '/api/automation/v1/events/org-1/shared',
      '/api/automation/v1/events/org-1/sh%61red',
    ],
  ])('treats %s as one OpenHands destination', (_label, left, right) => {
    const raw = JSON.stringify({
      lanes: [
        {
          id: newLaneId(),
          name: 'a',
          path: '/a',
          planeSecret: SECRET,
          openhandsUrl: `https://openhands.test${left}`,
          openhandsSecret: SECRET,
        },
        {
          id: newLaneId(),
          name: 'b',
          path: '/b',
          planeSecret: SECRET,
          openhandsUrl: `https://OPENHANDS.test${right}`,
          openhandsSecret: SECRET,
        },
      ],
    })
    expect(() => parseLanes(raw)).toThrowError(
      'lane "b" — openhandsUrl: two lanes may not share one OpenHands destination',
    )
  })

  it('names a bad secret field without echoing the value', () => {
    let message = ''
    try {
      parseLanes(laneJson({ planeSecret: 'leak-me-not' }))
    } catch (error) {
      message = (error as Error).message
    }
    expect(message).toContain('lane "gundle" — planeSecret: must be at least 16 characters')
    expect(message).not.toContain('leak-me-not')
  })

  it('refuses two lanes sharing one OpenHands destination', () => {
    const raw = JSON.stringify({
      lanes: [
        {
          id: newLaneId(),
          name: 'a',
          path: '/a',
          planeSecret: SECRET,
          openhandsUrl: 'https://openhands.test/api/automation/v1/events/org-1/shared',
          openhandsSecret: SECRET,
        },
        {
          id: newLaneId(),
          name: 'b',
          path: '/b',
          planeSecret: SECRET,
          openhandsUrl: 'https://openhands.test/api/automation/v1/events/org-1/shared',
          openhandsSecret: SECRET,
        },
      ],
    })
    expect(() => parseLanes(raw)).toThrowError(
      'lane "b" — openhandsUrl: two lanes may not share one OpenHands destination',
    )
  })

  it('refuses duplicate lane names and duplicate paths', () => {
    const duplicateName = JSON.parse(laneJson()) as { lanes: Record<string, unknown>[] }
    duplicateName.lanes.push({ ...duplicateName.lanes[0], path: '/other', id: newLaneId() })
    expect(() => parseLanes(JSON.stringify(duplicateName))).toThrowError('duplicate lane name')

    const duplicatePath = JSON.parse(laneJson()) as { lanes: Record<string, unknown>[] }
    duplicatePath.lanes.push({ ...duplicatePath.lanes[0], name: 'other', id: newLaneId() })
    expect(() => parseLanes(JSON.stringify(duplicatePath))).toThrowError('duplicate lane path')
  })
})

describe('lane identity (FR-233)', () => {
  it('requires an id on every stored lane', () => {
    expect(() => parseLanes(laneJson({ id: undefined }))).toThrow(
      'lane "gundle" — id: must be a Plane-style UUID',
    )
  })

  it('rejects an id that is not a UUID', () => {
    expect(() => parseLanes(laneJson({ id: 'gundle' }))).toThrow(
      'lane "gundle" — id: must be a Plane-style UUID',
    )
  })

  it('mints ids that are unique and UUID-shaped', () => {
    const ids = [newLaneId(), newLaneId(), newLaneId()]
    expect(new Set(ids).size).toBe(3)
    for (const id of ids) {
      expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)
    }
  })

  // A renamed or re-pointed lane keeps its id, and with it its guard and counters.
  it('keeps the id through a round trip', () => {
    expect(parseLanes(laneJson())[0]?.id).toBe(LANE_ID)
  })

  it('reports an unknown field, including the removed per-lane starveAfter', () => {
    expect(() => parseLanes(laneJson({ quietWindowMs: 5 }))).toThrow(
      'unknown field in a lane record',
    )
  })
})

/** n distinct Plane-style UUIDs, for the rule id cap. */
function uuidList(n: number): string[] {
  return Array.from(
    { length: n },
    (_unused, index) => `e83ec99c-862c-4625-8365-${String(index).padStart(12, '0')}`,
  )
}

describe('length caps (FR-212)', () => {
  it('refuses a name over 80 characters', () => {
    expect(() => parseLanes(laneJson({ name: 'n'.repeat(81) }))).toThrow(
      `lane "${'n'.repeat(81)}" — name: must be at most 80 characters`,
    )
  })

  it('accepts a name of exactly 80 characters', () => {
    expect(parseLanes(laneJson({ name: 'n'.repeat(80) }))[0]?.name).toBe('n'.repeat(80))
  })

  it('refuses a path over 100 characters', () => {
    expect(() => parseLanes(laneJson({ path: `/${'p'.repeat(100)}` }))).toThrow(
      'path: must be at most 100 characters',
    )
  })

  it('refuses a secret over 256 characters', () => {
    expect(() => parseLanes(laneJson({ planeSecret: 's'.repeat(257) }))).toThrow(
      'planeSecret: must be at most 256 characters',
    )
    expect(() => parseLanes(laneJson({ openhandsSecret: 's'.repeat(257) }))).toThrow(
      'openhandsSecret: must be at most 256 characters',
    )
  })

  it('refuses a rule with more than 50 identifiers', () => {
    expect(() => parseLanes(laneJson({ rules: [{ type: 'label', ids: uuidList(51) }] }))).toThrow(
      'rules[0].ids: must hold at most 50 identifiers',
    )
  })

  it('accepts a rule with exactly 50 identifiers', () => {
    const rules = parseLanes(laneJson({ rules: [{ type: 'label', ids: uuidList(50) }] }))[0]?.rules
    expect(rules?.[0]?.ids).toHaveLength(50)
  })
})

describe('reserved paths (FR-210)', () => {
  it('refuses a lane path that collides with the admin path', () => {
    expect(() => parseLanes(laneJson({ path: '/admin' }), ['/healthz', '/admin'])).toThrow(
      'lane "gundle" — path: must not collide with the health or admin path',
    )
  })

  it('refuses a lane path that collides with the health path', () => {
    expect(() => parseLanes(laneJson({ path: '/healthz' }), ['/healthz', '/admin'])).toThrow(
      'lane "gundle" — path: must not collide with the health or admin path',
    )
  })

  it('accepts the same path when the operator moved the reserved route', () => {
    // /admin is only reserved while the process is actually serving it.
    expect(parseLanes(laneJson({ path: '/admin' }), ['/healthz'])[0]?.path).toBe('/admin')
  })
})

describe('configFor', () => {
  it('substitutes the lane destination and secrets, keeping the bounds', () => {
    const base = testConfig()
    const lane = testLane('gundle', GUNDLE_PATH, GUNDLE_URL)
    const derived = configFor(lane, base)

    expect(derived.openHandsUrl).toBe(GUNDLE_URL)
    expect(derived.planeSecret).toBe(lane.planeSecret)
    expect(derived.openHandsSecret).toBe(lane.openHandsSecret)
    expect(derived.failureThreshold).toBe(base.failureThreshold)
    expect(derived.healthPath).toBe(base.healthPath)
    // A LaneConfig is the process bounds plus exactly that lane's three fields.
    expect(Object.keys(derived).sort()).toEqual(
      [...Object.keys(base), 'openHandsUrl', 'planeSecret', 'openHandsSecret'].sort(),
    )
  })

  it('gives a lane with its own secrets a config that carries them', () => {
    const lane = testLane('ops', OPS_PATH, OPS_URL, [], 'ops-plane-secret-00000000000000')
    expect(configFor(lane, testConfig()).planeSecret).toBe('ops-plane-secret-00000000000000')
  })
})

describe('describeLane', () => {
  it('reports destination and rule shape, and never either secret (FR-125)', () => {
    const lane = testLane('gundle', GUNDLE_PATH, GUNDLE_URL, [
      { type: 'label', ids: ['11111111-1111-4111-8111-111111111111'] },
    ])
    expect(describeLane(lane)).toEqual({
      id: lane.id,
      name: 'gundle',
      path: GUNDLE_PATH,
      openhands_host: 'upstream.test',
      rules: ['label:1'],
    })

    const logged = JSON.stringify(describeLane(lane))
    expect(logged).not.toContain(lane.planeSecret)
    expect(logged).not.toContain(lane.openHandsSecret)
  })
})
