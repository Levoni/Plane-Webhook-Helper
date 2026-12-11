import { describe, expect, it } from 'vitest'

import { ConfigError, configFor, describeLane, loadLanes, parseLanes } from '../src/lanes.js'
import { GUNDLE_PATH, GUNDLE_URL, OPS_PATH, OPS_URL, testLane } from './helpers/testLanes.js'
import { testConfig } from './helpers/testConfig.js'

const LABEL_ID = 'e83ec99c-862c-4625-8365-058b4b8ff589'
const STATE_ID = '9071c1a8-ebb4-4a8b-9705-991535703199'
const SECRET = 'a-secret-at-least-sixteen-chars'

function laneJson(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    lanes: [
      {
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
      name: 'gundle',
      path: '/plane/gundle',
      planeSecret: SECRET,
      openHandsUrl: 'https://openhands.test/api/automation/v1/events/org-1/gundle',
      openHandsSecret: SECRET,
      rules: [{ type: 'label', ids: [LABEL_ID] }],
      starveAfter: 20,
    })
  })

  it('treats an omitted rules array as an empty rule set', () => {
    expect(parseLanes(laneJson({ rules: undefined }))[0]?.rules).toEqual([])
  })

  it.each([
    ['not JSON at all', 'Lanes file is not valid JSON'],
    ['[]', 'Lanes file must be an object with a "lanes" array'],
    ['{"lanes":[]}', 'Lanes file must declare at least one lane'],
  ])('refuses a malformed file: %s', (raw, message) => {
    expect(() => parseLanes(raw)).toThrowError(ConfigError)
    expect(() => parseLanes(raw)).toThrowError(message)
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
  ])('names the lane and the field: %o', (override, message) => {
    expect(() => parseLanes(laneJson(override))).toThrowError(message)
  })

  it('refuses two lanes sharing one OpenHands destination', () => {
    const raw = JSON.stringify({
      lanes: [
        {
          name: 'a',
          path: '/a',
          planeSecret: SECRET,
          openhandsUrl: 'https://openhands.test/api/automation/v1/events/org-1/shared',
          openhandsSecret: SECRET,
        },
        {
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
    duplicateName.lanes.push({ ...duplicateName.lanes[0], path: '/other' })
    expect(() => parseLanes(JSON.stringify(duplicateName))).toThrowError('duplicate lane name')

    const duplicatePath = JSON.parse(laneJson()) as { lanes: Record<string, unknown>[] }
    duplicatePath.lanes.push({ ...duplicatePath.lanes[0], name: 'other' })
    expect(() => parseLanes(JSON.stringify(duplicatePath))).toThrowError('duplicate lane path')
  })
})

const ENV = {
  WEBHOOK_PATH: '/plane',
  PLANE_WEBHOOK_SECRET: SECRET,
  OPENHANDS_URL: 'https://openhands.test/api/automation/v1/events/org-1/plane-selfhosted',
  OPENHANDS_WEBHOOK_SECRET: SECRET,
}

describe('loadLanes', () => {
  it('reports null when LANES_FILE is unset, so the deployment stays single-lane', () => {
    // null means "not configured": buildApp keeps the shipped log line and health
    // body instead of entering lanes mode (FR-118). The single lane for that
    // deployment is built by defaultLane in src/app.ts from the validated
    // HandlerConfig, which is covered by the defaultLane block below.
    expect(loadLanes(ENV)).toBeNull()
    expect(loadLanes({ ...ENV, LANES_FILE: '' })).toBeNull()
  })

  it('reads the lanes file when LANES_FILE is set', () => {
    const lanes = loadLanes({ LANES_FILE: '/run/secrets/lanes.json' }, () => laneJson())
    expect(lanes?.[0]?.name).toBe('gundle')
  })

  it('reports an unreadable lanes file', () => {
    expect(() =>
      loadLanes({ LANES_FILE: '/missing.json' }, () => {
        throw new Error('ENOENT')
      }),
    ).toThrowError('Lanes file could not be read: /missing.json')
  })

  it('refuses a lane path that collides with HEALTH_PATH', () => {
    expect(() =>
      loadLanes({ LANES_FILE: '/lanes.json', HEALTH_PATH: '/plane/gundle' }, () => laneJson()),
    ).toThrowError('lane "gundle" — path: must not collide with HEALTH_PATH')
  })
})

describe('configFor', () => {
  it('substitutes the lane destination and secrets, keeping the bounds', () => {
    const base = testConfig()
    const lane = testLane('gundle', GUNDLE_PATH, GUNDLE_URL)
    const derived = configFor(lane, base)

    expect(derived.openHandsUrl).toBe(GUNDLE_URL)
    expect(derived.planeSecret).toBe(base.planeSecret)
    expect(derived.failureThreshold).toBe(base.failureThreshold)
    expect(derived.webhookPath).toBe(base.webhookPath)
    expect(Object.keys(derived).sort()).toEqual(Object.keys(base).sort())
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
