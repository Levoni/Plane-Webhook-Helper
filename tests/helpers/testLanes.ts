// tests/helpers/testLanes.ts
import type { HandlerConfig } from '../../src/config.js'

import { defaultLane, type Lane, type RuleType } from '../../src/lanes.js'
import { TEST_OPENHANDS_SECRET, TEST_PLANE_SECRET, testConfig } from './testConfig.js'

export const GUNDLE_PATH = '/plane/gundle'
export const OPS_PATH = '/plane/ops'
export const GUNDLE_URL = 'http://upstream.test/api/automation/v1/events/org/gundle'
export const OPS_URL = 'http://upstream.test/api/automation/v1/events/org/ops'

export function testLane(
  name: string,
  path: string,
  openHandsUrl: string,
  rules: { type: RuleType; ids: string[] }[] = [],
  planeSecret: string = TEST_PLANE_SECRET,
  openHandsSecret: string = TEST_OPENHANDS_SECRET,
): Lane {
  return {
    name,
    path,
    planeSecret,
    openHandsUrl,
    openHandsSecret,
    rules: rules.map((rule) => ({ type: rule.type, ids: [...rule.ids] })),
    starveAfter: 3,
  }
}

export function defaultTestLane(config: HandlerConfig = testConfig()): Lane {
  return defaultLane(config)
}
