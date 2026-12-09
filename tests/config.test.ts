import { describe, expect, it } from 'vitest'

import { ConfigError, describeConfig, loadConfig } from '../src/config.js'

const base = {
  PORT: '8080',
  OPENHANDS_URL: 'http://upstream.test/events/plane-selfhosted',
  PLANE_WEBHOOK_SECRET: 'plane-secret-value',
  OPENHANDS_WEBHOOK_SECRET: 'openhands-secret-value',
}

describe('loadConfig', () => {
  it('applies the documented defaults', () => {
    const config = loadConfig(base)
    expect(config).toEqual({
      port: 8080,
      host: '0.0.0.0',
      webhookPath: '/plane',
      healthPath: '/healthz',
      openHandsUrl: 'http://upstream.test/events/plane-selfhosted',
      planeSecret: 'plane-secret-value',
      openHandsSecret: 'openhands-secret-value',
      forwardTimeoutMs: 5000,
      maxBodyBytes: 1048576,
      failureThreshold: 3,
      logLevel: 'info',
      logBodies: false,
      userAgent: 'plane-webhook-handler',
    })
  })

  it.each(['PORT', 'OPENHANDS_URL', 'PLANE_WEBHOOK_SECRET', 'OPENHANDS_WEBHOOK_SECRET'])(
    'names the missing required setting %s',
    (key) => {
      const env: Record<string, string> = { ...base }
      delete env[key]
      expect(() => loadConfig(env)).toThrowError(ConfigError)
      expect(() => loadConfig(env)).toThrowError(new RegExp(`Missing required setting: ${key}`))
    },
  )

  it('treats an empty required value as missing', () => {
    expect(() => loadConfig({ ...base, PLANE_WEBHOOK_SECRET: '' })).toThrowError(
      /Missing required setting: PLANE_WEBHOOK_SECRET/,
    )
  })

  it('names an invalid PORT', () => {
    expect(() => loadConfig({ ...base, PORT: 'abc' })).toThrowError(
      /Invalid setting: PORT must be a positive integer/,
    )
  })

  it('names a non-positive FORWARD_TIMEOUT_MS', () => {
    expect(() => loadConfig({ ...base, FORWARD_TIMEOUT_MS: '0' })).toThrowError(
      /Invalid setting: FORWARD_TIMEOUT_MS must be a positive integer/,
    )
  })

  it('names a malformed OPENHANDS_URL', () => {
    expect(() => loadConfig({ ...base, OPENHANDS_URL: 'not-a-url' })).toThrowError(
      /Invalid setting: OPENHANDS_URL must be an absolute URL/,
    )
  })

  it('names an unknown LOG_LEVEL', () => {
    expect(() => loadConfig({ ...base, LOG_LEVEL: 'trace' })).toThrowError(
      /Invalid setting: LOG_LEVEL must be "info" or "debug"/,
    )
  })

  it('names a non-boolean LOG_BODIES', () => {
    expect(() => loadConfig({ ...base, LOG_BODIES: 'yes' })).toThrowError(
      /Invalid setting: LOG_BODIES must be "true" or "false"/,
    )
  })

  it('accepts debug logging and opt-in body logging', () => {
    const config = loadConfig({ ...base, LOG_LEVEL: 'debug', LOG_BODIES: 'true' })
    expect(config.logLevel).toBe('debug')
    expect(config.logBodies).toBe(true)
  })
})

describe('describeConfig', () => {
  it('reports secret presence by name and never the values', () => {
    const safe = describeConfig(loadConfig(base))
    expect(safe.secrets).toEqual({
      planeWebhookSecret: true,
      openHandsWebhookSecret: true,
    })
    expect(safe.openHandsHost).toBe('upstream.test')
    expect(JSON.stringify(safe)).not.toContain('plane-secret-value')
    expect(JSON.stringify(safe)).not.toContain('openhands-secret-value')
  })
})
