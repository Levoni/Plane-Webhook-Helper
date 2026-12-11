import { describe, expect, it } from 'vitest'

import { ConfigError, describeConfig, loadConfig } from '../src/config.js'

// FR-205: the only required setting left is PORT. A lane supplies its own path,
// secrets, and destination, so the process needs none of them.
const base = { PORT: '8080' }

describe('loadConfig', () => {
  it('applies the documented defaults', () => {
    const config = loadConfig(base)
    expect(config).toEqual({
      port: 8080,
      host: '0.0.0.0',
      healthPath: '/healthz',
      adminPath: '/admin',
      laneStorePath: '/data/lanes.json',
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
      starveAfter: 20,
      catalogRefreshMs: 300_000,
      catalogTimeoutMs: 5_000,
      planeApiUrl: null,
      planeApiToken: null,
      planeWorkspaceSlug: null,
      planeProjectIds: [],
    })
  })

  it('names the one required setting that is left', () => {
    expect(() => loadConfig({})).toThrowError(ConfigError)
    expect(() => loadConfig({})).toThrowError(/Missing required setting: PORT/)
  })

  it('treats an empty required value as missing', () => {
    expect(() => loadConfig({ PORT: '' })).toThrowError(/Missing required setting: PORT/)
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

describe('lane administration settings (FR-205, Spec §16)', () => {
  it('starts without the lane-defining variables', () => {
    expect(() =>
      loadConfig({
        PORT: '8080',
        WEBHOOK_PATH: undefined,
        PLANE_WEBHOOK_SECRET: undefined,
        OPENHANDS_URL: undefined,
        OPENHANDS_WEBHOOK_SECRET: undefined,
      } as NodeJS.ProcessEnv),
    ).not.toThrow()
  })

  it('ignores the removed variables when an operator leaves them set', () => {
    const config = loadConfig({
      ...base,
      WEBHOOK_PATH: '/plane',
      PLANE_WEBHOOK_SECRET: 'plane-secret-value',
      OPENHANDS_URL: 'http://upstream.test/events/plane-selfhosted',
      OPENHANDS_WEBHOOK_SECRET: 'openhands-secret-value',
    })
    expect(config).not.toHaveProperty('webhookPath')
    expect(config).not.toHaveProperty('planeSecret')
    expect(config).not.toHaveProperty('openHandsUrl')
    expect(config).not.toHaveProperty('openHandsSecret')
  })

  it('rejects a lane store path that is not absolute', () => {
    expect(() => loadConfig({ ...base, LANE_STORE_PATH: 'lanes.json' })).toThrow(
      'Invalid setting: LANE_STORE_PATH must be an absolute path',
    )
  })

  it('rejects an admin path that is not a literal path', () => {
    expect(() => loadConfig({ ...base, ADMIN_PATH: '/admin/:section' })).toThrow(
      'Invalid setting: ADMIN_PATH must be "/"-separated segments of letters, digits and -._~ — Fastify reads ":", "*" and "{}" as route syntax',
    )
  })

  it('rejects an admin path that collides with the health path', () => {
    expect(() => loadConfig({ ...base, ADMIN_PATH: '/healthz' })).toThrow(
      'Invalid setting: ADMIN_PATH must not collide with HEALTH_PATH',
    )
  })

  it('rejects a health path that is not a path at all', () => {
    expect(() => loadConfig({ ...base, HEALTH_PATH: 'healthz' })).toThrow(
      'Invalid setting: HEALTH_PATH must start with "/"',
    )
  })

  it('treats a missing catalog token as "catalog off", not a startup failure', () => {
    const config = loadConfig({ ...base, PLANE_API_TOKEN: undefined })
    expect(config.planeApiToken).toBeNull()
    expect(config.planeWorkspaceSlug).toBeNull()
    expect(config.planeApiUrl).toBeNull()
    expect(config.planeProjectIds).toEqual([])
  })

  it('fails startup when a token is set without a workspace slug (D18)', () => {
    expect(() =>
      loadConfig({
        ...base,
        PLANE_API_URL: 'http://plane.test',
        PLANE_API_TOKEN: 'read-key',
        PLANE_WORKSPACE_SLUG: undefined,
        PLANE_PROJECT_IDS: 'p1',
      } as NodeJS.ProcessEnv),
    ).toThrow('Missing required setting: PLANE_WORKSPACE_SLUG (required with PLANE_API_TOKEN)')
  })

  it('fails startup when a token is set with an empty project list (D18)', () => {
    expect(() =>
      loadConfig({
        ...base,
        PLANE_API_URL: 'http://plane.test',
        PLANE_API_TOKEN: 'read-key',
        PLANE_WORKSPACE_SLUG: 'acme',
        PLANE_PROJECT_IDS: '',
      }),
    ).toThrow('Missing required setting: PLANE_PROJECT_IDS (comma-separated project ids)')
  })

  it('treats a token with no API URL as catalog off', () => {
    const config = loadConfig({
      ...base,
      PLANE_API_TOKEN: 'read-key',
      PLANE_WORKSPACE_SLUG: 'acme',
      PLANE_PROJECT_IDS: 'p1',
    })
    expect(config.planeApiUrl).toBeNull()
  })

  it('rejects a catalog API URL that is not http or https', () => {
    expect(() =>
      loadConfig({
        ...base,
        PLANE_API_URL: 'ftp://plane.test',
        PLANE_API_TOKEN: 'read-key',
        PLANE_WORKSPACE_SLUG: 'acme',
        PLANE_PROJECT_IDS: 'p1',
      }),
    ).toThrow('Invalid setting: PLANE_API_URL must use http or https')
  })

  it('trims and drops empty project ids, and drops a trailing slash from the URL', () => {
    const config = loadConfig({
      ...base,
      PLANE_API_URL: 'http://plane.test/',
      PLANE_API_TOKEN: 'read-key',
      PLANE_WORKSPACE_SLUG: 'acme',
      PLANE_PROJECT_IDS: ' p1 ,, p2 ',
    })
    expect(config.planeApiUrl).toBe('http://plane.test')
    expect(config.planeProjectIds).toEqual(['p1', 'p2'])
  })

  it('keeps the read token out of the startup description (FR-228)', () => {
    const described = describeConfig(
      loadConfig({
        ...base,
        PLANE_API_URL: 'http://plane.test',
        PLANE_API_TOKEN: 'read-key',
        PLANE_WORKSPACE_SLUG: 'acme',
        PLANE_PROJECT_IDS: 'p1,p2',
      }),
    )
    expect(JSON.stringify(described)).not.toContain('read-key')
    expect(described.catalog).toEqual({
      configured: true,
      apiUrl: 'http://plane.test',
      workspaceSlug: 'acme',
      projectIds: ['p1', 'p2'],
    })
  })

  it('reports an unconfigured catalog in the summary', () => {
    expect(describeConfig(loadConfig(base)).catalog).toEqual({
      configured: false,
      apiUrl: null,
      workspaceSlug: null,
      projectIds: [],
    })
  })

  it.each([
    ['CATALOG_REFRESH_MS', '30', 'must be between 60000 and 3600000'],
    ['CATALOG_TIMEOUT_MS', '50', 'must be between 100 and 30000'],
    ['STARVE_AFTER_DELIVERIES', '0', 'must be between 1 and 1000'],
  ])('bounds %s', (name, value, fragment) => {
    expect(() => loadConfig({ ...base, [name]: value })).toThrow(fragment)
  })
})

describe('describeConfig', () => {
  it('names the administration settings and never a secret', () => {
    const safe = describeConfig(loadConfig(base))
    expect(safe.adminPath).toBe('/admin')
    expect(safe.laneStorePath).toBe('/data/lanes.json')
    expect(safe).not.toHaveProperty('secrets')
    expect(safe).not.toHaveProperty('planeSecret')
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
