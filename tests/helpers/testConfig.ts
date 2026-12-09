import type { HandlerConfig } from '../../src/config.js'

export const TEST_PLANE_SECRET = 'test-plane-secret'
export const TEST_OPENHANDS_SECRET = 'test-openhands-secret'
export const TEST_UPSTREAM_URL =
  'http://upstream.test/api/automation/v1/events/org/plane-selfhosted'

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
    ...overrides,
  }
}
