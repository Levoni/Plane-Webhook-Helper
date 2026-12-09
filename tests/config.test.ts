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
      quietWindowMs: 60_000,
      dedupTtlMs: 86_400_000,
      guardMaxEntries: 10_000,
      suppressedAccountIds: ['1658d4fd-883a-48d0-9772-2130945bc2c2'],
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

describe('AC-117: guard settings are validated at startup', () => {
  it('accepts the documented defaults', () => {
    expect(loadConfig({ ...base })).toMatchObject({
      quietWindowMs: 60_000,
      dedupTtlMs: 86_400_000,
      guardMaxEntries: 10_000,
      suppressedAccountIds: ['1658d4fd-883a-48d0-9772-2130945bc2c2'],
    })
  })

  it('rejects QUIET_WINDOW_MS outside 1000-600000', () => {
    expect(() => loadConfig({ ...base, QUIET_WINDOW_MS: '999' })).toThrow(
      'Invalid setting: QUIET_WINDOW_MS must be between 1000 and 600000',
    )
    expect(() => loadConfig({ ...base, QUIET_WINDOW_MS: '600001' })).toThrow(
      'Invalid setting: QUIET_WINDOW_MS must be between 1000 and 600000',
    )
  })

  it('rejects DEDUP_TTL_MS outside 60000-604800000', () => {
    expect(() => loadConfig({ ...base, DEDUP_TTL_MS: '59999' })).toThrow(
      'Invalid setting: DEDUP_TTL_MS must be between 60000 and 604800000',
    )
    expect(() => loadConfig({ ...base, DEDUP_TTL_MS: '604800001' })).toThrow(
      'Invalid setting: DEDUP_TTL_MS must be between 60000 and 604800000',
    )
  })

  it('rejects DEDUP_TTL_MS shorter than QUIET_WINDOW_MS', () => {
    expect(() => loadConfig({ ...base, QUIET_WINDOW_MS: '120000', DEDUP_TTL_MS: '60000' })).toThrow(
      'Invalid setting: DEDUP_TTL_MS must be at least QUIET_WINDOW_MS',
    )
  })

  it('rejects GUARD_MAX_ENTRIES outside 1-100000', () => {
    expect(() => loadConfig({ ...base, GUARD_MAX_ENTRIES: '0' })).toThrow(
      'Invalid setting: GUARD_MAX_ENTRIES must be between 1 and 100000',
    )
    expect(() => loadConfig({ ...base, GUARD_MAX_ENTRIES: '100001' })).toThrow(
      'Invalid setting: GUARD_MAX_ENTRIES must be between 1 and 100000',
    )
  })

  it('rejects a SUPPRESSED_ACCOUNT_IDS entry that is not a UUID', () => {
    expect(() => loadConfig({ ...base, SUPPRESSED_ACCOUNT_IDS: 'levon-agent' })).toThrow(
      'Invalid setting: SUPPRESSED_ACCOUNT_IDS must be a comma-separated list of UUIDs',
    )
  })

  it('trims, drops empty entries, and de-duplicates SUPPRESSED_ACCOUNT_IDS', () => {
    const config = loadConfig({
      ...base,
      SUPPRESSED_ACCOUNT_IDS:
        ' 1658d4fd-883a-48d0-9772-2130945bc2c2 ,, 5718884f-b306-4c73-9799-9b4732abdeb7 , 1658d4fd-883a-48d0-9772-2130945bc2c2 ',
    })
    expect(config.suppressedAccountIds).toEqual([
      '1658d4fd-883a-48d0-9772-2130945bc2c2',
      '5718884f-b306-4c73-9799-9b4732abdeb7',
    ])
  })

  it('an explicitly empty SUPPRESSED_ACCOUNT_IDS means no suppression', () => {
    expect(loadConfig({ ...base, SUPPRESSED_ACCOUNT_IDS: '' }).suppressedAccountIds).toEqual([])
  })

  it('names the guard settings in the secret-free summary', () => {
    const summary = describeConfig(loadConfig({ ...base }))
    expect(summary).toMatchObject({
      quietWindowMs: 60_000,
      dedupTtlMs: 86_400_000,
      guardMaxEntries: 10_000,
      suppressedAccountIds: ['1658d4fd-883a-48d0-9772-2130945bc2c2'],
    })
  })
})
