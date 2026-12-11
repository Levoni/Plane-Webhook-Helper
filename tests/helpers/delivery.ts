import type { FastifyInstance } from 'fastify'

import { signBody } from '../../src/signature.js'
import { TEST_PLANE_SECRET } from './testConfig.js'

export const JSON_HEADERS = { 'content-type': 'application/json' }

export function signed(body: Buffer | string, secret: string = TEST_PLANE_SECRET): string {
  return signBody(Buffer.isBuffer(body) ? body : Buffer.from(body, 'utf8'), secret)
}

export async function post(
  app: FastifyInstance,
  body: Buffer | string,
  options: { secret?: string; path?: string; headers?: Record<string, string> } = {},
) {
  return app.inject({
    method: 'POST',
    url: options.path ?? '/plane',
    payload: body,
    headers: {
      ...JSON_HEADERS,
      'x-plane-signature': signed(body, options.secret),
      ...options.headers,
    },
  })
}

/** The fixture body with a fresh `event_id`, so a test can send two distinct events. */
export function withEventId(body: string, eventId: string): string {
  const payload = JSON.parse(body) as Record<string, unknown>
  payload.event_id = eventId
  return JSON.stringify(payload)
}

export function withActor(body: string, actor: string): string {
  const payload = JSON.parse(body) as { data: Record<string, unknown> }
  payload.data.updated_by_id = actor
  return JSON.stringify(payload)
}
