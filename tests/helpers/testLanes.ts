// tests/helpers/testLanes.ts
import { randomUUID } from 'node:crypto'

import { DEFAULT_STARVE_AFTER, type Lane, type RuleType } from '../../src/lanes.js'
import { TEST_OPENHANDS_SECRET, TEST_PLANE_SECRET, TEST_UPSTREAM_URL } from './testConfig.js'

export const GUNDLE_PATH = '/plane/gundle'
export const OPS_PATH = '/plane/ops'
export const GUNDLE_URL = 'http://upstream.test/api/automation/v1/events/org/gundle'
export const OPS_URL = 'http://upstream.test/api/automation/v1/events/org/ops'
/** The path the single-lane fixtures are served on, until lanes come from the store. */
export const DEFAULT_LANE_PATH = '/plane'

export function testLane(
  name: string,
  path: string,
  openHandsUrl: string,
  rules: { type: RuleType; ids: string[] }[] = [],
  planeSecret: string = TEST_PLANE_SECRET,
  openHandsSecret: string = TEST_OPENHANDS_SECRET,
  /** FR-233: every lane has an id. Pass one when a test needs a stable key. */
  id: string = randomUUID(),
): Lane {
  return {
    id,
    name,
    path,
    planeSecret,
    openHandsUrl,
    openHandsSecret,
    rules: rules.map((rule) => ({ type: rule.type, ids: [...rule.ids] })),
    starveAfter: 3,
    changedAt: null,
  }
}

/**
 * The lane the single-lane fixtures run against. It used to be built by
 * `defaultLane` from the config's `webhookPath` and secrets; FR-205 removes
 * those settings, so the fixture states the same lane directly.
 */
export function defaultTestLane(): Lane {
  return {
    id: randomUUID(),
    name: 'default',
    path: DEFAULT_LANE_PATH,
    planeSecret: TEST_PLANE_SECRET,
    openHandsUrl: TEST_UPSTREAM_URL,
    openHandsSecret: TEST_OPENHANDS_SECRET,
    rules: [],
    starveAfter: DEFAULT_STARVE_AFTER,
    changedAt: null,
  }
}
