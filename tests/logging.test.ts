import { describe, expect, it } from 'vitest'

import { describeConfig, loadConfig } from '../src/config.js'
import { createLogger, type DeliveryRecord } from '../src/logging.js'
import { TICKET_A } from './helpers/v2payload.js'

const base: DeliveryRecord = {
  outcome: 'forwarded',
  plane_delivery_id: 'plane-delivery-1',
  event: 'workitem.updated',
  event_id: 'event-1',
  delivery_id: 'body-delivery-1',
  work_item_id: 'issue-1',
  project_id: 'project-1',
  received_at: '2026-12-08T10:00:00.000Z',
  duration_ms: 12,
}

function capture(options?: { logLevel?: 'info' | 'debug'; logBodies?: boolean }) {
  const lines: Record<string, unknown>[] = []
  const logger = createLogger(
    (line) => {
      lines.push(JSON.parse(line) as Record<string, unknown>)
    },
    { logLevel: options?.logLevel ?? 'info', logBodies: options?.logBodies ?? false },
  )
  return { lines, logger }
}

describe('logger.delivery', () => {
  it('emits one JSON line per delivery with every FR-009 field', () => {
    const { lines, logger } = capture()
    logger.delivery({
      ...base,
      upstream_status: 200,
      upstream: { received: true, matched: 1, runs_created: 1, conversations_continued: 0 },
    })
    expect(lines).toHaveLength(1)
    expect(lines[0]).toEqual({
      level: 'info',
      message: 'delivery',
      outcome: 'forwarded',
      plane_delivery_id: 'plane-delivery-1',
      event: 'workitem.updated',
      event_id: 'event-1',
      delivery_id: 'body-delivery-1',
      work_item_id: 'issue-1',
      project_id: 'project-1',
      received_at: '2026-12-08T10:00:00.000Z',
      duration_ms: 12,
      upstream_status: 200,
      upstream: { received: true, matched: 1, runs_created: 1, conversations_continued: 0 },
    })
  })

  it('logs a forwarded delivery at info level', () => {
    const { lines, logger } = capture()
    logger.delivery(base)
    expect(lines[0]?.level).toBe('info')
  })

  it('logs rejections and drops at warn level with the reason', () => {
    const { lines, logger } = capture()
    logger.delivery({ ...base, outcome: 'rejected(auth)', reason: 'missing-signature' })
    logger.delivery({
      ...base,
      outcome: 'dropped(upstream-timeout)',
      reason: 'forward timed out after 200ms',
    })
    expect(lines.map((line) => [line.level, line.outcome, line.reason])).toEqual([
      ['warn', 'rejected(auth)', 'missing-signature'],
      ['warn', 'dropped(upstream-timeout)', 'forward timed out after 200ms'],
    ])
  })

  it('omits the payload body unless body logging is opted in', () => {
    const off = capture()
    off.logger.delivery({ ...base, body: { secret_ticket_text: 'do not log' } })
    expect(JSON.stringify(off.lines)).not.toContain('do not log')

    const on = capture({ logBodies: true })
    on.logger.delivery({ ...base, body: { ticket: 'log me' } })
    expect(JSON.stringify(on.lines)).toContain('log me')
  })

  it('emits payload warnings as their own warn line', () => {
    const { lines, logger } = capture()
    logger.warn('payload-warning', { reason: 'event_id-missing', plane_delivery_id: 'p1' })
    expect(lines[0]).toEqual({
      level: 'warn',
      message: 'payload-warning',
      reason: 'event_id-missing',
      plane_delivery_id: 'p1',
    })
  })

  it('suppresses debug lines at info level', () => {
    const { lines, logger } = capture({ logLevel: 'info' })
    logger.debug('raw-body', { bytes: 10 })
    expect(lines).toHaveLength(0)
  })

  it('emits debug lines at debug level', () => {
    const { lines, logger } = capture({ logLevel: 'debug' })
    logger.debug('raw-body', { bytes: 10 })
    expect(lines[0]).toEqual({ level: 'debug', message: 'raw-body', bytes: 10 })
  })
})

describe('logger.startup', () => {
  it('logs effective non-secret settings and never a secret', () => {
    const { lines, logger } = capture()
    const config = loadConfig({
      PORT: '8080',
      PLANE_API_TOKEN: 'super-secret-catalog-token',
      PLANE_API_URL: 'https://plane.example.com/api/v1',
      PLANE_WORKSPACE_SLUG: 'gundle',
      PLANE_PROJECT_IDS: 'p1',
    })
    logger.startup(describeConfig(config))
    expect(lines).toHaveLength(1)
    const line = lines[0] as { level: string; message: string; config: Record<string, unknown> }
    expect(line.level).toBe('info')
    expect(line.message).toBe('startup')
    expect(line.config.healthPath).toBe('/healthz')
    // FR-205: the lane paths and secrets are no longer settings, so the startup line
    // reports the routes the process owns and whether a catalog is configured.
    expect(line.config.adminPath).toBe('/admin')
    expect(line.config.laneStorePath).toBeTruthy()
    expect(line.config.forwardTimeoutMs).toBe(5000)
    expect(line.config.maxBodyBytes).toBe(1048576)
    expect(line.config.failureThreshold).toBe(3)
    expect(line.config.catalog).toEqual({
      configured: true,
      apiUrl: 'https://plane.example.com/api/v1',
      workspaceSlug: 'gundle',
      projectIds: ['p1'],
    })
    expect(line.config).not.toHaveProperty('secrets')
    expect(JSON.stringify(lines)).not.toContain('super-secret-catalog-token')
  })
})

describe('AC-111: the quiet-window line answers "why not?"', () => {
  it('carries window_expires_at and trigger_event_id when the caller supplies them', () => {
    const lines: Record<string, unknown>[] = []
    const logger = createLogger((line) => lines.push(JSON.parse(line) as Record<string, unknown>), {
      logLevel: 'info',
      logBodies: false,
    })
    const base = {
      outcome: 'dropped(rule)' as const,
      plane_delivery_id: null,
      event: 'workitem.updated',
      event_id: 'e2',
      delivery_id: 'd2',
      work_item_id: TICKET_A,
      project_id: null,
      received_at: '2026-12-09T10:00:05.000Z',
      duration_ms: 1,
    }
    logger.delivery({
      ...base,
      reason: 'quiet-window',
      window_expires_at: '2026-12-09T10:01:00.000Z',
      trigger_event_id: 'e1',
    })
    logger.delivery({ ...base, reason: 'duplicate-event' })

    expect(lines[0]).toMatchObject({
      message: 'delivery',
      level: 'warn',
      reason: 'quiet-window',
      window_expires_at: '2026-12-09T10:01:00.000Z',
      trigger_event_id: 'e1',
    })
    // The two fields are absent, not null, on every other reason (AC-018's 13 keys).
    expect(lines[1]).not.toHaveProperty('window_expires_at')
    expect(lines[1]).not.toHaveProperty('trigger_event_id')
  })
})
