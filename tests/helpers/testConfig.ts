import type { HandlerConfig } from '../../src/config.js'

export const TEST_PLANE_SECRET = 'test-plane-secret'
export const TEST_OPENHANDS_SECRET = 'test-openhands-secret'
export const TEST_UPSTREAM_URL =
  'http://upstream.test/api/automation/v1/events/org/plane-selfhosted'

// The two Plane accounts the fixtures name: the automation account that must
// never start a run, and a human account that must.
export const TEST_AGENT_ID = '1658d4fd-883a-48d0-9772-2130945bc2c2'
export const TEST_HUMAN_ID = '5718884f-b306-4c73-9799-9b4732abdeb7'

export function testConfig(overrides: Partial<HandlerConfig> = {}): HandlerConfig {
  return {
    port: 0,
    host: '127.0.0.1',
    webhookPath: '/plane',
    healthPath: '/healthz',
    openHandsUrl: TEST_UPSTREAM_URL,
    planeSecret: TEST_PLANE_SECRET,
    openHandsSecret: TEST_OPENHANDS_SECRET,
    forwardTimeoutMs: 200,
    maxBodyBytes: 65536,
    failureThreshold: 3,
    logLevel: 'info',
    logBodies: false,
    userAgent: 'plane-webhook-handler-test',
    quietWindowMs: 60_000,
    dedupTtlMs: 86_400_000,
    guardMaxEntries: 10_000,
    suppressedAccountIds: [TEST_AGENT_ID],
    ...overrides,
  }
}
